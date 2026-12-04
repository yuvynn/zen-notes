// ==UserScript==
// @name           Zen Notes
// @description    Arc-style markdown notes for Zen Browser (editor, toolbar popup, shortcuts, menus, and Library section).
// @version        2.0.0
// ==/UserScript==

import { html, repeat } from "chrome://global/content/vendor/lit.all.mjs";
import { ZenLibrarySearchSection } from "moz-src:///zen/library/sections/ZenLibrarySearchSection.mjs";

const BASE_URL = new URL(".", import.meta.url).href;
const NOTE_PAGE = `${BASE_URL}note.html`;
const LIBRARY_PAGE = `${BASE_URL}library.html`;
const POPUP_PAGE = `${BASE_URL}popup.html`;

const { ZenNotesStore } = ChromeUtils.importESModule(`${BASE_URL}services/ZenNotesStore.sys.mjs`);

const OS = Services.appinfo.OS;
const IS_WIN = OS === "WINNT";
const IS_MAC = OS === "Darwin";
const REFRESH_MS = 2000;

const isPlaceholder = (title) => /^Untitled( \d+)?$/.test(title);

function ago(ms) {
  const diff = (Date.now() - ms) / 1000;
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// --- Tab & note opening helpers ------------------------------------------------

function openUrlInTab(url) {
  const existing = gBrowser.tabs.find((tab) => tab.linkedBrowser?.currentURI?.spec === url);
  const tab = existing ?? gBrowser.addTrustedTab(url, { inBackground: false });
  gBrowser.selectedTab = tab;
  window.focus();
  return tab;
}

function closeLibrary() {
  customElements.get("zen-library")?.close?.();
}

function openNote(noteId) {
  const target = `${NOTE_PAGE}?id=${encodeURIComponent(noteId)}`;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const existing = win.gBrowser?.tabs.find(
      (t) =>
        t.linkedBrowser?.currentURI?.spec?.startsWith(NOTE_PAGE) &&
        new URL(t.linkedBrowser.currentURI.spec).searchParams.get("id") === noteId
    );
    if (existing) {
      win.gBrowser.selectedTab = existing;
      win.focus();
      closeLibrary();
      return existing;
    }
  }
  const tab = openUrlInTab(target);
  closeLibrary();
  return tab;
}

async function newNote(source = "", { title = "", body = "" } = {}) {
  const resolvedBody = body || (source ? `<${source}>\n\n` : "");
  const created = await ZenNotesStore.cmdCreate({
    title: title || "Untitled",
    body: resolvedBody,
    source,
  });
  return openNote(created.id);
}

function getTabNotePayload(tab) {
  const url = tab?.linkedBrowser?.currentURI?.spec || "";
  const source = /^https?:|^file:/i.test(url) ? url : "";
  if (!source) return { source: "", title: "" };
  const rawTitle = tab?.linkedBrowser?.contentTitle || tab?.label || "";
  const title = rawTitle.replace(/\s+[-—]\s+Zen Browser$/, "").trim();
  return { source, title };
}

function openLibrary() {
  return openUrlInTab(LIBRARY_PAGE);
}

// --- Zen Library "Notes" section ----------------------------------------------

