"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createWakeListener } = require("./listenerWin.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 1500) { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error("timed out"); await sleep(3); } }

/** The listener's window and page, played: `sent` is what main told the page. */
function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wake-"));
  const model = path.join(dir, "m"); fs.writeFileSync(model, "x");
  const on = {}, sent = [], calls = [];
  const contents = { id: 1, send: (ch, p) => sent.push([ch, p]), on() {}, once(ev, f) { if (/finish|ready/.test(ev)) setImmediate(f); }, isLoading: () => false, session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } }, setWindowOpenHandler() {} };
  class Win { constructor() { this.webContents = contents; } loadFile() { return Promise.resolve(); } on() {} once() {} isDestroyed() { return false; } destroy() {} }
  const l = createWakeListener({
    BrowserWindow: Win, ipcMain: { on: (ch, f) => { on[ch] = f; }, handle: (ch, f) => { on[ch] = f; } }, webPrefs: (x) => x || {}, hardenWindow() {},
    models: { cached: () => model, ensure: async () => model }, names: () => ["Blip"], log() {},
    onCall: (s) => { calls.push(s); return "fire"; }, onSpeech() {},
  });
  const say = (ch, v) => on[ch]({ sender: contents, senderFrame: null }, v);
  return { l, sent, calls, say, of: (ch) => sent.filter(([c]) => c === ch).map(([, p]) => p) };
}

test("a call that counts keeps the microphone for the question's first words, then lets it go", async () => {
  const r = rig();
  r.l.sync(true);
  await until(() => r.l.state().running);
  r.say("listener:heard", { partial: "hey blip", fed: 5 });
  assert.strictEqual(r.calls.length, 1);
  r.l.hold(4000);
  r.l.sync(false);
  assert.strictEqual(r.l.state().running, true, "held open while the question's own microphone opens");
  r.say("listener:heard", { partial: "hey blip hey blip", fed: 6 });
  assert.strictEqual(r.calls.length, 1, "what it hears now is the question");
  const got = r.l.tail(Date.now());
  const [ask] = r.of("listener:tail");
  assert.ok(ask.from < ask.callEnd && ask.callEnd <= 5);
  r.say("listener:tail", { id: ask.id, pcm: new ArrayBuffer(8), rate: 16000, call: 0.4 });
  assert.deepStrictEqual([(await got).rate, (await got).call], [16000, 0.4]);
  assert.strictEqual(r.l.state().running, false);
  assert.strictEqual(await r.l.tail(Date.now()), null, "once");
});

test("a microphone that went away is opened again on the next tick, not a minute later", async () => {
  const r = rig();
  r.l.sync(true);
  await until(() => r.l.state().running);
  r.say("listener:status", { state: "lost", error: "track ended" });
  assert.strictEqual(r.l.state().running, false);
  r.l.sync(true);
  await until(() => r.l.state().running);
});
