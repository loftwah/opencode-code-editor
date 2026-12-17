// Code Editor for OpenCode Desktop (Rune).
//
// A Psychoscript (CommonJS) window-half plugin: a side panel with a native workspace file tree,
// filter box, editor tabs, and a multiline line-numbered text field backed by Workspace.ReadFileAsync
// / Workspace.WriteFileAsync. Unsaved edits are tracked per tab and never overwritten when a file
// changes on disk; a banner offers Reload from disk or Keep editing.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const PANEL = "main";

module.exports = plugin.defineWindow((ctx) => {
    const Layout = ctx.GetService("Layout");
    const Sessions = ctx.GetService("Sessions");
    const Workspace = ctx.GetService("Workspace");
    const Dialog = ctx.GetService("Dialog");
    const Toast = ctx.GetService("Toast");

    const redraw = ctx.CreateSignal();
    const searchEditor = ctx.CreateEditor("");

    /** @type {Map<string, any>} */
    const states = new Map();

    searchEditor.Changed.Connect((text) => {
        const query = typeof text === "string" ? text : searchEditor.Text();
        for (const state of states.values()) updateSearch(state, query);
    });

    function errorText(cause) {
        return cause instanceof Error ? cause.message : String(cause);
    }

    function baseName(path) {
        const parts = String(path).split("/");
        return parts[parts.length - 1] || String(path);
    }

    function countLines(text) {
        if (!text) return 1;
        let count = 1;
        for (let i = 0; i < text.length; i++) {
            if (text.charCodeAt(i) === 10) count++;
        }
        return count;
    }

    function normalizePath(state, raw) {
        if (raw === undefined || raw === null) return "";
        let path = String(raw).trim();
        if (path === "") return "";
        const relative = Workspace.Relative(path, state.directory);
        if (typeof relative === "string" && relative !== "") {
            path = relative;
        }
        if (path.startsWith("./")) path = path.slice(2);
        path = path.replace(/\\/g, "/");
        return path.replace(/^\/+/, "");
    }

    function stateFor(directory) {
        let state = states.get(directory);
        if (state !== undefined) return state;
        state = {
            directory,
            tabs: [],
            active: "",
            search: searchEditor.Text(),
            entries: new Map(),
            expanded: new Set(),
            loadingDirs: new Set([""]),
            dirErrors: new Map(),
            searchResults: [],
            searchToken: 0,
            searchTask: null,
            searching: false,
        };
        states.set(directory, state);
        void loadDir(state, "");
        if (state.search.trim() !== "") updateSearch(state, state.search);
        return state;
    }

    /**
     * Loads one directory's entries for the explorer.
     * @param {any} state
     * @param {string} dirPath workspace-relative directory; "" is the workspace root
     */
    async function loadDir(state, dirPath) {
        state.loadingDirs.add(dirPath);
        try {
            const entries = dirPath === "" ? await Workspace.ListDirAsync() : await Workspace.ListDirAsync(dirPath);
            state.entries.set(dirPath, Array.isArray(entries) ? entries : []);
            state.dirErrors.delete(dirPath);
        } catch (cause) {
            state.dirErrors.set(dirPath, errorText(cause));
        }
        state.loadingDirs.delete(dirPath);
        redraw.Fire();
    }

    /**
     * @param {any} state
     * @param {any} entry
     */
    function toggleDir(state, entry) {
        if (state.expanded.has(entry.path)) {
            state.expanded.delete(entry.path);
            redraw.Fire();
            return;
        }
        state.expanded.add(entry.path);
        if (!state.entries.has(entry.path)) {
            void loadDir(state, entry.path);
        } else {
            redraw.Fire();
        }
    }

    /**
     * Re-reads the root and every expanded folder (used after creating a file).
     * @param {any} state
     */
    function refreshExplorer(state) {
        const expanded = Array.from(state.expanded);
        state.entries.clear();
        state.dirErrors.clear();
        state.loadingDirs.add("");
        redraw.Fire();
        void loadDir(state, "");
        for (const dir of expanded) void loadDir(state, dir);
        if (state.search.trim() !== "") updateSearch(state, state.search);
    }

    /**
     * @param {any} state
     * @param {string} query
     */
    function updateSearch(state, query) {
        state.search = query;
        const text = query.trim();
        const token = ++state.searchToken;
        if (state.searchTask !== null && state.searchTask !== undefined) {
            task.cancel(state.searchTask);
            state.searchTask = null;
        }
        if (text === "") {
            state.searching = false;
            state.searchResults = [];
            redraw.Fire();
            return;
        }
        state.searching = true;
        redraw.Fire();
        // Debounce typing so one search runs for the settled query instead of one per keystroke.
        state.searchTask = task.delay(0.18, () => {
            state.searchTask = null;
            Workspace.SearchFilesAsync(text, { limit: 100 })
                .then((paths) => {
                    if (token !== state.searchToken) return;
                    state.searching = false;
                    state.searchResults = Array.isArray(paths) ? paths : [];
                    redraw.Fire();
                })
                .catch((cause) => {
                    if (token !== state.searchToken) return;
                    state.searching = false;
                    state.searchResults = [];
                    Toast.Error("Could not search files", errorText(cause));
                    redraw.Fire();
                });
        });
    }

    function activeTab(state) {
        if (!state.active) return null;
        for (const tab of state.tabs) {
            if (tab.path === state.active) return tab;
        }
        return state.tabs.length ? state.tabs[0] : null;
    }

    function isDirty(tab) {
        return tab.editor.Text() !== tab.saved;
    }

    /**
     * Focus a field after the frame that mounts it has rendered. Deferring to the end of the
     * handler batch runs before the frame commits, too early for a field that redraw just added.
     * @param {any} editor
     */
    function focusLater(editor) {
        task.delay(0.12, () => editor.Focus());
    }

    function openPanel(sessionId) {
        Layout.OpenPanel(PANEL, { sessionId, mode: "select" });
        redraw.Fire();
    }

    function routedState() {
        const session = Sessions.Routed();
        if (session === null || session === undefined) return null;
        return stateFor(session.directory);
    }

    /**
     * Opens a workspace file in a tab. Reuses an existing tab if the path is already open.
     * @param {any} state
     * @param {string} rawPath
     */
    async function openFile(state, rawPath) {
        const path = normalizePath(state, rawPath);
        if (path === "") return;
        const existing = state.tabs.find((tab) => tab.path === path);
        if (existing !== undefined) {
            state.active = path;
            redraw.Fire();
            focusLater(existing.editor);
            return;
        }
        let result;
        try {
            result = await Workspace.ReadFileAsync(path);
        } catch (cause) {
            Toast.Error("Could not open file", errorText(cause));
            return;
        }
        if (result === null || result === undefined || result.text === undefined) {
            Toast.Error("Could not open file", result && result.error ? result.error : path);
            return;
        }
        const text = result.text;
        const editor = ctx.CreateEditor(text);
        // A hot reload hands back the same host editor for the same creation order; force the
        // content to match the file so a reloaded plugin never shows stale text.
        editor.SetText(text);
        /** @type {any} */
        const tab = {
            path,
            editor,
            saved: text,
            disk: text,
            stale: false,
            wasDirty: false,
        };
        editor.Changed.Connect(() => {
            const dirty = tab.editor.Text() !== tab.saved;
            if (dirty !== tab.wasDirty) {
                tab.wasDirty = dirty;
                redraw.Fire();
            }
        });
        let watch = null;
        try {
            watch = Workspace.WatchPath(path);
        } catch (cause) {
            watch = null;
        }
        tab.watch = watch;
        if (watch !== null && watch !== undefined) {
            watch.Changed.Connect(() => {
                task.spawn(() => refreshTabFromDisk(state, tab));
            });
        }
        state.tabs.push(tab);
        state.active = path;
        redraw.Fire();
        focusLater(editor);
    }

    /**
     * @param {any} state
     */
    async function saveActive(state) {
        const tab = activeTab(state);
        if (tab === null || !isDirty(tab)) return;
        const text = tab.editor.Text();
        let result;
        try {
            result = await Workspace.WriteFileAsync(tab.path, text);
        } catch (cause) {
            Toast.Error("Could not save file", errorText(cause));
            return;
        }
        if (result === null || result === undefined || !result.ok) {
            Toast.Error("Could not save file", result && result.error ? result.error : tab.path);
            return;
        }
        tab.saved = text;
        tab.disk = text;
        tab.stale = false;
        tab.wasDirty = false;
        Toast.Success(`Saved ${baseName(tab.path)}`);
        redraw.Fire();
    }

    /**
     * @param {any} state
     * @param {string} path
     */
    async function closeTab(state, path) {
        const index = state.tabs.findIndex((tab) => tab.path === path);
        if (index < 0) return;
        const tab = state.tabs[index];
        if (isDirty(tab)) {
            const confirmed = await Dialog.ConfirmAsync({
                title: "Discard unsaved changes?",
                body: `${path} has unsaved changes.`,
                confirmLabel: "Close without saving",
                cancelLabel: "Cancel",
                destructive: true,
            });
            if (!confirmed) return;
        }
        if (tab.watch !== null && tab.watch !== undefined) {
            try {
                tab.watch.Close();
            } catch (cause) {
                // The watcher closes with the plugin half anyway.
            }
        }
        state.tabs.splice(index, 1);
        if (state.active === path) {
            state.active = state.tabs.length ? state.tabs[Math.min(index, state.tabs.length - 1)].path : "";
        }
        tab.wasDirty = false;
        redraw.Fire();
    }

    /**
     * @param {any} state
     */
    async function promptOpenFile(state) {
        const input = await Dialog.PromptAsync({
            title: "Open file",
            body: "Enter a workspace-relative path",
            placeholder: "src/example.ts",
            confirmLabel: "Open",
        });
        if (input === null || input === undefined) return;
        const text = input.trim();
        if (text === "") return;
        await openFile(state, text);
    }

    /**
     * @param {any} state
     */
    async function promptNewFile(state) {
        const input = await Dialog.PromptAsync({
            title: "New file",
            body: `Create a file in ${state.directory}`,
            placeholder: "src/example.ts",
            confirmLabel: "Create",
        });
        if (input === null || input === undefined) return;
        const text = input.trim();
        if (text === "") return;
        const path = normalizePath(state, text);
        if (path === "") return;
        try {
            const stat = await Workspace.StatAsync(path);
            if (stat !== null && stat !== undefined && stat.exists) {
                const confirmed = await Dialog.ConfirmAsync({
                    title: `Overwrite ${path}?`,
                    body: "A file already exists at this path.",
                    confirmLabel: "Overwrite",
                    cancelLabel: "Cancel",
                    destructive: true,
                });
                if (!confirmed) return;
            }
            const result = await Workspace.WriteFileAsync(path, "", { createDirs: true });
            if (result === null || result === undefined || !result.ok) {
                Toast.Error("Could not create file", result && result.error ? result.error : path);
                return;
            }
            Toast.Success(`Created ${path}`);
            refreshExplorer(state);
            await openFile(state, path);
        } catch (cause) {
            Toast.Error("Could not create file", errorText(cause));
        }
    }

    // Files changed on disk by an agent, another editor or a tool. Each open file has its own
    // WatchPath handle; the workspace-wide FileChanged signal is kept as a fallback. Clean tabs
    // reload automatically; tabs with unsaved edits keep their text and show a stale banner.
    async function refreshTabFromDisk(state, tab) {
        let result;
        try {
            result = await Workspace.ReadFileAsync(tab.path);
        } catch (cause) {
            return;
        }
        if (result === null || result === undefined || result.text === undefined) return;
        const disk = result.text;
        if (disk === tab.saved) {
            tab.disk = disk;
            return;
        }
        if (tab.editor.Text() === tab.saved) {
            // No local edits: safe to take the new text from disk.
            tab.editor.SetText(disk);
            tab.saved = disk;
            tab.disk = disk;
            tab.stale = false;
            tab.wasDirty = false;
        } else {
            // Local edits exist: never overwrite them.
            tab.disk = disk;
            tab.stale = true;
        }
        redraw.Fire();
    }

    Workspace.FileChanged.Connect((rawPath) => {
        task.spawn(async () => {
            for (const state of states.values()) {
                const path = normalizePath(state, rawPath);
                for (const tab of state.tabs) {
                    if (tab.path === path) await refreshTabFromDisk(state, tab);
                }
            }
        });
    });

    ctx.Disposing.Connect(() => {
        states.clear();
    });

    ctx.AddPanel({
        id: PANEL,
        title: "Code",
        description: "Browse, edit and save workspace files",
        order: 35,
        wide: true,
        fallback: true,
        mobile: { title: "Code", order: 40, kind: "menu" },
        render(view, props) {
            const state = stateFor(props.directory);
            const tab = activeTab(state);
            const statuses = state.tabs
                .map((item) => `${item.path}:${isDirty(item) ? "d" : "c"}${item.stale ? "s" : ""}`)
                .join("|");
            const version = `${redraw.Version()}:${props.sessionId}:${props.active}:${props.placement}:${state.active}:${statuses}:${state.search}`;
            return view.Memo(`code-editor-panel-${state.directory}`, version, () => renderPanel(state, view, tab));
        },
    });

    ctx.AddCommand({
        id: "open",
        title: "Open code editor",
        description: "Browse and edit workspace files with line numbers",
        group: "Code",
        section: "session",
        keywords: "file explorer editor code ide",
        bind: "mod+shift+e",
        slash: { name: "code" },
        requiresSession: true,
        run() {
            const session = Sessions.Routed();
            if (session !== null && session !== undefined) {
                openPanel(session.id);
                focusLater(searchEditor);
            }
        },
    });

    ctx.AddCommand({
        id: "open-file",
        title: "Open file in code editor",
        description: "Open a workspace path in the Code panel",
        group: "Code",
        section: "session",
        keywords: "edit file path open",
        requiresSession: true,
        async run() {
            const session = Sessions.Routed();
            if (session === null || session === undefined) return;
            openPanel(session.id);
            await promptOpenFile(stateFor(session.directory));
        },
    });

    ctx.AddCommand({
        id: "new-file",
        title: "New file in code editor",
        description: "Create a file in the current workspace",
        group: "Code",
        section: "session",
        keywords: "create file new",
        requiresSession: true,
        async run() {
            const session = Sessions.Routed();
            if (session === null || session === undefined) return;
            openPanel(session.id);
            await promptNewFile(stateFor(session.directory));
        },
    });

    ctx.AddCommand({
        id: "save",
        title: "Save file in code editor",
        description: "Write the active Code tab to disk",
        group: "Code",
        section: "session",
        keywords: "save write",
        bind: "mod+s",
        editable: true,
        enabled() {
            const state = routedState();
            if (state === null) return false;
            const tab = activeTab(state);
            return tab !== null && isDirty(tab);
        },
        async run() {
            const state = routedState();
            if (state !== null) await saveActive(state);
        },
    });

    /**
     * Builds the rows of the file explorer: search results when filtering, otherwise the
     * lazily expanded directory tree.
     * @param {any} state
     * @param {View} view
     * @param {string} activePath
     */
    function explorerNodes(state, view, activePath) {
        const textStyle = { size: 12, lineHeight: 16, color: "text-weak", noWrap: true, truncate: true, grow: 1, minW: 0 };
        if (state.search.trim() !== "") {
            if (state.searchResults.length === 0) {
                return [
                    ui.text(state.searching ? "Searching…" : "No matching files", {
                        key: "ce-search-empty",
                        size: 12,
                        lineHeight: 16,
                        color: "text-faint",
                        px: 8,
                        py: 6,
                    }),
                ];
            }
            return state.searchResults.map((path) => explorerRow(state, path, false, 0, false, path === activePath, textStyle, path));
        }
        const root = state.entries.get("");
        if (root === undefined) {
            const failure = state.dirErrors.get("");
            return [
                ui.text(failure === undefined ? "Loading files…" : failure, {
                    key: "ce-explorer-status",
                    size: 12,
                    lineHeight: 16,
                    color: failure === undefined ? "text-faint" : "status-danger",
                    px: 8,
                    py: 6,
                    wrap: failure !== undefined,
                }),
            ];
        }
        const rows = [];
        const walk = (dirPath, entries, depth) => {
            const sorted = entries
                .filter((entry) => entry.name !== ".git" && entry.name !== "node_modules")
                .slice()
                .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
            for (const entry of sorted) {
                const isDir = entry.isDir;
                const expanded = isDir && state.expanded.has(entry.path);
                rows.push(explorerRow(state, entry.path, isDir, depth, expanded, !isDir && entry.path === activePath, textStyle));
                if (!isDir || !expanded) continue;
                const children = state.entries.get(entry.path);
                if (children === undefined) {
                    rows.push(
                        ui.text(state.dirErrors.get(entry.path) || "Loading…", {
                            key: `ce-dir-status-${entry.path}`,
                            size: 12,
                            lineHeight: 16,
                            color: state.dirErrors.has(entry.path) ? "status-danger" : "text-faint",
                            pl: 8 + (depth + 1) * 12,
                            py: 2,
                            noWrap: true,
                            truncate: true,
                        })
                    );
                } else {
                    walk(entry.path, children, depth + 1);
                }
            }
        };
        walk("", root, 0);
        if (rows.length === 0) {
            return [
                ui.text("This folder is empty", {
                    key: "ce-explorer-empty",
                    size: 12,
                    lineHeight: 16,
                    color: "text-faint",
                    px: 8,
                    py: 6,
                }),
            ];
        }
        return rows;
    }

    /**
     * @param {any} state
     * @param {string} path
     * @param {boolean} isDir
     * @param {number} depth
     * @param {boolean} expanded
     * @param {boolean} active
     * @param {any} textStyle
     * @param {string} [displayName]
     */
    function explorerRow(state, path, isDir, depth, expanded, active, textStyle, displayName) {
        const name = displayName === undefined ? baseName(path) : displayName;
        return ui.row(
            {
                key: `ce-row-${path}`,
                w: "full",
                align: "center",
                gap: 4,
                pl: 4 + depth * 12,
                pr: 4,
                py: 3,
                radius: 4,
                hover: "surface-hover",
                selected: active,
                role: "button",
                label: path,
                help: path,
                onPress: () => {
                    if (isDir) {
                        toggleDir(state, { path, isDir: true });
                    } else {
                        void openFile(state, path);
                    }
                },
            },
            [
                ui.text(isDir ? (expanded ? "▾" : "▸") : " ", { size: 11, lineHeight: 16, color: "icon-weak", w: 10, textAlign: "center" }),
                ui.text(name, { ...textStyle, color: active ? "text-strong" : "text-weak", weight: active ? "medium" : undefined }),
            ]
        );
    }

    /**
     * @param {any} state
     * @param {View} view
     * @param {any} tab
     */
    function renderPanel(state, view, tab) {
        const dirty = tab !== null && isDirty(tab);
        const query = searchEditor.Text();
        const children = [
            ui.col({ key: "ce-top", w: "full", gap: 6, px: 10, pt: 8, pb: 6 }, [
                ui.row({ key: "ce-actions", w: "full", gap: 6, align: "center" }, [
                    ui.text("Code Editor", { size: 13, weight: "semibold", lineHeight: 18, noWrap: true }),
                    ui.spacer(),
                    ui.button({
                        key: "ce-new",
                        text: "New",
                        size: "small",
                        variant: "ghost",
                        onPress: () => void promptNewFile(state),
                    }),
                    ui.button({
                        key: "ce-save",
                        text: dirty ? "Save •" : "Save",
                        size: "small",
                        variant: "ghost",
                        disabled: !dirty,
                        onPress: () => void saveActive(state),
                    }),
                    ui.iconButton({
                        key: "ce-refresh",
                        icon: "refresh",
                        label: "Refresh file tree",
                        help: "Refresh file tree",
                        size: "small",
                        variant: "ghost",
                        onPress: () => {
                            state.tree.Refresh();
                            redraw.Fire();
                        },
                    }),
                ]),
            ]),
            ui.divider({ key: "ce-top-divider" }),
            ui.row({ key: "ce-body", w: "full", grow: 1, minH: 0 }, [
                ui.col({ key: "ce-side", w: 240, h: "full", minH: 0, gap: 6, px: 8, py: 8, fill: "bg-weak" }, [
                    ui.box({ key: "ce-filter-wrap", w: "full", h: 32 }, [
                        ui.field({
                            key: "ce-filter",
                            editor: searchEditor,
                            placeholder: "Filter files",
                            label: "Filter files",
                            icon: "magnifying-glass",
                            clearable: query !== "",
                            size: "small",
                            w: "full",
                            h: 32,
                        }),
                    ]),
                    ui.col({ key: "ce-file-list", w: "full", grow: 1, minH: 0, gap: 1, scrollY: true }, explorerNodes(state, view, tab !== null ? tab.path : "")),
                ]),
                ui.divider({ key: "ce-side-divider", vertical: true }),
                ui.col({ key: "ce-main", grow: 1, minW: 0, h: "full", minH: 0, fill: "bg-base" }, mainChildren(state, view, tab)),
            ]),
        ];
        return ui.col({ key: "ce-root", w: "full", h: "full", fill: "bg-base" }, children);
    }

    /**
     * @param {any} state
     * @param {View} view
     * @param {any} tab
     */
    function mainChildren(state, view, tab) {
        if (tab === null) {
            return [
                ui.col({ key: "ce-empty", grow: 1, w: "full", h: "full", center: true, gap: 8, pad: 24 }, [
                    ui.text("No file open", { size: 14, weight: "semibold", color: "text-strong", textAlign: "center" }),
                    ui.text("Pick a file from the tree, or create a new one.", { size: 12, color: "text-weak", textAlign: "center", wrap: true }),
                    ui.row({ key: "ce-empty-actions", gap: 6, align: "center" }, [
                        ui.button({
                            key: "ce-empty-new",
                            text: "New file",
                            size: "small",
                            variant: "ghost",
                            onPress: () => void promptNewFile(state),
                        }),
                        ui.button({
                            key: "ce-empty-open",
                            text: "Open path…",
                            size: "small",
                            variant: "ghost",
                            onPress: () => void promptOpenFile(state),
                        }),
                    ]),
                ]),
            ];
        }
        const children = [];
        if (state.tabs.length > 0) children.push(tabsStrip(state, tab));
        if (tab.stale) children.push(staleBanner(state, tab));
        children.push(
            ui.field({
                key: `ce-editor-${tab.path}`,
                editor: tab.editor,
                multiline: true,
                mono: true,
                lineNumbers: true,
                w: "full",
                grow: 1,
                minH: 0,
            })
        );
        const text = tab.editor.Text();
        const dirty = isDirty(tab);
        children.push(
            ui.row({ key: "ce-status", w: "full", gap: 10, align: "center", px: 10, py: 5, fill: "bg-weak" }, [
                ui.text(dirty ? `${tab.path} • modified` : tab.path, {
                    size: 11,
                    lineHeight: 16,
                    color: dirty ? "status-warning" : "text-weak",
                    noWrap: true,
                    truncate: true,
                    grow: 1,
                    minW: 0,
                }),
                ui.text(`${countLines(text)} lines · ${text.length} chars`, {
                    size: 11,
                    lineHeight: 16,
                    color: "text-faint",
                    noWrap: true,
                }),
            ])
        );
        return children;
    }

    /**
     * @param {any} state
     * @param {any} active
     */
    function tabsStrip(state, active) {
        return ui.row(
            { key: "ce-tabs", w: "full", gap: 2, px: 8, py: 4, align: "center", scrollX: true, fill: "bg-weak" },
            state.tabs.map((tab) => {
                const selected = tab.path === state.active || (active !== null && tab.path === active.path);
                const dirty = isDirty(tab);
                return ui.row(
                    { key: `ce-tab-${tab.path}`, align: "center", gap: 2, radius: 6, px: 4, py: 2 },
                    [
                        ui.box(
                            {
                                key: `ce-tab-label-${tab.path}`,
                                role: "button",
                                label: tab.path,
                                help: tab.stale ? `${tab.path} (changed on disk)` : tab.path,
                                selected,
                                px: 6,
                                py: 2,
                                radius: 4,
                                hover: "surface-hover",
                                onPress: () => {
                                    state.active = tab.path;
                                    redraw.Fire();
                                    focusLater(tab.editor);
                                },
                            },
                            [
                                ui.text(`${dirty ? "● " : ""}${tab.stale ? "! " : ""}${baseName(tab.path)}`, {
                                    size: 12,
                                    lineHeight: 16,
                                    weight: selected ? "medium" : undefined,
                                    color: selected ? "text-strong" : "text-weak",
                                    noWrap: true,
                                    truncate: true,
                                    maxW: 170,
                                }),
                            ]
                        ),
                        ui.iconButton({
                            key: `ce-tab-close-${tab.path}`,
                            icon: "xmark-small",
                            label: `Close ${baseName(tab.path)}`,
                            help: "Close tab",
                            size: "small",
                            variant: "ghost",
                            onPress: () => void closeTab(state, tab.path),
                        }),
                    ]
                );
            })
        );
    }

    /**
     * @param {any} state
     * @param {any} tab
     */
    function staleBanner(state, tab) {
        return ui.row({ key: "ce-stale", w: "full", gap: 8, align: "center", px: 10, py: 6, fill: "status-warning-bg" }, [
            ui.text("This file changed on disk since you started editing.", {
                size: 12,
                lineHeight: 16,
                color: "text-strong",
                wrap: true,
                grow: 1,
                minW: 0,
            }),
            ui.button({
                key: "ce-stale-reload",
                text: "Reload from disk",
                size: "small",
                variant: "ghost",
                onPress: async () => {
                    try {
                        const result = await Workspace.ReadFileAsync(tab.path);
                        if (result === null || result === undefined || result.text === undefined) {
                            Toast.Error("Could not reload file", result && result.error ? result.error : tab.path);
                            return;
                        }
                        tab.editor.SetText(result.text);
                        tab.saved = result.text;
                        tab.disk = result.text;
                        tab.stale = false;
                        tab.wasDirty = false;
                        redraw.Fire();
                    } catch (cause) {
                        Toast.Error("Could not reload file", errorText(cause));
                    }
                },
            }),
            ui.button({
                key: "ce-stale-keep",
                text: "Keep editing",
                size: "small",
                variant: "ghost",
                onPress: () => {
                    tab.saved = tab.disk;
                    tab.stale = false;
                    tab.wasDirty = tab.editor.Text() !== tab.saved;
                    redraw.Fire();
                },
            }),
        ]);
    }
});
