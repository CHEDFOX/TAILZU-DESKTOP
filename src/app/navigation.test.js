// node --test
//
// Going places in the window (sdui/navigation.js, actions.js): the stack never grows into a walk Back has to retrace, a screen the
// sidebar opens is a place of its own, Back from a lone screen goes to its tab, Back shows the kept copy at once, a call's answer
// that lands after the person moved on does nothing to the screen they moved to, and a page come back to is where it was left.
const test = require("node:test");
const assert = require("node:assert");
const { fakePage } = require("./testkit.js");

const screenOf = (id, params, extra) => ({ screenId: id, look: "bots", state: { params: params || {} }, root: { type: "Text", props: { content: id } }, ...(extra || {}) });

/** A page whose server answers screens (each fetch counted, optionally slow) and calls (held until released). */
function page(o = {}) {
  const fetched = [];
  const held = [];
  const p = fakePage({
    ...(o.files ? { files: o.files } : {}),
    fetch: async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      const json = (v) => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => v, text: async () => JSON.stringify(v) });
      if (url.endsWith("/v1/app/screen")) {
        fetched.push(body.screenId);
        const wait = (o.slow || {})[body.screenId];
        if (wait) await new Promise((r) => setTimeout(r, wait));
        return json(screenOf(body.screenId, body.params, (o.extra || {})[body.screenId]));
      }
      // A call: answered when the test lets it go.
      return new Promise((resolve) => held.push(() => resolve(json({ id: "x1" }))));
    },
  });
  p.run("ENV = { baseUrl: 'https://api.test' }; SESSION = { access_token: 't' }; TABS = [{ id: 'talk', screenId: 'bots.talk' }, { id: 'activity', screenId: 'bots.activity' }]; TAB_ID = 'talk'; STACK = [{ screenId: 'bots.talk' }]");
  const stack = () => JSON.parse(p.run("JSON.stringify(STACK.map((e) => e.screenId + (e.params && e.params.slug ? ':' + e.params.slug : '')))"));
  const top = () => p.run("CURRENT_SCREEN && CURRENT_SCREEN.screenId");
  const act = async (a) => { p.ctx.__a = a; await p.run("run(__a)"); await p.settle(); };
  const tick = (ms) => new Promise((r) => setTimeout(r, ms));
  return { p, fetched, held, stack, top, act, tick };
}
const nav = (screenId, params, more) => ({ kind: "navigate", screenId, ...(params ? { params } : {}), ...(more || {}) });

test("a screen already in the stack is gone back to, not pushed again; the one up is not pushed twice", async () => {
  const w = page();
  await w.act(nav("bots.spaces"));
  await w.act(nav("bots.bot", { slug: "plan" }));
  await w.act(nav("bots.bot", { slug: "plan" }));
  assert.deepStrictEqual(w.stack(), ["bots.talk", "bots.spaces", "bots.bot:plan"], "a double click is one visit");
  await w.act(nav("bots.bot", { slug: "travel" }));
  await w.act(nav("bots.spaces"));
  assert.deepStrictEqual(w.stack(), ["bots.talk", "bots.spaces"], "back to Spaces, not Spaces again on top of the walk");
  assert.strictEqual(w.top(), "bots.spaces");
});

test("the sidebar's places (root) start afresh, like a tab; Back from a lone screen goes to its tab", async () => {
  const w = page();
  await w.act(nav("bots.spaces"));
  await w.act(nav("bots.bot", { slug: "plan" }, { root: true }));
  await w.act(nav("bots.settings", undefined, { root: true }));
  assert.deepStrictEqual(w.stack(), ["bots.settings"], "no walk through every bot clicked in the sidebar");
  await w.act({ kind: "navigateBack" });
  assert.deepStrictEqual(w.stack(), ["bots.talk"], "Settings' × goes home, not nowhere");
  assert.strictEqual(w.top(), "bots.talk");
});

