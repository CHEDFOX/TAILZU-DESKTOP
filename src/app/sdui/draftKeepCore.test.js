// node --test
//
// THE TYPE BOX REMEMBERS (draftKeepCore.js): every rule on its own, with the window's IO made up here (a clock the test moves,
// requests the test answers, a record in memory, a field that is a value).
const test = require("node:test");
const assert = require("node:assert");
const { DraftKeeper, dkNorm, dkText, dkMention, dkShape, dkSame } = require("./draftKeepCore.js");

const BOX = "talk", PATH = "/v1/botsapp/drafts/talk";

function rig(o = {}) {
  let now = 0, seq = 0;
  let timers = [];
  const gets = [], puts = [];
  const store = new Map(Object.entries(o.records || {}));
  const writes = [];
  const io = {
    setTimer: (fn, ms) => { const t = { id: ++seq, fn, at: now + ms }; timers.push(t); return t.id; },
    clearTimer: (id) => { timers = timers.filter((t) => t.id !== id); },
    get: (path) => new Promise((resolve, reject) => gets.push({ path, resolve, reject })),
    put: (path, body) => new Promise((resolve, reject) => puts.push({ path, body: JSON.parse(JSON.stringify(body)), resolve, reject })),
    read: (box) => (store.has(box) ? store.get(box) : null),
    write: (box, r) => { store.set(box, JSON.parse(JSON.stringify(r))); writes.push(box); },
    from: "run-me",
    quietMs: () => (o.quietMs != null ? o.quietMs : 1200),
  };
  const k = new DraftKeeper(io);
  const field = (shape, value) => {
    const f = { shape, value, wrote: [], read: () => f.value, write: (v) => { f.wrote.push(v); f.value = v; } };
    return f;
  };
  const tick = (ms) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = due.at;
      due.fn();
    }
    now = until;
  };
  const settle = () => new Promise((r) => setImmediate(r));
  const err = (status) => Object.assign(new Error("x"), { status });
  return { k, io, gets, puts, store, writes, field, tick, settle, err, rec: () => store.get(BOX), timers: () => timers.length };
}

test("either shape reads in either field: a plain box takes an object's text, an @ field a string with no chips", () => {
  assert.strictEqual(dkText({ text: "hi", toId: "u1" }), "hi");
  assert.strictEqual(dkText("hi"), "hi");
  assert.strictEqual(dkText(null), "");
  assert.deepStrictEqual(dkMention("hi"), { text: "hi", toId: "", toName: "", bot: "", botName: "", thingId: "", thingTitle: "" });
  assert.strictEqual(dkMention({ text: "a", toId: "u1", toName: "Mom" }).toName, "Mom");
  assert.strictEqual(dkShape({ text: "a", toId: "u1" }, "text"), "a");
  assert.strictEqual(dkShape(null, "text"), "");
  // Empty is null, as the server keeps it; an object whose text is empty is empty.
  assert.strictEqual(dkNorm(""), null);
  assert.strictEqual(dkNorm({ text: "", toId: "u1" }), null);
  assert.strictEqual(dkNorm({ text: "x", n: 3 }).n, undefined);
  assert.ok(dkSame("hi", { text: "hi", toId: "u1" }, "text"));
  assert.ok(!dkSame("hi", { text: "hi", toId: "u1" }, "mention"));
});

test("appearing with nothing kept: nothing written into the box, the server asked", async () => {
  const r = rig();
  const f = r.field("text", "");
  r.k.attach(BOX, PATH, f);
  r.k.appear(BOX);
  assert.deepStrictEqual(f.wrote, []);
  assert.strictEqual(r.gets.length, 1);
  assert.strictEqual(r.gets[0].path, PATH);
  r.gets[0].resolve({ value: null, at: 0 });
  await r.settle();
  assert.deepStrictEqual(f.wrote, []);
  assert.strictEqual(r.puts.length, 0);
});

test("appearing with a record: its words in the box at once, in the field's shape, then the server asked", () => {
  const r = rig({ records: { talk: { value: { text: "half a thought", toId: "u1", toName: "Mom" }, at: 50, dirty: false } } });
  const t = r.field("text", "");
  r.k.attach(BOX, PATH, t);
  r.k.appear(BOX);
  assert.deepStrictEqual(t.wrote, ["half a thought"]);
  assert.strictEqual(r.gets.length, 1);
  const r2 = rig({ records: { talk: { value: "plain words", at: 50, dirty: false } } });
  const m = r2.field("mention", { text: "" });
  r2.k.attach(BOX, PATH, m);
  r2.k.appear(BOX);
  assert.strictEqual(m.wrote[0].text, "plain words");
  assert.strictEqual(m.wrote[0].toId, "");
});

