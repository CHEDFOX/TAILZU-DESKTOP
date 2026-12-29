// Xode's terminal, one for each project's folder. The terminal runs xode itself and not a shell: when xode ends the terminal ends, so
// words meant for Xode can never be run as a command.
//
// Words go to the prompt and wait there: the person finishes them and presses Enter. For a new terminal they go with it (XODE_TYPED,
// cli/src/commands/chat.js); for an open one they are typed as a paste, which a question on the screen ignores.

"use strict";

const PASTE = ["\u001b[200~", "\u001b[201~"];

function createTerminals(vscode, { find, platform = process.platform, env = process.env }) {
  const open = new Map(); // the folder's path -> its terminal
  const gone = vscode.window.onDidCloseTerminal((t) => { for (const [k, v] of open) if (v === t) open.delete(k); });

  /** Shows Xode for the folder, with `text` at its prompt. false when xode isn't on this computer. */
  function show(folder, text = "") {
    // A file's name can hold anything; nothing in it may act on the terminal.
    // eslint-disable-next-line no-control-regex
    const words = text.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ");
    const key = folder.uri.fsPath;
    const was = open.get(key);
    if (was && was.exitStatus === undefined) {
      was.show();
      if (words) was.sendText(PASTE[0] + words + PASTE[1], false);
      return true;
    }
    const program = find();
    if (!program) return false;
    const several = (vscode.workspace.workspaceFolders || []).length > 1;
    const run = platform === "win32"
      // xode is a .cmd file there, and only cmd starts one. /d: nothing of the registry's first.
      ? { shellPath: env.ComSpec || "cmd.exe", shellArgs: `/d /s /c ""${program}""` }
      : { shellPath: program, shellArgs: [] };
    const t = vscode.window.createTerminal({
      name: several ? `Xode (${folder.name})` : "Xode",
      cwd: folder.uri,
      ...run,
      env: { XODE_TYPED: words || null },
      iconPath: new vscode.ThemeIcon("comment-discussion"),
      // Not brought back by itself after a restart: it would put the same words there again.
      isTransient: true,
    });
    open.set(key, t);
    t.show();
    return true;
  }

  return { show, dispose: () => gone.dispose() };
}

module.exports = { createTerminals };
