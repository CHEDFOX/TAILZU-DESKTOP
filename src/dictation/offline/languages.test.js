// node --test
//
// Which models a computer keeps for writing without the internet: at most two, and the right two.
const test = require("node:test");
const assert = require("node:assert");
const { modelsFor } = require("./languages.js");

const models = { en: "https://m/en", "en-in": "https://m/en-in", hi: "https://m/hi", fr: "https://m/fr", te: "https://m/te", bad: "http://m/bad" };
const got = (o) => modelsFor({ models, language: "auto", system: [], country: "", zone: "", ...o }).map((m) => m.url.slice(10));

test("the computer's own languages, two at most", () => {
  assert.deepStrictEqual(got({ system: ["fr-FR", "en-US", "hi-IN"], country: "FR" }), ["fr", "en"]);
  assert.deepStrictEqual(got({ system: ["en-GB", "en-US"], country: "GB", zone: "Europe/London" }), ["en"], "one English, once");
  assert.deepStrictEqual(got({ system: ["sv-SE"] }), ["en"], "none of its languages has a model");
});

test("in India: Indian English and Hindi, also on a computer set to US English", () => {
  assert.deepStrictEqual(got({ system: ["en-US"], country: "US", zone: "Asia/Calcutta" }), ["en-in", "hi"]);
  assert.deepStrictEqual(got({ system: ["en-IN"], country: "IN" }), ["en-in", "hi"]);
  assert.deepStrictEqual(got({ system: ["te-IN", "en-US"], country: "IN" }), ["te", "en-in"], "their own language before Hindi");
  assert.deepStrictEqual(got({ system: ["hi-IN"], country: "IN" }), ["hi", "en-in"]);
});

test("a language chosen for dictation is the only one; one with no model falls back to the computer's", () => {
  assert.deepStrictEqual(got({ language: "hi", system: ["en-US"] }), ["hi"]);
  assert.deepStrictEqual(got({ language: "sv", system: ["fr-FR"] }), ["fr"]);
  assert.deepStrictEqual(got({ language: "bad", system: ["en-US"] }), ["en"], "an address that is not https is no model");
  assert.deepStrictEqual(modelsFor({ language: "auto", system: ["en-US"], models: null }), []);
});
