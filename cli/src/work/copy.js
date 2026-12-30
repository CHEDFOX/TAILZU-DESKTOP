// A copy of the folder as it is now, for Xode to start from: what is committed here and not on GitHub, what is changed, and new
// files git doesn't ignore. It is built beside the folder, in an index of its own: no file, no branch and nothing staged is touched.
//
//   whatsHere(...)    how the folder differs from the project's default branch, in numbers, and whether it can be copied
//   makeTree(...)     the copy's files, as a git tree on top of the nearest commit GitHub has: { tree, parent, left }
//   makeCopy(...)     that tree as one commit: { sha, left }. The person's own commits stay here: one with a key in it that they took
//                     out again would carry the key along
//   sendCopy(...)     the commit to a branch of its own on GitHub, with their own git; dropCopy takes that branch away again
//
// `left`: the files that stay on this computer (util/keep.js), as [{ path, why }].

"use strict";

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { git } = require("../git/run");
const { keyName, keysIn, BIG } = require("../util/keep");

const FILES_MAX = 2000;
const refuse = (message, code = "no_copy") => Object.assign(new Error(message), { code });
const list = (stdout) => stdout.split("\0").filter(Boolean);
/** A path is a name here, never a pattern. */
const LITERAL = { GIT_LITERAL_PATHSPECS: "1" };

async function revOf(top, ref) {
  try { return (await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: top })).stdout.trim(); } catch { return ""; }
}
async function countOf(top, args) {
  return Number((await git(["rev-list", "--count", ...args], { cwd: top, what: "count your commits" })).stdout.trim()) || 0;
}
/** Does GitHub have this commit, as far as this folder knows? */
const onRemote = async (top, remote, sha) => (await countOf(top, [sha, "--not", `--remotes=${remote}`])) === 0;

/** The paths that are changed, staged or new here (git's ignored files left out). */
async function changedPaths(top) {
  const { stdout } = await git(["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"], { cwd: top, timeoutMs: 60_000, what: "read the folder's status" });
  return list(stdout).map((l) => l.slice(3));
}

/**
 * { head, branch, commits, files, pushed, problem }: commits are those not on the default branch, files the changed ones, pushed whether
 * GitHub has the folder's last commit. `problem` says why it can't be copied, "" when it can.
 */