test("seed: words the server started the box with are a fresh edit, kept and recorded; else the record's words", () => {
  const r = rig({ records: { talk: { value: "old", at: 5, dirty: false } } });
  r.k.attach(BOX, PATH, null);
  assert.strictEqual(r.k.seed(BOX, "", "text"), "old");
  assert.strictEqual(r.k.seed(BOX, "old", "text"), undefined);
  assert.strictEqual(r.k.seed(BOX, "from the server", "text"), undefined);
  assert.deepStrictEqual(r.rec(), { value: "from the server", at: 5, dirty: true });
});

test("appearing dirty: the local words are pushed and the server's are never asked for", async () => {
  const r = rig({ records: { talk: { value: "typed offline", at: 10, dirty: true } } });
  const f = r.field("text", "");
  r.k.attach(BOX, PATH, f);
  r.k.appear(BOX);
  assert.deepStrictEqual(f.wrote, ["typed offline"]);
  assert.strictEqual(r.gets.length, 0);
  assert.strictEqual(r.puts.length, 1);
  assert.deepStrictEqual(r.puts[0].body, { value: "typed offline", from: "run-me" });
  r.puts[0].resolve({ at: 77 });
  await r.settle();
  assert.deepStrictEqual(r.rec(), { value: "typed offline", at: 77, dirty: false });
});

test("a GET answered while the record is dirty: its words are ignored and the local ones pushed", async () => {
  const r = rig({ records: { talk: { value: "mine", at: 10, dirty: false } } });
  const f = r.field("text", "mine");
  r.k.attach(BOX, PATH, f);
  r.k.appear(BOX);
  // Dirty without a change seen by this keeper (another tab of the same run wrote the record, a failed PUT before a restart).
  r.store.set(BOX, { value: "mine", at: 10, dirty: true });
  r.gets[0].resolve({ value: "theirs", at: 99 });
  await r.settle();
  assert.strictEqual(f.value, "mine");
  assert.strictEqual(r.puts.length, 1);
  assert.strictEqual(r.puts[0].body.value, "mine");
});

test("the server newer than a clean record: adopted into the field and the record; older or the same: nothing", async () => {
  const r = rig({ records: { talk: { value: "phone wrote less", at: 10, dirty: false } } });
  const f = r.field("text", "phone wrote less");
  r.k.attach(BOX, PATH, f);
  r.k.appear(BOX);
  r.gets[0].resolve({ value: { text: "phone wrote more", toId: "u1" }, at: 20 });
  await r.settle();
  assert.deepStrictEqual(f.wrote, ["phone wrote more"]);
  assert.deepStrictEqual(r.rec(), { value: { text: "phone wrote more", toId: "u1" }, at: 20, dirty: false });

  const o = rig({ records: { talk: { value: "newer here", at: 30, dirty: false } } });
  const g = o.field("text", "newer here");
  o.k.attach(BOX, PATH, g);
  o.k.appear(BOX);
  o.gets[0].resolve({ value: "older there", at: 30 });
  await o.settle();
  assert.deepStrictEqual(g.wrote, []);
  assert.deepStrictEqual(o.rec(), { value: "newer here", at: 30, dirty: false });
});

test("an adopt does not echo: the field's own change that follows sends nothing", async () => {
  const r = rig();
  const f = r.field("text", "");
  r.k.attach(BOX, PATH, f);
  r.k.appear(BOX);
  r.gets[0].resolve({ value: "from the phone", at: 5 });
  await r.settle();
  r.k.change(BOX, f.value, "text");
  r.tick(5000);
  assert.strictEqual(r.puts.length, 0);
  assert.strictEqual(r.rec().dirty, false);
});

test("a failed GET changes nothing", async () => {
  const r = rig({ records: { talk: { value: "kept", at: 3, dirty: false } } });
  const f = r.field("text", "kept");
  r.k.attach(BOX, PATH, f);
  r.k.appear(BOX);
  r.gets[0].reject(r.err(503));
  await r.settle();
  assert.deepStrictEqual(f.wrote, []);
  assert.deepStrictEqual(r.rec(), { value: "kept", at: 3, dirty: false });
});

