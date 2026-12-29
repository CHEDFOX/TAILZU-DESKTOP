"use strict";

// A folder that isn't on GitHub: put there as a private repository on a yes, with what holds keys staying here. Real git, in temporary
// folders; "GitHub" is a folder of bare repositories that https://github.com/ is sent to (gitFixture.js).

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { createFakeServer, PROJECT_ID } = require("./fakeServer");
const { runCli, tempHome } = require("./runCli");
const { git } = require("./gitFixture");
const { createFileStore } = require("../src/auth/fileStore");
const { repoName, tooWide } = require("../src/project/publish");

const FAKE = "xdt_fake_publish_test_token_abcdefgh";
const put = (dir, f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
const filesOn = (bare) => git(bare, "ls-tree", "-r", "--name-only", "main").trim().split("\n").sort();

async function setup({ connected = true, makes = true, ...opts } = {}) {
  const home = tempHome();
  const bareOf = (name) => path.join(home.repos.remotes, "ana", `${name}.git`);
  const server = await createFakeServer({
    projects: [], github: { configured: true, connected, installations: [] },
    // The person's yes on GitHub's page: an empty repository, and the project of it.
    onNewRepo: (name) => { if (makes) git(home.root, "init", "-q", "--bare", "-b", "main", bareOf(name)); return { fullName: `ana/${name}` }; },
    ...opts,
  });
  server.addToken(FAKE);
  await createFileStore({ XDG_CONFIG_HOME: home.config }).set(new URL(server.url).host, FAKE);
  fs.writeFileSync(path.join(home.root, ".gitconfig"), `[url "${home.repos.remotes}/"]\n\tinsteadOf = https://github.com/\n[core]\n\tsshCommand = false\n`);
  const dir = path.join(home.root, "My Shop!");
  fs.mkdirSync(dir);
  const go = (args = [], o = {}) => runCli(args, { server, home, cwd: dir, env: { XODE_RUNNER: "0", GIT_CONFIG_NOSYSTEM: "1" }, ...o });
  return { server, home, dir, bareOf, go, close: async () => { await server.close(); home.cleanup(); } };
}
const made = (t) => t.server.calls.filter((c) => c.path === "/v1/code/repos/new").map((c) => c.body);

test("a folder's name as GitHub takes it, and folders that are never a project", () => {
  assert.strictEqual(repoName("My Shop!"), "my-shop");
  assert.strictEqual(repoName("दुकान"), "my-project");
  assert.strictEqual(repoName("x".repeat(300)).length, 90);
  assert.strictEqual(tooWide("/"), true);
  const home = tempHome();
  try {
    assert.strictEqual(tooWide(home.root, home.root), true);
    assert.strictEqual(tooWide(path.dirname(home.root), home.root), true);
    assert.strictEqual(tooWide(home.plain, home.root), false);
  } finally { home.cleanup(); }
});

test("no git at all: a yes makes the repository, the first commit and the push; keys and what tools leave stay here", async () => {
  const t = await setup();
  try {
    put(t.dir, "index.html", "<h1>Shop</h1>\n");
    put(t.dir, "src/app.js", "console.log(1);\n");
    put(t.dir, "node_modules/x/index.js", "x\n");
    put(t.dir, ".env", "PASSWORD=hunter2\n");
    put(t.dir, "certs/site.pem", "made up\n");
    const run = t.go();
    await run.waitFor("Put it on GitHub as a private repository called my-shop?");
    assert.match(run.output, /This folder isn't on GitHub yet, and Xode works on GitHub\./);
    assert.match(run.output, /2 files would go there\./);
    assert.match(run.output, /One file stays on this computer:\n {2}certs\/site\.pem \(its name says it holds keys\)/);
    assert.ok(!fs.existsSync(path.join(t.dir, ".git")), "nothing is made before the yes");
    run.type("y");
    await run.waitFor("This folder is on GitHub: ana/my-shop");
    await run.waitFor("Xode · ana/my-shop");
    run.end();
    const r = await run.done;
    assert.strictEqual(r.code, 0, r.all);
    assert.deepStrictEqual(made(t), [{ name: "my-shop", visibility: "private" }]);
    assert.match(r.stdout, /https:\/\/github\.com\/login\/oauth\/authorize/);
    assert.deepStrictEqual(filesOn(t.bareOf("my-shop")), [".gitignore", "index.html", "src/app.js"]);
    assert.strictEqual(git(t.dir, "config", "remote.origin.url").trim(), "https://github.com/ana/my-shop.git");
    assert.strictEqual(git(t.dir, "rev-parse", "--abbrev-ref", "HEAD").trim(), "main");
    // Read again, now that there is something in it.
    assert.deepStrictEqual(t.server.calls.find((c) => c.path === `/v1/code/projects/${PROJECT_ID}/brain`).body, { mode: "full" });
    // The next time it is a project like any other.
    const again = t.go();
    await again.waitFor("Xode · ana/my-shop");
    again.end();
    assert.ok(!(await again.done).stdout.includes("Put it on GitHub"));
  } finally {
    await t.close();
  }
});

test("no: nothing is made, here or on GitHub", async () => {
  const t = await setup();
  try {
    put(t.dir, "index.html", "x\n");
    const run = t.go();
    await run.waitFor("Put it on GitHub");
    run.type("3");
    run.end();
    const r = await run.done;
    assert.strictEqual(r.code, 0, r.all);
    assert.match(r.stdout, /Nothing was made\./);
    assert.deepStrictEqual(made(t), []);
    assert.deepStrictEqual(fs.readdirSync(t.dir), ["index.html"]);
  } finally {
    await t.close();
  }
});

test("an empty folder starts with a README, under the name they give; GitHub is connected first where it isn't", async () => {
  const t = await setup({ connected: false });
  try {
    const run = t.go();
    await run.waitFor("Put it on GitHub");
    assert.match(run.output, /It is empty: it would start with a README\./);
    run.type("2");
    await run.waitFor("Its name:");
    run.type("Corner Shop");
    await run.waitFor("Waiting for GitHub to show up in Xode");
    assert.ok(run.output.includes(t.server.options.installUrl));
    assert.deepStrictEqual(made(t), []);
    t.server.options.github = { configured: true, connected: true, installations: [] };
    await run.waitFor("This folder is on GitHub: ana/corner-shop");
    run.end();
    assert.strictEqual((await run.done).code, 0);
    assert.deepStrictEqual(filesOn(t.bareOf("corner-shop")), [".gitignore", "README.md"]);
  } finally {
    await t.close();
  }
});

test("a repository on GitLab keeps its remote; GitHub goes beside it, with every commit, and is used from then on", async () => {
  const t = await setup();
  try {
    const w = t.home.work;
    git(w, "remote", "set-url", "origin", "git@gitlab.com:ana/storefront.git");
    const run = t.go([], { cwd: w });
    await run.waitFor("Put it on GitHub as a private repository called work?");
    assert.match(run.output, /This folder's repository isn't on GitHub/);
    assert.match(run.output, /All its commits on this branch would go there\./);
    run.type("y");
    await run.waitFor("Xode · ana/work");
    run.end();
    const r = await run.done;
    assert.strictEqual(r.code, 0, r.all);
    assert.strictEqual(git(w, "config", "remote.origin.url").trim(), "git@gitlab.com:ana/storefront.git");
    assert.strictEqual(git(t.bareOf("work"), "rev-parse", "main").trim(), git(w, "rev-parse", "HEAD").trim());
  } finally {
    await t.close();
  }
});

test("commits that hold a file of keys are said before the question, even when it is gone since", async () => {
  const t = await setup();
  try {
    git(t.dir, "init", "-q", "-b", "main");
    put(t.dir, ".env", "PASSWORD=hunter2\n");
    git(t.dir, "add", "-Af");
    git(t.dir, "commit", "-q", "-m", "One");
    git(t.dir, "rm", "-q", ".env");
    git(t.dir, "commit", "-q", "--allow-empty", "-m", "Two");
    const run = t.go();
    await run.waitFor("Put it on GitHub");
    assert.match(run.output, /Its commits hold files that look like keys: \.env\. They would go too\./);
    run.type("n");
    run.end();
    await run.done;
    assert.deepStrictEqual(made(t), []);
  } finally {
    await t.close();
  }
});

test("a push that fails says what to do, and the next run sends the folder", async () => {
  const t = await setup({ makes: false });
  try {
    put(t.dir, "index.html", "x\n");
    const run = t.go();
    await run.waitFor("Put it on GitHub");
    run.type("y");
    const r = await run.done;
    assert.strictEqual(r.code, 1, r.all);
    assert.match(r.stderr, /git couldn't send this folder to GitHub: .*sign in \(gh auth login, or GitHub Desktop\), then run xode here again\./);
    assert.strictEqual(git(t.dir, "log", "--format=%s").trim(), "First commit");

    git(t.home.root, "init", "-q", "--bare", "-b", "main", t.bareOf("my-shop"));
    const again = t.go();
    await again.waitFor("ana/my-shop is empty on GitHub. Send this folder's commits there?");
    again.type("y");
    await again.waitFor("Sent to ana/my-shop.");
    again.end();
    assert.strictEqual((await again.done).code, 0);
    assert.deepStrictEqual(filesOn(t.bareOf("my-shop")), [".gitignore", "index.html"]);
  } finally {
    await t.close();
  }
});
