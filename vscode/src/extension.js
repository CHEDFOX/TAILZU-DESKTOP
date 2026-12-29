// Xode in VS Code (and the editors made from it): a button that opens it in this project's folder, "Ask Xode About This" on a
// selection or a file, and "Fix With Xode" on a problem. Everything happens in xode itself (../cli), in a terminal beside the code.

"use strict";

const vscode = require("vscode");
const { findXode } = require("./find");
const { createTerminals } = require("./terminal");
const { nameOf, refOf, fixWords } = require("./words");

const INSTALL = "npm install -g @xooteqlab/xode@latest";

/** The project's folder: the one the file is in, else the only one, else the person says which. */
async function folderFor(uri) {
  const its = uri && vscode.workspace.getWorkspaceFolder(uri);
  if (its) return its;
  const all = (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === "file");
  if (!all.length) { vscode.window.showInformationMessage("Open your project's folder first, then Xode."); return null; }
  return all.length === 1 ? all[0] : (await vscode.window.showWorkspaceFolderPick({ placeHolder: "Which project?" })) || null;
}

async function offerInstall() {
  const a = await vscode.window.showInformationMessage("Xode isn't on this computer yet. It needs Node.js 20 or newer.", "Install", "Set Its Path");
  if (a === "Set Its Path") { vscode.commands.executeCommand("workbench.action.openSettings", "xode.path"); return; }
  if (a !== "Install") return;
  const t = vscode.window.createTerminal({ name: "Install Xode", isTransient: true });
  t.show();
  t.sendText(INSTALL);
}

function activate(context) {
  const terminals = createTerminals(vscode, {
    find: () => findXode({ given: String(vscode.workspace.getConfiguration("xode").get("path") || "") }),
  });
  const show = (folder, words) => { if (folder && !terminals.show(folder, words)) return offerInstall(); return undefined; };

  /** From the editor's menu, the explorer's, or the command list: the file, with its selected lines when it is the one being edited. */
  async function ask(uri) {
    const ed = vscode.window.activeTextEditor;
    const target = uri && uri.fsPath ? uri : ed && ed.document.uri;
    const folder = await folderFor(target);
    if (!folder) return;
    const name = target && target.scheme === "file" ? nameOf(folder.uri.fsPath, target.fsPath) : "";
    const same = ed && target && ed.document.uri.toString() === target.toString();
    const ref = refOf(name, same ? ed.selection : null);
    await show(folder, ref ? `${ref} ` : "");
  }

  async function fix(uri, diagnostic) {
    if (!uri || !diagnostic) return;
    const folder = await folderFor(uri);
    if (!folder) return;
    // Xode reads what is saved.
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (doc && doc.isDirty) await doc.save();
    const name = nameOf(folder.uri.fsPath, uri.fsPath);
    if (name) await show(folder, fixWords(name, diagnostic));
  }

  const button = vscode.window.createStatusBarItem("xode", vscode.StatusBarAlignment.Right, 100);
  button.name = "Xode";
  button.text = "$(comment-discussion) Xode";
  button.tooltip = "Open Xode in this project";
  button.command = "xode.open";
  button.show();

  const fixes = {
    provideCodeActions(document, _range, ctx) {
      return ctx.diagnostics.slice(0, 5).map((d) => {
        const a = new vscode.CodeAction(ctx.diagnostics.length > 1 ? `Fix With Xode: ${d.message.split("\n")[0].slice(0, 60)}` : "Fix With Xode", vscode.CodeActionKind.QuickFix);
        a.command = { command: "xode.fix", title: "Fix With Xode", arguments: [document.uri, d] };
        a.diagnostics = [d];
        return a;
      });
    },
  };

  context.subscriptions.push(
    terminals, button,
    vscode.commands.registerCommand("xode.open", async () => { const ed = vscode.window.activeTextEditor; await show(await folderFor(ed && ed.document.uri)); }),
    vscode.commands.registerCommand("xode.ask", ask),
    vscode.commands.registerCommand("xode.fix", fix),
    vscode.languages.registerCodeActionsProvider({ scheme: "file" }, fixes, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
  );
}

module.exports = { activate, deactivate() {}, INSTALL };
