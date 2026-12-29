// node --test
//
// THE TYPE BOX REMEMBERS, in the window (sdui/draftKeep.js; the rules are tested in sdui/draftKeepCore.test.js): the capability
// declared, a kept plain box filled from this computer's record before it is drawn and from the server after, typing sent after a
// quiet moment, a send's clearState sent at once, the live event asked for, a kept @ field coming back with its words (the screen's
// empty draft is not a send), the records per account and gone at sign-out, and a box with no `keep` exactly as before.
const test = require("node:test");
const assert = require("node:assert");
const { fakePage } = require("./testkit.js");

const PATH = "/v1/botsapp/drafts/talk";
const KEEP = { box: "talk", path: PATH };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const token = (sub) => b64({ alg: "none" }) + "." + b64({ sub }) + ".sig";

function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    get length() { return m.size; },
    key: (i) => Array.from(m.keys())[i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

function page(o = {}) {
  const calls = [];
  const answers = o.answers || {};
  let at = 100;
  const p = fakePage({
    fetch: async (url, init) => {
      const method = (init && init.method) || "GET";
      const body = init && init.body ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body, keepalive: !!(init && init.keepalive), auth: init && init.headers && init.headers.Authorization });
      const json = method === "PUT" ? { at: ++at } : method === "GET" && url.endsWith(PATH) ? (answers.get || { value: null, at: 0 }) : {};
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => json, text: async () => JSON.stringify(json) };
    },
  });
  p.g.atob = (s) => Buffer.from(s, "base64").toString("binary");
  p.g.localStorage = storage(o.stored || {});
  p.ctx.__tok = token(o.sub || "user-1");
  p.run("ENV = { baseUrl: 'https://api.test' }; SESSION = { access_token: __tok }");
  const land = (screen) => { p.ctx.__sc = screen; p.run("STACK = [{ screenId: __sc.screenId }]; land(STACK[0], __sc, true)"); };
  const drafts = () => calls.filter((c) => c.url.endsWith(PATH));
  return { p, calls, drafts, land, store: p.g.localStorage };
}

const textScreen = (keep = KEEP, state = { ask: "" }) => ({
  screenId: "bots.talk", look: "bots", state,
  root: { type: "Stack", children: [{ type: "TextField", bind: { value: "ask" }, props: Object.assign({ placeholder: "Say it" }, keep ? { keep } : {}) }] },
});
const rec = (store, sub = "user-1") => { const r = store.getItem("tz.draft." + sub + ".talk"); return r ? JSON.parse(r) : null; };

test("the window says DraftKeep in its capabilities", () => {
  const { p } = page();
  assert.strictEqual(p.run("capabilities().components.includes('DraftKeep')"), true);
});

test("a kept plain box: the record's words are in it as it is drawn, then the server's newer words are taken", async () => {
  const stored = { "tz.draft.who": "user-1", "tz.draft.user-1.talk": JSON.stringify({ value: "kept words", at: 5, dirty: false }) };
  const { p, drafts, land } = page({ stored, answers: { get: { value: { text: "newer, from the phone", toId: "u1" }, at: 9 } } });
  land(textScreen());
  const input = () => p.view.querySelector("input");
  assert.strictEqual(input().value, "kept words", "never empty first");
  assert.strictEqual(input().getAttribute("data-keep"), "talk");
  assert.strictEqual(p.run("STATE.ask"), "kept words");
  await p.settle();
  assert.deepStrictEqual(drafts().map((c) => c.method), ["GET"]);
  assert.strictEqual(drafts()[0].auth, "Bearer " + p.ctx.__tok, "the window's own token");
  assert.strictEqual(p.run("STATE.ask"), "newer, from the phone", "an object's text, in a plain box");
  assert.strictEqual(input().value, "newer, from the phone");
  assert.deepStrictEqual(drafts().map((c) => c.method), ["GET"], "taking it sent nothing back");
});

test("typing in a kept box: recorded at once, one PUT after the quiet time; a send's clearState goes at once as null", async () => {
  const { p, drafts, land, store } = page();
  land(textScreen());
  await p.settle();
  const input = () => p.view.querySelector("input");
  input().type("hel");
  assert.deepStrictEqual(rec(store), { value: "hel", at: 0, dirty: true });
  p.tick(600);
  input().type("lo");
  p.tick(1199);
  assert.deepStrictEqual(drafts().map((c) => c.method), ["GET"]);
  p.tick(1);
  await p.settle();
  const put = drafts()[1];
  assert.strictEqual(put.method, "PUT");
  assert.strictEqual(put.body.value, "hello");
  assert.ok(typeof put.body.from === "string" && put.body.from.length >= 8, "this run's own id");
  assert.strictEqual(put.keepalive, true);
  assert.deepStrictEqual(rec(store), { value: "hello", at: 101, dirty: false });
  // The send: the server's actions clear the box's path, then refresh.
  await p.run("run({ kind: 'clearState', path: 'ask' })");
  await p.settle();
  const last = drafts()[drafts().length - 1];
  assert.strictEqual(last.method, "PUT");
  assert.strictEqual(last.body.value, null);
  assert.strictEqual(last.body.from, put.body.from, "one id for the run");
});

test("the live event: our own echo is nothing; another device's is asked for, and the screen is not fetched again", async () => {
  const stored = { "tz.draft.who": "user-1", "tz.draft.user-1.talk": JSON.stringify({ value: "a", at: 5, dirty: false }) };
  const { p, calls, drafts, land } = page({ stored, answers: { get: { value: "a", at: 5 } } });
  land(textScreen());
  await p.settle();
  const before = drafts().length;
  const from = p.run("dkFrom()");
  p.run("draftKeepLive('talk', { from: " + JSON.stringify(from) + ", at: 50 })");
  await p.settle();
  assert.strictEqual(drafts().length, before);
  p.run("draftKeepLive('talk', { from: 'the-phone', at: 50 })");
  await p.settle();
  assert.strictEqual(drafts().length, before + 1);
  assert.strictEqual(drafts()[before].method, "GET");
  assert.strictEqual(calls.filter((c) => c.url.indexOf("/v1/app/screen") !== -1).length, 0);
});