test("a tab already up at its own page is not fetched again", async () => {
  const w = page();
  await w.act({ kind: "switchTab", tabId: "activity" });
  const n = w.fetched.length;
  await w.act({ kind: "switchTab", tabId: "activity" });
  assert.strictEqual(w.fetched.length, n);
});

test("Back shows the kept copy at once, and fetches it again behind it", async () => {
  const w = page({ slow: { "bots.spaces": 80 } });
  await w.act(nav("bots.spaces"));
  await w.tick(120);
  await w.act(nav("bots.bot", { slug: "plan" }));
  w.p.ctx.__a = { kind: "navigateBack" };
  w.p.run("run(__a)");
  assert.strictEqual(w.top(), "bots.spaces", "drawn before the slow fetch came back");
  await w.tick(120);
  assert.strictEqual(w.fetched.filter((s) => s === "bots.spaces").length, 2, "and fetched again behind it");
});

test("a screen the server says is never kept is fetched, not shown from a copy", async () => {
  const w = page({ slow: { "bots.approve": 60 }, extra: { "bots.approve": { cacheTtlSeconds: 0 } } });
  await w.act(nav("bots.approve"));
  await w.tick(100);
  await w.act(nav("bots.bot", { slug: "plan" }));
  w.p.ctx.__a = { kind: "navigateBack" };
  w.p.run("run(__a)");
  assert.strictEqual(w.top(), "bots.bot", "the old screen stays up until the fresh one lands");
  await w.tick(100);
  assert.strictEqual(w.top(), "bots.approve");
});

test("a call's answer that lands after the person moved on does not navigate them, nor write into the screen they moved to", async () => {
  const w = page();
  await w.act(nav("bots.spaces"));
  w.p.ctx.__a = { kind: "callEndpoint", method: "POST", path: "/v1/x", body: {}, assignTo: "made", onSuccess: nav("bots.bot", { slug: "made" }) };
  const pending = w.p.run("run(__a)");
  await w.act(nav("bots.settings"));
  w.held.forEach((f) => f());
  await pending;
  await w.p.settle();
  assert.deepStrictEqual(w.stack(), ["bots.talk", "bots.spaces", "bots.settings"], "still where they went");
  assert.strictEqual(w.p.run("STATE.made"), undefined, "nothing written into Settings' state");
});

test("a save whose onSuccess refreshes fetches the screen once, not twice", async () => {
  const w = page();
  await w.act(nav("bots.spaces"));
  const before = w.fetched.length;
  w.p.ctx.__a = { kind: "callEndpoint", method: "POST", path: "/v1/x", body: {}, onSuccess: { kind: "refresh" } };
  const pending = w.p.run("run(__a)");
  await w.tick(0);
  w.held.forEach((f) => f());
  await pending;
  await w.p.settle();
  assert.strictEqual(w.fetched.length - before, 1);
});

test("while the next screen is on its way, the one up takes no clicks", async () => {
  const w = page({ slow: { "bots.spaces": 60 } });
  await w.act(nav("bots.activity"));
  w.p.ctx.__a = nav("bots.spaces");
  w.p.run("run(__a)");
  assert.strictEqual(w.p.run("$('view').inert"), true);
  await w.tick(100);
  await w.p.settle();
  assert.strictEqual(w.p.run("$('view').inert"), false);
});

test("going up (a replace) to a screen further down goes back to it, not a copy of it on top", async () => {
  const w = page();
  await w.act(nav("bots.lingo"));
  await w.act(nav("bots.lingo.set"));
  await w.act(nav("bots.lingo.done"));
  await w.act(nav("bots.lingo", undefined, { replace: true }));
  assert.deepStrictEqual(w.stack(), ["bots.talk", "bots.lingo"]);
});

test("a sidebar place sent with root and replace starts afresh", async () => {
  const w = page();
  await w.act(nav("bots.spaces"));
  await w.act(nav("bots.notes", undefined, { root: true, replace: true }));
  assert.deepStrictEqual(w.stack(), ["bots.notes"]);
});

