// Bringing back the work of a job that started from a copy of the folder (copy.js): what Xode changed since that copy, put on top of
// the folder's files as they are now, uncommitted. All of it or nothing: where it doesn't fit any more, the folder stays as it is and
// the person is told the command that puts in what does. No commit, no branch switched, nothing staged.

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { git } = require("../git/run");
const { forgetCopy, revOf } = require("./copy");

/**
 * Resolves { state, branch }: "applied", "same" (nothing to bring), "kept" (it doesn't fit) or "failed", said in a sentence.
 * o: { top, remote (its name), branch, copy (the commit the job started at), out }
 */
async function bringOnTop({ top, remote, branch, copy, out }) {
  const say = (state, line, how = "line") => { if (line) out[how](line); return { state, branch }; };
  const theirs = `refs/remotes/${remote}/${branch}`;
  let dir = "";
  try {
    await git(["check-ref-format", "--branch", branch], { cwd: top, what: "read the branch name" });
    await git(["fetch", "--no-tags", remote, `+refs/heads/${branch}:${theirs}`], { cwd: top, timeoutMs: 120_000, what: `fetch ${branch} from ${remote}` });
    // Only a branch that grew out of the copy: against any other, the changes would take the person's own work out again.
    const grew = (await revOf(top, copy)) && await git(["merge-base", "--is-ancestor", copy, theirs], { cwd: top }).then(() => true, () => false);
    if (!grew) return say("kept", `The work didn't start from this folder, so I left it as it is. It is on branch ${branch}.`, "warn");

    dir = fs.mkdtempSync(path.join(os.tmpdir(), "xode-back-"));
    const patch = path.join(dir, "changes.patch");
    // Written by git itself, so a file in another encoding comes through byte for byte.
    await git(["diff", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", `--output=${patch}`, copy, theirs], { cwd: top, timeoutMs: 60_000, what: "read the changes" });
    if (!fs.statSync(patch).size) { await forgetCopy(top, copy); return say("same", "Xode changed no files."); }
    const apply = (...more) => git(["apply", "--whitespace=nowarn", ...more, patch], { cwd: top, timeoutMs: 60_000, what: "bring the changes in" });
    const fits = await apply("--check").then(() => true, () => false);
    if (!fits) {
      out.line("Xode's changes don't fit on top of what you've changed since, so I left your folder as it is.");
      out.line(`They are on branch ${branch}. To put in what fits, with the rest in .rej files beside each file:`);
      return say("kept", `  git diff --binary ${copy.slice(0, 12)} ${remote}/${branch} | git apply --reject`);
    }
    await apply();
    out.line("Xode's changes are in your folder, on top of yours and not committed.");
    const stat = await git(["diff", "--stat", "--no-color", copy, theirs], { cwd: top }).then((r) => r.stdout.trimEnd(), () => "");
    for (const l of stat.split("\n")) if (l) out.note(l);
    return { state: "applied", branch };
  } catch (err) {
    return say("failed", `${err.message} Your folder is as it was; the work is on branch ${branch}.`, "warn");
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { bringOnTop };