test("a box with no keep: drawn, typed in and cleared exactly as before, nothing kept or sent", async () => {
  const { p, calls, land, store } = page();
  land(textScreen(null));
  await p.settle();
  const input = p.view.querySelector("input");
  assert.strictEqual(input.hasAttribute("data-keep"), false);
  input.type("private");
  p.tick(5000);
  await p.settle();
  assert.strictEqual(p.run("STATE.ask"), "private");
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(rec(store), null);
});

test("signing out takes the kept words away; another account never sees the last one's", () => {
  const stored = { "tz.draft.who": "user-1", "tz.draft.user-1.talk": JSON.stringify({ value: "mine", at: 5, dirty: false }) };
  const { p, store } = page({ stored, sub: "user-2" });
  p.run("draftKeepIsKept({ box: 'talk', path: '/x' }, { text: 'mine' })");
  assert.strictEqual(store.getItem("tz.draft.user-1.talk"), null, "the last account's record is gone");
  assert.strictEqual(store.getItem("tz.draft.who"), "user-2");
  store.setItem("tz.draft.user-2.talk", JSON.stringify({ value: "x", at: 1, dirty: false }));
  p.run("draftKeepClear()");
  assert.strictEqual(Array.from(store.m.keys()).filter((k) => k.indexOf("tz.draft.") === 0).length, 0);
});

const EMPTY = { text: "", toId: "", toName: "", bot: "", botName: "", thingId: "", thingTitle: "" };
const mentionScreen = (keep = KEEP) => ({
  screenId: "bots.talk", look: "bots", state: { draft: Object.assign({}, EMPTY) },
  root: { type: "Stack", children: [{
    type: "MentionField",
    props: Object.assign({ life: "talk.compose", placeholder: "Say it", draftPath: "draft", people: [], bots: [], words: {} }, keep ? { keep } : {}),
    on: { onSubmit: { kind: "sequence", actions: [{ kind: "clearState", path: "draft" }] } },
  }] },
});

test("a kept @ field: a string from another device is its text; going away and coming back keeps the words; a send still clears", async () => {
  const stored = { "tz.draft.who": "user-1", "tz.draft.user-1.talk": JSON.stringify({ value: "typed on the computer", at: 5, dirty: false }) };
  const { p, drafts, land, store } = page({ stored, answers: { get: { value: "typed on the computer", at: 5 } } });
  land(mentionScreen());
  const input = () => p.view.querySelector(".tz-mf-in");
  assert.strictEqual(input().value, "typed on the computer");
  assert.strictEqual(p.run("STATE.draft.text"), "typed on the computer");
  assert.notStrictEqual(p.document.activeElement, input(), "the kept words do not take the focus");
  await p.settle();
  input().setSelectionRange(input().value.length, input().value.length);
  input().type(" and more");
  p.tick(1200);
  await p.settle();
  assert.strictEqual(drafts()[drafts().length - 1].body.value.text, "typed on the computer and more");
  // Another screen, then back: the screen's draft arrives empty, and the words stay.
  land({ screenId: "bots.home", look: "bots", state: {}, root: { type: "Stack", children: [] } });
  land(mentionScreen());
  await p.settle();
  assert.strictEqual(input().value, "typed on the computer and more");
  assert.strictEqual(p.run("STATE.draft.text"), "typed on the computer and more");
  // A refresh of the same screen keeps them too.
  p.ctx.__sc = mentionScreen();
  p.run("land(STACK[0], __sc, true)");
  await p.settle();
  assert.strictEqual(input().value, "typed on the computer and more");
  // Enter sends; the server clears the draft: the field empties, and the empty box goes to the server at once.
  input().key("Enter");
  await p.settle();
  assert.strictEqual(input().value, "");
  const last = drafts()[drafts().length - 1];
  assert.strictEqual(last.method, "PUT");
  assert.strictEqual(last.body.value, null);
  assert.deepStrictEqual(rec(store), null, "nothing left to keep");
  // Coming back after the send: empty.
  land(mentionScreen());
  await p.settle();
  assert.strictEqual(input().value, "");
});

test("a kept @ field takes another device's words without taking the focus or moving the caret", async () => {
  const stored = { "tz.draft.who": "user-1", "tz.draft.user-1.talk": JSON.stringify({ value: { text: "abc" }, at: 5, dirty: false }) };
  const answers = { get: { value: "abc", at: 5 } };
  const { p, land } = page({ stored, answers });
  land(mentionScreen());
  await p.settle();
  const input = p.view.querySelector(".tz-mf-in");
  input.focus();
  input.setSelectionRange(1, 1);
  answers.get = { value: { text: "abc from the phone", toId: "u-mom", toName: "Mom" }, at: 9 };
  p.run("draftKeepLive('talk', { from: 'the-phone', at: 9 })");
  await p.settle();
  assert.strictEqual(input.value, "abc from the phone");
  assert.deepStrictEqual([input.selectionStart, input.selectionEnd], [1, 1]);
  assert.strictEqual(p.document.activeElement, input);
  assert.deepStrictEqual(p.view.querySelectorAll(".tz-mf-chip").map((c) => c.textContent), ["@Mom×"]);
  assert.strictEqual(p.run("STATE.draft.toName"), "Mom");
});
