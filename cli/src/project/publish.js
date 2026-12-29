// A folder that isn't on GitHub yet: no git in it, no remote, or a remote somewhere else. Xode works on what GitHub has, so on a yes
// the folder is put there, as a private repository of the person's own account:
//
//   1. what would go is counted and what stays is named (util/keep.js), then asked once, with the name it gets
//   2. the repository is made on GitHub's own page, by the person (POST /v1/code/repos/new -> { url, name }), and shows up as a project
//   3. here: git where there is none, a first commit where there is none, a remote and a push with the person's own git. A folder that
//      already has a remote keeps it; ours goes beside it, named "xode"
//
// sendFirst() is the last step alone: a repository on GitHub that nothing was ever sent to (a push that failed the first time).

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { git, topOf } = require("../git/run");
const { addProject, connectLink, showLink, waitFor } = require("./connect");
const { XODE_REMOTE } = require("./remote");
const { revOf, whoFor, whyKept, FILES_MAX } = require("../work/copy");
const { sayKept } = require("../work/startFrom");
const { keyName } = require("../util/keep");

const cancelled = (message) => Object.assign(new Error(message), { code: "cancelled" });
const FIRST = "First commit";
/** What a folder with no .gitignore is given: made by tools, never written by the person. */
const IGNORE = ["node_modules/", "bower_components/", ".venv/", "venv/", "__pycache__/", ".next/", ".gradle/", ".DS_Store", "Thumbs.db", "*.log", ".env", ".env.*", "!.env.example"];

/** The person's home, or the top of a disk: never a project. */
function tooWide(dir, home = os.homedir()) {
  const here = fs.realpathSync(dir);
  let base = home;
  try { base = fs.realpathSync(home); } catch { /* no home folder */ }
  return here === path.parse(here).root || here === base || base.startsWith(here + path.sep);
}

/** A name GitHub takes, from the folder's (the server cuts it the same way). */
function repoName(text) {
  return (String(text).match(/[A-Za-z0-9]+/g) || []).join("-").toLowerCase().slice(0, 90).replace(/-+$/, "") || "my-project";
}
function freeName(name, taken) {
  for (let n = 1; ; n += 1) { const it = n === 1 ? name : `${name}-${n}`; if (!taken.has(it)) return it; }
}

/** The files of a folder with no git, as git would see them: asked of an empty repository somewhere else, so nothing is made here. */
async function filesOf(dir) {
  const away = fs.mkdtempSync(path.join(os.tmpdir(), "xode-look-"));
  try {
    await git(["init", "--quiet", "--bare", away], { cwd: dir, what: "look at the folder" });
    if (!fs.existsSync(path.join(dir, ".gitignore"))) {
      fs.mkdirSync(path.join(away, "info"), { recursive: true });
      fs.writeFileSync(path.join(away, "info", "exclude"), IGNORE.join("\n") + "\n");
    }
    const { stdout } = await git([`--git-dir=${away}`, `--work-tree=${dir}`, "-c", "core.bare=false", "ls-files", "--others", "--exclude-standard", "-z"], { cwd: dir, timeoutMs: 60_000, what: "look at the folder" });
    return stdout.split("\0").filter(Boolean);
  } finally {
    fs.rmSync(away, { recursive: true, force: true });
  }
}

/** The files that go and those that stay: { go, left }. */
async function sort(dir, files) {
  const go = [];
  const left = [];
  for (const f of files) {
    // "name/" is a repository inside this one.
    const why = f.endsWith("/") ? "it is a repository of its own" : await whyKept(dir, "HEAD", f);
    if (why) left.push({ path: f, why }); else go.push(f);
  }
  return { go, left };
}

/** Names of files that hold keys in any commit that would go. */
async function keysInHistory(top) {
  const { stdout } = await git(["log", "--format=", "--name-only", "-z", "--diff-filter=AM", "HEAD"], { cwd: top, timeoutMs: 60_000, what: "read the history" });
  return [...new Set(stdout.split("\0").map((f) => f.trim()).filter((f) => f && keyName(f)))];
}

