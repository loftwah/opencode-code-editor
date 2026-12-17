# Changelog

## 2.0.0 — 2026-12-18

- Rewrote the plugin for OpenCode Desktop 2.6 (Rune) as a Psychoscript GUI plugin: `gui/plugin.toml` + `gui/init.js`, exported through `./gui-experimental`.
- Added a workspace file explorer (`Workspace.ListDirAsync`) with lazy folder expansion and debounced workspace search (`Workspace.SearchFilesAsync`).
- Added editor tabs with host-owned editors, dirty tracking, save (`Cmd/Ctrl+S`), new file and open path actions, and confirmations before overwriting or discarding changes.
- Added live disk-change handling via `Workspace.WatchPath` (with `Workspace.FileChanged` fallback): clean tabs reload, dirty tabs keep edits and show a **Reload from disk / Keep editing** banner.
- Switched development types and TOML schema to the official `@opencode/plugin/gui-experimental` contract 1.21 declarations.
- Added type-check, syntax-check and mock-host smoke tests.

### Previous work

Versions before 2.0.0 were a private, local Electron GUI plugin built with CodeMirror 6 and bundled as `dist/gui-experimental.cjs`. That bundle format is no longer loaded by OpenCode Desktop 2.6.
