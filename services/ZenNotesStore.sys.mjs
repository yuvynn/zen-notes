// Shared privileged backend for Zen Notes in Sine.
// Replaces the Python native messaging host and WebExtension background script
// using Firefox/Zen IOUtils, PathUtils, Services, and Subprocess.

import {
  ATTACHMENTS_DIR,
  ID_KEY,
  base64ToBytes,
  bytesToBase64,
  expandFolderString,
  fmGet,
  guessExtension,
  guessMime,
  joinFrontmatter,
  localIsoNow,
  makePreview,
  safeTitle,
  splitAttachmentRel,
  splitFrontmatter,
} from "./note_utils.mjs";
import { buildEditorPalettes, paletteToCssVars, pickThemeBaseColor } from "./theme_utils.mjs";

const { setInterval, clearInterval } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs"
);

const OS = Services.appinfo.OS; // "WINNT", "Darwin", "Linux"
const IS_WIN = OS === "WINNT";
const IS_MAC = OS === "Darwin";
const HOME = Services.dirsvc.get("Home", Ci.nsIFile).path;

const PREF_FOLDER = "zen-notes.folder";
const PREF_THEME = "zen-notes.theme";
const PREF_FONT = "zen-notes.font";
const PREF_WELCOMED = "zen-notes.welcomed";
const WELCOME_NOTE_TITLE = "Welcome to Zen Notes";
const WELCOME_NOTE_BODY = `A fast, distraction-free markdown space built right into Zen Browser.

## Quick Shortcuts

- **New Note:** Press \`Ctrl + /\` (\`⌘ + /\` on macOS) or \`Ctrl + Alt + N\` (\`⌘ + Option + N\`), or click **+** in the sidebar and pick **New Note**.
- **All Notes:** Press \`Ctrl + Alt + L\` (\`⌘ + Option + L\`) or open the **Notes** tab in Zen's Library.
- **Note About This Page:** Right-click any tab or page and choose **New note about this page** to save the \`source:\` URL automatically.

---

## Writing & Formatting

Just type markdown as you go, or use the shortcuts you already know:

- **Bold** (\`Ctrl + B\`), *Italic* (\`Ctrl + I\`), <u>Underline</u> (\`Ctrl + U\`)
- ~~Strikethrough~~ (\`Ctrl + Shift + S\`) and \`Inline Code\` (\`Ctrl + E\`)
- **Headings:** Start a line with \`# \`, \`## \`, or \`### \`
- **Reorder anything:** Hover over a block and drag its handle to move it around.

### Lists & Checklists

1. Numbered lists (\`1. \`)
2. Bulleted lists (\`- \`)

- [x]  Checklists (\`[] \`)
- [ ]  Click to check this off

---

## Media & Links

- **Images & Videos:** Paste or drag-and-drop files straight into your note. They are saved automatically in an \`attachments/\` folder next to your note.
- **YouTube & Link Previews:** Drop in a YouTube link for an inline player, or paste any URL for a clean preview card.

---

## Plain Files & Live Sync

- Your notes live as plain \`.md\` files in \`%USERPROFILE%\\Zen Notes\` (Windows) or \`~/Zen Notes\` (macOS).
- **Works with Obsidian:** Edit a note in Obsidian or any text editor, and open tabs in Zen reload live.
- **Handy actions:** Copy as Markdown, Open in Obsidian, Show in Explorer or Finder, and switch between Light, Dark, or System themes anytime.`;
const WATCH_INTERVAL_MS = 1500;
const ATTACHMENT_CHUNK = 512 * 1024;
const PREVIEW_TTL_MS = 7 * 86400 * 1000;
const HELPER_VERSION = 3;