if (!customElements.get("zen-notes-library-section")) {
  class ZenNotesLibrarySection extends ZenLibrarySearchSection {
    static id = "notes";
    static label = "zen-notes-library-title";

    static render(library) {
      return html`
        <zen-notes-library-section
          class="zen-library-section"
          data-section="notes"
          .library=${library}
        ></zen-notes-library-section>
      `;
    }

    #notes = [];
    #error = "";
    #timer = null;
    #loading = null;
    #obs = null;

    connectedCallback() {
      super.connectedCallback();
      this.#obs = {
        observe: (_s, topic) => {
          if (topic === "zen-notes-changed") this.refresh();
        },
      };
      Services.obs.addObserver(this.#obs, "zen-notes-changed");
      this.refresh();
    }

    disconnectedCallback() {
      super.disconnectedCallback();
      clearInterval(this.#timer);
      if (this.#obs) {
        try {
          Services.obs.removeObserver(this.#obs, "zen-notes-changed");
        } catch {}
        this.#obs = null;
      }
    }

    onShown() {
      super.onShown?.();
      this.refresh();
      clearInterval(this.#timer);
      this.#timer = setInterval(() => this.refresh(), REFRESH_MS);
    }

    onHidden() {
      clearInterval(this.#timer);
    }

    async #applyIconColor() {
      try {
        const ws = await (window.gZenWorkspaces?.getActiveWorkspace?.() ??
          window.gZenWorkspaces?.getActiveWorkspaceFromCache?.());
        const theme = ws && window.gZenThemePicker?.getGradientForWorkspace(ws);
        const color = theme?.toolbarColor && `rgba(${theme.toolbarColor.join(",")})`;
        if (color) this.style.setProperty("--zen-notes-icon-color", color);
        else this.style.removeProperty("--zen-notes-icon-color");
      } catch {
        this.style.removeProperty("--zen-notes-icon-color");
      }
    }

    onSearchChanged() {
      this.requestUpdate();
    }

    updated(changed) {
      super.updated?.(changed);
      const input = this.querySelector(".zen-library-search-box input");
      if (input && !input.placeholder) input.placeholder = "Search notes";
    }

    async refresh() {
      this.#applyIconColor();
      if (this.#loading) return this.#loading;
      this.#loading = ZenNotesStore.cmdList()
        .then((notes) => {
          const key = (list) => list.map((n) => `${n.id}|${n.mtime}|${n.title}`).join();
          const changed = key(notes) !== key(this.#notes) || this.#error;
          this.#notes = notes;
          this.#error = "";
          if (changed) this.requestUpdate();
        })
        .catch((err) => {
          this.#error = String(err.message || err);
          this.requestUpdate();
        })
        .finally(() => (this.#loading = null));
      return this.#loading;
    }

    async #delete(note) {
      const title = isPlaceholder(note.title) ? "this note" : `“${note.title}”`;
      const binName = IS_WIN ? "Recycle Bin" : "Trash";
      if (!Services.prompt.confirm(window, "Delete note", `Move ${title} to the ${binName}?`)) return;
      await ZenNotesStore.cmdDelete({ noteId: note.id }).catch((err) => {
        this.#error = String(err.message || err);
      });
      this.refresh();
    }

    #renderNote(note) {
      const mtimeMs = note.mtime * 1000;
      const subtitle = note.preview || [note.folder, ago(mtimeMs)].filter(Boolean).join(" · ");
      const binLabel = IS_WIN ? "Move to Recycle Bin" : "Move to Trash";
      return html`
        <div
          class="zen-library-row zen-notes-row"
          title=${`${note.title}\n${[note.folder, ago(mtimeMs)].filter(Boolean).join(" · ")}`}
          @click=${() => openNote(note.id)}
        >
          <div class="zen-notes-row-icon"></div>
          <div class="zen-library-row-text">
            <span class="zen-library-row-title" ?placeholder=${isPlaceholder(note.title)}>
              ${isPlaceholder(note.title) ? "Untitled" : note.title}
            </span>
            <span class="zen-library-row-subtitle">${subtitle}</span>
          </div>
          <div class="zen-library-row-actions">
            <toolbarbutton
              class="toolbarbutton-1"
              tooltiptext=${binLabel}
              @click=${(event) => {
                event.stopPropagation();
                this.#delete(note);
              }}
            >
              <img class="toolbarbutton-icon" src="chrome://browser/skin/zen-icons/trash.svg" alt="" />
            </toolbarbutton>
          </div>
        </div>
      `;
    }

    renderItems() {
      if (this.#error) {
        return html`<div class="zen-library-empty">${this.#error}</div>`;
      }
      const query = this.searchQuery.toLowerCase();
      const notes = this.#notes.filter(
        (n) => !query || `${n.title} ${n.folder} ${n.preview}`.toLowerCase().includes(query)
      );
      const shortcutHint = IS_MAC ? "⌘/" : "Ctrl+/";
      if (!notes.length) {
        return html`<div class="zen-library-empty">
          ${query ? `No notes match “${this.searchQuery}”.` : `No notes yet. Press ${shortcutHint} on any page to write one.`}
        </div>`;
      }
      return html`<div class="zen-library-group">${repeat(notes, (n) => n.id, (n) => this.#renderNote(n))}</div>`;
    }

    renderTopButton() {
      return html`
        <button
          class="zen-library-filter-button"
          title="New note"
          @click=${() => newNote()}
        >
          <img
            src="chrome://browser/skin/zen-icons/plus.svg"
            draggable="false"
            alt=""
          />
          <span>New</span>
        </button>
      `;
    }

    renderPanel() {
      return null;
    }
  }

  customElements.define("zen-notes-library-section", ZenNotesLibrarySection);
}

const LIBRARY_STYLE = `
[data-section="notes"] :is(.zen-library-tab-icon-image, .empty-state-icon-image) {
  background-image: url("__SPRITE__");
}
.zen-notes-row-icon {
  flex: none;
  width: 20px;
  height: 20px;
  margin-inline: 0 2px;
  background-color: var(--zen-notes-icon-color, currentColor);
  mask: url("__NOTE_ICON__") center / contain no-repeat;
  opacity: 0.85;
}
.zen-notes-row .zen-library-row-title[placeholder] { opacity: 0.5; }
.zen-notes-row .zen-library-row-subtitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
`;

const NOTE_ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='-2.256 0 20.9372 20.9372'%3E%3Cpath d='M0 17.8696C0 19.916 1.00683 20.9332 3.02218 20.9332L13.3924 20.9332C15.4099 20.9332 16.4249 19.916 16.4249 17.8696L16.4249 3.06359C16.4249 1.02753 15.4099 0 13.3924 0L3.02218 0C1.00683 0 0 1.02753 0 3.06359ZM1.57069 17.8447L1.57069 3.08851C1.57069 2.11324 2.09254 1.57069 3.10921 1.57069L13.3157 1.57069C14.322 1.57069 14.846 2.11324 14.846 3.08851L14.846 17.8447C14.846 18.8199 14.322 19.3625 13.3157 19.3625L3.10921 19.3625C2.09254 19.3625 1.57069 18.8199 1.57069 17.8447Z'/%3E%3Cpath d='M4.5165 5.65306L11.9188 5.65306C12.265 5.65306 12.5199 5.38565 12.5199 5.04156C12.5199 4.70994 12.265 4.45288 11.9188 4.45288L4.5165 4.45288C4.16206 4.45288 3.905 4.70994 3.905 5.04156C3.905 5.38565 4.16206 5.65306 4.5165 5.65306Z'/%3E%3Cpath d='M4.5165 9.06545L11.9188 9.06545C12.265 9.06545 12.5199 8.78769 12.5199 8.44571C12.5199 8.12233 12.265 7.85492 11.9188 7.85492L4.5165 7.85492C4.16206 7.85492 3.905 8.12233 3.905 8.44571C3.905 8.78769 4.16206 9.06545 4.5165 9.06545Z'/%3E%3Cpath d='M4.5165 12.4675L8.02193 12.4675C8.36813 12.4675 8.62519 12.2104 8.62519 11.8788C8.62519 11.5347 8.36813 11.2673 8.02193 11.2673L4.5165 11.2673C4.16206 11.2673 3.905 11.5347 3.905 11.8788C3.905 12.2104 4.16206 12.4675 4.5165 12.4675Z'/%3E%3C/svg%3E";

const MOD_DIR = PathUtils.join(
  Services.dirsvc.get("UChrm", Ci.nsIFile).path,
  "sine-mods",
  new URL(".", import.meta.url).pathname.split("/").filter(Boolean).pop() || "zen-notes"
);
let sprite = `${BASE_URL}icons/note-plain-sprite.svg`;
const spriteReady = IOUtils.exists(PathUtils.join(MOD_DIR, "icons", "notes-sprite.svg")).then(
  (found) => found && (sprite = `${BASE_URL}icons/notes-sprite.svg`),
  () => {}
);

function setLibraryLabel(library) {
  const label = library.renderRoot?.querySelector('.zen-library-tab[data-section="notes"] label');
  if (label && label.textContent !== "Notes") label.textContent = "Notes";
}

function addLibrarySection(library) {
  const Section = customElements.get("zen-notes-library-section");
  if (!Section || !library.zenLibrarySections || library.zenLibrarySections.notes) return;
  const sections = {};
  for (const [id, ExistingSection] of Object.entries(library.zenLibrarySections)) {
    if (id === "boosts") sections.notes = Section;
    sections[id] = ExistingSection;
  }
  sections.notes ??= Section;
  library.zenLibrarySections = sections;
  library.requestUpdate();
  const buildLibraryCss = (spriteUrl) =>
    LIBRARY_STYLE.replaceAll("__SPRITE__", spriteUrl).replaceAll("__NOTE_ICON__", NOTE_ICON);
  library.updateComplete.then(() => {
    const root = library.renderRoot;
    if (!root) return;
    let style = root.querySelector("style[data-zen-notes]");
    if (!style) {
      style = document.createElement("style");
      style.dataset.zenNotes = "";
      style.textContent = buildLibraryCss(sprite);
      root.append(style);
    }
    spriteReady.then((found) => {
      if (found) style.textContent = buildLibraryCss(sprite);
    });
    setLibraryLabel(library);
    new MutationObserver(() => setLibraryLabel(library)).observe(root, { childList: true, subtree: true });
  });
}

function watchForLibrary() {
  const found = document.querySelector("zen-library");
  if (found) {
    addLibrarySection(found);
    return;
  }
  const observer = new MutationObserver(() => {
    const library = document.querySelector("zen-library");
    if (library) {
      observer.disconnect();
      customElements.whenDefined("zen-library").then(() => addLibrarySection(library));
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

customElements.whenDefined("zen-library").then(watchForLibrary);

// --- Toolbar button + popup panel ---------------------------------------------

function ensureToolbarWidget() {
  if (CustomizableUI.getWidget("zen-notes-toolbar-button")) return;
  CustomizableUI.createWidget({
    id: "zen-notes-toolbar-button",
    type: "button",
    defaultArea: CustomizableUI.AREA_NAVBAR,
    label: "Zen Notes",
    tooltiptext: "Zen Notes",
    onCommand(event) {
      const win = event.target.ownerDocument?.defaultView || window;
      win.__zenNotesTogglePopup?.(event.target);
    },
  });
}

function setupPopup(cleanups) {
  const doc = document;
  window.__zenNotesTogglePopup = (anchor) => {
    let panel = doc.getElementById("zen-notes-toolbar-panel");
    if (!panel) {
      panel = doc.createXULElement("panel");
      panel.id = "zen-notes-toolbar-panel";
      panel.setAttribute("type", "arrow");
      panel.setAttribute("noautofocus", "false");
      const frame = doc.createElement("iframe");
      frame.id = "zen-notes-popup-frame";
      frame.setAttribute("src", POPUP_PAGE);
      panel.append(frame);
      (doc.getElementById("mainPopupSet") || doc.documentElement).append(panel);
      panel.addEventListener("popupshown", () => {
        frame.contentWindow?.__zenNotesRefreshPopup?.();
        frame.contentWindow?.document?.getElementById("search")?.focus();
      });
    }
    if (panel.state === "open" || panel.state === "showing") {
      panel.hidePopup();
    } else {
      panel.openPopup(anchor, "bottomright topright", 0, 6, false, false);
    }
  };
  cleanups.push(() => {
    delete window.__zenNotesTogglePopup;
    doc.getElementById("zen-notes-toolbar-panel")?.remove();
  });
}

// --- Zen "Create New" popup menu: New Note above New Tab ----------------------

function setupCreateNewMenu(cleanups) {
  const popup = document.getElementById("zenCreateNewPopup");
  if (!popup) return;

  const ensureItem = () => {
    const newTabItem = popup.querySelector('menuitem[command="cmd_newNavigatorTab"]');
    let item = document.getElementById("zen-notes-create-new");
    if (!item) {
      item = document.createXULElement("menuitem");
      item.id = "zen-notes-create-new";
      item.className = "menuitem-iconic";
      item.setAttribute("label", "New Note");
      item.setAttribute("image", `${BASE_URL}icons/note-menu.svg`);
      item.addEventListener("command", () => newNote().catch(console.error));
    }
    if (newTabItem) {
      if (item.nextElementSibling !== newTabItem) {
        popup.insertBefore(item, newTabItem);
      }
    } else if (!item.isConnected) {
      popup.append(item);
    }
  };

  ensureItem();
  popup.addEventListener("popupshowing", ensureItem);
  cleanups.push(() => {
    popup.removeEventListener("popupshowing", ensureItem);
    document.getElementById("zen-notes-create-new")?.remove();
  });
}

// --- Page & Tab context menus ("New note about this page") --------------------

function setupContextMenus(cleanups) {
  const pagePopup = document.getElementById("contentAreaContextMenu");
  if (pagePopup) {
    let item = document.getElementById("zen-notes-context-new-page");
    if (!item) {
      item = document.createXULElement("menuitem");
      item.id = "zen-notes-context-new-page";
      item.className = "menuitem-iconic";
      item.setAttribute("label", "New note about this page");
      item.setAttribute("image", `${BASE_URL}icons/note-menu.svg`);
      item.addEventListener("command", () => {
        const { source, title } = getTabNotePayload(gBrowser.selectedTab);
        newNote(source, { title }).catch(console.error);
      });
      pagePopup.append(item);
    }
    const onShowing = () => {
      const url = gBrowser.currentURI?.spec || "";
      item.hidden = Boolean(window.gContextMenu?.onTextInput) || url.startsWith(BASE_URL);
    };
    pagePopup.addEventListener("popupshowing", onShowing);
    cleanups.push(() => {
      pagePopup.removeEventListener("popupshowing", onShowing);
      item.remove();
    });
  }

  const tabPopup = document.getElementById("tabContextMenu");
  if (tabPopup) {
    let item = document.getElementById("zen-notes-tab-context-new-page");
    if (!item) {
      item = document.createXULElement("menuitem");
      item.id = "zen-notes-tab-context-new-page";
      item.className = "menuitem-iconic";
      item.setAttribute("label", "New note about this page");
      item.setAttribute("image", `${BASE_URL}icons/note-menu.svg`);
      item.addEventListener("command", () => {
        const { source, title } = getTabNotePayload(window.TabContextMenu?.contextTab || gBrowser.selectedTab);
        newNote(source, { title }).catch(console.error);
      });
      tabPopup.append(item);
    }
    cleanups.push(() => item.remove());
  }
}

// --- Keyboard shortcuts (Cmd on macOS, Ctrl on Windows/Linux) -----------------

function setupShortcuts(cleanups) {
  const onKeyDown = (e) => {
    if (e.repeat) return;
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod) return;

    // ⌘/ (macOS) or Ctrl+/ (Windows/Linux) -> New note
    if (e.key === "/" && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      newNote().catch(console.error);
      return;
    }

    // ⌘⌥N / Ctrl+Alt+N -> New note
    if (e.altKey && !e.shiftKey && e.code === "KeyN") {
      e.preventDefault();
      e.stopImmediatePropagation();
      newNote().catch(console.error);
      return;
    }

    // ⌘⌥L / Ctrl+Alt+L -> Open All Notes
    if (e.altKey && !e.shiftKey && e.code === "KeyL") {
      e.preventDefault();
      e.stopImmediatePropagation();
      openLibrary();
    }
  };

  window.addEventListener("keydown", onKeyDown, true);
  cleanups.push(() => window.removeEventListener("keydown", onKeyDown, true));
}

// --- Note tab favicon marking -------------------------------------------------

function markNoteTab(tab) {
  const uri = tab?.linkedBrowser?.currentURI;
  const isNote = Boolean(uri?.spec?.startsWith(NOTE_PAGE));
  if (tab && tab.hasAttribute("zen-note") !== isNote) {
    tab.toggleAttribute("zen-note", isNote);
  }
}

function setupNoteTabs(cleanups) {
  const onTabEvent = (e) => markNoteTab(e.target);
  for (const ev of ["TabAttrModified", "TabOpen"]) {
    gBrowser.tabContainer.addEventListener(ev, onTabEvent);
  }
  const progressListener = {
    onLocationChange(browser) {
      const tab = gBrowser.getTabForBrowser(browser);
      if (tab) markNoteTab(tab);
    },
  };
  gBrowser.addTabsProgressListener(progressListener);
  for (const tab of gBrowser.tabs) markNoteTab(tab);

  cleanups.push(() => {
    for (const ev of ["TabAttrModified", "TabOpen"]) {
      gBrowser.tabContainer.removeEventListener(ev, onTabEvent);
    }
    gBrowser.removeTabsProgressListener(progressListener);
  });
}

// --- Clean URL bar display ("Notes / Note Title") ---------------------------

function formatNoteUrlDisplay(aURL) {
  if (typeof aURL !== "string") return null;
  if (aURL.startsWith(NOTE_PAGE)) {
    const tab =
      gBrowser.tabs.find((t) => t.linkedBrowser?.currentURI?.spec === aURL) ||
      (gBrowser.selectedTab?.linkedBrowser?.currentURI?.spec === aURL ? gBrowser.selectedTab : null);
    const rawLabel = tab?.label || tab?.linkedBrowser?.contentTitle || "Untitled";
    const title = rawLabel.replace(/\s+[-—]\s+Zen Browser$/, "").trim() || "Untitled";
    return `Notes / ${title}`;
  }
  if (aURL.startsWith(LIBRARY_PAGE)) {
    return "Notes";
  }
  return null;
}

function setupUrlbarFormatting(cleanups) {
  const urlbar = window.gURLBar;
  if (!urlbar) return;

  const origTrim = urlbar._zenTrimURL;
  const wrappedTrim = function (aURL) {
    if (!urlbar.hasAttribute("breakout-extend")) {
      const formatted = formatNoteUrlDisplay(aURL);
      if (formatted) return formatted;
    }
    if (typeof origTrim === "function") return origTrim.call(this, aURL);
    return window.BrowserUIUtils?.trimURL ? window.BrowserUIUtils.trimURL(aURL) : aURL;
  };
  urlbar._zenTrimURL = wrappedTrim;

  const refreshActiveUrlbar = () => {
    if (urlbar.focused || urlbar.hasAttribute("breakout-extend")) return;
    const spec = gBrowser.selectedTab?.linkedBrowser?.currentURI?.spec || "";
    if (spec.startsWith(NOTE_PAGE) || spec.startsWith(LIBRARY_PAGE)) {
      urlbar.setURI?.();
    }
  };

  const onTabAttr = (e) => {
    if (e.target !== gBrowser.selectedTab) return;
    const changed = e.detail?.changed;
    if (!changed || changed.includes("label")) refreshActiveUrlbar();
  };
  gBrowser.tabContainer.addEventListener("TabAttrModified", onTabAttr);
  refreshActiveUrlbar();

  cleanups.push(() => {
    if (urlbar._zenTrimURL === wrappedTrim) {
      urlbar._zenTrimURL = origTrim;
    }
    gBrowser.tabContainer.removeEventListener("TabAttrModified", onTabAttr);
  });
}

// --- Zen theme sync -----------------------------------------------------------

function setupThemeSync(cleanups) {
  let pendingTimer = null;
  const notifyThemeChanged = () => {
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      try {
        Services.obs.notifyObservers(null, "zen-notes-zen-theme-changed");
      } catch {}
    }, 30);
  };

  let lastPrimary = document.documentElement?.style?.getPropertyValue?.("--zen-primary-color") || "";
  const attrObserver = new MutationObserver(() => {
    const nextPrimary = document.documentElement?.style?.getPropertyValue?.("--zen-primary-color") || "";
    if (nextPrimary !== lastPrimary) {
      lastPrimary = nextPrimary;
      notifyThemeChanged();
    }
  });
  attrObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "zen-default-theme", "zen-should-be-dark-mode"],
  });

  const prefName = "zen.theme.accent-color";
  const prefObserver = { observe: notifyThemeChanged };
  Services.prefs.addObserver(prefName, prefObserver);

  const wsEvents = ["ZenWorkspaceChanged", "WorkspaceChanged"];
  for (const ev of wsEvents) {
    window.addEventListener(ev, notifyThemeChanged);
  }

  cleanups.push(() => {
    if (pendingTimer) clearTimeout(pendingTimer);
    attrObserver.disconnect();
    try {
      Services.prefs.removeObserver(prefName, prefObserver);
    } catch {}
    for (const ev of wsEvents) {
      window.removeEventListener(ev, notifyThemeChanged);
    }
  });
}

// --- Init & unload ------------------------------------------------------------

const cleanups = [];

function initBrowserUI() {
  ensureToolbarWidget();
  setupPopup(cleanups);
  setupCreateNewMenu(cleanups);
  setupContextMenus(cleanups);
  setupShortcuts(cleanups);
  setupNoteTabs(cleanups);
  setupUrlbarFormatting(cleanups);
  setupThemeSync(cleanups);
  // Warm up notes folder & watcher cleanly, and open the Welcome note on first install
  ZenNotesStore.notesFolder().catch(() => {});
  ZenNotesStore.ensureWelcomeNote?.()
    .then((note) => {
      if (note?.id) openNote(note.id);
    })
    .catch(() => {});
}

if (gBrowserInit.delayedStartupFinished) {
  initBrowserUI();
} else {
  const observer = (subject) => {
    if (subject !== window) return;
    Services.obs.removeObserver(observer, "browser-delayed-startup-finished");
    initBrowserUI();
  };
  Services.obs.addObserver(observer, "browser-delayed-startup-finished");
}

window.addUnloadListener?.(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()();
    } catch {}
  }
});
