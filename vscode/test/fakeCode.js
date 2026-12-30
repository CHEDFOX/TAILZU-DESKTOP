// A stand-in for VS Code's own module, as much of it as the extension uses. load(o) gives the extension with it.

"use strict";

const Module = require("module");
const path = require("path");

const uri = (fsPath) => ({ scheme: "file", fsPath, toString: () => `file://${fsPath}` });
const pos = (line, character) => ({ line, character });
const range = (a, b, c, d) => ({ start: pos(a, b), end: pos(c, d), isEmpty: a === c && b === d });

function fakeCode({ folders = ["/w/shop"], settings = {}, answers = [] } = {}) {
  const seen = { terminals: [], said: [], commands: new Map(), ran: [], items: [], providers: [] };
  const closers = [];
  const workspaceFolders = folders.map((f, index) => ({ uri: uri(f), name: path.posix.basename(f), index }));
  const code = {
    window: {
      activeTextEditor: undefined,
      onDidCloseTerminal: (fn) => { closers.push(fn); return { dispose() {} }; },
      createTerminal(o) {
        const t = { o, sent: [], shown: 0, exitStatus: undefined, show() { this.shown += 1; }, sendText(text, enter = true) { this.sent.push({ text, enter }); } };
        seen.terminals.push(t);
        return t;
      },
      createStatusBarItem: (id) => { const b = { id, show() { this.on = true; }, dispose() {} }; seen.items.push(b); return b; },
      showInformationMessage: async (text) => { seen.said.push(text); return answers.shift(); },
      showWorkspaceFolderPick: async () => workspaceFolders[answers.shift()],
    },
    workspace: {
      workspaceFolders, textDocuments: [],
      getWorkspaceFolder: (u) => workspaceFolders.find((f) => u.fsPath.startsWith(f.uri.fsPath + "/")),
      getConfiguration: () => ({ get: (k) => settings[k] }),
    },
    commands: { registerCommand: (id, fn) => { seen.commands.set(id, fn); return { dispose() {} }; }, executeCommand: async (...a) => { seen.ran.push(a); } },
    languages: { registerCodeActionsProvider: (sel, p) => { seen.providers.push(p); return { dispose() {} }; } },
    CodeAction: class { constructor(title, kind) { this.title = title; this.kind = kind; } },
    CodeActionKind: { QuickFix: "quickfix" }, StatusBarAlignment: { Right: 2 }, ThemeIcon: class { constructor(id) { this.id = id; } },
  };
  return { code, seen, close: (t) => { t.exitStatus = { code: 0 }; for (const fn of closers) fn(t); } };
}

function load(o) {
  const f = fakeCode(o);
  const real = Module._load;
  Module._load = (name, ...rest) => (name === "vscode" ? f.code : real(name, ...rest));
  try {
    delete require.cache[require.resolve("../src/extension.js")];
    const ext = require("../src/extension.js");
    ext.activate({ subscriptions: [] });
    return { ...f, ext, run: (id, ...a) => f.seen.commands.get(id)(...a) };
  } finally {
    Module._load = real;
  }
}

module.exports = { load, fakeCode, uri, range };
