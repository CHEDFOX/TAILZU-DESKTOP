// Where a plan's work starts: the project's default branch on GitHub, or this folder as it is now, when it holds something the
// default branch doesn't. Asked as the plan gets its yes.
//
// Xode works on what GitHub has, so a folder's own work goes there as a copy first (copy.js), on a branch of its own that is taken
// away once the job has made its branch from it.

"use strict";

const { whatsHere, makeCopy, sendCopy, dropCopy, inWords } = require("./copy");

const NOT_STARTED = "Not started. /approve starts it.";

/** The files that stay on this computer, and why. */
function sayKept(left, out) {
  if (!left.length) return;
  out.line(`${left.length === 1 ? "One file stays" : `${left.length} files stay`} on this computer:`);
  for (const f of left.slice(0, 10)) out.note(`  ${f.path} (${f.why})`);
  if (left.length > 10) out.note(`  and ${left.length - 10} more`);
}

/**
 * Resolves null when the person would rather not start, else { from, copied, finish() }: from is the commit to start at ("" for the
 * default branch), copied whether it was made for this, and finish() is to be called once the server has answered.
 * o: { project (resolve.js), input, out, leaving() }
 */
async function startFrom({ project, input, out, leaving = () => false }) {
  const github = { from: "", copied: false, finish: async () => undefined };
  if (!project.repo || !project.remote || !project.top) return github;
  const base = project.defaultBranch || "main";
  const at = { top: project.top, remote: project.remote.name, base };

  let here;
  try { here = await whatsHere(at); } catch { return github; }
  if (!here.head || (!here.commits && !here.files.length)) return github;
  const have = inWords(here);

  /** The default branch, after what went wrong or can't be done. */
  async function instead(why) {
    out.warn(why);
    const a = await input.pick({ title: `Start from ${base} on GitHub instead, without what is in this folder?`, options: ["Yes", "No, don't start yet"] });
    if (a === 0 || (a === null && input.ended && !leaving())) return github;
    out.note(NOT_STARTED);
    return null;
  }

  if (here.problem) return instead(`You have ${have} here that ${base} on GitHub doesn't have. ${here.problem}`);
  const plain = here.pushed && !here.files.length;
  out.line("");
  if (!plain) out.note("Xode works on GitHub: a copy of this folder would go to a branch of its own there. Your files stay as they are.");
  const a = await input.pick({
    title: `${plain && here.branch ? `You're on ${here.branch}, with ${have}` : `You have ${have} here`} that ${base} on GitHub doesn't have. Start from this folder?`,
    options: ["Yes, from this folder as it is", `No, from ${base} on GitHub`, "Don't start yet"],
  });
  if (a === null && !leaving() && input.ended) { out.note(`Starting from ${base} on GitHub, without the ${have} here.`); return github; }
  if (a === 1) return github;
  if (a !== 0) { if (!leaving()) out.note(NOT_STARTED); return null; }
  if (plain) return { from: here.head, copied: false, finish: async () => undefined };

  let copy;
  let branch;
  try {
    copy = await makeCopy({ ...at, here });
    sayKept(copy.left, out);
    if (!copy.sha) return instead("Nothing here can go to GitHub.");
    branch = await sendCopy({ ...at, sha: copy.sha });
  } catch (err) {
    return instead(err.message);
  }
  return {
    from: copy.sha,
    copied: true,
    finish: async () => {
      if (!(await dropCopy({ ...at, branch }))) out.note(`The copy's branch, ${branch}, is still on GitHub. You can delete it.`);
    },
  };
}

module.exports = { startFrom, sayKept };
