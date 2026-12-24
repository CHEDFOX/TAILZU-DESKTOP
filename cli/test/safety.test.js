"use strict";

// /safety in the terminal: the page (nothing spent by opening it), a yes, the check's progress, the findings and picking which
// to fix, one finding, what was covered, stopping; and what never happens: a check started from a pipe, or a fix of a list that
// is not the one on the screen.

const test = require("node:test");
const assert = require("node:assert");
const { createFakeServer, defaultScript, demoFindings } = require("./fakeServer");
const { runCli, tempHome } = require("./runCli");
const { createFileStore } = require("../src/auth/fileStore");
const { parseSlash, helpLines, NAMES } = require("../src/chat/slash");
const { createCompleter } = require("../src/ui/complete");
const { painter } = require("../src/ui/paint");
const { runSafety, plain, OFF, USAGE, GOES_ON } = require("../src/chat/safety");

const FAKE = "xdt_fake_safety_test_token_abcdefghij";
const KEYS = { XODE_KEYS: "1" };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const CHECK = { files: 418, step: 200 };

async function setup(safety = { findings: demoFindings(), ...CHECK }, opts = {}) {
  const server = await createFakeServer({ safety, script: defaultScript().filter((s) => !s.question), stepMs: 15, ...opts });
  const home = tempHome();
  server.addToken(FAKE);
  await createFileStore({ XDG_CONFIG_HOME: home.config }).set(new URL(server.url).host, FAKE);
  return { server, home, close: async () => { await server.close(); home.cleanup(); } };
}
const posts = (server) => server.calls.filter((c) => c.method === "POST" && /\/safety(?:\/|$)/.test(c.path)).map((c) => ({ what: c.path.split("/").pop(), body: c.body }));

// A list printed is waited for by its last option: the title goes out first.
/** A session in keys mode at its prompt. */
async function open(t, env = KEYS) {
  const run = runCli([], { server: t.server, home: t.home, env });
  await run.waitFor("Xode · ana/storefront");
  await pause(150);
  return run;
}
/** Leaves with Ctrl+C twice. The pause: an Esc just sent is only an Esc when nothing follows it at once. */
async function leave(run) {
  await pause(150);
  run.keys("\x03");
  await run.waitForNext("again to exit").catch(() => {});
  run.keys("\x03");
  return run.done;
}