/** A window with live.js in it, whose pages are long: `at()` and `to(y)` are where the one up is scrolled. */
function longPages(o = {}) {
  const row = { type: "Text", props: { content: "a row" } };
  const long = { root: { type: "Stack", children: [{ type: "Scroll", children: [row, row, row] }] } };
  const extra = Object.fromEntries(["bots.talk", "bots.activity", "bots.spaces", "bots.bot"].map((id) => [id, { ...long, ...((o.extra || {})[id] || {}) }]));
  const w = page({ ...o, extra, files: ["knobs.js", "botTiles.js", "botLooks.js", "live.js", "sdui.js"] });
  const box = () => w.p.view.children[0].children[0];
  return { ...w, at: () => box().scrollTop, to: (y) => { box().scrollTop = y; } };
}

test("another tab and back lands where they left; so does a page opened from it and Back", async () => {
  const w = longPages();
  await w.act({ kind: "switchTab", tabId: "activity" });
  w.to(740);
  await w.act({ kind: "switchTab", tabId: "talk" });
  assert.strictEqual(w.at(), 0, "the other tab is where it was: its top");
  w.to(120);
  await w.act({ kind: "switchTab", tabId: "activity" });
  assert.strictEqual(w.top(), "bots.activity");
  assert.strictEqual(w.at(), 740);
  await w.act(nav("bots.bot", { slug: "plan" }));
  assert.strictEqual(w.at(), 0, "a page opened starts at its top");
  w.to(55);
  await w.act({ kind: "navigateBack" });
  assert.strictEqual(w.at(), 740);
  await w.act({ kind: "switchTab", tabId: "talk" });
  assert.strictEqual(w.at(), 120, "each keeps its own");
  await w.act(nav("bots.bot", { slug: "plan" }));
  assert.strictEqual(w.at(), 0, "opened anew it is a visit of its own, not the last one's");
  await w.act({ kind: "navigateBack" });
  await w.act(nav("bots.bot", { slug: "travel" }));
  assert.strictEqual(w.at(), 0);
});

test("a screen gone back to from further up the stack is where it was left too", async () => {
  const w = longPages();
  await w.act(nav("bots.spaces"));
  w.to(300);
  await w.act(nav("bots.bot", { slug: "plan" }));
  await w.act(nav("bots.spaces"));
  assert.deepStrictEqual(w.stack(), ["bots.talk", "bots.spaces"]);
  assert.strictEqual(w.at(), 300);
});

test("a page never kept (cacheTtlSeconds 0) lands where it was once its fresh copy is in", async () => {
  const w = longPages({ slow: { "bots.activity": 40 }, extra: { "bots.activity": { cacheTtlSeconds: 0 } } });
  await w.act({ kind: "switchTab", tabId: "activity" });
  await w.tick(80); await w.p.settle();
  w.to(410);
  await w.act({ kind: "switchTab", tabId: "talk" });
  w.p.ctx.__a = { kind: "switchTab", tabId: "activity" };
  w.p.run("run(__a)");
  await w.tick(80); await w.p.settle();
  assert.strictEqual(w.top(), "bots.activity");
  assert.strictEqual(w.at(), 410);
});

test("the tab that is up, pressed again: its page fetched again and at its top, and nothing else does that", async () => {
  const w = longPages();
  await w.act({ kind: "switchTab", tabId: "activity" });
  w.to(740);
  const before = w.fetched.length;
  await w.act({ kind: "tabAgain" });
  assert.deepStrictEqual(w.fetched.slice(before), ["bots.activity"]);
  assert.strictEqual(w.at(), 0);
  assert.deepStrictEqual(w.stack(), ["bots.activity"]);
  assert.ok(w.p.run('COMPONENTS.includes("TabAgain") && ACTIONS.includes("tabAgain")'), "and the server is told this window can");
});