async function whatsHere({ top, remote, base, fresh = true }) {
  const head = await revOf(top, "HEAD");
  const branch = await git(["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: top }).then((r) => r.stdout.trim(), () => "");
  const baseRef = `refs/remotes/${remote}/${base}`;
  // What GitHub has now; without a network, what this folder last saw.
  if (fresh && base) await git(["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${base}:${baseRef}`], { cwd: top, timeoutMs: 30_000 }).catch(() => undefined);
  const files = await changedPaths(top);
  if (!head) return { head, branch, commits: 0, files, pushed: false, problem: "Nothing is committed here yet." };
  const known = base && (await revOf(top, baseRef));
  const commits = await countOf(top, known ? [head, "--not", baseRef] : [head, "--not", `--remotes=${remote}`]);
  let problem = "";
  if (files.length > FILES_MAX) problem = `${files.length} files are new or changed here. Put the ones that shouldn't be shared in .gitignore first.`;
  else if ((await git(["ls-files", "--unmerged", "-z"], { cwd: top })).stdout) problem = "A merge isn't finished here. Finish it first.";
  return { head, branch, commits, files, pushed: await onRemote(top, remote, head), problem };
}

/** The nearest commit of this folder's history that GitHub has. */
async function parentOf(top, remote, base, head) {
  if (await onRemote(top, remote, head)) return head;
  const mine = (await git(["rev-list", "--first-parent", head, "--not", `--remotes=${remote}`], { cwd: top })).stdout.trim().split("\n").filter(Boolean);
  const before = mine.length ? await revOf(top, `${mine[mine.length - 1]}^`) : "";
  if (before && (await onRemote(top, remote, before))) return before;
  const shared = await git(["merge-base", head, `refs/remotes/${remote}/${base}`], { cwd: top }).then((r) => r.stdout.trim(), () => "");
  if (!shared) throw refuse("This folder's history and the one on GitHub have nothing in common.");
  return shared;
}

/** Why a file stays on this computer, or "". */
async function whyKept(top, parent, file) {
  if (file.includes("\ufffd")) return "xode can't read its name";
  if (keyName(file)) return "its name says it holds keys";
  let st;
  try { st = fs.lstatSync(path.join(top, file)); } catch { return ""; }
  if (st.isDirectory()) return "it is a repository of its own";
  if (!st.isFile()) return "";
  if (st.size > BIG) return "it is over 5 MB";
  const text = fs.readFileSync(path.join(top, file));
  if (text.includes(0)) return "";
  const keys = keysIn(text.toString("utf8"));
  if (!keys.length) return "";
  // A made-up key in a test that GitHub has already is not news.
  const was = await git(["show", `${parent}:${file}`], { cwd: top }).then((r) => r.stdout, () => "");
  return keys.every((k) => was.includes(k)) ? "" : "there seems to be a key in it";
}

/** The folder as a tree. `here`: what whatsHere said. */
async function makeTree({ top, remote, base, here }) {
  if (here.problem) throw refuse(here.problem);
  const parent = await parentOf(top, remote, base, here.head);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xode-copy-"));
  const index = path.join(dir, "index");
  const o = { cwd: top, timeoutMs: 120_000, env: { ...LITERAL, GIT_INDEX_FILE: index }, what: "copy the folder" };
  try {
    const own = path.resolve(top, (await git(["rev-parse", "--git-path", "index"], { cwd: top })).stdout.trim());
    if (fs.existsSync(own)) fs.copyFileSync(own, index);
    else await git(["read-tree", here.head], o);

    const left = new Map();
    for (const f of here.files) { const why = await whyKept(top, parent, f); if (why) left.set(f, why); }
    const take = here.files.filter((f) => !left.has(f));
    const taken = new Set(take);
    if (take.length) await git(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], { ...o, input: take.join("\0") + "\0" });

    // What the person's own commits changed goes along too, so it is looked at the same way.
    const all = list((await git(["diff-index", "--cached", "--name-only", "--no-renames", "-z", parent], o)).stdout);
    for (const f of all) if (!left.has(f) && !taken.has(f)) { const why = await whyKept(top, parent, f); if (why) left.set(f, why); }
    // What stays here is in the copy as GitHub has it, or not at all.
    const back = all.filter((f) => left.has(f));
    if (back.length) {
      const had = new Map(list((await git(["ls-tree", "-z", parent, "--", ...back], o)).stdout).filter((l) => !l.startsWith("040000")).map((l) => [l.slice(l.indexOf("\t") + 1), l]));
      await git(["update-index", "-z", "--index-info"], { ...o, input: back.map((f) => `${had.get(f) || `0 ${"0".repeat(40)}\t${f}`}\0`).join("") });
    }
    const tree = (await git(["write-tree"], o)).stdout.trim();
    const same = (await git(["rev-parse", `${parent}^{tree}`], { cwd: top })).stdout.trim() === tree;
    return { tree, parent, same, left: [...left].map(([p, why]) => ({ path: p, why })) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The person's name for a commit made here, or a plain one where git has none. */
async function whoFor(top) {
  try { await git(["var", "GIT_COMMITTER_IDENT"], { cwd: top }); return {}; } catch {
    const who = { NAME: "xode", EMAIL: "xode@localhost" };
    return Object.fromEntries(["AUTHOR", "COMMITTER"].flatMap((r) => Object.entries(who).map(([k, v]) => [`GIT_${r}_${k}`, v])));
  }
}

const refOf = (sha) => `refs/xode/copies/${sha.slice(0, 12)}`;

/** The copy as a commit. sha is "" when there is nothing in it that GitHub doesn't have. */
async function makeCopy(o) {
  const t = await makeTree(o);
  if (t.same) return { sha: "", left: t.left };
  const { stdout } = await git(["commit-tree", t.tree, "-p", t.parent, "-m", "Work from this folder that isn't on the default branch yet"], { cwd: o.top, env: await whoFor(o.top), what: "copy the folder" });
  const sha = stdout.trim();
  // A name of its own keeps git from cleaning it away before Xode's changes come back.
  await git(["update-ref", refOf(sha), sha], { cwd: o.top });
  return { sha, left: t.left };
}

/** Puts the copy on GitHub; resolves its branch there. */
async function sendCopy({ top, remote, sha }) {
  const branch = `xode-copy-${crypto.randomBytes(4).toString("hex")}`;
  await git(["push", "--quiet", remote, `${sha}:refs/heads/${branch}`], { cwd: top, timeoutMs: 300_000, what: "send the copy to GitHub" });
  return branch;
}

/** The copy's branch off GitHub again (the job has a branch of its own by then). Resolves whether it went. */
async function dropCopy({ top, remote, branch }) {
  try { await git(["push", "--quiet", "--no-verify", remote, `:refs/heads/${branch}`], { cwd: top, timeoutMs: 60_000 }); } catch { return false; }
  await git(["update-ref", "-d", `refs/remotes/${remote}/${branch}`], { cwd: top }).catch(() => undefined);
  return true;
}

/** Forgets a copy whose work has come back. */
const forgetCopy = (top, sha) => git(["update-ref", "-d", refOf(sha)], { cwd: top }).catch(() => undefined);

/** "2 commits and 3 changed files" */
function inWords({ commits, files }) {
  const n = (k, one, many) => (k ? `${k} ${k === 1 ? one : many}` : "");
  return [n(commits, "commit", "commits"), n(files.length, "changed file", "changed files")].filter(Boolean).join(" and ");
}

module.exports = { whatsHere, makeTree, makeCopy, sendCopy, dropCopy, forgetCopy, inWords, revOf, whoFor, whyKept, FILES_MAX };
