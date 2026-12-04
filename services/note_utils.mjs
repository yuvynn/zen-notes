// Pure cross-platform note, frontmatter, filename, and encoding helpers.
// Shared between services/ZenNotesStore.sys.mjs (Zen chrome) and Node tests.

export const ID_KEY = "zen-id";
export const ATTACHMENTS_DIR = "attachments";

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

const WINDOWS_RESERVED_NAMES = new Set([
  "CON", "PRN", "AUX", "NUL",
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

export const MIME_EXTENSIONS = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
};

export const EXT_MIMES = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

export function stripBom(text) {
  return typeof text === "string" && text.startsWith("\uFEFF") ? text.slice(1) : text;
}

export function splitFrontmatter(rawText) {
  const text = stripBom(rawText || "");
  const m = text.match(FRONTMATTER_RE);
  if (!m) return { lines: [], body: text };
  return { lines: m[1].split(/\r?\n/), body: text.slice(m[0].length) };
}

export function fmGet(lines, key) {
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    if (k === key) {
      return line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
    }
  }
  return null;
}

export function joinFrontmatter(lines, body) {
  if (!lines || !lines.length) return body;
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

export function safeTitle(title) {
  let clean = String(title || "").trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, "-");
  clean = clean.replace(/^[. ]+|[. ]+$/g, "").slice(0, 120).replace(/^[. ]+|[. ]+$/g, "");
  if (!clean) return "Untitled";
  if (WINDOWS_RESERVED_NAMES.has(clean.toUpperCase())) {
    clean = `${clean}_`;
  }
  return clean;
}

export function makePreview(body, limit = 200) {
  return String(body || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+|>\s?)/gm, "")
    .replace(/[*_`~]/g, "")
    .split(/\s+/)
    .join(" ")
    .trim()
    .slice(0, limit);
}

export function localIsoNow(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

export function guessExtension(name, mime = "") {
  const dot = String(name || "").lastIndexOf(".");
  if (dot > 0) {
    const ext = name.slice(dot).toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/i.test(ext)) return ext;
  }
  const cleanMime = String(mime || "").split(";")[0].trim().toLowerCase();
  return MIME_EXTENSIONS[cleanMime] || ".png";
}

export function guessMime(filename) {
  const dot = String(filename || "").lastIndexOf(".");
  if (dot > -1) {
    const ext = filename.slice(dot).toLowerCase();
    if (EXT_MIMES[ext]) return EXT_MIMES[ext];
  }
  return "application/octet-stream";
}

export function bytesToBase64(bytes) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function expandFolderString(raw, { home, isWin = false, getEnv = () => "" } = {}) {
  let value = String(raw || "").trim();
  if (isWin) {
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).trim();
    }
    value = value.replace(/%([^%]+)%/g, (full, name) => getEnv(name) || full);
  }
  if (home) {
    value = value.replace(/^~(?=[\\/]|$)/, home);
  }
  return value;
}

export function splitAttachmentRel(src) {
  const normalized = String(src || "").replace(/\\/g, "/");
  const parts = normalized.split("/").filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === ".." || p.includes("\0"))) {
    throw new Error("Attachment path is outside the notes folder");
  }
  return parts;
}
