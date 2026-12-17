// Smoke tests for opencode-code-editor gui/init.js using a mocked Rune host.
// Run with: npm test
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ce-smoke-"));
fs.writeFileSync(path.join(root, "hello.txt"), "hello world\n");
fs.mkdirSync(path.join(root, "src"), { recursive: true });
fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1\n");

function makeSignal() {
  let version = 0;
  const listeners = [];
  return {
    Version: () => version,
    Fire: (...args) => {
      version++;
      for (const fn of listeners) fn(...args);
    },
    Connect: (fn) => {
      listeners.push(fn);
      return { dispose() {} };
    },
  };
}

const uiCalls = [];
function node(kind, props, children) {
  const n = { kind, props: props || {}, children: Array.isArray(children) ? children.flat().filter(Boolean) : [] };
  return n;
}
const ui = {
  col: (props, children) => node("col", props, children),
  row: (props, children) => node("row", props, children),
  box: (props, children) => node("box", props, children),
  text: (text, props) => node("text", { ...(props || {}), text }),
  spacer: (props) => node("spacer", props, []),
  divider: (props) => node("divider", props, []),
  button: (props) => node("button", props, []),
  iconButton: (props) => node("iconButton", props, []),
  field: (props) => node("field", props, []),
  fileTree: (props) => node("fileTree", props, []),
  hex: (v) => v,
};

let setup = null;
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@opencode/plugin") {
    return { defineWindow: (fn) => { setup = fn; return { kind: "window" }; } };
  }
  if (request === "@opencode/ui") return ui;
  return origLoad.call(this, request, parent, isMain);
};
global.task = { spawn: (fn) => { Promise.resolve().then(fn); }, defer: (fn) => { setTimeout(fn, 0); }, wait: () => Promise.resolve(0), delay: (sec, fn) => { const h = setTimeout(fn, Math.min(sec * 1000, 5)); return { cancel: () => clearTimeout(h) }; }, cancel: (h) => { if (h && h.cancel) h.cancel(); } };

const source = fs.readFileSync(path.join(__dirname, "..", "gui", "init.js"), "utf8");
const testCopy = path.join(root, "init-under-test.cjs");
fs.writeFileSync(testCopy, source);
require(testCopy);
assert.ok(setup, "plugin.defineWindow must be called");

const flush = () => new Promise((r) => setTimeout(r, 25));

// --- host mocks -------------------------------------------------------------
const calls = { opens: [], toasts: [], prompts: [], confirms: [], writes: [], listDir: 0, searches: [] };
const promptQueue = [];
const confirmQueue = [];
let currentSession = { id: "ses_test", directory: root };

const fileChanged = makeSignal();
const watches = new Map();

