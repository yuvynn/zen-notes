// Provides the WebExtension `browser.*` API surface for note.html, library.html,
// and popup.html when running natively inside Sine via chrome://sine/content/.
(() => {
  if (globalThis.browser?.runtime?.connectNative || typeof ChromeUtils === "undefined") {
    return;
  }

  const CC = globalThis.Cc || Components.classes;
  const CI = globalThis.Ci || Components.interfaces;
  const BASE_URL = new URL(".", document.currentScript?.src || location.href).href;
  const NOTE_PAGE = `${BASE_URL}note.html`;
  const LIBRARY_PAGE = `${BASE_URL}library.html`;
  const { ZenNotesStore } = ChromeUtils.importESModule(`${BASE_URL}services/ZenNotesStore.sys.mjs`);

  function getBrowserWindow() {
    return (
      window.browsingContext?.topChromeWindow ||
      Services.wm.getMostRecentWindow("navigator:browser")
    );
  }

  function openTabUrl(url) {
    const win = getBrowserWindow();
    if (!win?.gBrowser) return null;
    const existing = win.gBrowser.tabs.find(
      (t) => t.linkedBrowser?.currentURI?.spec === url
    );
    if (existing) {
      win.gBrowser.selectedTab = existing;
      win.focus();
      return existing;
    }
    const tab = win.gBrowser.addTrustedTab(url, { inBackground: false });
    win.gBrowser.selectedTab = tab;
    win.focus();
    return tab;
  }

  async function openNote(noteId, { newTab = true } = {}) {
    const url = `${NOTE_PAGE}?id=${encodeURIComponent(noteId)}`;
    const win = getBrowserWindow();
    if (!win?.gBrowser) return false;
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      const existing = w.gBrowser?.tabs.find(
        (t) =>
          t.linkedBrowser?.currentURI?.spec?.startsWith(NOTE_PAGE) &&
          new URL(t.linkedBrowser.currentURI.spec).searchParams.get("id") === noteId
      );
      if (existing) {
        w.gBrowser.selectedTab = existing;
        w.focus();
        return true;
      }
    }
    if (!newTab && win.gBrowser.selectedBrowser) {
      win.gBrowser.selectedBrowser.loadURI(Services.io.newURI(url), {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      });
      return true;
    }
    openTabUrl(url);
    return true;
  }

  async function newNote(source) {
    const note = await ZenNotesStore.cmdCreate({ title: "Untitled", source });
    return openNote(note.id);
  }

  function openExternalUrl(href) {
    if (!href) return;
    if (/^https?:\/\//i.test(href)) {
      const win = getBrowserWindow();
      if (win?.openTrustedLinkIn) {
        win.openTrustedLinkIn(href, "tab");
        return;
      }
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^chrome:/i.test(href)) {
      try {
        const uri = Services.io.newURI(href);
        CC["@mozilla.org/uriloader/external-protocol-service;1"]
          .getService(CI.nsIExternalProtocolService)
          .loadURI(uri, Services.scriptSecurityManager.getSystemPrincipal());
        return;
      } catch (err) {
        console.error("Zen Notes: failed to open external URL", href, err);
      }
    }
  }

  // Override window.open & external <a target="_blank"> links in chrome:// tabs
  // so clicking web links opens normal Zen tabs and obsidian:// launches Obsidian cleanly.
  const origWindowOpen = window.open.bind(window);
  window.open = (url, target, features) => {
    if (typeof url === "string" && (/^https?:\/\//i.test(url) || /^obsidian:/i.test(url))) {
      openExternalUrl(url);
      return null;
    }
    return origWindowOpen(url, target, features);
  };

  document.addEventListener(
    "click",
    (e) => {
      const anchor = e.target?.closest?.("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href") || "";
      if (/^https?:\/\//i.test(href) || /^obsidian:/i.test(href)) {
        if (anchor.target === "_blank" || e.metaKey || e.ctrlKey || /^obsidian:/i.test(href)) {
          e.preventDefault();
          openExternalUrl(anchor.href);
        }
      }
    },
    false
  );

  // If loaded inside a toolbar <panel> iframe (popup.html), make window.close() hide the panel.
  const panelEl =
    window.frameElement?.closest?.("panel") ||
    window.browsingContext?.embedderElement?.closest?.("panel");
  if (panelEl) {
    window.close = () => {
      try {
        panelEl.hidePopup();
      } catch {}
    };
  }

  // Message & observer wiring
  const messageListeners = new Set();
  const storageListeners = new Set();

  const obsTopic = "zen-notes-changed";
  const obsHandler = {
    observe(_subject, topic, data) {
      if (topic !== obsTopic) return;
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        return;
      }
      for (const fn of messageListeners) {
        try {
          fn({ type: "event", ...payload });
        } catch {}
      }
    },
  };
  Services.obs.addObserver(obsHandler, obsTopic);

  const themePref = "zen-notes.theme";
  let lastTheme = ZenNotesStore.getTheme();
  const prefObserver = {
    observe() {
      const next = ZenNotesStore.getTheme();
      if (next === lastTheme) return;
      const oldValue = lastTheme;
      lastTheme = next;
      for (const fn of storageListeners) {
        try {
          fn({ theme: { oldValue, newValue: next } }, "local");
        } catch {}
      }
    },
  };
  Services.prefs.addObserver(themePref, prefObserver);

  const fontPref = "zen-notes.font";
  let lastFont = ZenNotesStore.getFont?.() ?? "";
  const fontPrefObserver = {
    observe() {
      const next = ZenNotesStore.getFont?.() ?? "";
      if (next === lastFont) return;
      const oldValue = lastFont;
      lastFont = next;
      for (const fn of storageListeners) {
        try {
          fn({ font: { oldValue, newValue: next } }, "local");
        } catch {}
      }
    },
  };
  Services.prefs.addObserver(fontPref, fontPrefObserver);

  // Adaptive Zen Browser theme palette sync
  const appliedThemeKeys = new Set();
  function applyZenTheme() {
    const style = document?.documentElement?.style;
    if (!style) return;
    let cssVars = null;
    try {
      cssVars = ZenNotesStore.getZenThemePalette?.(getBrowserWindow())?.cssVars || null;
    } catch {}
    for (const key of appliedThemeKeys) {
      if (!cssVars || !(key in cssVars)) {
        style.removeProperty(key);
        appliedThemeKeys.delete(key);
      }
    }
    if (cssVars) {
      for (const [key, val] of Object.entries(cssVars)) {
        style.setProperty(key, val);
        appliedThemeKeys.add(key);
      }
    }
  }
  applyZenTheme();

  const zenThemeTopics = [
    "zen-space-gradient-update",
    "zen-theme-change",
    "zen-notes-zen-theme-changed",
  ];
  const zenThemeObserver = {
    observe() {
      applyZenTheme();
    },
  };
  for (const topic of zenThemeTopics) {
    Services.obs.addObserver(zenThemeObserver, topic);
  }

  window.addEventListener("unload", () => {
    try {
      Services.obs.removeObserver(obsHandler, obsTopic);
    } catch {}
    try {
      Services.prefs.removeObserver(themePref, prefObserver);
    } catch {}
    try {
      Services.prefs.removeObserver(fontPref, fontPrefObserver);
    } catch {}
    for (const topic of zenThemeTopics) {
      try {
        Services.obs.removeObserver(zenThemeObserver, topic);
      } catch {}
    }
  });

  globalThis.browser = {
    runtime: {
      getURL(rel) {
        return `${BASE_URL}${String(rel || "").replace(/^\/+/, "")}`;
      },
      async sendMessage(msg) {
        switch (msg?.type) {
          case "preview":
            return ZenNotesStore.fetchPreview(msg.url);
          case "call":
            return ZenNotesStore.call(msg.cmd, msg.args);
          case "open":
            return openNote(msg.noteId, msg.options);
          case "new":
            return newNote(msg.source);
          case "library":
            openTabUrl(LIBRARY_PAGE);
            return true;
          default:
            return null;
        }
      },
      onMessage: {
        addListener(fn) {
          messageListeners.add(fn);
        },
        removeListener(fn) {
          messageListeners.delete(fn);
        },
      },
    },
    storage: {
      local: {
        async get(key) {
          const readOne = (k) => {
            if (k === "theme") return ZenNotesStore.getTheme();
            if (k === "font") return ZenNotesStore.getFont?.() ?? "";
            return undefined;
          };
          if (typeof key === "string") {
            const val = readOne(key);
            return val === undefined ? {} : { [key]: val };
          }
          const keys = Array.isArray(key) ? key : key && typeof key === "object" ? Object.keys(key) : ["theme", "font"];
          const out = {};
          for (const k of keys) {
            const val = readOne(k);
            if (val !== undefined) out[k] = val;
          }
          return out;
        },
        async set(obj) {
          if (obj && "theme" in obj) {
            ZenNotesStore.setTheme(obj.theme);
          }
          if (obj && "font" in obj) {
            ZenNotesStore.setFont?.(obj.font);
          }
        },
      },
      onChanged: {
        addListener(fn) {
          storageListeners.add(fn);
        },
        removeListener(fn) {
          storageListeners.delete(fn);
        },
      },
    },
    tabs: {
      async getCurrent() {
        const win = getBrowserWindow();
        const embedder = window.browsingContext?.top?.embedderElement;
        const tab = win?.gBrowser?.getTabForBrowser?.(embedder) || win?.gBrowser?.selectedTab;
        return { id: tab };
      },
      async remove(tab) {
        const win = getBrowserWindow();
        if (win?.gBrowser && tab) {
          win.gBrowser.removeTab(tab);
        }
      },
    },
  };
})();
