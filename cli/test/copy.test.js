"use strict";

// A job that starts from the folder as it is: what the folder holds that GitHub doesn't, the copy that goes there (and what never does),
// the branch taken away again, and Xode's changes coming back on top. Real git, in temporary folders (gitFixture.js).

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { createFakeServer, defaultScript, PROJECT_ID } = require("./fakeServer");
const { runCli, tempHome } = require("./runCli");
const { git } = require("./gitFixture");
const { createFileStore } = require("../src/auth/fileStore");
const { keyName, keysIn } = require("../src/util/keep");
const { whatsHere, makeTree, makeCopy, sendCopy, dropCopy } = require("../src/work/copy");
const { bringOnTop } = require("../src/work/bringOnTop");
const { folderNote } = require("../src/chat/folderNote");

const FAKE = "xdt_fake_copy_test_token_abcdefghijk";
const BRANCH = "xode/fix-cart-rounding";
const SHORT = defaultScript().filter((s) => !s.question).map((s) => (s.done ? { done: { text: "Rounded once." } } : s)).filter((s) => !s.pr);
// Made here, so nothing in this file reads like a key.
const MADE_UP = ["ghp", "a1B2c3D4e5F6g7H8i9J0".repeat(2)].join("_");

const sha = (dir, ref) => git(dir, "rev-parse", ref).trim();
const put = (dir, f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
const branches = (bare) => git(bare, "for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n");
const silent = () => { const said = []; const say = (t) => said.push(t); return { said, line: say, note: say, warn: say, good: say }; };

/** A folder with a commit of the person's own, a changed file, a staged new one, an unstaged new one, a deleted one, and files with keys. */
function busy(home) {
  const w = home.work;
  git(w, "config", "user.name", "Ana");
  git(w, "config", "user.email", "ana@example.com");
  put(w, "src/mine.ts", "export const mine = 1;\n");
  put(w, "old.txt", "old\n");
  git(w, "add", "-A");
  git(w, "commit", "-q", "-m", "Mine");
  fs.rmSync(path.join(w, "old.txt"));
  put(w, "README.md", "# storefront\n\nMy own words.\n");
  put(w, "src/staged.ts", "export const staged = 1;\n");
  git(w, "add", "src/staged.ts");
  put(w, "src/a name with spaces é.ts", "export {};\n");
  put(w, ".env", "SHOP_PASSWORD=hunter2\n");
  put(w, "src/config.ts", `export const key = "${MADE_UP}";\n`);
  put(w, "big.bin", Buffer.alloc(6 * 1024 * 1024, 1));
  return { status: git(w, "status", "--porcelain"), head: sha(w, "HEAD") };
}

test("what stays: names and texts that hold keys, and the examples that don't", () => {
  for (const f of [".env", "app/.env.local", "certs/site.pem", "id_rsa", "a/credentials.json", "client_secret_12.json", "secrets.yaml", "release.keystore", ".netrc"]) assert.ok(keyName(f), f);
  for (const f of [".env.example", "src/env.ts", "keys.md", "src/key.ts", "package.json", "credentials.ts", "monkey.txt"]) assert.ok(!keyName(f), f);
  assert.deepStrictEqual(keysIn(`token: ${MADE_UP}`), [MADE_UP]);
  assert.deepStrictEqual(keysIn('const apiKey = process.env.API_KEY; // api_key = "your-key-goes-here-please-ok"'), []);
});

test("the copy: everything that is new here, without what holds keys or is too big; the folder is not touched", async () => {
  const home = tempHome();
  try {
    const before = busy(home);
    const at = { top: home.work, remote: "origin", base: "main" };
    const here = await whatsHere(at);
    assert.strictEqual(here.commits, 1);
    assert.strictEqual(here.pushed, false);
    assert.strictEqual(here.problem, "");
    const { sha: copy, left } = await makeCopy({ ...at, here });
    assert.deepStrictEqual(left.map((f) => f.path).sort(), [".env", "big.bin", "src/config.ts"]);
    const files = git(home.work, "-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", copy).trim().split("\n");
    assert.ok(files.includes("src/mine.ts") && files.includes("src/staged.ts") && files.includes("src/a name with spaces é.ts"), files.join());
    assert.ok(!files.includes("old.txt"));
    for (const f of [".env", "big.bin", "src/config.ts"]) assert.ok(!files.includes(f), f);
    assert.strictEqual(git(home.work, "show", `${copy}:README.md`), "# storefront\n\nMy own words.\n");
    // One commit on what GitHub has: the person's own commits stay here.
    assert.strictEqual(sha(home.work, `${copy}^`), sha(home.repos.bare, "main"));
    assert.strictEqual(git(home.work, "status", "--porcelain"), before.status);
    assert.strictEqual(sha(home.work, "HEAD"), before.head);

    const branch = await sendCopy({ ...at, sha: copy });
    assert.strictEqual(sha(home.repos.bare, branch), copy);
    assert.strictEqual(await dropCopy({ ...at, branch }), true);
    assert.deepStrictEqual(branches(home.repos.bare).sort(), ["main", BRANCH]);
  } finally {
    home.cleanup();
  }
});

test("a key in a commit of theirs, taken out again since, does not go along; one that GitHub has already is not news", async () => {
  const home = tempHome();
  try {
    const w = home.work;
    // GitHub's own copy has a made-up key in a test.
    put(home.repos.seed, "test/fixture.ts", `const k = "${MADE_UP}";\n`);
    git(home.repos.seed, "add", "-A");
    git(home.repos.seed, "commit", "-q", "-m", "Fixture");
    git(home.repos.seed, "push", "-q", "origin", "main");
    git(w, "pull", "-q", "--ff-only");
    put(w, "test/fixture.ts", `const k = "${MADE_UP}";\nconst more = 1;\n`);
    put(w, "leak.ts", `const k = "${MADE_UP.replace("a1", "z9")}";\n`);
    git(w, "add", "-A");
    git(w, "commit", "-q", "-m", "Oops");
    put(w, "leak.ts", "const k = process.env.K;\n");
    git(w, "commit", "-q", "-am", "Out again");
    const at = { top: w, remote: "origin", base: "main" };
    const { sha: copy, left } = await makeCopy({ ...at, here: await whatsHere(at) });
    assert.deepStrictEqual(left, []);
    assert.match(git(w, "show", `${copy}:test/fixture.ts`), /more = 1/);
    const sent = git(w, "log", "-p", "--format=", copy, "--not", "--remotes=origin");
    assert.ok(!sent.includes("z9B2"), "the key they took out would have gone with their commits");
  } finally {
    home.cleanup();
  }
});

test("a merge half done, and a folder full of files git should ignore, are said and not copied", async () => {
  const home = tempHome();
  try {
    const at = { top: home.work, remote: "origin", base: "main" };
    for (let i = 0; i < 2001; i += 1) put(home.work, `junk/${i}.txt`, "x");
    const many = await whatsHere(at);
    assert.match(many.problem, /2001 files are new or changed here\. Put the ones that shouldn't be shared in \.gitignore first\./);
    await assert.rejects(makeTree({ ...at, here: many }), /\.gitignore/);
    fs.rmSync(path.join(home.work, "junk"), { recursive: true });

    put(home.work, "README.md", "one\n");
    git(home.work, "commit", "-q", "-am", "One");
    git(home.work, "switch", "-q", "-c", "other", "HEAD~1");
    put(home.work, "README.md", "two\n");
    git(home.work, "commit", "-q", "-am", "Two");
    assert.throws(() => git(home.work, "merge", "-q", "main"));
    assert.match((await whatsHere(at)).problem, /A merge isn't finished here/);
  } finally {
    home.cleanup();
  }
});

/** The job's branch on "GitHub", made at the copy, with a commit of Xode's. */
function jobOn(home, copy, files, branch = BRANCH) {
  const seed = home.repos.seed;
  git(seed, "fetch", "-q", "origin");
  git(seed, "switch", "-q", "--detach", copy);
  for (const [f, text] of Object.entries(files)) { if (text === null) fs.rmSync(path.join(seed, f)); else put(seed, f, text); }
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "Xode's");
  git(seed, "push", "-q", "--force", "origin", `HEAD:refs/heads/${branch}`);
  git(seed, "switch", "-q", "main");
}

test("the way back: Xode's changes on top of the folder's, uncommitted, the person's own later ones kept; all or nothing", async () => {
  const home = tempHome();
  try {
    busy(home);
    const w = home.work;
    const at = { top: w, remote: "origin", base: "main" };
    const { sha: copy } = await makeCopy({ ...at, here: await whatsHere(at) });
    await sendCopy({ ...at, sha: copy });
    const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    jobOn(home, copy, { "src/mine.ts": "export const mine = 2;\n", "src/new.ts": "export const n = 1;\n", "src/staged.ts": null, "menu.txt": latin, "logo.bin": Buffer.from([0, 1, 2, 250, 0]) });
    const head = sha(w, "HEAD");
    // They went on working meanwhile.
    put(w, "README.md", "# storefront\n\nMy own words, and more.\n");

    const out = silent();
    assert.strictEqual((await bringOnTop({ top: w, remote: "origin", branch: BRANCH, copy, out })).state, "applied", out.said.join("\n"));
    assert.strictEqual(fs.readFileSync(path.join(w, "src/mine.ts"), "utf8"), "export const mine = 2;\n");
    assert.strictEqual(fs.readFileSync(path.join(w, "src/new.ts"), "utf8"), "export const n = 1;\n");
    assert.ok(!fs.existsSync(path.join(w, "src/staged.ts")));
    assert.deepStrictEqual(fs.readFileSync(path.join(w, "menu.txt")), latin);
    assert.deepStrictEqual(fs.readFileSync(path.join(w, "logo.bin")), Buffer.from([0, 1, 2, 250, 0]));
    assert.match(fs.readFileSync(path.join(w, "README.md"), "utf8"), /and more/);
    assert.strictEqual(fs.readFileSync(path.join(w, ".env"), "utf8"), "SHOP_PASSWORD=hunter2\n");
    assert.strictEqual(sha(w, "HEAD"), head);
    assert.strictEqual(git(w, "rev-parse", "--abbrev-ref", "HEAD").trim(), "main");
    assert.ok(out.said.includes("Xode's changes are in your folder, on top of yours and not committed."));
    assert.ok(out.said.some((l) => /src\/new\.ts/.test(l)));

    // The same line changed on both sides: nothing at all is put in, not even the file that would fit.
    const { sha: second } = await makeCopy({ ...at, here: await whatsHere(at) });
    await sendCopy({ ...at, sha: second });
    jobOn(home, second, { "src/mine.ts": "export const mine = 3;\n", "src/other.ts": "export {};\n" });
    put(w, "src/mine.ts", "export const mine = 99;\n");
    const no = silent();
    assert.strictEqual((await bringOnTop({ top: w, remote: "origin", branch: BRANCH, copy: second, out: no })).state, "kept");
    assert.strictEqual(fs.readFileSync(path.join(w, "src/mine.ts"), "utf8"), "export const mine = 99;\n");
    assert.ok(!fs.existsSync(path.join(w, "src/other.ts")));
    const cmd = no.said.find((l) => l.startsWith("  git diff"));
    assert.strictEqual(cmd, `  git diff --binary ${second.slice(0, 12)} origin/${BRANCH} | git apply --reject`);
    // The command it gives does what it says.
    assert.throws(() => require("child_process").execSync(cmd, { cwd: w, stdio: "pipe" }));
    assert.ok(fs.existsSync(path.join(w, "src/other.ts")) && fs.existsSync(path.join(w, "src/mine.ts.rej")));
  } finally {
    home.cleanup();
  }
});

test("a branch that did not grow out of the copy is never put on the folder: it would take the person's own work out", async () => {
  const home = tempHome();
  try {
    busy(home);
    const at = { top: home.work, remote: "origin", base: "main" };
    const { sha: copy } = await makeCopy({ ...at, here: await whatsHere(at) });
    const out = silent();
    // The fixture's work branch starts at main.
    assert.strictEqual((await bringOnTop({ top: home.work, remote: "origin", branch: BRANCH, copy, out })).state, "kept");
    assert.match(out.said[0], /didn't start from this folder/);
    assert.ok(fs.existsSync(path.join(home.work, "src/mine.ts")));
  } finally {
    home.cleanup();
  }
});

test("what the chat is told: the files and their changes, keys left out, nothing when the folder is as GitHub has it", async () => {
  const home = tempHome();
  try {
    const project = { top: home.work, repo: {}, remote: { name: "origin" }, defaultBranch: "main" };
    assert.strictEqual(await folderNote({ project }), null);
    busy(home);
    const note = await folderNote({ project });
    assert.match(note.text, /^In my folder and not on main yet:\n/);
    assert.match(note.text, /^A\tsrc\/mine\.ts$/m);
    assert.match(note.text, /^\+My own words\.$/m);
    assert.ok(!note.text.includes("hunter2") && !note.text.includes(MADE_UP) && !note.text.includes(".env"));
    assert.strictEqual((await folderNote({ project })).id, note.id);
    put(home.work, "more.txt", "more\n");
    assert.notStrictEqual((await folderNote({ project })).id, note.id);
  } finally {
    home.cleanup();
  }
});

// ------------------------------------------------------------------ the whole way, at the prompt

async function setup(opts = {}) {
  const home = tempHome();
  const started = [];
  const server = await createFakeServer({
    script: SHORT, stepMs: 20,
    onStart: (from) => { started.push(from); if (from) jobOn(home, from, { "src/new.ts": "export const n = 1;\n" }); },
    ...opts,
  });
  server.addToken(FAKE);
  await createFileStore({ XDG_CONFIG_HOME: home.config }).set(new URL(server.url).host, FAKE);
  return { server, home, started, close: async () => { await server.close(); home.cleanup(); } };
}
const approveOf = (t) => t.server.calls.filter((c) => c.path === `/v1/bots/code/flow/${PROJECT_ID}/approve`).map((c) => c.body);

test("a yes to this folder: the job starts from the copy, its branch goes away again, and the work lands on top", async () => {
  const t = await setup();
  try {
    busy(t.home);
    const run = runCli(["fix the cart rounding"], { server: t.server, home: t.home, env: { XODE_RUNNER: "0" } });
    await run.waitFor("Start this plan?");
    run.type("y");
    await run.waitFor("Start from this folder?");
    run.type("1");
    run.end();
    const r = await run.done;
    assert.strictEqual(r.code, 0, r.all);
    assert.match(r.stdout, /You have 1 commit and \d changed files here that main on GitHub doesn't have\./);
    assert.match(r.stdout, /3 files stay on this computer:/);
    assert.match(r.stdout, /\.env \(its name says it holds keys\)/);
    const [body] = approveOf(t);
    assert.match(body.from, /^[0-9a-f]{40}$/);
    assert.deepStrictEqual(t.started, [body.from]);
    assert.deepStrictEqual(branches(t.home.repos.bare).sort(), ["main", BRANCH], "the copy's branch is gone");
    assert.match(r.stdout, /Xode's changes are in your folder, on top of yours and not committed\./);
    assert.ok(fs.existsSync(path.join(t.home.work, "src/new.ts")));
    assert.strictEqual(git(t.home.work, "rev-parse", "--abbrev-ref", "HEAD").trim(), "main");
    // What Xode was told with the words.
    const say = t.server.calls.find((c) => c.path.endsWith("/say"));
    assert.match(say.body.text, /^fix the cart rounding\n\nIn my folder and not on main yet:/);

    // /diff shows Xode's changes only.
    const d = runCli([], { server: t.server, home: t.home, env: { XODE_RUNNER: "0" } });
    await d.waitFor("Xode · ana/storefront");
    d.type("/diff");
    await d.waitFor("against the folder it started from");
    d.end();
    const shown = (await d.done).stdout;
    assert.match(shown, /src\/new\.ts/);
    assert.ok(!shown.includes("src/mine.ts"));
  } finally {
    await t.close();
  }
});

test("no, or not yet: main on GitHub, or nothing at all; and nothing of the folder leaves it", async () => {
  const t = await setup();
  try {
    busy(t.home);
    const run = runCli(["fix the cart rounding"], { server: t.server, home: t.home, env: { XODE_RUNNER: "0" } });
    await run.waitFor("Start this plan?");
    run.type("y");
    await run.waitFor("Start from this folder?");
    run.type("3");
    await run.waitFor("Not started. /approve starts it.");
    assert.deepStrictEqual(approveOf(t), []);
    run.type("/approve");
    await run.waitForNext("Start from this folder?");
    run.type("2");
    run.end();
    const r = await run.done;
    assert.strictEqual(r.code, 0, r.all);
    assert.deepStrictEqual(Object.keys(approveOf(t)[0]).sort(), ["thread", "v"]);
    assert.deepStrictEqual(t.started, [""]);
    assert.deepStrictEqual(branches(t.home.repos.bare).sort(), ["main", BRANCH]);
  } finally {
    await t.close();
  }
});

test("a copy GitHub won't take: said, and main offered instead", async () => {
  const t = await setup();
  try {
    busy(t.home);
    // The person's own check before a push says no. It is theirs, so it is kept.
    put(t.home.work, ".git/hooks/pre-push", "#!/bin/sh\necho 'lint failed' >&2\nexit 1\n");
    fs.chmodSync(path.join(t.home.work, ".git/hooks/pre-push"), 0o755);
    const run = runCli(["fix the cart rounding"], { server: t.server, home: t.home, env: { XODE_RUNNER: "0" } });
    await run.waitFor("Start this plan?");
    run.type("y");
    await run.waitFor("Start from this folder?");
    run.type("1");
    await run.waitFor("Start from main on GitHub instead, without what is in this folder?");
    assert.match(run.output, /git couldn't send the copy to GitHub: lint failed\./);
    run.type("2");
    await run.waitFor("Not started.");
    run.end();
    await run.done;
    assert.deepStrictEqual(t.started, []);
  } finally {
    await t.close();
  }
});

test("a branch of theirs that is on GitHub already needs no copy: the job starts at its last commit, and the folder goes to Xode's branch", async () => {
  const t = await setup();
  try {
    const w = t.home.work;
    git(w, "switch", "-q", "-c", "feature/login");
    put(w, "login.ts", "export {};\n");
    git(w, "add", "-A");
    git(w, "commit", "-q", "-m", "Login");
    git(w, "push", "-q", "origin", "feature/login");
    const run = runCli(["fix the cart rounding"], { server: t.server, home: t.home, env: { XODE_RUNNER: "0" } });
    await run.waitFor("Start this plan?");
    run.type("y");
    await run.waitFor("You're on feature/login, with 1 commit that main on GitHub doesn't have. Start from this folder?");
    run.type("y");
    run.end();
    const r = await run.done;
    assert.strictEqual(r.code, 0, r.all);
    assert.deepStrictEqual(t.started, [sha(w, "feature/login")]);
    assert.match(r.stdout, new RegExp(`Switched to ${BRANCH}, with Xode's changes\\.`));
    assert.ok(fs.existsSync(path.join(w, "login.ts")) && fs.existsSync(path.join(w, "src/new.ts")));
  } finally {
    await t.close();
  }
});
