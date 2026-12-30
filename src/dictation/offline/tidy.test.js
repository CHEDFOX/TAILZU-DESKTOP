// node --test
//
// Bare words made fit to paste, and the language they were said in.
const test = require("node:test");
const assert = require("node:assert");
const { tidy, best } = require("./tidy.js");

const en = (...texts) => texts.map((text) => ({ text, lang: "en" }));

test("each stretch is a sentence, and nothing else is changed", () => {
  assert.strictEqual(tidy(en("i will send it on friday", "i'm sure i'll be late")), "I will send it on friday. I'm sure I'll be late.");
  assert.strictEqual(tidy([...en("send it now"), { text: "मैं कल आऊँगा", lang: "hi" }]), "Send it now. मैं कल आऊँगा।");
  assert.strictEqual(tidy([{ text: "明日 送ります", lang: "ja" }, { text: "はい", lang: "ja" }]), "明日送ります。はい。");
  assert.strictEqual(tidy([{ text: "élan vital", lang: "fr" }]), "Élan vital.");
});

test("breaths, the engine's marks and a lone small word between pauses are not written", () => {
  assert.strictEqual(tidy(en("the", "um call me [unk]", "hmm")), "Call me.");
  assert.strictEqual(tidy([]), "");
  assert.strictEqual(tidy(en("yes")), "Yes.", "a word that says something stays");
});

const part = (text, conf, start, end) => ({ text, conf, start, end });
const read = (e, h) => best([{ lang: "en", parts: e }, { lang: "hi", parts: h }]).map((p) => p.text);

test("each stretch is the language's that was surer of it, so both can be in one recording", () => {
  assert.deepStrictEqual(read(
    [part("i will send it on friday", 0.95, 0.5, 3), part("year girl meeting henna", 0.75, 5, 7), part("to please report", 0.8, 7.4, 9)],
    [part("वसंत पा चुका", 0.6, 0.6, 2.8), part("यार कल मीटिंग है ना तो प्लीज रिपोर्ट", 0.93, 5, 9)],
  ), ["i will send it on friday", "यार कल मीटिंग है ना तो प्लीज रिपोर्ट"], "the English is one stretch's two parts against the Hindi's one");
});

test("sureness is weighed by words, and one uncertain word the other model did not hear is a noise", () => {
  assert.deepStrictEqual(read([part("ok", 1, 0, 0.4), part("bar bagel doing care a meeting", 0.6, 0.3, 3)], [part("ठीक है बता देना", 0.8, 0, 3)]), ["ठीक है बता देना"]);
  assert.deepStrictEqual(read([part("wind", 0.5, 4, 4.3)], [part("ठीक है", 0.9, 0, 1)]), ["ठीक है"]);
  assert.deepStrictEqual(read([part("yes", 0.98, 4, 4.3)], []), ["yes"]);
  assert.deepStrictEqual(read([], [part("[unk]", 1, 0, 1)]), []);
  assert.deepStrictEqual(best([{ lang: "en", parts: [part("wind", 0.5, 0, 1)] }]).length, 1, "with one model there is no other to ask");
});
