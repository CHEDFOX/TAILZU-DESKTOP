// node --test
//
// Which heard words are somebody calling it. The results here are the shapes a recognizer held to calling.js's grammar
// gave for real speech (vosk-model-small-en-us-0.15): ordinary talk comes back as "[unk]".
const test = require("node:test");
const assert = require("node:assert");
const { makeCalling } = require("./calling.js");
const { makeWake } = require("./wake.js");

const said = (...pairs) => ({ text: pairs.map((p) => p[0]).join(" "), result: pairs.map(([word, conf]) => ({ word, conf })) });
const c = makeCalling({ names: ["X0", "Blip", "Tailzu"] });

test("the grammar holds the names, the greetings with them, the summons, and [unk] last", () => {
  const g = c.grammar();
  for (const p of ["blip", "hey blip", "okay x zero", "hey buddy", "are you there", "can you help me", "hey"]) assert.ok(g.includes(p), p);
  assert.strictEqual(g[g.length - 1], "[unk]");
  assert.strictEqual(new Set(g).size, g.length, "no phrase twice");
  // Its own name as it is written is in there too, as words (an account's nickname, "Tailzu").
  assert.ok(g.includes("tailzu"));
});

test("its name said first is sure: start at once", () => {
  for (const r of [said(["hey", 1], ["blip", 1]), said(["okay", 1], ["blip", 1]), said(["hey", 1], ["x", 1], ["zero", 1]), said(["blip", 1], ["[unk]", 1])]) {
    const s = c.score(r);
    assert.strictEqual(s.kind, "name", r.text);
    assert.ok(s.score >= 0.85, `${r.text}: ${s.score}`);
  }
});

test("calling it without its name is likely, not sure: it waits for them to go on talking", () => {
  for (const r of [said(["hey", 1], ["buddy", 1]), said(["hey", 1], ["bot", 1]), said(["excuse", 1], ["me", 1], ["can", 1], ["you", 1], ["help", 1], ["me", 1]),
    said(["you", 0.93], ["there", 1]), said(["are", 1], ["you", 1], ["there", 1])]) {
    const s = c.score(r);
    assert.ok(s.score >= 0.45 && s.score < 0.85, `${r.text}: ${s.score}`);
  }
});

test("ordinary talk, a greeting to somebody else, or a mention mid-sentence is not a call", () => {
  assert.strictEqual(c.score(said(["[unk]", 1])).score, 0);
  // "the weather is nice today" was heard as "[unk] hey".
  assert.strictEqual(c.score(said(["[unk]", 1], ["hey", 0.8])).score, 0);
  // "hey mom" was heard as "hey".
  assert.ok(c.score(said(["hey", 0.72])).score < 0.45);
  // "I told blip about it": a mention.
  const m = c.score(said(["[unk]", 1], ["blip", 1], ["[unk]", 1]));
  assert.strictEqual(m.kind, "mention");
  assert.ok(m.score < 0.85);
});

test("a call run on from talk before it is still a call when there was a pause before it, and a mention when there was not", () => {
  const timed = (...w) => ({ text: w.map((x) => x[0]).join(" "), result: w.map(([word, start, end]) => ({ word, conf: 1, start, end })) });
  // "pass me the salt … hey blip", one result from the recognizer with a second's silence in it.
  assert.strictEqual(c.score(timed(["[unk]", 0, 1.2], ["hey", 2.3, 2.5], ["blip", 2.5, 2.8])).kind, "name");
  // "… and then hey blip said", run together.
  const m = c.score(timed(["[unk]", 0, 1.2], ["hey", 1.25, 1.4], ["blip", 1.4, 1.7]));
  assert.strictEqual(m.kind, "mention");
  assert.ok(m.score < 0.45, "a mention never starts it on its own (below wake.js's minHeard)");
  // How many words came after the call: speech that followed it, in the same result.
  assert.strictEqual(c.score(timed(["hey", 0, 0.2], ["buddy", 0.2, 0.5], ["[unk]", 0.6, 1.5])).rest, 1);
});

test("a word the recognizer was unsure of counts for less", () => {
  assert.ok(c.score(said(["x", 0.4], ["zero", 0.5])).score < c.score(said(["x", 1], ["zero", 1])).score);
});

test("a partial starts it only for its name said first", () => {
  assert.strictEqual(c.scorePartial("hey blip").kind, "name");
  assert.strictEqual(c.scorePartial("hey buddy").score, 0);
  assert.strictEqual(c.scorePartial("[unk] blip").score, 0);
});

test("the server's words and scores replace the defaults", () => {
  const k = makeCalling({ names: ["Nova"], sounds: [], greetings: ["suno"], addresses: [], summons: ["kahan ho"], scores: { summons: 0.9 } });
  assert.deepStrictEqual(k.grammar(), ["kahan ho", "nova", "suno", "suno nova", "[unk]"]);
  assert.strictEqual(k.score({ text: "kahan ho" }).score, 0.9);
  assert.strictEqual(k.score({ text: "suno nova" }).kind, "name");
});

test("with wake.js: a name fires; a likely call fires only once speech follows; talk never does", () => {
  let t = 0;
  const w = makeWake({ now: () => t });
  w.context({ on: true });
  assert.strictEqual(w.heard(c.score(said(["hey", 1], ["blip", 1])).score), "fire");
  t += 5000;
  assert.strictEqual(w.heard(c.score(said(["hey", 1], ["buddy", 1])).score), "waiting");
  assert.strictEqual(w.speech(), "fire");
  t += 5000;
  assert.strictEqual(w.heard(c.score(said(["[unk]", 1], ["hey", 0.8])).score), "ignored");
});

test("the listener's knob fallbacks (listenerWin.js, written out for the knob manifest) are calling.js's own", () => {
  const fs = require("fs");
  const src = fs.readFileSync(require.resolve("./listenerWin.js"), "utf8");
  const { DEFAULTS } = require("./calling.js");
  const literal = (key) => {
    const m = new RegExp(`(?:list|obj|num)\\("desktop\\.wake\\.${key}",\\s*([\\s\\S]*?)\\),?\\n`).exec(src);
    assert.ok(m, key);
    return JSON.parse(m[1].replace(/([{,]\s*)(\w+):/g, '$1"$2":'));
  };
  for (const k of ["sounds", "greetings", "addresses", "summons", "scores", "pauseS"]) assert.deepStrictEqual(literal(k), DEFAULTS[k], k);
});

test("the question is what comes after the call, however the recogniser wrote the call", () => {
  for (const [t, want] of [
    ["Hey Blip, draw a circle on my screen.", "draw a circle on my screen."], ["Blip shut down the computer", "shut down the computer"],
    ["Hey X0, what's this?", "what's this?"], ["Hey, bleep. Open Chrome", "Open Chrome"], ["OK flip open my mail", "open my mail"],
    ["Hey buddy, can you hear me", "can you hear me"], ["Hey Blip.", ""], ["Blip!", ""], ["Hey.", ""], ["draw a star", "draw a star"],
    ["Clipboard history", "Clipboard history"], ["", ""],
  ]) assert.strictEqual(c.dropCall(t), want, t);
});

test("a final result says when the call was, on the recogniser's clock", () => {
  const s = c.score({ text: "hey blip [unk]", result: [{ word: "hey", conf: 1, start: 4.1, end: 4.3 }, { word: "blip", conf: 1, start: 4.3, end: 4.7 }, { word: "[unk]", conf: 1, start: 4.8, end: 6 }] });
  assert.deepStrictEqual([s.start, s.end, s.rest], [4.1, 4.7, 1]);
});
