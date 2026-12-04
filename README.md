# Zen Notes

Arc-style Markdown notes for [Zen Browser](https://zen-browser.app/) packaged as a [Sine](https://github.com/CosmoCreeper/Sine) mod. No browser extension or external helper required.

## Features

- **Quick Note Creation:** Open a new note from Zen's **+** (**Create New**) menu, toolbar button, page/tab context menu (**New note about this page**), or shortcuts (`Ctrl+/` / `⌘/` and `Ctrl+Alt+N` / `⌘ Option N`).
- **All Notes Library:** Browse all notes via `Ctrl+Alt+L` (`⌘ Option L`), the **Notes** tab in Zen's Library, or the toolbar popup.
- **Rich Markdown Editor:** Tiptap-based editor with headings, checklists, formatting, drag-and-drop blocks, YouTube embeds, link cards, and local image/video attachments.
- **Plain `.md` Storage:** Saves notes to `%USERPROFILE%\Zen Notes` (Windows) or `~/Zen Notes` (macOS) with live sync and Obsidian compatibility.

## Installation via Sine

### Prerequisites

1. Install [Sine](https://github.com/CosmoCreeper/Sine) in Zen Browser (download the latest installer from the [Sine Releases](https://github.com/CosmoCreeper/Sine/releases/latest) page and restart Zen).
2. Enable **Allow unsafe JS** in Sine settings (or set `sine.allow-unsafe-js` to `true` in `about:config`), which is required for mods with custom scripts installed outside the Sine Store.

### Install Mod

1. Open Zen Browser **Settings** → **Sine**.
2. In the mod manager, enter this repository URL:
   ```text
   https://github.com/yuvynn/zen-notes
   ```
3. Install **Zen Notes** and restart Zen Browser if prompted.

## Configuration

- Change your notes folder anytime from **Zen Notes toolbar button → Change** or **Settings → Sine → Zen Notes**.
