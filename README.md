# opencode-code-editor

Workspace code editor GUI plugin for **OpenCode Desktop 2.6 (Rune)**. It adds a **Code** panel to a session's side region with a file explorer, workspace search, editor tabs, a multiline line-numbered editor, save, new file and disk-change handling.

This is a Psychoscript (CommonJS) GUI plugin using Rune's declarative `ui.*` nodes and the host's own text field, not the previous Electron/CodeMirror bundle. See [docs/porting-notes.md](docs/porting-notes.md) for what changed and why.

## Install

This plugin is not published to npm; install it from a checkout. Clone the repository and point your global OpenCode config (`~/.config/opencode/opencode.jsonc`) at the checkout directory:

```sh
git clone https://github.com/loftwah/opencode-code-editor.git
```

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-code-editor"]
}
```

Reload/restart OpenCode Desktop and approve **Enable plugin "Code Editor"?** when asked. The plugin requests one capability: `workspace-write` (creating, editing and saving workspace files).

Compatibility: OpenCode Desktop 2.6.0 (plugin contract 1.20, checked against the official `@opencode/plugin` 2.6.0 contract 1.21 declarations). Older desktop versions that only load prebuilt `.cjs` GUI bundles cannot load this version.

## Use

Open the **Code** panel with any of:

- `Cmd/Ctrl+Shift+E`
- the side panel **+** menu → **Code**
- `/code` in the composer

The filter field takes focus when the panel opens:

- Type to search files across the workspace (`Workspace.SearchFilesAsync`, debounced). Click a result to open it.
- Clear the filter to browse folders. Click a folder row to expand/collapse it (`Workspace.ListDirAsync` loads children lazily); click a file to open it in a tab. `.git` and `node_modules` are hidden.

In the editor:

- Opening a file moves focus to the editor.
- `Enter` inserts a newline (the field submits with `Cmd/Ctrl+Enter`).
- `Cmd/Ctrl+S` saves the active tab when it has unsaved changes; the toolbar **Save** button does the same.
- **New** creates a workspace file (prompts for a path, confirms before overwriting, creates missing parent directories and opens it).
- **Open path…** opens a workspace-relative path in the empty state.
- Tabs show a `●` when modified and a `!` when the file changed on disk; closing a modified tab asks first.
- **Refresh** re-reads the root folder and expanded folders.

If a file changes on disk (an agent, another editor or a tool):

- A **clean** tab reloads automatically.
- A tab with **unsaved edits** keeps your text and shows a warning banner with **Reload from disk** and **Keep editing**.

## Limits

- The editor is the host's multiline monospace `ui.field` with line numbers — no syntax colouring, no in-editor find/replace and no CodeMirror keybindings. Workspace search covers file finding.
- Text files only; files are read and written through `Workspace.ReadFileAsync` / `Workspace.WriteFileAsync`. Binary, very large (>32 MiB) and outside-workspace paths are refused by the host.
- Tabs and drafts are window-local; closing the window or reloading the plugin drops unsaved drafts (the host keeps the panel tab itself).

## Development

Requires Node 22+ and npm (the plugin itself runs in OpenCode Desktop; Node is only for development checks).

```sh
npm install
npm run check      # node --check gui/init.js
npm run typecheck  # tsc -p gui/tsconfig.json against @opencode/plugin/gui-experimental
npm test           # mock-host smoke tests (test/smoke.test.cjs)
```

Layout:

```text
gui/plugin.toml   manifest: id, name, version, contract, capabilities, entry
gui/init.js       window half: CommonJS, require("@opencode/plugin") + require("@opencode/ui")
gui/tsconfig.json extends @opencode/plugin/gui-experimental/tsconfig.json (checkJs enabled)
test/smoke.test.cjs mock-host tests for open/reload/save/new/search/explorer behaviour
docs/porting-notes.md  Rune API findings, quirks and design decisions
```

`npm pack --dry-run` would ship five files: `package.json`, `README.md`, `LICENSE`, `gui/plugin.toml`, `gui/init.js` (~10.6 kB compressed). Type declarations, tests and docs stay in the repository. Publishing to npm is optional and not currently done.

### Manual verification performed on OpenCode Desktop 2.6.0

- Panel opens from `Cmd+Shift+E`, filter focused; tree lists the workspace; search returns matches.
- Open file via dialog and via explorer result; content loads; focus lands in editor.
- Typing marks the tab modified; `Cmd+S` writes exact bytes to disk and shows the Saved toast.
- Clean tab auto-reloads on external change; dirty tab shows the stale banner and keeps local edits; **Reload from disk** replaces the text with disk content.

## Related projects

- **[opencode-github-panel](https://github.com/neriousy/opencode-github-panel)** by neriousy — Git & GitHub side panel for OpenCode Desktop with its own Rune port (`rune/` branch). This package is separate and is not a dependency.
- The previous private Electron GUI plugin (`gui-experimental.cjs` + CodeMirror 6) is kept only in the author's local archive; it is not part of this repository or package.

## License

MIT © 2026 Dean Lofts