test("typing: the record is dirty at once and one PUT goes after the quiet time, each change starting it again", async () => {
  const r = rig();
  r.k.attach(BOX, PATH, r.field("text", ""));
  r.k.change(BOX, "h", "text");
  assert.deepStrictEqual(r.rec(), { value: "h", at: 0, dirty: true });
  r.tick(1000);
  r.k.change(BOX, "he", "text");
  r.tick(1000);
  r.k.change(BOX, "hey", "text");
  r.tick(1199);
  assert.strictEqual(r.puts.length, 0);
  r.tick(1);
  assert.strictEqual(r.puts.length, 1);
  assert.deepStrictEqual(r.puts[0].body, { value: "hey", from: "run-me" });
  r.puts[0].resolve({ at: 40 });
  await r.settle();
  assert.deepStrictEqual(r.rec(), { value: "hey", at: 40, dirty: false });
  // The quiet time is the knob's.
  const q = rig({ quietMs: 300 });
  q.k.attach(BOX, PATH, q.field("text", ""));
  q.k.change(BOX, "x", "text");
  q.tick(300);
  assert.strictEqual(q.puts.length, 1);
});

test("the same words as kept are no change", () => {
  const r = rig({ records: { talk: { value: "same", at: 4, dirty: false } } });
  r.k.attach(BOX, PATH, r.field("text", "same"));
  r.k.change(BOX, "same", "text");
  r.k.change(BOX, { text: "same" }, "text");
  assert.strictEqual(r.timers(), 0);
  assert.deepStrictEqual(r.rec(), { value: "same", at: 4, dirty: false });
});

test("emptying the box (a send) goes at once, as null", async () => {
  const r = rig({ records: { talk: { value: "sent now", at: 4, dirty: false } } });
  r.k.attach(BOX, PATH, r.field("mention", { text: "sent now" }));
  r.k.change(BOX, undefined, "mention");
  assert.strictEqual(r.puts.length, 1);
  assert.deepStrictEqual(r.puts[0].body, { value: null, from: "run-me" });
  r.puts[0].resolve({ at: 9 });
  await r.settle();
  assert.deepStrictEqual(r.rec(), { value: null, at: 9, dirty: false });
});

test("a PUT answered after more typing: still dirty, and the next PUT, already on the timer, sends the newer words", async () => {
  const r = rig();
  r.k.attach(BOX, PATH, r.field("text", ""));
  r.k.change(BOX, "first", "text");
  r.tick(1200);
  assert.strictEqual(r.puts.length, 1);
  r.k.change(BOX, "first and more", "text");
  r.puts[0].resolve({ at: 11 });
  await r.settle();
  assert.deepStrictEqual(r.rec(), { value: "first and more", at: 11, dirty: true });
  r.tick(1200);
  assert.strictEqual(r.puts.length, 2);
  assert.strictEqual(r.puts[1].body.value, "first and more");
  r.puts[1].resolve({ at: 12 });
  await r.settle();
  assert.deepStrictEqual(r.rec(), { value: "first and more", at: 12, dirty: false });
});

test("one PUT at a time: an emptying while one is out goes when it is back", async () => {
  const r = rig();
  r.k.attach(BOX, PATH, r.field("text", ""));
  r.k.change(BOX, "abc", "text");
  r.tick(1200);
  r.k.change(BOX, "", "text");
  assert.strictEqual(r.puts.length, 1);
  r.puts[0].resolve({ at: 3 });
  await r.settle();
  assert.strictEqual(r.puts.length, 2);
  assert.strictEqual(r.puts[1].body.value, null);
});

test("a failed PUT stays dirty and goes again on the next change, the next appearance, the focus; a 400 never with the same words", async () => {
  const r = rig();
  const f = r.field("text", "");
  r.k.attach(BOX, PATH, f);
  r.k.change(BOX, "offline words", "text");
  r.tick(1200);
  r.puts[0].reject(r.err(503));
  await r.settle();
  assert.deepStrictEqual(r.rec(), { value: "offline words", at: 0, dirty: true });
  // The focus back.
  r.k.focus();
  assert.strictEqual(r.puts.length, 2);
  r.puts[1].reject(r.err(0));
  await r.settle();
  // The next appearance.
  f.value = "offline words";
  r.k.appear(BOX);
  assert.strictEqual(r.puts.length, 3);
  assert.strictEqual(r.gets.length, 0);
  r.puts[2].reject(r.err(503));
  await r.settle();
  // The next change.
  r.k.change(BOX, "offline words!", "text");
  r.tick(1200);
  assert.strictEqual(r.puts.length, 4);
  // Refused as it is: not again with the same words, whatever comes.
  r.puts[3].reject(r.err(400));
  await r.settle();
  f.value = "offline words!";
  r.k.focus();
  r.k.appear(BOX);
  assert.strictEqual(r.puts.length, 4);
  assert.strictEqual(r.rec().dirty, true);
  // Changed words are tried.
  r.k.change(BOX, "offline words!!", "text");
  r.tick(1200);
  assert.strictEqual(r.puts.length, 5);
});

