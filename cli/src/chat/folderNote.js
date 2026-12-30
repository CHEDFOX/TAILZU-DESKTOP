// What is in the folder and not on GitHub, told to Xode with a message: the list of files and their changes, so a question about the
// work at hand is about the work at hand. Files that hold keys are left out (util/keep.js). Sent again only when it has changed.

"use strict";

const { git } = require("../git/run");
const { redact } = require("../api/redact");
const { whatsHere, makeTree, inWords, revOf } = require("../work/copy");

const CHARS = 7000;
const LIST = 60;

/**
 * Resolves { id, text, words } or null when the folder is as GitHub has it, or can't be read. `id` changes when the folder does.
 * o: { project (resolve.js) }
 */
async function folderNote({ project }) {
  if (!project.repo || !project.remote || !project.top) return null;
  const base = project.defaultBranch || "main";
  const at = { top: project.top, remote: project.remote.name, base };
  try {
    const here = await whatsHere({ ...at, fresh: false });
    if (here.problem || (!here.commits && !here.files.length)) return null;
    const { tree } = await makeTree({ ...at, here });
    const known = await revOf(at.top, `refs/remotes/${at.remote}/${base}`);
    const from = known ? (await git(["merge-base", here.head, known], { cwd: at.top })).stdout.trim() : here.head;
    const diff = (args) => git(["diff", "--no-color", "--no-ext-diff", "--no-textconv", ...args, from, tree], { cwd: at.top, timeoutMs: 30_000 }).then((r) => r.stdout.trimEnd());
    const names = (await diff(["--name-status"])).split("\n").filter(Boolean);
    if (!names.length) return null;
    const changes = redact(await diff([]));
    const text = [
      `In my folder and not on ${base} yet${here.branch && here.branch !== base ? ` (on branch ${here.branch})` : ""}:`,
      ...names.slice(0, LIST), ...(names.length > LIST ? [`and ${names.length - LIST} more files`] : []),
      "", changes.length > CHARS ? `${changes.slice(0, CHARS)}\n[the rest is left out]` : changes,
    ].join("\n");
    return { id: tree, text, words: inWords(here) };
  } catch {
    return null;
  }
}

module.exports = { folderNote };