/** Everything committed here, to GitHub's default branch. The address that worked is the remote's from now on. */
async function push({ top, remote, fullName, branch, addresses }) {
  // ssh would wait for a password nobody can type; the person's own way of running it is left as it is.
  const theirs = process.env.GIT_SSH_COMMAND || process.env.GIT_SSH || await git(["config", "--get", "core.sshCommand"], { cwd: top }).then((r) => r.stdout.trim(), () => "");
  const env = theirs ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" };
  const all = addresses || [`https://github.com/${fullName}.git`, `git@github.com:${fullName}.git`];
  let first = null;
  for (const url of all) {
    if (url) await git(["remote", "set-url", remote, url], { cwd: top, what: `set the address of ${remote}` });
    try {
      await git(["push", "--quiet", remote, `HEAD:refs/heads/${branch}`], { cwd: top, env, timeoutMs: 600_000, what: "send this folder to GitHub" });
      return;
    } catch (err) { first = first || err; }
  }
  if (all[0]) await git(["remote", "set-url", remote, all[0]], { cwd: top }).catch(() => undefined);
  throw Object.assign(new Error(`${first.message} Your folder is ready for it. If this computer isn't signed in to GitHub, sign in (gh auth login, or GitHub Desktop), then run xode here again.`), { exitCode: 1 });
}

/** The first commit of a folder that has none: the files that go. */
async function firstCommit(top, go) {
  await git(["update-index", "--add", "-z", "--stdin"], { cwd: top, timeoutMs: 300_000, input: go.join("\0") + "\0", what: "add your files" });
  await git(["commit", "--quiet", "-m", FIRST], { cwd: top, timeoutMs: 300_000, env: await whoFor(top), what: "make the first commit" });
}

/** Has nothing ever been sent to this GitHub repository, though the folder has work? */
async function nothingSent(top, remote) {
  const { stdout } = await git(["for-each-ref", "--count=1", `refs/remotes/${remote}`], { cwd: top });
  if (stdout.trim() || !(await revOf(top, "HEAD"))) return false;
  return git(["ls-remote", "--heads", remote], { cwd: top, timeoutMs: 30_000 }).then((r) => !r.stdout.trim(), () => false);
}

/** The project read again, now that there is something in it. */
const readAgain = (client, id) => client.post(`/v1/code/projects/${encodeURIComponent(id)}/brain`, { mode: "full" }).catch((err) => { if (err.code === "signed_out") throw err; });

/** A repository on GitHub with nothing in it: this folder's commits go there on a yes. Resolves whether they went. */
async function sendFirst({ top, remote, project, client, input, out }) {
  if (!(await nothingSent(top, remote.name))) return false;
  const a = await input.pick({ title: `${project.fullName} is empty on GitHub. Send this folder's commits there?`, options: ["Yes", "No"] });
  if (a !== 0) return false;
  await push({ top, remote: remote.name, branch: project.defaultBranch || "main", addresses: [""] });
  await readAgain(client, project.id);
  out.good(`Sent to ${project.fullName}.`);
  return true;
}

/** GitHub connected to Xode, first of all: without it the new repository can't be seen. */
async function connected({ client, input, out, pollMs, platform, waitMs }) {
  const now = () => client.get("/v1/code/github").catch((err) => { if (err.code === "signed_out") throw err; return null; });
  const gh = await now();
  if (gh && gh.connected) return;
  const link = await connectLink(client);
  if (!link) throw new Error("Connect GitHub in X0 Bot first (Code, then add a project), then run xode again.");
  out.line("First, connect GitHub to Xode:");
  await showLink({ link, input, out, platform });
  await waitFor({ input, out, pollMs, waitMs, shown: "GitHub", look: async () => { const g = await now(); return g && g.connected ? g : null; }, done: () => "GitHub is connected." });
}

/**
 * Puts the folder on GitHub. Resolves { project, top }, or throws a sentence ({ code: "cancelled" } when the person said no).
 * o: { cwd, top (null with no git), remote (where it is now, if anywhere), client, input, out, pollMs, platform, waitMs, home }
 */