test("going away, losing the focus: a waiting PUT goes now", () => {
  const r = rig();
  r.k.attach(BOX, PATH, r.field("text", ""));
  r.k.change(BOX, "leaving", "text");
  r.k.leave(BOX);
  assert.strictEqual(r.puts.length, 1);
  assert.strictEqual(r.puts[0].body.value, "leaving");
  const b = rig();
  b.k.attach(BOX, PATH, b.field("text", ""));
  b.k.change(BOX, "blurred", "text");
  b.k.flushAll();
  assert.strictEqual(b.puts.length, 1);
  assert.strictEqual(b.timers(), 0);
  // Nothing waiting: nothing sent.
  b.k.flushAll();
  assert.strictEqual(b.puts.length, 1);
});

test("the focus back with nothing waiting asks the server and adopts as on appearing", async () => {
  const r = rig({ records: { talk: { value: "a", at: 1, dirty: false } } });
  const f = r.field("text", "a");
  r.k.attach(BOX, PATH, f);
  r.k.focus();
  assert.strictEqual(r.gets.length, 1);
  r.gets[0].resolve({ value: "b", at: 2 });
  await r.settle();
  assert.deepStrictEqual(f.wrote, ["b"]);
  // A box no longer on screen is not asked for.
  r.k.leave(BOX);
  r.k.focus();
  assert.strictEqual(r.gets.length, 1);
});

test("the live event: our own echo is nothing; another device's is asked for only when on screen, clean and newer", async () => {
  const r = rig({ records: { talk: { value: "a", at: 10, dirty: false } } });
  const f = r.field("text", "a");
  r.k.attach(BOX, PATH, f);
  r.k.live(BOX, { from: "run-me", at: 99 });
  assert.strictEqual(r.gets.length, 0);
  r.k.live(BOX, { from: "phone", at: 10 });
  assert.strictEqual(r.gets.length, 0);
  r.k.live("other", { from: "phone", at: 99 });
  assert.strictEqual(r.gets.length, 0);
  r.k.live(BOX, { from: "phone", at: 11 });
  assert.strictEqual(r.gets.length, 1);
  r.gets[0].resolve({ value: "from the phone", at: 11 });
  await r.settle();
  assert.deepStrictEqual(f.wrote, ["from the phone"]);
  // Dirty: not asked for.
  r.k.change(BOX, "typing here", "text");
  r.k.live(BOX, { from: "phone", at: 50 });
  assert.strictEqual(r.gets.length, 1);
  // Off screen: not asked for.
  const o = rig({ records: { talk: { value: "a", at: 10, dirty: false } } });
  o.k.attach(BOX, PATH, null);
  o.k.live(BOX, { from: "phone", at: 50 });
  assert.strictEqual(o.gets.length, 0);
});

test("a GET answer that was asked before a change is not adopted (nor while typing, nor over the caret)", async () => {
  const r = rig({ records: { talk: { value: "a", at: 1, dirty: false } } });
  const f = r.field("text", "a");
  r.k.attach(BOX, PATH, f);
  r.k.appear(BOX);
  r.k.change(BOX, "ab", "text");
  f.value = "ab";
  r.gets[0].resolve({ value: "from elsewhere", at: 5 });
  await r.settle();
  assert.deepStrictEqual(f.wrote, []);
  assert.strictEqual(f.value, "ab");
  assert.deepStrictEqual(r.rec(), { value: "ab", at: 1, dirty: true });
  // Even sent and taken, an answer from before stays ignored.
  r.tick(1200);
  r.puts[0].resolve({ at: 6 });
  await r.settle();
  assert.deepStrictEqual(f.wrote, []);
});

test("a plain box writing over an @ field's record keeps its words only", () => {
  const r = rig({ records: { talk: { value: { text: "hi", toId: "u1", toName: "Mom" }, at: 2, dirty: false } } });
  r.k.attach(BOX, PATH, r.field("text", "hi"));
  r.k.change(BOX, "hi there", "text");
  assert.deepStrictEqual(r.rec(), { value: "hi there", at: 2, dirty: true });
  const m = rig();
  m.k.attach(BOX, PATH, m.field("mention", null));
  m.k.change(BOX, { text: "yo", toId: "u2", toName: "Rohan", bot: "", botName: "", thingId: "", thingTitle: "" }, "mention");
  assert.strictEqual(m.rec().value.toName, "Rohan");
});

test("clear: nothing kept in memory, no timer left", () => {
  const r = rig();
  r.k.attach(BOX, PATH, r.field("text", ""));
  r.k.change(BOX, "x", "text");
  r.k.clear();
  assert.strictEqual(r.timers(), 0);
  assert.strictEqual(r.k.boxes.size, 0);
});