function getConfigDir() {
  if (IS_MAC) return PathUtils.join(HOME, "Library", "Application Support", "ZenNotes");
  if (IS_WIN) {
    const appData = Services.dirsvc.get("AppData", Ci.nsIFile).path;
    return PathUtils.join(appData, "ZenNotes");
  }
  const xdg = Services.env.get("XDG_CONFIG_HOME");
  return PathUtils.join(xdg || PathUtils.join(HOME, ".config"), "zen-notes");
}

const CONFIG_DIR = getConfigDir();
const CONFIG_FILE = PathUtils.join(CONFIG_DIR, "config.json");
const PREVIEW_CACHE_FILE = PathUtils.join(CONFIG_DIR, "preview-cache.json");
const DEFAULT_FOLDER = PathUtils.join(HOME, "Zen Notes");

function expandFolder(raw) {
  return expandFolderString(raw, {
    home: HOME,
    isWin: IS_WIN,
    getEnv: (name) => Services.env.get(name),
  });
}

function randomHex(byteCount = 6) {
  const arr = new Uint8Array(byteCount);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toUtf16LeBase64(str) {
  const bytes = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = code >> 8;
  }
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function readFileHead(path, maxBytes = 4096) {
  const bytes = await IOUtils.read(path, { maxBytes });
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

async function sameExistingFile(a, b) {
  if (a === b) return true;
  if (!IS_WIN && !IS_MAC) return false;
  if (!(await IOUtils.exists(a)) || !(await IOUtils.exists(b))) return false;
  // On case-insensitive filesystems, identical case-folded paths in the same directory refer to the same file.
  return a.toLowerCase() === b.toLowerCase();
}

async function uniquePath(folder, title, current = null) {
  const base = safeTitle(title);
  let candidate = PathUtils.join(folder, `${base}.md`);
  let n = 2;
  while ((await IOUtils.exists(candidate)) && !(current && (await sameExistingFile(candidate, current)))) {
    candidate = PathUtils.join(folder, `${base} ${n}.md`);
    n++;
  }
  return candidate;
}

async function trashFile(path) {
  if (IS_MAC) {
    const trash = PathUtils.join(HOME, ".Trash");
    if (await IOUtils.exists(trash)) {
      const filename = PathUtils.filename(path);
      const dot = filename.lastIndexOf(".");
      const stem = dot > 0 ? filename.slice(0, dot) : filename;
      const ext = dot > 0 ? filename.slice(dot) : "";
      let dest = PathUtils.join(trash, filename);
      for (let n = 2; await IOUtils.exists(dest); n++) {
        dest = PathUtils.join(trash, `${stem} ${n}${ext}`);
      }
      await IOUtils.move(path, dest);
      return;
    }
    await IOUtils.remove(path);
    return;
  }

  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  if (IS_WIN) {
    const sysDir = Services.dirsvc.get("SysD", Ci.nsIFile).path;
    const psExe = PathUtils.join(sysDir, "WindowsPowerShell", "v1.0", "powershell.exe");
    const escaped = path.replace(/'/g, "''");
    const script =
      "Add-Type -AssemblyName Microsoft.VisualBasic; " +
      `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')`;
    const proc = await Subprocess.call({
      command: psExe,
      arguments: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", toUtf16LeBase64(script)],
    });
    const { exitCode } = await proc.wait();
    if (exitCode !== 0) {
      throw new Error(`Failed to move file to Recycle Bin (exit ${exitCode})`);
    }
    return;
  }

  try {
    const gio = await Subprocess.pathSearch("gio");
    const proc = await Subprocess.call({ command: gio, arguments: ["trash", path] });
    const { exitCode } = await proc.wait();
    if (exitCode === 0) return;
  } catch {}
  await IOUtils.remove(path);
}

class ZenNotesStoreImpl {
  #cache = new Map(); // path -> { mtimeMs, id, folder, title, preview }
  #known = new Map(); // id -> path
  #ownWrites = new Map(); // path -> mtimeMs
  #scanPromise = null;
  #watchTimer = null;
  #previous = new Map();
  #previewsInFlight = new Map();
  #previewCache = null;
  #welcomePromise = null;

  constructor() {
    this.#initPrefSync();
    this.startWatcher();
  }

  #initPrefSync() {
    Services.prefs.addObserver(PREF_FOLDER, () => {
      const val = Services.prefs.getStringPref(PREF_FOLDER, "").trim();
      if (!val) return;
      this.loadConfig().then(async (cfg) => {
        if (cfg.folder !== val) {
          cfg.folder = val;
          await this.saveConfig(cfg);
          this.clearCache();
        }
      }).catch(() => {});
    });
  }

  clearCache() {
    this.#cache.clear();
    this.#known.clear();
    this.#previous.clear();
  }

  async loadConfig() {
    try {
      return JSON.parse(await IOUtils.readUTF8(CONFIG_FILE));
    } catch {
      return {};
    }
  }

  async saveConfig(cfg) {
    await IOUtils.makeDirectory(CONFIG_DIR, { ignoreExisting: true });
    await IOUtils.writeUTF8(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  }

  async notesFolder() {
    const cfg = await this.loadConfig();
    const prefVal = Services.prefs.getStringPref(PREF_FOLDER, "").trim();
    const raw = cfg.folder || prefVal || DEFAULT_FOLDER;
    const folder = expandFolder(raw) || DEFAULT_FOLDER;
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });
    if (!prefVal && cfg.folder) {
      Services.prefs.setStringPref(PREF_FOLDER, cfg.folder);
    }
    return folder;
  }

  async scan() {
    if (this.#scanPromise) return this.#scanPromise;
    this.#scanPromise = this.#doScan().finally(() => {
      this.#scanPromise = null;
    });
    return this.#scanPromise;
  }

  async #doScan() {
    const root = await this.notesFolder();
    const rootParts = PathUtils.split(root).filter(Boolean);
    const seen = new Map();

    const walk = async (dir, depth) => {
      let children = [];
      try {
        children = await IOUtils.getChildren(dir);
      } catch {
        return;
      }
      for (const child of children) {
        const name = PathUtils.filename(child);
        if (name.startsWith(".") || name === ATTACHMENTS_DIR) continue;
        if (name.toLowerCase().endsWith(".md")) {
          let stat;
          try {
            stat = await IOUtils.stat(child);
          } catch {
            continue;
          }
          if (stat.type === "directory") continue;
          const mtimeMs = stat.lastModified;
          const cached = this.#cache.get(child);
          if (cached && cached.mtimeMs === mtimeMs) {
            seen.set(child, cached);
          } else {
            let head;
            try {
              head = await readFileHead(child, 4096);
            } catch {
              continue;
            }
            const { lines, body } = splitFrontmatter(head);
            const pathParts = PathUtils.split(child).filter(Boolean);
            const relParts = pathParts.slice(rootParts.length);
            const rel = relParts.join("/");
            const folder = relParts.length > 1 ? relParts.slice(0, -1).join("/") : "";
            const noteId = fmGet(lines, ID_KEY) || `path:${rel}`;
            const stem = name.replace(/\.md$/i, "");
            seen.set(child, {
              mtimeMs,
              mtime: mtimeMs / 1000,
              id: noteId,
              title: stem,
              folder,
              preview: makePreview(body),
            });
          }
        } else if (depth < 6) {
          const stat = await IOUtils.stat(child).catch(() => null);
          if (stat?.type === "directory") {
            await walk(child, depth + 1);
          }
        }
      }
    };

    await walk(root, 0);
    this.#cache = seen;
    return { root, entries: seen };
  }

  async find(noteId) {
    const known = this.#known.get(noteId);
    if (known && (await IOUtils.exists(known))) {
      return known;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const { root, entries } = await this.scan();
      for (const [path, info] of entries.entries()) {
        if (info.id === noteId) return path;
      }
      if (String(noteId).startsWith("path:")) {
        const rel = String(noteId).slice(5).replace(/\\/g, "/");
        const parts = rel.split("/").filter((p) => p && p !== "." && p !== "..");
        if (parts.length) {
          const candidate = PathUtils.join(root, ...parts);
          if (await IOUtils.exists(candidate)) return candidate;
        }
      }
    }
    throw new Error(`Note not found: ${noteId}`);
  }

  #noteSummary(path, info) {
    return {
      id: info.id,
      title: info.title,
      folder: info.folder,
      mtime: info.mtime,
      preview: info.preview,
    };
  }

  // --- Commands (mirroring helper/zen_notes_host.py) --------------------------

  async cmdConfig() {
    return { folder: await this.notesFolder(), version: HELPER_VERSION, platform: OS };
  }

  async cmdSetFolder({ folder }) {
    const expanded = expandFolder(folder);
    if (!expanded) throw new Error("Folder path cannot be empty");
    await IOUtils.makeDirectory(expanded, { ignoreExisting: true });
    const cfg = await this.loadConfig();
    cfg.folder = expanded;
    await this.saveConfig(cfg);
    Services.prefs.setStringPref(PREF_FOLDER, expanded);
    this.clearCache();
    return { folder: expanded };
  }

  async cmdList() {
    const { entries } = await this.scan();
    const notes = [];
    for (const [path, info] of entries.entries()) {
      notes.push(this.#noteSummary(path, info));
    }
    notes.sort((a, b) => b.mtime - a.mtime);
    return notes;
  }

  async cmdRead({ noteId }) {
    const path = await this.find(noteId);
    const text = await IOUtils.readUTF8(path);
    const { lines, body } = splitFrontmatter(text);
    const stat = await IOUtils.stat(path);
    return {
      id: fmGet(lines, ID_KEY) || noteId,
      title: PathUtils.filename(path).replace(/\.md$/i, ""),
      body,
      mtime: stat.lastModified / 1000,
      path,
    };
  }

  async cmdCreate({ title = "Untitled", body = "", source = "" } = {}) {
    const root = await this.notesFolder();
    const path = await uniquePath(root, title || "Untitled");
    const noteId = randomHex(6);
    const lines = [`${ID_KEY}: ${noteId}`, `created: ${localIsoNow()}`];
    if (source) lines.push(`source: ${source}`);
    await IOUtils.writeUTF8(path, joinFrontmatter(lines, body));
    const stat = await IOUtils.stat(path);
    this.#ownWrites.set(path, stat.lastModified);
    this.#known.set(noteId, path);
    return {
      id: noteId,
      title: PathUtils.filename(path).replace(/\.md$/i, ""),
      path,
    };
  }

  async cmdWrite({ noteId, title, body }) {
    const path = await this.find(noteId);
    const existingText = await IOUtils.readUTF8(path);
    let { lines } = splitFrontmatter(existingText);
    let resolvedId = fmGet(lines, ID_KEY);
    if (!resolvedId) {
      resolvedId = randomHex(6);
      lines = [`${ID_KEY}: ${resolvedId}`, ...lines];
    }

    const currentStem = PathUtils.filename(path).replace(/\.md$/i, "");
    let target = path;
    if (typeof title === "string" && safeTitle(title) !== currentStem) {
      target = await uniquePath(PathUtils.parent(path), title, path);
    }

    const targetDir = PathUtils.parent(target);
    const targetName = PathUtils.filename(target);
    const tmp = PathUtils.join(targetDir, `.${targetName}.${randomHex(3)}.tmp`);
    await IOUtils.writeUTF8(tmp, joinFrontmatter(lines, body ?? ""));

    try {
      if (PathUtils.filename(target) !== PathUtils.filename(path) && (await sameExistingFile(target, path))) {
        const bak = PathUtils.join(targetDir, `.${PathUtils.filename(path)}.${randomHex(3)}.bak`);
        await IOUtils.move(path, bak);
        try {
          await IOUtils.move(tmp, target);
        } catch (err) {
          await IOUtils.move(bak, path).catch(() => {});
          throw err;
        }
        await IOUtils.remove(bak, { ignoreAbsent: true });
      } else {
        await IOUtils.move(tmp, target);
        if (target !== path) {
          await IOUtils.remove(path, { ignoreAbsent: true });
        }
      }
    } finally {
      await IOUtils.remove(tmp, { ignoreAbsent: true }).catch(() => {});
    }

    const stat = await IOUtils.stat(target);
    this.#ownWrites.set(target, stat.lastModified);
    this.#known.set(resolvedId, target);
    return {
      id: resolvedId,
      title: PathUtils.filename(target).replace(/\.md$/i, ""),
      mtime: stat.lastModified / 1000,
      path: target,
    };
  }

  async cmdDelete({ noteId }) {
    const path = await this.find(noteId);
    await trashFile(path);
    this.#known.delete(noteId);
    return true;
  }

  async cmdSaveAttachment({ noteId, name = "image.png", mime = "", data }) {
    const notePath = await this.find(noteId);
    const folder = PathUtils.join(PathUtils.parent(notePath), ATTACHMENTS_DIR);
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });

    const rawName = name || "image.png";
    const dot = rawName.lastIndexOf(".");
    const rawStem = dot > 0 ? rawName.slice(0, dot) : rawName;
    const stem = safeTitle(rawStem);
    const ext = guessExtension(rawName, mime);

    let dest = PathUtils.join(folder, `${stem}${ext}`);
    for (let n = 2; await IOUtils.exists(dest); n++) {
      dest = PathUtils.join(folder, `${stem} ${n}${ext}`);
    }

    const bytes = data instanceof Uint8Array ? data : base64ToBytes(data);
    await IOUtils.write(dest, bytes);
    return { src: `${ATTACHMENTS_DIR}/${PathUtils.filename(dest)}` };
  }

  async cmdReadAttachment({ noteId, src, offset = 0 }) {
    const notePath = await this.find(noteId);
    const noteDir = PathUtils.parent(notePath);
    const parts = splitAttachmentRel(src);
    const path = PathUtils.join(noteDir, ...parts);

    const root = await this.notesFolder();
    const normPath = (IS_WIN ? path.toLowerCase() : path);
    const normRoot = (IS_WIN ? root.toLowerCase() : root);
    if (!normPath.startsWith(normRoot)) {
      throw new Error("Attachment is outside the notes folder");
    }

    const stat = await IOUtils.stat(path);
    if (stat.type === "directory") {
      throw new Error(`Attachment is a directory: ${src}`);
    }
    const start = Number(offset) || 0;
    const chunk = await IOUtils.read(path, { offset: start, maxBytes: ATTACHMENT_CHUNK });
    return {
      mime: guessMime(PathUtils.filename(path)),
      size: stat.size,
      offset: start,
      data: bytesToBase64(chunk),
    };
  }

  async cmdReveal({ noteId } = {}) {
    const target = noteId ? await this.find(noteId) : await this.notesFolder();
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(target);
    if (file.isFile()) {
      try {
        file.reveal();
        return true;
      } catch {}
    }
    file.launch();
    return true;
  }

  async call(cmd, args = {}) {
    switch (cmd) {
      case "config":
        return this.cmdConfig();
      case "setFolder":
        return this.cmdSetFolder(args);
      case "list":
        return this.cmdList();
      case "read":
        return this.cmdRead(args);
      case "create":
        return this.cmdCreate(args);
      case "write":
        return this.cmdWrite(args);
      case "delete":
        return this.cmdDelete(args);
      case "saveAttachment":
        return this.cmdSaveAttachment(args);
      case "readAttachment":
        return this.cmdReadAttachment(args);
      case "reveal":
        return this.cmdReveal(args);
      case "fonts":
        return this.cmdFonts();
      default:
        throw new Error(`Unknown command: ${cmd}`);
    }
  }

  // --- Link previews ----------------------------------------------------------

  async #loadPreviewCache() {
    if (this.#previewCache) return this.#previewCache;
    try {
      this.#previewCache = JSON.parse(await IOUtils.readUTF8(PREVIEW_CACHE_FILE));
    } catch {
      this.#previewCache = {};
    }
    return this.#previewCache;
  }

  async #savePreviewCache() {
    if (!this.#previewCache) return;
    try {
      await IOUtils.makeDirectory(CONFIG_DIR, { ignoreExisting: true });
      await IOUtils.writeUTF8(PREVIEW_CACHE_FILE, JSON.stringify(this.#previewCache));
    } catch {}
  }

  fetchPreview(url) {
    if (!this.#previewsInFlight.has(url)) {
      const loading = this.#loadPreview(url);
      loading.catch(() => this.#previewsInFlight.delete(url));
      this.#previewsInFlight.set(url, loading);
    }
    return this.#previewsInFlight.get(url);
  }

  async #loadPreview(url) {
    const cache = await this.#loadPreviewCache();
    const stored = cache[url];
    if (stored && Date.now() - stored.at < PREVIEW_TTL_MS) return stored;

    let preview;
    if (/^https?:\/\/((www|m)\.)?(youtube\.com|youtu\.be)\//.test(url)) {
      const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
      const data = await res.json();
      preview = {
        title: data.title,
        site: data.author_name ? `YouTube · ${data.author_name}` : "YouTube",
        image: data.thumbnail_url,
      };
    } else {
      const controller = new AbortController();
      const timer = setInterval(() => {
        clearInterval(timer);
        controller.abort();
      }, 8000);
      let res;
      try {
        res = await fetch(url, { signal: controller.signal, credentials: "omit" });
      } finally {
        clearInterval(timer);
      }
      if (!(res.headers.get("content-type") || "").includes("html")) {
        throw new Error("Not a web page");
      }
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const doc = new win.DOMParser().parseFromString(await res.text(), "text/html");
      const meta = (...names) => {
        for (const name of names) {
          const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
          if (el?.content) return el.content.trim();
        }
        return "";
      };
      const abs = (href) => {
        try {
          return href ? new URL(href, res.url).href : "";
        } catch {
          return "";
        }
      };
      const icon = doc.querySelector('link[rel~="icon"]')?.getAttribute("href");
      preview = {
        title: meta("og:title", "twitter:title") || doc.title.trim() || new URL(url).hostname,
        description: meta("og:description", "twitter:description", "description").slice(0, 300),
        image: abs(meta("og:image", "twitter:image")),
        icon: abs(icon) || new URL("/favicon.ico", res.url).href,
        site: meta("og:site_name") || new URL(res.url).hostname.replace(/^www\./, ""),
      };
    }

    preview.at = Date.now();
    cache[url] = preview;
    await this.#savePreviewCache();
    return preview;
  }

  // --- Theme preference helpers ----------------------------------------------

  getTheme() {
    return Services.prefs.getStringPref(PREF_THEME, "system");
  }

  setTheme(theme) {
    if (theme === "light" || theme === "dark") {
      Services.prefs.setStringPref(PREF_THEME, theme);
    } else {
      Services.prefs.setStringPref(PREF_THEME, "system");
    }
  }

  getFont() {
    return Services.prefs.getStringPref(PREF_FONT, "").trim();
  }

  setFont(font) {
    Services.prefs.setStringPref(PREF_FONT, String(font || "").trim());
  }

  cmdFonts() {
    try {
      const enumerator = Cc["@mozilla.org/gfx/fontenumerator;1"].getService(Ci.nsIFontEnumerator);
      const fonts = enumerator.EnumerateAllFonts();
      return Array.from(new Set(fonts.filter(Boolean))).sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  }

  /**
   * Create (or locate) the Welcome note once on first install and return it
   * so the caller can open it in a tab. Subsequent calls or windows return null.
   */
  async ensureWelcomeNote() {
    if (this.#welcomePromise) return null;
    if (Services.prefs.getBoolPref(PREF_WELCOMED, false)) return null;
    this.#welcomePromise = (async () => {
      Services.prefs.setBoolPref(PREF_WELCOMED, true);
      const { notes } = await this.cmdList();
      const existing = notes.find(
        (n) => n.title.toLowerCase() === WELCOME_NOTE_TITLE.toLowerCase()
      );
      if (existing) return existing;
      return this.cmdCreate({
        title: WELCOME_NOTE_TITLE,
        body: WELCOME_NOTE_BODY,
      });
    })();
    return this.#welcomePromise;
  }

  /**
   * Resolve Light/Dark CSS variable overrides derived from the active Zen
   * Browser workspace theme or accent color. Returns `null` when unavailable.
   */
  getZenThemePalette(win = null) {
    const browserWin = win || Services.wm.getMostRecentWindow("navigator:browser");
    if (!browserWin) return null;

    let gradientColors = [];
    let primaryColor = "";
    let nativeAccent = null;

    try {
      const ws =
        browserWin.gZenWorkspaces?.getActiveWorkspace?.() ||
        browserWin.gZenWorkspaces?.getActiveWorkspaceFromCache?.();
      const picker = browserWin.gZenThemePicker;
      const cached =
        ws && picker?.getGradientForWorkspace
          ? picker.getGradientForWorkspace(ws, { getGradient: false })
          : null;

      gradientColors = Array.isArray(ws?.theme?.gradientColors) ? ws.theme.gradientColors : [];

      const docEl = browserWin.document?.documentElement;
      const inlinePrimary = docEl?.style?.getPropertyValue("--zen-primary-color")?.trim() || "";
      const computedPrimary =
        inlinePrimary ||
        (docEl ? browserWin.getComputedStyle(docEl)?.getPropertyValue("--zen-primary-color")?.trim() : "") ||
        "";
      primaryColor = cached?.primaryColor || computedPrimary;
      nativeAccent = picker?.getNativeAccentColor?.() || null;
    } catch {
      // Fall through to pref lookup below.
    }

    if (!nativeAccent) {
      nativeAccent = Services.prefs.getStringPref("zen.theme.accent-color", "") || null;
    }

    const baseRgb = pickThemeBaseColor({ gradientColors, primaryColor, nativeAccent });
    if (!baseRgb) return null;

    const palettes = buildEditorPalettes(baseRgb);
    if (!palettes) return null;

    return {
      ...palettes,
      cssVars: paletteToCssVars(palettes),
    };
  }

  // --- Watcher ----------------------------------------------------------------

  startWatcher() {
    if (this.#watchTimer) return;
    this.scan()
      .then(({ entries }) => {
        this.#previous = entries;
      })
      .catch(() => {});

    this.#watchTimer = setInterval(async () => {
      let current;
      try {
        ({ entries: current } = await this.scan());
      } catch {
        return;
      }
      const changed = [];
      for (const [path, info] of current.entries()) {
        const old = this.#previous.get(path);
        if (old && old.mtimeMs === info.mtimeMs) continue;
        if (this.#ownWrites.get(path) === info.mtimeMs) continue;
        changed.push(this.#noteSummary(path, info));
      }
      const liveIds = new Set(Array.from(current.values(), (v) => v.id));
      const removed = [];
      for (const info of this.#previous.values()) {
        if (!liveIds.has(info.id)) removed.push(info.id);
      }
      this.#previous = current;
      if (changed.length || removed.length) {
        Services.obs.notifyObservers(
          null,
          "zen-notes-changed",
          JSON.stringify({ event: "changed", notes: changed, removed })
        );
      }
    }, WATCH_INTERVAL_MS);
  }
}

export const ZenNotesStore = new ZenNotesStoreImpl();