function relPath(p) {
  if (path.isAbsolute(p)) {
    const rel = path.relative(root, p);
    if (!rel.startsWith("..")) return rel.split(path.sep).join("/");
    return p;
  }
  return p.replace(/^\.\//, "");
}

const fsListing = (dirRel) => {
  const base = dirRel === "" ? root : path.join(root, dirRel);
  const out = [];
  for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
    const rel = dirRel === "" ? ent.name : dirRel + "/" + ent.name;
    const full = path.join(root, rel);
    let stat; try { stat = fs.statSync(full); } catch (e) { continue; }
    out.push({ name: ent.name, path: rel, isDir: ent.isDirectory(), size: stat.size, modified: stat.mtimeMs });
  }
  return out;
};
function walkFiles(dirRel, acc) {
  for (const ent of fsListing(dirRel)) {
    if (ent.isDir) walkFiles(ent.path, acc); else acc.push(ent.path);
  }
  return acc;
}
const Workspace = {
  async ListDirAsync(dirPath) {
    calls.listDir = (calls.listDir || 0) + 1;
    return fsListing(dirPath || "");
  },
  async SearchFilesAsync(query, opts) {
    calls.searches.push(query);
    return walkFiles("", []).filter((p) => p.includes(query)).slice(0, opts && opts.limit ? opts.limit : 100);
  },
  Relative(p, directory) {
    if (path.isAbsolute(p)) {
      const rel = path.relative(directory, p);
      if (!rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
      return null;
    }
    return p;
  },
  async ReadFileAsync(rel) {
    const file = path.join(root, relPath(rel));
    try {
      return { text: fs.readFileSync(file, "utf8") };
    } catch (e) {
      return { error: e.message };
    }
  },
  async WriteFileAsync(rel, content, opts) {
    const out = relPath(rel);
    calls.writes.push([out, content]);
    const file = path.join(root, out);
    try {
      if (opts && opts.createDirs) fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },
  async StatAsync(rel) {
    const file = path.join(root, relPath(rel));
    return { exists: fs.existsSync(file), isDir: fs.existsSync(file) && fs.statSync(file).isDirectory() };
  },
  WatchPath(rel) {
    const signal = makeSignal();
    watches.set(rel, signal);
    return { Changed: signal, Close() { watches.delete(rel); } };
  },
  FileChanged: fileChanged,
};

const ctx = {
  CreateSignal: makeSignal,
  CreateEditor(initial) {
    let text = initial || "";
    const Changed = makeSignal();
    return {
      Text: () => text,
      SetText(next) { text = next == null ? "" : String(next); Changed.Fire(text); },
      Changed,
      Focus() {}, Blur() {}, Focused: () => false, Version: () => 0,
      _fire(next) { text = next; Changed.Fire(text); },
    };
  },
  GetService(name) {
    return {
      Layout: { OpenPanel: (id, opts) => calls.opens.push([id, opts]) },
      Sessions: { Routed: () => currentSession },
      Workspace,
      Dialog: {
        PromptAsync: async (opts) => { calls.prompts.push(opts); return promptQueue.length ? promptQueue.shift() : null; },
        ConfirmAsync: async (opts) => { calls.confirms.push(opts); return confirmQueue.length ? confirmQueue.shift() : false; },
      },
      Toast: { Success: (t, d) => calls.toasts.push(["success", t, d]), Error: (t, d) => calls.toasts.push(["error", t, d]) },
    }[name];
  },
  Disposing: makeSignal(),
  services: {},
  AddPanel(spec) { panels.push(spec); },
  AddCommand(spec) { commands.set(spec.id, spec); },
};
const panels = [];
const commands = new Map();
setup(ctx);

const panel = panels[0];
const view = {
  Memo: (key, version, build) => build(),
  Handler: (fn) => fn,
  dark: true,
};
function render() {
  return panel.render(view, { sessionId: "ses_test", directory: root, active: true, placement: "side" });
}
function walk(n, out = []) {
  if (!n || typeof n !== "object") return out;
  if (Array.isArray(n)) { for (const x of n) walk(x, out); return out; }
  out.push(n);
  if (n.children) for (const c of n.children) walk(c, out);
  return out;
}
function find(root, pred) {
  return walk(root).find(pred);
}
function textOf(rootN) {
  return walk(rootN).filter((n) => n.kind === "text").map((n) => n.props.text).join(" | ");
}

(async () => {
  // 1. Initial render
  let tree = render();
  assert.ok(textOf(tree).includes("No file open"), "empty state shown");
  await flush();
  tree = render();
  assert.ok(textOf(tree).includes("hello.txt"), "explorer lists workspace files");

  // 2. open command opens panel
  commands.get("open").run();
  assert.deepEqual(calls.opens[0], ["main", { sessionId: "ses_test", mode: "select" }]);

  // 3. click a file row in the explorer
  const fileRow = find(tree, (n) => n.kind === "row" && n.props.label === "hello.txt" && typeof n.props.onPress === "function");
  assert.ok(fileRow, "explorer file row present");
  fileRow.props.onPress();
  await flush();
  tree = render();
  let field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.ok(field, "editor field rendered");
  assert.equal(field.props.editor.Text(), "hello world\n");
  assert.ok(textOf(tree).includes("hello.txt"), "tab/status shows file name");
  assert.equal(commands.get("save").enabled(), false, "save disabled when clean");

  // 4. edit fires dirty state, save command enabled, save writes
  field.props.editor.SetText("hello edited\n");
  tree = render();
  assert.equal(commands.get("save").enabled(), true, "save enabled when dirty");
  assert.ok(find(tree, (n) => n.kind === "button" && n.props.text === "Save •"), "save toolbar reflects dirty");
  await commands.get("save").run();
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "hello edited\n");
  assert.equal(commands.get("save").enabled(), false, "save disabled after save");
  assert.equal(calls.toasts.at(-1)[0], "success");

  // 5. external change on clean tab auto-reloads
  fs.writeFileSync(path.join(root, "hello.txt"), "from agent\n");
  fileChanged.Fire("hello.txt");
  await flush();
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.equal(field.props.editor.Text(), "from agent\n", "clean tab took disk text");
  assert.equal(textOf(tree).includes("changed on disk"), false, "no stale banner when clean");

  // 6. external change on dirty tab keeps edits and shows banner
  field.props.editor.SetText("local edits\n");
  fs.writeFileSync(path.join(root, "hello.txt"), "agent v2\n");
  fileChanged.Fire("hello.txt");
  await flush();
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.equal(field.props.editor.Text(), "local edits\n", "dirty tab kept local text");
  assert.ok(textOf(tree).includes("changed on disk"), "stale banner shown");
  const reloadBtn = find(tree, (n) => n.kind === "button" && n.props.text === "Reload from disk");
  assert.ok(reloadBtn, "reload button");
  await reloadBtn.props.onPress();
  await flush();
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.equal(field.props.editor.Text(), "agent v2\n", "reload took disk text");
  assert.equal(textOf(tree).includes("changed on disk"), false, "banner gone after reload");

  // 7. stale -> Keep editing keeps local text, marks dirty against disk
  field.props.editor.SetText("local v2\n");
  fs.writeFileSync(path.join(root, "hello.txt"), "agent v3\n");
  fileChanged.Fire("hello.txt");
  await flush();
  tree = render();
  const keepBtn = find(tree, (n) => n.kind === "button" && n.props.text === "Keep editing");
  assert.ok(keepBtn, "keep editing button");
  await keepBtn.props.onPress();
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.equal(field.props.editor.Text(), "local v2\n");
  assert.equal(commands.get("save").enabled(), true, "still dirty after keep editing");
  assert.equal(textOf(tree).includes("changed on disk"), false, "banner gone after keep editing");

  // 8. new file command creates nested file and opens it
  promptQueue.push("sub/new.txt");
  await commands.get("new-file").run();
  await flush();
  assert.ok(fs.existsSync(path.join(root, "sub", "new.txt")), "new file written");
  assert.ok(calls.listDir >= 2, "explorer refreshed");
  tree = render();
  assert.ok(textOf(tree).includes("sub/new.txt") || textOf(tree).includes("new.txt"), "new tab shown");

  // 9. overwrite existing asks first
  promptQueue.push("hello.txt");
  confirmQueue.push(false);
  await commands.get("new-file").run();
  await flush();
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "agent v3\n", "declined overwrite leaves file");
  promptQueue.push("hello.txt");
  confirmQueue.push(true);
  await commands.get("new-file").run();
  await flush();
  assert.equal(fs.readFileSync(path.join(root, "hello.txt"), "utf8"), "", "confirmed overwrite empties file");

  // 10. close dirty tab asks; cancel leaves it, confirm removes it
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  field.props.editor.SetText("dirty text\n");
  tree = render();
  let closeBtn = find(tree, (n) => n.kind === "iconButton" && String(n.props.label || "").startsWith("Close "));
  assert.ok(closeBtn, "close tab button");
  confirmQueue.push(false);
  closeBtn.props.onPress();
  await flush();
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.equal(field.props.editor.Text(), "dirty text\n", "cancel close keeps tab");
  closeBtn = find(tree, (n) => n.kind === "iconButton" && String(n.props.label || "").startsWith("Close "));
  confirmQueue.push(true);
  closeBtn.props.onPress();
  await flush();
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.ok(field && field.props.editor.Text() === "", "next tab became active after closing hello.txt");
  // close the remaining tabs until the empty state shows
  while (true) {
    tree = render();
    const btn = find(tree, (n) => n.kind === "iconButton" && String(n.props.label || "").startsWith("Close "));
    if (!btn) break;
    confirmQueue.push(true);
    btn.props.onPress();
    await flush();
  }
  tree = render();
  assert.ok(textOf(tree).includes("No file open"), "empty state after closing all tabs");

  // 11. open-file command prompt
  promptQueue.push("src/a.ts");
  await commands.get("open-file").run();
  await flush();
  tree = render();
  field = find(tree, (n) => n.kind === "field" && n.props.multiline);
  assert.equal(field.props.editor.Text(), "export const a = 1\n", "open-file prompt works");

  // 12. filter box searches files via SearchFilesAsync
  const searchField = find(tree, (n) => n.kind === "field" && !n.props.multiline);
  searchField.props.editor.SetText("a.ts");
  await flush(); await flush();
  assert.equal(calls.searches.at(-1), "a.ts", "search query sent");
  tree = render();
  const resultRow = find(tree, (n) => n.kind === "row" && n.props.label === "src/a.ts");
  assert.ok(resultRow, "search result row shown");

  // 13. directory expand lists children
  searchField.props.editor.SetText("");
  await flush(); await flush();
  tree = render();
  const dirRow = find(tree, (n) => n.kind === "row" && n.props.label === "src");
  assert.ok(dirRow, "directory row present");
  dirRow.props.onPress();
  await flush();
  tree = render();
  assert.ok(find(tree, (n) => n.kind === "row" && n.props.label === "src/a.ts"), "expanded directory shows file");

  // 14. dispose clears state
  ctx.Disposing.Fire();

  console.log("ALL CODE-EDITOR SMOKE TESTS PASSED");
  console.log("toasts:", calls.toasts.map((t) => `${t[0]}:${t[1]}`).join(", "));
  fs.rmSync(root, { recursive: true, force: true });
})().catch((err) => {
  console.error("TEST FAILED:", err);
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(1);
});