test("the whole of it: the page, a yes, the progress, the findings, picking by number, the fix followed to its end", async () => {
  const t = await setup();
  try {
    const run = await open(t);
    run.keys("/safety\r");
    await run.waitFor("2. Not now\n");
    assert.match(run.output, /Safety check of storefront \(main, 418 files\)\. About 20 minutes, about a quarter of this month's usage\.\nI only read the code\. I never touch your live site\.\n/);
    assert.match(run.output, /1\. Yes\n {2}2\. Not now\n/);
    assert.deepStrictEqual(posts(t.server), [], "opening it starts nothing");
    run.keys("1");
    await run.waitFor("4. Later\n");
    assert.match(run.output, /Reading: \d+ of 418 files/);
    assert.match(run.output, /4 things to look at\./);
    assert.match(run.output, /FIX NOW\n {3}1 {2}Someone else's data can be reached in read\.ts {2}src\/orders\/read\.ts:41 {2}Confirmed/);
    assert.match(run.output, /YOURS TO DO\n {3}4 {2}Make a new Stripe key/);
    assert.match(run.output, /1\. Fix the 3 marked fix now and fix soon\n {2}2\. Choose\n {2}3\. Look at one\n {2}4\. Later\n/);
    run.keys("2");
    await run.waitFor("Which ones?");
    run.keys("1 2 5-7\r");
    await run.waitFor("Fixing 2.");
    await run.waitFor("Pull request:");
    const sent = posts(t.server);
    assert.deepStrictEqual(sent.map((s) => s.what), ["safety", "fix"]);
    assert.deepStrictEqual(sent[1].body, { v: 2, picks: "1 2 5-7" }, "the picks go as they were typed, with the version that was on the screen");
    await pause(150);
    run.keys("/safety\r");
    await run.waitFor(/Closed on the branch[\s\S]*4\. Later\n/);
    run.keys("\x1b");
    const r = await leave(run);
    assert.strictEqual(r.code, 0, r.all);
    assert.ok(!r.all.includes(FAKE));
  } finally {
    await t.close();
  }
});

test("Not now, and Esc, start nothing and leave the prompt as it was", async () => {
  const t = await setup();
  try {
    const run = await open(t);
    run.keys("/safety\r");
    await run.waitFor("2. Not now\n");
    run.keys("2");
    await run.waitFor("❯ Not now");
    await pause(50);
    run.keys("/safety\r");
    await run.waitForNext("2. Not now\n");
    run.keys("\x1b");
    await run.waitForNext("❯ Not now");
    assert.strictEqual((await leave(run)).code, 0);
    assert.deepStrictEqual(posts(t.server), []);
  } finally {
    await t.close();
  }
});

test("Esc while it reads leaves the page and not the check; /safety shows it again; /safety stop stops it, and the rest can be read later", async () => {
  const t = await setup({ findings: demoFindings(), files: 418, step: 1 });
  try {
    const run = await open(t);
    run.keys("/safety\r");
    await run.waitFor("2. Not now\n");
    run.keys("1");
    await run.waitFor("Reading: 3 of 418 files");
    run.keys("\x1b");
    await run.waitFor(GOES_ON);
    assert.strictEqual(t.server.safety.run.state, "auditing");
    run.keys("/safety\r");
    await run.waitForNext(/Reading: \d+ of 418 files/);
    run.keys("\x03");
    await run.waitForNext(GOES_ON);
    run.keys("/safety stop\r");
    await run.waitFor("Stopped. Here is what I found so far.");
    assert.deepStrictEqual(posts(t.server).map((p) => p.what), ["safety", "stop"]);
    await pause(50);
    run.keys("/safety\r");
    await run.waitFor(/1\. Read the rest\n {2}2\. Later\n/);
    t.server.options.safety.step = 400;
    run.keys("1");
    await run.waitFor("4. Later\n");
    run.keys("\x1b");
    assert.strictEqual((await leave(run)).code, 0);
    assert.strictEqual(posts(t.server).pop().what, "carry-on");
  } finally {
    await t.close();
  }
});

test("one finding, from the page and by its number; what was covered; and words it doesn't know", async () => {
  const t = await setup({ findings: demoFindings(), ...CHECK, step: 500 });
  try {
    const run = await open(t);
    run.keys("/safety 3\r");
    await run.waitFor("There is no safety check of this project yet.");
    run.keys("/safety\r");
    await run.waitFor("2. Not now\n");
    run.keys("1");
    await run.waitFor("4. Later\n");
    run.keys("3");
    await run.waitFor("Which one?");
    run.keys("1\r");
    await run.waitFor("How someone gets in: Anyone signed in can read any order");
    // Back at what can be done next.
    await run.waitFor(/4\. Later\n[\s\S]*4\. Later\n/);
    run.keys("\x1b");
    await pause(50);
    run.keys("/safety 3\r");
    await run.waitFor("How someone gets in: A sign-in code can be guessed");
    run.keys("/safety 99\r");
    await run.waitFor("There is no number 99 in this check.");
    run.keys("/safety cover 2\r");
    await run.waitFor("What I read, page 2 of 2");
    run.keys("/safety dance\r");
    await run.waitFor(USAGE);
    assert.strictEqual((await leave(run)).code, 0);
    assert.deepStrictEqual(posts(t.server).map((p) => p.what), ["safety"]);
  } finally {
    await t.close();
  }
});

test("through a pipe the page is printed and nothing is started, whatever is typed", async () => {
  const t = await setup();
  try {
    const run = runCli([], { server: t.server, home: t.home });
    await run.waitFor("Xode · ana/storefront");
    run.type("/safety");
    run.type("/safety fix 1 2");
    await run.waitFor("Nothing is started from a pipe.");
    run.type("/exit");
    const r = await run.done;
    assert.strictEqual(r.code, 0, r.all);
    assert.strictEqual(r.stdout.split("Safety check of storefront").length, 3);
    assert.ok(!r.stdout.includes("Start the check?"));
    assert.deepStrictEqual(posts(t.server), []);
  } finally {
    await t.close();
  }
});

test("off for this account: said in one line, and the session goes on", async () => {
  const t = await setup(null);
  try {
    const run = await open(t);
    run.keys("/safety\r");
    await run.waitFor(OFF);
    assert.strictEqual(OFF, "This isn't switched on for your account yet.");
    run.keys("/safety 3\r");
    await run.waitForNext(OFF);
    run.keys("/frobnicate\r");
    await run.waitFor("Unknown command.");
    assert.strictEqual((await leave(run)).code, 0);
  } finally {
    await t.close();
  }
});

// ------------------------------------------------------------------ the parts, without a session

/** runSafety over made-up answers: `picks` are the options taken in turn, `asks` the lines typed. */
async function part({ rest = "", picks = [], asks = [], api = {}, seen, state = "ready", choices = [], interactive = true } = {}) {
  const said = [];
  const titles = [];
  const did = [];
  const run = { id: "r1", v: 4 };
  const note = (l) => said.push(l);
  const fake = {
    page: async () => ({ state, run, progress: { read: 1, of: 2 } }), lines: async () => ({ lines: ["the page"], choices }),
    start: async () => { did.push(["start"]); return {}; }, fix: async (id, v, p) => { did.push(["fix", id, v, p]); return { jobId: "j1", findings: [1] }; },
    ...api,
  };
  await runSafety({
    api: fake, rest, pollMs: 1, startFollow: (id) => did.push(["follow", id]), ...(seen ? { seen } : {}),
    input: { interactive, closed: false, pick: async (o) => { titles.push(o); return picks.shift() ?? null; }, ask: async () => asks.shift() ?? null },
    out: { line: note, note, warn: note, lines: (l) => said.push(...l) },
  });
  return { said, titles, did };
}
const refuse = (code, message, status = 409) => async () => { throw Object.assign(new Error(message), { code, status }); };

test("a fix goes with the version that was on the screen, and a list that changed is shown again before anything is fixed", async () => {
  const seen = { run: { id: "r0", v: 2 } };
  const a = await part({ rest: "fix 1 2 5-7", seen });
  assert.deepStrictEqual(a.did, [["fix", "r0", 2, "1 2 5-7"], ["follow", "j1"]]);
  // Nothing shown here yet: the list first, then a yes.
  const b = await part({ rest: "fix 1", picks: [1] });
  assert.deepStrictEqual([b.said, b.did, b.titles[0].title], [["the page"], [], "Fix 1?"]);
  const c = await part({ rest: "fix 1", picks: [0] });
  assert.deepStrictEqual(c.did, [["fix", "r1", 4, "1"], ["follow", "j1"]]);
  const d = await part({ rest: "fix 1", seen: { run: { id: "r0", v: 2 } }, api: { fix: refuse("safety_changed", "The list changed since you looked.") } });
  assert.deepStrictEqual([d.said, d.did], [["The list changed since you looked.", "the page"], []]);
});

test("the choices: what this version doesn't know is left out, the last one always does nothing, and a refusal keeps the page", async () => {
  const choices = [{ id: "fix:1 3", words: "Fix the 2" }, { id: "teleport", words: "New here" }, { id: "choose", words: "Choose" }];
  const a = await part({ choices, picks: [0] });
  assert.deepStrictEqual(a.titles[0], { title: "What next?", options: ["Fix the 2", "Choose", "Later"] });
  assert.deepStrictEqual(a.did, [["fix", "r1", 4, "1 3"], ["follow", "j1"]]);
  const b = await part({ choices, picks: [1, 1, 2], asks: ["4", ""], api: { fix: refuse("nothing_for_xode", "These are yours to do. The steps are on each one.", 400) } });
  assert.deepStrictEqual(b.said, ["the page", "These are yours to do. The steps are on each one."]);
  assert.strictEqual(b.titles.length, 3);
  assert.deepStrictEqual((await part({ choices: [{ id: "later", words: "Later" }] })).titles, []);
});

test("a start that is refused says why in the server's words, and one already going is shown", async () => {
  const choices = [{ id: "start", words: "Yes" }, { id: "later", words: "Not now" }];
  await assert.rejects(part({ state: "new", choices, picks: [0], api: { start: refuse("quota_exceeded", "This month's usage is used up.", 429) } }), /used up/);
  const r = await part({ state: "new", choices, picks: [0], api: { start: refuse("safety_running", "A check of this project is already going.") } });
  assert.deepStrictEqual(r.said, ["the page", "A check of this project is already going.", "the page"]);
});

test("a server that drops out for a moment doesn't end the page, and one that says no does", async () => {
  let n = 0;
  const page = async () => {
    n += 1;
    if (n === 2 || n === 3) throw Object.assign(new Error("Couldn't reach it"), { code: "unreachable", status: 0 });
    return { state: n < 5 ? "auditing" : "ready", run: { id: "r1", v: 1 }, progress: { read: n, of: 9 } };
  };
  const r = await part({ api: { page } });
  assert.deepStrictEqual(r.said, ["the page", "  Reading: 4 of 9 files", "", "the page"]);
  let m = 0;
  const gone = async () => { m += 1; if (m > 1) throw Object.assign(new Error("You no longer have access to this repo on GitHub."), { code: "no_access", status: 403 }); return { state: "auditing", run: { id: "r1", v: 1 } }; };
  await assert.rejects(part({ api: { page: gone } }), /no longer have access/);
});

test("lines from a repository can't move the cursor or turn the text around", () => {
  assert.strictEqual(plain("a\x1b[2Jb\r\x07c\u202ed\u2066e\tf"), "a[2Jbcde  f");
  assert.strictEqual(plain("a\u200bb\u061cc\u2028d\u2060e\ufefff"), "abcdef");
});

test("the command: Tab completes it, the words after it are kept, and the others parse as they did", async () => {
  const c = createCompleter({ cwd: "/x", commands: NAMES, paths: async () => [] });
  assert.deepStrictEqual(await c("/sa", 3), { text: "/safety ", pos: 8, options: [] });
  assert.deepStrictEqual(parseSlash("/safety"), { name: "safety", rest: "" });
  assert.deepStrictEqual(parseSlash("  /Safety  fix 1  2 5-7 "), { name: "safety", rest: "fix 1  2 5-7" });
  assert.deepStrictEqual(parseSlash("/clear now"), { name: "clear" });
  assert.deepStrictEqual(parseSlash("/approve"), { name: "approve" });
  assert.deepStrictEqual(parseSlash("/safetynet"), { unknown: "safetynet" });
  assert.ok(helpLines(painter(false)).includes("  /safety   check this project for weak spots"));
});
