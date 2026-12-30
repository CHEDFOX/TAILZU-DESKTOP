const test = require("node:test");
const assert = require("node:assert");
const { voiceAnswer } = require("./voiceAnswer.js");

test("a short yes, no or change, in English and Hindi", () => {
  for (const s of ["yes", "Yes!", "yeah do it", "okay, go ahead", "um yes please", "haan", "theek hai", "haan bhej do", "हाँ"]) assert.strictEqual(voiceAnswer(s), "yes", s);
  for (const s of ["no", "No thanks.", "not now", "nahi", "stop", "no no", "मत करो"]) assert.strictEqual(voiceAnswer(s), "no", s);
  for (const s of ["change it", "edit", "badal do"]) assert.strictEqual(voiceAnswer(s), "edit", s);
});

test("anything that is not plainly one answer is no answer at all", () => {
  for (const s of ["", "yes but change the subject", "no, do it", "what did you say", "send the email to Raj now please okay", "yesterday"]) {
    assert.strictEqual(voiceAnswer(s), null, s);
  }
});
