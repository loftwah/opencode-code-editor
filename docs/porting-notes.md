# Porting notes: Electron GUI plugin to Rune (Psychoscript)

Version 2.0.0 is a rewrite of a private local OpenCode Desktop Electron GUI plugin (a React + CodeMirror 6 editor bundled as `dist/gui-experimental.cjs`). OpenCode Desktop 2.6 no longer loads prebuilt Electron `.cjs` GUI bundles: it loads a folder with `plugin.toml` and CommonJS JavaScript source, drawing UI through declarative `ui.*` nodes and host services. See the official [GUI plugin docs](https://opencode.ai/docs/build/plugins/gui) and the API reference generated from the spec.

## What the rewrite uses

| Old Electron plugin | Rune plugin (2.0.0) |
|---|---|
| `@opencode/plugin/gui` Solid/React components + `vite build` to `.cjs` | `plugin.toml` + `init.js` (CommonJS), no build step |
| `ctx.client.experimental.file.read/write`, custom file tree | `Workspace.ListDirAsync`, `Workspace.SearchFilesAsync`, `Workspace.ReadFileAsync`, `Workspace.WriteFileAsync`, `Workspace.StatAsync`, `Workspace.WatchPath` |
| CodeMirror 6 editor | host `ui.field` (`multiline`, `mono`, `lineNumbers`) over `ctx.CreateEditor()` |
| `ctx.dialogs.prompt/confirm` | `Dialog.PromptAsync` / `Dialog.ConfirmAsync` |
| Electron `vcs` calls for branch counts | removed (use the GitHub panel / Review instead) |
| Custom CSS + custom tabs | Rune `ui.*` nodes and host-owned `Editor` per tab |

Development types come from the official `@opencode/plugin` package (`gui-experimental/tsconfig.json` and its contract 1.21 declarations) with `checkJs` enabled. `gui/plugin.toml` points `#:schema` at the bundled `plugin.schema.json`. No declarations are vendored in this repo.

## Rune API findings

These came from building and exercising the plugin in OpenCode Desktop 2.6.0 on macOS (contract 1.20 plugin, host 1.21).

### 1. Native `ui.fileTree` primary click opens the host viewer

Clicking a file row in a native `ui.fileTree` opened OpenCode's own read-only file viewer tab (`Workspace.OpenFile`), both in the unfiltered tree and in a filtered list. The plugin's `onSelect` handler did not run (a debug toast in `onSelect` never appeared). Folder rows needed a click on the chevron to expand (clicking the label only selected the row).

**Adaptation:** the explorer is custom UI built from `ui.col`/`ui.row`/`ui.text` rows. It lists directories with `Workspace.ListDirAsync` (lazy, cached per folder), expands on row press, and for search calls `Workspace.SearchFilesAsync(query, { limit: 100 })` (debounced 180 ms via `task.delay`) and shows full relative paths so duplicate basenames stay distinguishable. Clicking a row calls `openFile()` directly.

### 2. Multiline `ui.field` click target

In a probe plugin, a single-line `ui.field` took focus from a click anywhere in the box. A multiline `ui.field` took focus when clicking on a rendered text line but not when clicking blank space below the last line. An empty file therefore did not focus by clicking.

**Adaptation:** opening a file focuses its editor programmatically after the next frames rather than relying on a click. The filter field is focused when the panel opens.

### 3. `task.defer` is too early to focus a newly mounted field

`task.defer(() => editor.Focus())` runs at the end of the current handler batch, before the frame that mounts a field introduced by `redraw.Fire()` commits, so `Focus()` on a just-added editor did nothing. `task.delay(0.12, () => editor.Focus())` runs after the frame and works for both the filter field and newly opened files.

### 4. `ctx.CreateEditor()` reuses field slots across hot reloads

Per the docs, the *n-th* editor a setup creates is the same host field after a hot reload. When a plugin reloads mid-development, `ctx.CreateEditor(initial)` can return a previously used host editor whose text is not `initial`; the first open showed a blank editor marked dirty against the file's saved text (and the filter field retained a search from the previous build).

**Adaptation:** after `ctx.CreateEditor(text)`, immediately call `editor.SetText(text)` so the field content always matches the opened file, and record `saved = text` after that.

### 5. Disk changes: use `WatchPath`, keep `FileChanged` as fallback

`Workspace.FileChanged` did not trigger a reload for an external write in initial testing, while a per-file `Workspace.WatchPath(path)` handle's `.Changed` signal did. Each open tab now owns a watcher (closed with the tab and automatically with the plugin half) and `refreshTabFromDisk` compares the disk text with `tab.saved`:

- disk text equals `saved` → nothing to do;
- editor text equals `saved` (no local edits) → `SetText(disk)` and update `saved`/`disk`;
- local edits exist → keep the editor text, store `disk`, set `stale = true` to show the banner. **Keep editing** sets `saved = disk` so saving overwrites the disk version deliberately; **Reload from disk** replaces the editor text and clears the banner.

`Workspace.FileChanged` still calls the same helper as a fallback. Watch events from the plugin's own save are ignored because `saved` is already updated when the write resolves.

### 6. Search debounce

`SearchFilesAsync` was called while typing; debouncing with `task.delay(0.18, ...)` and cancelling the previous task via `task.cancel` avoids one workspace search per keystroke and the stale-response races that came with it. A monotonically increasing token also drops out-of-order results.

## Packaging notes

- `package.json` exports `"./gui-experimental": "./gui/plugin.toml"`; the official docs require this export to resolve to a file named `plugin.toml`.
- `files` includes `gui` but excludes `gui/tsconfig.json`; dev-only docs and tests are not published.
- The package is structured for npm and `exports` resolves to `plugin.toml`, but it is currently **not published to npm** — install it from a local checkout path in global `opencode.json(c)`. If published later, the same export lets it load by package name; OpenCode Desktop loads GUI parts of plugins from the server it runs.
- `:schema` in `plugin.toml` is relative to `gui/`, hence `../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json`.

## Manual test log (OpenCode Desktop 2.6.0, macOS, 2026-12-17/18)

1. Installed the local folder via `opencode.jsonc`; `/api/plugin` reports `opencode-code-editor` with `gui: true`, status `active`.
2. Opened the panel with `Cmd+Shift+E`; filter focused; explorer listed workspace root; typing `README` produced a list of full relative paths.
3. Opened a scratch file from the Open path dialog; text loaded; **CreateEditor + SetText** avoided stale/blank content after hot reloads.
4. Typed into the focused editor; tab showed `● …`, status `modified`; `Cmd+S` wrote `line one\nline two\nedited\n` (24 bytes verified with `wc -c`) and showed **Saved code-editor-playground.txt**.
5. External write to the clean file auto-reloaded the editor to `from agent\nsecond line`.
6. Local edit + external write showed the **This file changed on disk since you started editing.** banner with **Reload from disk / Keep editing** while keeping local text; clicking **Reload from disk** replaced content with `agent override` and cleared the banner.
7. The earlier New file flow (before the custom explorer change) created `code-editor-playground.txt` through *New file* → overwrite confirmation → dialog *Overwrite*, opened a tab, refreshed the explorer and toasted **Created code-editor-playground.txt**.
8. `npm test` mock-host suite covers open/save/search/new file/overwrite/close/disk-change/reload/explorer expansion; `npm run typecheck` passes against official `@opencode/plugin` 2.6.0.

Not verified end-to-end: very large files and deleting an open file from disk (the header/missing state is not implemented); syntax highlighting is intentionally absent.
