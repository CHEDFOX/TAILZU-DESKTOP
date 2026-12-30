"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { load, fakeCode, uri, range } = require("./fakeCode");
const { findXode } = require("../src/find");
const { createTerminals } = require("../src/terminal");
const { nameOf, refOf, fixWords } = require("../src/words");
const pkg = require("../package.json");

// Any program will do: nothing is started here.
const settings = { path: process.execPath };
const PASTED = (t) => `\u001b[200~${t}\u001b[201~`;

test("the command: in the settings, on the PATH, or where npm puts it; never a folder that isn't a full path", () => {
  const has = (...f) => (x) => f.includes(x);
  assert.strictEqual(findXode({ env: { PATH: "/usr/bin:/opt/n/bin" }, platform: "linux", home: "/h", exists: has("/opt/n/bin/xode") }), "/opt/n/bin/xode");
  assert.strictEqual(findXode({ env: { PATH: "/usr/bin" }, platform: "darwin", home: "/h", exists: has("/opt/homebrew/bin/xode") }), "/opt/homebrew/bin/xode");
  assert.strictEqual(findXode({ env: { Path: "C:\\bin", APPDATA: "C:\\A" }, platform: "win32", home: "C:\\h", exists: has("C:\\A\\npm\\xode.cmd") }), "C:\\A\\npm\\xode.cmd");
  assert.strictEqual(findXode({ env: { PATH: ".::bin" }, platform: "linux", home: "/h", exists: (f) => !f.startsWith("/") }), "");
  assert.strictEqual(findXode({ given: "~/x/xode", env: {}, platform: "linux", home: "/h", exists: has("/h/x/xode") }), "/h/x/xode");
  assert.strictEqual(findXode({ given: "/gone/xode", env: { PATH: "/b" }, platform: "linux", home: "/h", exists: has("/b/xode") }), "", "a path of theirs that is wrong is not swapped for another");
});

test("a file and its lines, as xode names them", () => {
  assert.strictEqual(nameOf("/w/shop", "/w/shop/src/a b.ts"), "src/a b.ts");
  assert.strictEqual(nameOf("/w/shop", "/w/other/a.ts"), "");
  assert.strictEqual(refOf("a.ts", null), "@a.ts");
  assert.strictEqual(refOf("a.ts", range(4, 2, 4, 2)), "@a.ts");
  assert.strictEqual(refOf("a.ts", range(4, 2, 4, 9)), "@a.ts:5");
  assert.strictEqual(refOf("a.ts", range(4, 0, 9, 3)), "@a.ts:5-10");
  assert.strictEqual(refOf("a.ts", range(4, 0, 9, 0)), "@a.ts:5-9");
  assert.strictEqual(fixWords("a.ts", { message: "Cannot find\n  name 'x'.", source: "ts", code: { value: 2304 }, range: range(1, 0, 1, 3) }), "Fix this in @a.ts:2: Cannot find name 'x'. (ts 2304)");
  assert.ok(fixWords("a.ts", { message: "x".repeat(5000), range: range(1, 0, 1, 3) }).length < 700);
});

test("the button opens xode itself in the project's folder, once; when it ends the next click opens it again", async () => {
  const c = load({ settings });
  assert.strictEqual(c.seen.items[0].on, true);
  await c.run("xode.open");
  await c.run("xode.open");
  assert.strictEqual(c.seen.terminals.length, 1);
  const [t] = c.seen.terminals;
  assert.strictEqual(t.shown, 2);
  assert.deepStrictEqual([t.o.cwd.fsPath, t.o.env, t.o.isTransient, t.o.name], ["/w/shop", { XODE_TYPED: null }, true, "Xode"]);
  c.close(t);
  await c.run("xode.open");
  assert.strictEqual(c.seen.terminals.length, 2);
});