async function publish(o) {
  const { client, input, out, pollMs, platform, waitMs } = o;
  const dir = o.top || fs.realpathSync(o.cwd);
  if (!o.top && tooWide(dir, o.home)) throw Object.assign(new Error("This isn't a project's folder: cd into the project, then run xode."), { exitCode: 2 });

  const commits = !!o.top && !!(await revOf(dir, "HEAD"));
  const files = commits ? [] : o.top ? (await git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: dir, timeoutMs: 60_000, what: "look at the folder" })).stdout.split("\0").filter(Boolean) : await filesOf(dir);
  if (files.length > FILES_MAX * 5) throw new Error(`There are ${files.length} files here. Put the ones that aren't yours in .gitignore, then run xode again.`);
  const { go, left } = await sort(dir, [...new Set(files)]);

  out.line(o.remote ? "This folder's repository isn't on GitHub, and Xode works on GitHub." : "This folder isn't on GitHub yet, and Xode works on GitHub.");
  const keys = commits ? await keysInHistory(dir) : [];
  if (commits) out.note("All its commits on this branch would go there.");
  else out.note(go.length ? `${go.length} file${go.length === 1 ? "" : "s"} would go there.` : "It is empty: it would start with a README.");
  sayKept(left, out);
  if (keys.length) out.warn(`Its commits hold files that look like keys: ${keys.slice(0, 5).join(", ")}${keys.length > 5 ? ` and ${keys.length - 5} more` : ""}. They would go too.`);

  const { projects } = await client.get("/v1/code/projects");
  const repos = await client.get("/v1/code/repos", { timeoutMs: 20_000 }).then((r) => r.repos || [], (err) => { if (err.code === "signed_out") throw err; return []; });
  const nameOf = (x) => String((x && x.fullName) || "").toLowerCase().split("/").pop();
  const before = new Set([...(projects || []), ...repos].map((x) => String((x && x.fullName) || "").toLowerCase()));
  let name = freeName(repoName(path.basename(dir)), new Set([...before].map((x) => x.split("/").pop())));
  const a = await input.pick({ title: `Put it on GitHub as a private repository called ${name}?`, options: ["Yes", "Yes, under another name", "No"] });
  if (a === 1) {
    const typed = await input.ask("Its name: ");
    if (typed === null || !typed.trim()) throw cancelled("Nothing was made.");
    name = repoName(typed);
  } else if (a !== 0) throw Object.assign(cancelled("Nothing was made. Run xode again when you want to."), a === null ? { code: "refused", exitCode: 2 } : {});

  await connected({ client, input, out, pollMs, platform, waitMs });
  const made = await client.post("/v1/code/repos/new", { name, visibility: "private" });
  if (!made || typeof made.url !== "string" || typeof made.name !== "string") throw new Error("Xode couldn't start a new repository. Make one on GitHub, then run xode again.");
  out.line("Say yes to it on GitHub:");
  await showLink({ link: made.url, input, out, platform });
  const isIt = (x) => x && nameOf(x) === made.name.toLowerCase() && !before.has(String(x.fullName).toLowerCase());
  const project = await waitFor({
    input, out, pollMs, waitMs, shown: made.name,
    look: async (round, signal) => {
      const r = await client.get("/v1/code/projects", { signal }).catch((err) => { if (err.code === "signed_out") throw err; return null; });
      const p = ((r && r.projects) || []).find((x) => isIt(x) && typeof x.id === "string");
      if (p || round % 4) return p || null;
      const seen = await client.get("/v1/code/repos", { timeoutMs: 20_000 }).then((s) => (s.repos || []).find((x) => isIt(x) && Number.isInteger(x.id)), () => null);
      return seen ? addProject(client, seen) : null;
    },
    done: (p) => `${p.fullName} is made.`,
  });

  if (!o.top) {
    await git(["init", "--quiet"], { cwd: dir, what: "start a repository here" });
    await git(["symbolic-ref", "HEAD", `refs/heads/${project.defaultBranch || "main"}`], { cwd: dir });
  }
  const top = (await topOf(dir)) || dir;
  if (!commits) {
    const ignore = path.join(top, ".gitignore");
    if (!o.top && !fs.existsSync(ignore)) { fs.writeFileSync(ignore, IGNORE.join("\n") + "\n"); go.push(".gitignore"); out.note("Added a .gitignore, so keys and what tools leave behind stay out."); }
    if (!go.some((f) => f !== ".gitignore")) go.push(readme(top));
    await firstCommit(top, go);
  }
  const remote = o.remote ? XODE_REMOTE : "origin";
  await git(["remote", "add", remote, `https://github.com/${project.fullName}.git`], { cwd: top, what: "add GitHub to this folder" });
  await push({ top, remote, fullName: project.fullName, branch: project.defaultBranch || "main" });
  await readAgain(client, project.id);
  out.good(`This folder is on GitHub: ${project.fullName}`);
  return { project, top };
}

/** A folder with nothing of its own starts with a README. */
function readme(top) {
  const file = path.join(top, "README.md");
  if (!fs.existsSync(file)) fs.writeFileSync(file, `# ${path.basename(top)}\n`);
  return "README.md";
}

module.exports = { publish, sendFirst, repoName, tooWide };
