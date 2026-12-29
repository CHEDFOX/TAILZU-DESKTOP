// node --test
//
// The recorder's side of a question (and of plain dictation), run in a VM
// with a fake microphone, MediaRecorder, caption stream and meter.
// `out` is every message it sent the main process, in order. Plain
// dictation is run through the same page, to show it is as it was.
const test = require("node:test");
const assert = require("node:assert");
const vm = require("node:vm");
const fs = require("node:fs");
const { recorderFiles } = require("./testkit.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 2000) {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(5); }
}
const RECORDER_JS = recorderFiles().map((f) => [f, fs.readFileSync(f, "utf8")]);

function recorderPage(o = {}) {
  const opts = Object.assign({ voiced: true, finalText: "", done: true }, o);
  const out = [], on = {}, sockets = [], fetches = [], procs = [];
  // Its timers never keep the test process alive.
  const soft = (t) => { if (t && t.unref) t.unref(); return t; };
  class FakeWS {
    constructor(url) {
      this.url = url; this.readyState = 0; this.sent = []; sockets.push(this);
      soft(setTimeout(() => { if (this.readyState !== 0) return; this.readyState = 1; if (this.onopen) this.onopen(); }, 1));
    }
    send(m) {
      this.sent.push(m);
      if (typeof m !== "string" || JSON.parse(m).type !== "stop" || !opts.done) return;
      // The server's last words on it, then its end.
      soft(setTimeout(() => { if (opts.finalText) this.say({ type: "final", text: opts.finalText }); }, 4));
      soft(setTimeout(() => this.say({ type: "done" }), 8));
    }
    close() { this.readyState = 3; }
    say(m) { if (this.onmessage) this.onmessage({ data: JSON.stringify(m) }); }
  }
  class FakeMR {
    constructor() { this.state = "inactive"; this.mimeType = "audio/webm;codecs=opus"; }
    start() { this.state = "recording"; }
    stop() {
      if (opts.stopThrows) throw new Error("InvalidStateError");
      this.state = "inactive";
      soft(setTimeout(() => { if (this.ondataavailable) this.ondataavailable({ data: new Blob(["abc"]) }); if (this.onstop) this.onstop(); }, 3));
    }
    static isTypeSupported() { return true; }
  }
  // The audio clock moves, so the meter reads what arrived; whether it hears
  // a voice in it is the test's to say.
  const t0 = Date.now();
  class FakeAC {
    constructor() { this.sampleRate = 48000; this.destination = {}; }
    get currentTime() { return (Date.now() - t0) / 1000; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { const p = { connect() {}, disconnect() {} }; procs.push(p); return p; }
    createAnalyser() { return { connect() {}, fftSize: 2048, frequencyBinCount: 1024, getByteFrequencyData() {}, getFloatTimeDomainData() {} }; }
    close() {}
  }
  // The main process's token (recorder:token): `opts.token` plays it.
  const tz = { token: opts.token || (async () => "tok"), ...(opts.askHead ? { askHead: opts.askHead } : {}), ...(opts.offline ? { offline: opts.offline } : {}) };
  for (const k of ["onStart", "onTarget", "onField", "onAround", "onStop", "onCancel"]) tz[k] = (cb) => { on[k] = cb; };
  // Copied out of the page's realm, so they compare as plain objects here.
  for (const k of ["segment", "idle", "result", "askAudio", "askPause", "askText", "error", "partial"]) tz[k] = (p) => out.push([k, p && typeof p === "object" ? Object.assign({}, p) : p]);
  const meter = () => ({ feed: () => ({ voicedMs: opts.voiced ? 500 : 0, loudMs: opts.voiced ? 500 : 0 }) });
  const win = { tailzu: tz, TailzuKnobs: require("../../../knobs.js"), TailzuSpeech: { createSpeechMeter: meter }, AudioContext: FakeAC, MediaRecorder: FakeMR };
  const page = vm.createContext({
    window: win,
    navigator: { platform: "Linux x86_64", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
    MediaRecorder: FakeMR, WebSocket: FakeWS, AudioContext: FakeAC,
    // Two channels of a tenth of a second, as a decoded recording.
    OfflineAudioContext: class { async decodeAudioData() { return { length: 1600, numberOfChannels: 2, getChannelData: (c) => new Float32Array(1600).fill(c ? 1 : 0) }; } },
    Blob, FormData, AbortController, Response, console,
    setTimeout: (f, ms, ...a) => soft(setTimeout(f, ms, ...a)), clearTimeout,
    setInterval: (f, ms, ...a) => soft(setInterval(f, ms, ...a)), clearInterval,
    fetch: async (url, init) => {
      fetches.push(String(url));
      if (opts.fetch) return opts.fetch(url, init);
      return new Response(JSON.stringify({ cleanedText: "Hello there.", transcript: "hello there" }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  for (const [f, src] of RECORDER_JS) vm.runInContext(src, page, { filename: f });
  return {
    out, fetches, sockets,
    ws: () => sockets[sockets.length - 1],
    // A frame of the microphone's audio, as the audio graph hands it over.
    audio: (v = 0) => { const p = procs[procs.length - 1]; if (p && p.onaudioprocess) p.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(4096).fill(v) } }); },
    start: (p) => on.onStart(Object.assign({ baseUrl: "https://api.test", pauseFlush: false }, p)),
    stop: (session) => on.onStop({ session }),
    field: (p) => on.onField(p),
    run: (code) => vm.runInContext(code, page),
    end: () => on.onCancel({}),
    kinds: () => out.map(([k]) => k),
    get: (k) => out.filter(([x]) => x === k).map(([, p]) => p),
  };
}
const bytesOf = (d) => (d ? d.byteLength : null);

test("recorder: a streamed question sends its partials, its clip with the stream's words, then the final text; nothing is written", async () => {
  const r = recorderPage({ finalText: "where's the export button" });
  r.start({ session: 7, live: true, mode: "ask" });
  await sleep(15);
  assert.ok(r.ws(), "the question went to the caption stream");
  assert.ok(r.ws().url.endsWith("/v1/transcribe-stream"));
  r.ws().say({ type: "partial", text: "where's the export" });
  assert.deepStrictEqual(r.get("partial"), [{ session: 7, text: "where's the export" }]);
  r.stop(7);
  await until(() => r.get("askText").length === 1, 1000);
  const [clip] = r.get("askAudio");
  assert.strictEqual(clip.session, 7);
  assert.strictEqual(bytesOf(clip.data), 3, "the whole clip, kept beside the stream");
  assert.strictEqual(clip.text, "where's the export", "the stream's words as of the clip");
  assert.deepStrictEqual(r.get("askText"), [{ session: 7, text: "where's the export button", final: true }]);
  assert.strictEqual(r.get("askAudio").length, 1);
  assert.deepStrictEqual(r.fetches, [], "a question is never sent to be written");
  assert.ok(!r.kinds().some((k) => k === "result" || k === "segment" || k === "error"));
  r.end();
});

test("recorder: a question whose stream dropped while it was said still hands over its clip, and its final text at once", async () => {
  const r = recorderPage();
  r.start({ session: 9, live: true, mode: "ask" });
  await sleep(15);
  r.ws().say({ type: "partial", text: "what's this" });
  r.ws().onclose();    // the stream went; the recording goes on
  r.stop(9);
  await until(() => r.get("askAudio").length === 1 && r.get("askText").length === 1, 1000);
  assert.strictEqual(bytesOf(r.get("askAudio")[0].data), 3);
  assert.strictEqual(r.get("askAudio")[0].text, "what's this");
  assert.deepStrictEqual(r.get("askText"), [{ session: 9, text: "what's this", final: true }]);
  assert.ok(!r.kinds().includes("error"), "nothing to tell them: the words were kept");
  r.end();
});

test("recorder: a stream error after the stop only means the final text is what it had", async () => {
  const r = recorderPage({ done: false });
  r.start({ session: 10, live: true, mode: "ask" });
  await sleep(15);
  r.ws().say({ type: "partial", text: "solve this" });
  r.stop(10);
  await sleep(10);
  r.ws().say({ type: "error", code: "upstream", message: "The stream broke." });
  await until(() => r.get("askText").length === 1, 1000);
  assert.deepStrictEqual(r.get("askText"), [{ session: 10, text: "solve this", final: true }]);
  assert.ok(!r.kinds().includes("error"));
  r.end();
});

test("recorder: a question with no voice in it hands over no audio and no words, whatever the stream made of it", async () => {
  const r = recorderPage({ voiced: false, finalText: "uh" });
  r.start({ session: 11, live: true, mode: "ask" });
  await sleep(15);
  r.ws().say({ type: "partial", text: "uh" });
  r.stop(11);
  await until(() => r.get("askText").length === 1 && r.get("askAudio").length === 1, 1000);
  assert.strictEqual(r.get("askAudio")[0].data, null);
  assert.strictEqual(r.get("askAudio")[0].text, "");
  assert.deepStrictEqual(r.get("askText"), [{ session: 11, text: "", final: true }]);
  r.end();
});

test("recorder: a recorder that will not stop hands the question over with the stream's words at once", async () => {
  const r = recorderPage({ stopThrows: true, finalText: "what does this chart show" });
  r.start({ session: 12, live: true, mode: "ask" });
  await sleep(15);
  r.ws().say({ type: "partial", text: "what does this chart" });
  r.stop(12);
  await until(() => r.get("askAudio").length === 1 && r.get("askText").length === 1, 1000);
  assert.deepStrictEqual([r.get("askAudio")[0].data, r.get("askAudio")[0].text], [null, "what does this chart"]);
  assert.strictEqual(r.get("askText")[0].text, "what does this chart show");
  r.end();
});

test("recorder: the stream starts with the token as it is now, renewed when spent; what was said meanwhile, and a stop, go after the start", async () => {
  let release;
  const asked = [];
  // A token spent while the laptop slept: renewing it takes a moment.
  const r = recorderPage({ token: (renew) => { asked.push(renew); return new Promise((res) => { release = () => res("fresh"); }); } });
  r.start({ session: 7, live: true, mode: "ask", token: "spent" });
  await until(() => r.sockets.length === 1 && r.ws().readyState === 1 && release);
  r.audio(); r.audio();
  assert.deepStrictEqual(r.ws().sent, [], "nothing goes before the start: the server would drop it");
  r.stop(7);
  release();
  await until(() => r.ws().sent.length >= 4);
  const sent = r.ws().sent;
  const start = JSON.parse(sent[0]);
  assert.strictEqual(start.type, "start");
  assert.strictEqual(start.token, "fresh", "not the spent one it was started with");
  assert.strictEqual(start.purpose, "ask");
  assert.deepStrictEqual(asked, [false], "renewed only if spent: main decides");
  assert.ok([sent[1], sent[2]].every((f) => typeof f !== "string" && f.byteLength > 0), "the audio held for it, then");
  assert.strictEqual(JSON.parse(sent[3]).type, "stop", "the stop after it all");
  r.end();
});

test("recorder: an ASK's reply records one clip with no stream, as before", async () => {
  const r = recorderPage();
  r.start({ session: 13, live: false, mode: "ask" });
  await sleep(15);
  r.stop(13);
  await until(() => r.get("askAudio").length === 1, 1000);
  assert.strictEqual(r.sockets.length, 0, "no caption stream");
  assert.strictEqual(bytesOf(r.get("askAudio")[0].data), 3);
  assert.strictEqual(r.get("askAudio")[0].text, "");
  await sleep(20);
  assert.deepStrictEqual(r.get("askText"), [], "no final text to wait for");
  assert.deepStrictEqual(r.fetches, []);
  r.end();
});

test("recorder: a live dictation is as it was: captions, the recording written once, nothing for Ask", async () => {
  const r = recorderPage({ finalText: "hello there" });
  r.start({ session: 14, live: true });
  await sleep(15);
  r.ws().say({ type: "partial", text: "hello" });
  r.stop(14);
  await until(() => r.get("result").length === 1, 1000);
  await sleep(20);
  // The captions, the stream's final words included.
  assert.deepStrictEqual(r.get("partial"), [{ session: 14, text: "hello" }, { session: 14, text: "hello there" }]);
  assert.deepStrictEqual(r.fetches, ["https://api.test/v1/transcribe-clean"]);
  assert.strictEqual(r.get("result")[0].text, "Hello there.");
  assert.ok(!r.kinds().some((k) => k === "askAudio" || k === "askText"));
  r.end();
});

test("recorder: a batch dictation is as it was", async () => {
  const r = recorderPage();
  r.start({ session: 15, live: false });
  await sleep(15);
  r.stop(15);
  await until(() => r.get("result").length === 1, 1000);
  assert.strictEqual(r.sockets.length, 0);
  assert.deepStrictEqual(r.fetches, ["https://api.test/v1/transcribe-clean"]);
  assert.ok(!r.kinds().some((k) => k === "askAudio" || k === "askText"));
  r.end();
});

// ---- a question a spoken call opened ("hey Blip, draw a circle") --------------------------------------------------------

const firstSample = (f) => new Int16Array(f)[0];
test("recorder: after a call, what was said before this microphone opened goes first, in the stream and in the clip", async () => {
  const pcm = new Int16Array(8192).fill(8192), asked = [];
  let give;
  const r = recorderPage({ finalText: "hey blip draw a circle", askHead: (p) => { asked.push(p); return new Promise((res) => { give = () => res({ pcm: pcm.buffer, rate: 16000, call: 0.1 }); }); } });
  r.start({ session: 9, live: true, mode: "ask", head: true });
  await sleep(15);
  r.audio(0.5); r.audio(0.5);
  await until(() => asked.length === 1);
  assert.ok(Math.abs(asked[0].until - Date.now()) < 500, "until this microphone's own first sample");
  const frames = () => r.ws().sent.filter((m) => typeof m !== "string");
  assert.strictEqual(frames().length, 0, "nothing goes before the words that come first");
  give();
  await until(() => frames().length === 4);
  assert.ok(firstSample(frames()[0]) < 9000 && firstSample(frames()[3]) > 15000, "the listener's two frames, then this microphone's two");
  r.audio(0.5);
  assert.strictEqual(frames().length, 5);
  r.stop(9);
  await until(() => r.get("askAudio").length === 1);
  const clip = Buffer.from(r.get("askAudio")[0].data);
  assert.strictEqual(r.get("askAudio")[0].mime, "audio/wav");
  assert.strictEqual(clip.toString("latin1", 0, 4) + clip.toString("latin1", 8, 12), "RIFFWAVE");
  assert.strictEqual(clip.readUInt32LE(40), clip.length - 44, "a whole clip, its size said right");
  assert.strictEqual(clip.length - 44, frames().reduce((n, f) => n + f.byteLength, 0));
  r.end();
});

test("recorder: a listener with nothing to give changes nothing: this microphone's words, and its own clip", async () => {
  for (const askHead of [async () => null, async () => { throw new Error("gone"); }]) {
    const r = recorderPage({ finalText: "draw a circle", askHead });
    r.start({ session: 3, live: true, mode: "ask", head: true });
    await sleep(15);
    r.audio(0.5);
    await until(() => r.ws().sent.some((m) => typeof m !== "string"));
    r.stop(3);
    await until(() => r.get("askText").length === 1);
    assert.strictEqual(bytesOf(r.get("askAudio")[0].data), 3);
    r.end();
  }
});

test("recorder: words said while the stream is still connecting are kept for it", async () => {
  const r = recorderPage({ token: async () => { await sleep(60); return "tok"; } });
  r.start({ session: 4, live: true, mode: "ask" });
  await sleep(30);
  r.audio(0.5); r.audio(0.5);
  await until(() => r.ws() && r.ws().sent.filter((m) => typeof m !== "string").length === 2);
  r.end();
});

// ---- with no internet (offline.js) ----------------------------------------------------------------------------------------------

const down = async () => { throw new TypeError("Failed to fetch"); };
/** One dictation, start to stop. */
async function said(r, session, start, meanwhile) {
  r.start(Object.assign({ session, offline: true }, start));
  await sleep(10);
  if (meanwhile) r.run(meanwhile);
  if (start && start.field) r.field({ session, field: start.field });
  r.stop(session);
  await until(() => r.get("result").length + r.get("error").length > 0);
}

test("recorder: the server can't be reached: the recording is written on this computer, and marked so", async () => {
  for (const fetch of [down, async () => new Response("<html>bad gateway</html>", { status: 502 })]) {
    const got = [];
    const r = recorderPage({ fetch, offline: async (p) => { got.push(p); return { text: "Call me at five." }; } });
    await said(r, 1);
    assert.deepStrictEqual(r.get("result"), [{ session: 1, text: "Call me at five.", join: undefined, heard: "Call me at five.", offline: true }]);
    assert.deepStrictEqual([r.fetches.length, got.length, got[0].session, got[0].pcm.byteLength], [1, 1, 1, 3200], "the server first, once");
    assert.strictEqual(new Int16Array(got[0].pcm)[0], 16383, "both channels, as one");
    r.end();
  }
});

test("recorder: a server that answers is never second-guessed: no words left, signed out, too fast", async () => {
  for (const status of [200, 401, 429]) {
    let asked = 0;
    const r = recorderPage({ offline: async () => { asked++; return { text: "x" }; }, fetch: async () => new Response(JSON.stringify(status === 200 ? { cleanedText: "Hello." } : { code: "quota_exceeded" }), { status }) });
    await said(r, 1);
    assert.strictEqual(asked, 0);
    assert.strictEqual(r.get(status === 200 ? "result" : "error").length, 1);
    r.end();
  }
});

test("recorder: not turned on, or not able to: the failure is said as before, and says it was the network", async () => {
  let asked = 0;
  const off = recorderPage({ fetch: down, offline: async () => { asked++; return { text: "x" }; } });
  await said(off, 1, { offline: false });
  assert.strictEqual(asked, 0);
  assert.deepStrictEqual([off.get("error")[0].code, /Check your connection/.test(off.get("error")[0].message)], ["network", true]);
  off.end();
  for (const offline of [async () => null, async () => { throw new Error("gone"); }]) {
    const r = recorderPage({ fetch: down, offline });
    await said(r, 1);
    assert.strictEqual(r.get("error")[0].code, "network");
    r.end();
  }
});

test("recorder: nothing heard with no internet is said as it is with one", async () => {
  const r = recorderPage({ fetch: down, offline: async () => ({ text: "" }) });
  await said(r, 1);
  assert.match(r.get("error")[0].message, /no speech/);
  r.end();
});

test("recorder: said over selected text, nothing is written in its place", async () => {
  let asked = 0;
  const r = recorderPage({ fetch: down, offline: async () => { asked++; return { text: "Make this shorter." }; } });
  await said(r, 1, { field: { kind: "text", selection: "A long paragraph." } });
  assert.strictEqual(asked, 0);
  assert.strictEqual(r.get("result").length, 0);
  assert.match(r.get("error")[0].message, /selected was left as it is/);
  r.end();
});

test("recorder: a full stop held at the last pause goes in before the words written here, or alone at the end", async () => {
  let words = "Then the budget.";
  const r = recorderPage({ fetch: down, offline: async () => ({ text: words }) });
  await said(r, 1, {}, 'wrote.set(1, "I finished the report"); heldStops.set(1, ".")');
  assert.deepStrictEqual([r.get("result")[0].text, r.get("result")[0].join], [". Then the budget.", false]);
  r.end();
  words = "";
  const e = recorderPage({ fetch: down, offline: async () => ({ text: words }) });
  await said(e, 1, {}, 'heldStops.set(1, ".")');
  assert.deepStrictEqual([e.get("result")[0].text, e.get("result")[0].join], [".", false]);
  e.end();
});