test("what the terminal runs: xode itself, through cmd on Windows, where it is a .cmd file; the words are never on the command line", () => {
  const { code, seen } = fakeCode();
  const [folder] = code.workspace.workspaceFolders;
  createTerminals(code, { find: () => "/opt/n/bin/xode", platform: "linux", env: {} }).show(folder, "a \" & b");
  createTerminals(code, { find: () => "C:\\A b\\xode.cmd", platform: "win32", env: { ComSpec: "C:\\W\\cmd.exe" } }).show(folder, "a \" & b");
  assert.deepStrictEqual(seen.terminals.map((t) => [t.o.shellPath, t.o.shellArgs, t.o.env.XODE_TYPED]), [
    ["/opt/n/bin/xode", [], "a \" & b"],
    ["C:\\W\\cmd.exe", '/d /s /c ""C:\\A b\\xode.cmd""', "a \" & b"],
  ]);
});

test("asking about a selection: its lines at the prompt, never sent; an open Xode gets them as a paste with no Enter", async () => {
  const c = load({ settings });
  c.code.window.activeTextEditor = { document: { uri: uri("/w/shop/src/a.ts") }, selection: range(1, 0, 3, 2) };
  await c.run("xode.ask");
  assert.strictEqual(c.seen.terminals[0].o.env.XODE_TYPED, "@src/a.ts:2-4 ");
  assert.deepStrictEqual(c.seen.terminals[0].sent, []);
  // Another file, from the explorer: no lines of the one being edited.
  await c.run("xode.ask", uri("/w/shop/bad\u001b[201~\r!rm.ts"));
  assert.strictEqual(c.seen.terminals.length, 1);
  assert.deepStrictEqual(c.seen.terminals[0].sent, [{ text: PASTED("@bad [201~ !rm.ts "), enter: false }]);
});

test("a problem: saved first, then its words at the prompt", async () => {
  const c = load({ settings });
  const u = uri("/w/shop/src/a.ts");
  let saved = 0;
  c.code.workspace.textDocuments.push({ uri: u, isDirty: true, save: async () => { saved += 1; } });
  const d = { message: "'x' is not defined.", source: "eslint", code: "no-undef", range: range(6, 0, 6, 1) };
  const [a] = c.seen.providers[0].provideCodeActions({ uri: u }, null, { diagnostics: [d] });
  assert.strictEqual(a.title, "Fix With Xode");
  await c.run(a.command.command, ...a.command.arguments);
  assert.strictEqual(saved, 1);
  assert.strictEqual(c.seen.terminals[0].o.env.XODE_TYPED, "Fix this in @src/a.ts:7: 'x' is not defined. (eslint no-undef)");
  assert.deepStrictEqual(c.seen.providers[0].provideCodeActions({ uri: u }, null, { diagnostics: [] }), []);
});

test("not on this computer: said, and installed only on a yes; no folder open: said", async () => {
  const no = { path: "/nowhere/xode" };
  const c = load({ settings: no, answers: [undefined, "Install", "Set Its Path"] });
  await c.run("xode.open");
  assert.match(c.seen.said[0], /Xode isn't on this computer yet/);
  assert.strictEqual(c.seen.terminals.length, 0);
  await c.run("xode.open");
  assert.deepStrictEqual(c.seen.terminals[0].sent, [{ text: "npm install -g @xooteqlab/xode@latest", enter: true }]);
  await c.run("xode.open");
  assert.deepStrictEqual(c.seen.ran, [["workbench.action.openSettings", "xode.path"]]);

  const empty = load({ settings, folders: [] });
  await empty.run("xode.open");
  assert.match(empty.seen.said[0], /Open your project's folder first/);
});

test("several projects: the file's own, else the one picked, each with a terminal of its own", async () => {
  const c = load({ settings, folders: ["/w/shop", "/w/blog"], answers: [1] });
  await c.run("xode.open");
  assert.strictEqual(c.seen.terminals[0].o.name, "Xode (blog)");
  await c.run("xode.ask", uri("/w/shop/a.ts"));
  assert.strictEqual(c.seen.terminals[1].o.cwd.fsPath, "/w/shop");
});

test("the package: what it says it has is there, and it installs the terminal tool by its own name", () => {
  for (const c of pkg.contributes.commands) assert.ok(load({ settings }).seen.commands.has(c.command), c.command);
  assert.ok(fs.existsSync(path.join(__dirname, "..", pkg.main)) && fs.existsSync(path.join(__dirname, "..", pkg.icon)));
  assert.ok(load({ settings }).ext.INSTALL.includes(require("../../cli/package.json").name));
  assert.strictEqual(pkg.dependencies, undefined);
});
