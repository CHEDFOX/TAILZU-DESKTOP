const { test } = require("node:test");
const assert = require("node:assert");
const EventEmitter = require("node:events");
const fs = require("fs"), os = require("os"), path = require("path");
const { createProblems, watchApp, plainWords, plainStack, pageName } = require("./problems.js");

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "problems-")), "problems.json");
function rig(over = {}) {
  const sent = [], h = { status: 204, sent, at: 1_000_000 };
  h.make = () => createProblems({ fs, file: h.file, baseUrl: () => "https://api.example/", perDay: () => 5, now: () => h.at, about: { version: "1.2.3", platform: "darwin" },
    fetch: async (url, init) => { if (h.status === 0) throw new Error("offline"); sent.push({ url, body: JSON.parse(init.body), headers: init.headers }); return { status: h.status }; }, ...over });
  h.file = tmp(); h.p = h.make();
  return h;
}

test("an error's words go without what a person could have put in them", () => {
  assert.equal(plainWords(`Unexpected token 'h', "hello my pin is 1234" is not valid JSON`), "Unexpected token <words>, <words> is not valid JSON");
  assert.equal(plainWords("ENOENT: no such file or directory, open '/Users/asha/Tax 2025.pdf'"), "ENOENT: no such file or directory, open <words>");
  assert.equal(plainWords("cannot read C:\\Users\\asha\\notes.txt"), "cannot read <file>");
  assert.equal(plainWords("GET https://x.example/a?token=1 failed for asha@example.com 9876543210"), "GET <address> failed for <email> <number>");
  assert.equal(plainWords("bad key abcdefghijklmnopqrstuvwxyz0"), "bad key <key>");
  assert.equal(plainWords("Cannot read properties of undefined (reading 'id')"), "Cannot read properties of undefined (reading <words>)");
});

test("where it was is the app's own file, never the computer's folder", () => {
  const got = plainStack(["Error: x", "    at send (/Applications/X0 Bot.app/Contents/Resources/app.asar/src/main/main.js:247:11)", "    at C:\\Users\\asha\\AppData\\Local\\Programs\\x0\\resources\\app.asar\\src\\app\\live.js:9:1",
    "    at Socket.emit (node:events:518:28)", "    at run (/home/asha/secret/thing.js:1:2)"].join("\n"));
  assert.deepEqual(got, ["src/main/main.js:247:11 send", "src/app/live.js:9:1", "node:events:518:28 Socket.emit", "<file>:1:2 run"]);
  assert.equal(pageName("file:///Applications/X0%20Bot.app/app.html?x=1"), "app.html");
  assert.equal(pageName("https://mail.example/inbox"), "a site");
});

test("told once, with the version and nothing of who it is", async () => {
  const h = rig(), e = new TypeError("x is not a function");
  assert.equal(h.p.note("error", e), true);
  assert.equal(h.p.note("error", e), false);
  await h.p.flush();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].url, "https://api.example/v1/app/problem");
  assert.deepEqual(Object.keys(h.sent[0].headers), ["content-type"]);
  assert.deepEqual({ ...h.sent[0].body, stack: 0 }, { what: "error", name: "TypeError", said: "x is not a function", stack: 0, at: 1_000_000, version: "1.2.3", platform: "darwin" });
  h.at += 25 * 60 * 60 * 1000;
  assert.equal(h.p.note("error", e), true, "the next day it is told again");
});

test("a few a day, and none when the server says none", () => {
  const h = rig({ perDay: () => 2 });
  assert.deepEqual([1, 2, 3].map((n) => h.p.note("error", new Error("kind " + "abc"[n - 1]))), [true, true, false]);
  assert.equal(rig({ perDay: () => 0 }).p.note("error", new Error("x")), false);
});

test("kept when it cannot be sent, and sent at the next start", async () => {
  const h = rig(); h.status = 0;
  h.p.note("error", new Error("went down with it")); await h.p.flush();
  assert.equal(h.p.waiting(), 1);
  h.status = 503; await h.p.flush(); assert.equal(h.p.waiting(), 1);
  h.sent.length = 0; h.status = 204;
  const next = h.make(); await next.flush();
  assert.equal(h.sent[0].body.said, "went down with it");
  assert.equal(next.waiting(), 0);
  h.status = 400; next.note("error", new Error("one it will not take")); await next.flush();
  assert.equal(next.waiting(), 0, "an answer is an answer: it is not asked for ever");
});

test("a page or a helper that went away is told, but not one that ended as it should or with the app", () => {
  const app = new EventEmitter(), told = []; let quitting = false;
  watchApp(app, { note: (...a) => told.push(a) }, () => quitting);
  const wc = { getURL: () => "file:///x/pill.html" };
  app.emit("render-process-gone", {}, wc, { reason: "crashed", exitCode: 5 });
  app.emit("render-process-gone", {}, wc, { reason: "clean-exit", exitCode: 0 });
  app.emit("child-process-gone", {}, { type: "GPU", reason: "oom", exitCode: 9 });
  quitting = true; app.emit("render-process-gone", {}, wc, { reason: "killed" });
  assert.deepEqual(told.map((t) => [t[0], t[1].message, t[2]]), [["page", "crashed 5", "pill.html"], ["helper", "oom 9", "GPU"]]);
});

test("a broken file or disk never breaks the app", () => {
  const f = tmp(); fs.writeFileSync(f, "{half");
  const p = createProblems({ fs: { ...fs, writeFileSync: () => { throw new Error("full"); } }, file: f, baseUrl: () => { throw new Error("no address"); }, perDay: () => 5, about: {}, fetch: async () => ({ status: 204 }) });
  assert.doesNotThrow(() => p.note("error", new Error("x")));
  assert.doesNotThrow(() => p.note("promise", undefined));
});
