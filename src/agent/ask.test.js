// node --test
//
// ask.js is the wiring between the recorder, the guide's window, the driver
// and agent.js, so its tests are runs of a whole question with each of those
// faked: a BrowserWindow that records what it is sent, a screen with one
// display, a recorder that is only a list of messages, a driver with one
// snapshot, and a server (fetch) that answers /v1/agent from a script.

const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { createAsk } = require("./ask.js");
const { pillAskMove, capsuleRect } = require("./pillAsk.js");
const { createPeekWatch, PEEK_GONE_MS, PEEK_HOME_MS } = require("./peek.js");
const { createAskSetup } = require("./askSetup.js");
const agentCore = require("./run/agent.js");
const { mainProcess } = require("../main/testkit.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 2000) {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(5); }
}

const WORK = { x: 100, y: 40, width: 1400, height: 860 };
const SNAP = {
  ok: true, app: { name: "Keynote", pid: 7 }, window: { frame: [100, 40, 1200, 800] }, focused: null, selection: "",
  scale: "points", truncated: false, ms: 4,
  elements: [
    { id: "e1", role: "button", label: "Export", frame: [1100, 60, 80, 30] },
    { id: "e2", role: "button", label: "Send", frame: [1180, 780, 60, 30] },
  ],
};

function ndjson(events) {
  const body = events.map((e) => JSON.stringify(e) + "\n").join("");
  return new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
}

function harness(opts = {}) {
  let screenPoint = null;   // where the pointer is, when a test moves it (setPoint)
  const sent = [];          // what the guide window was sent
  const voiceState = { off: opts.voiceOff === true };   // the speaker button's choice
  const textState = { scale: opts.textScale || 1 };     // the card's text size, as they last asked for it
  const recorder = [];      // what the recorder was sent
  const log = [];           // both, in the order they happened
  const windows = [];
  const requests = [];      // /v1/agent bodies
  const speakCalls = [];
  const taskCalls = [];
  const ipc = new EventEmitter();
  const ipcMain = { on: (ch, f) => ipc.on(ch, f) };
  class FakeWindow {
    constructor(o) {
      this.o = o; this.visible = false; this.destroyed = false; this.ignore = []; this.handlers = {}; this.wc = {};
      const self = this;
      this.webContents = {
        send: (ch, m) => {
          if (ch !== "guide" || self.destroyed) return;
          (self.got || (self.got = [])).push(m);
          sent.push(m); log.push("guide:" + m.type);
          // The page says when it has finished saying something.
          // `sayMs`: how long each sentence takes it to say.
          if (m.type === "voice" && !opts.mute) {
            const spoke = () => ipc.emit("guide:spoken", { sender: self.webContents });
            if (opts.sayMs) setTimeout(spoke, opts.sayMs); else setImmediate(spoke);
          }
        },
        once: (ev, f) => { if (ev === "did-finish-load") setImmediate(f); },
        on: (ev, f) => { self.wc[ev] = f; },
      };
      windows.push(self);
    }
    setVisibleOnAllWorkspaces() {}
    getBounds() { return this.bounds || { x: 0, y: 0, width: 1440, height: 900 }; }
    setIgnoreMouseEvents(v, o) { this.ignore.push([v, o]); }
    setContentProtection(v) { this.protected = v; }
    setShape(r) { (this.shapes || (this.shapes = [])).push(r); }
    setAlwaysOnTop(on, level, rel) { this.top = [on, level, rel]; }
    moveTop() { this.raised = (this.raised || 0) + 1; }
    setFocusable(v) { this.focusable = v; }
    focus() {}
    loadFile(f) { this.file = f; }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    destroy() { this.destroyed = true; this.visible = false; }
    on(ev, f) { this.handlers[ev] = f; }
  }
  // The stream's final text is not waited for unless a test says so: most
  // of them hand over a clip and nothing else.
  // trustCommands off: these tests are of the yes card, which a command now skips for ordinary steps (agent.test.js "said as a command").
  // desktop.agent.thread is on by default (Ask is a conversation): the tests whose premise is one question and one card
  // that goes doneMs after say "desktop.agent.thread": false in their own knobs.
  const knobs = Object.assign({ "desktop.agent.serverVoice": false, "desktop.agent.settleMs": 0, "desktop.agent.doneMs": 50, "desktop.agent.finalTextMs": 0, "desktop.agent.askOpensMic": true, "desktop.agent.trustCommands": false }, opts.knobs);
  for (const k of opts.unset || []) delete knobs[k];
  const pick = (k, f) => (k in knobs ? knobs[k] : f);
  const actions = [];
  let ask = null;
  const driver = {
    available: () => true, start() {}, stop() {},
    snapshot: async () => opts.snap || SNAP,
    press: async (id) => { actions.push(["press", id]); return { ok: true, how: "AXPress" }; },
    click: async (id) => { actions.push(["click", id]); return { ok: true }; },
    setValue: async () => ({ ok: true }), focus: async () => ({ ok: true }), scroll: async () => ({ ok: true }),
    key: async (k) => { actions.push(["key", k]); if (opts.onKey) opts.onKey(k, ask); return { ok: true }; }, open: async () => ({ ok: true }),
  };
  // The window's picture and its text, read at Alt twice, for the tests of
  // the picture path; without it the driver has no look, as v1's had not.
  if (opts.look) driver.look = async () => opts.look;
  const steps = opts.steps || [[{ t: "heard", text: "where's export", mode: "show" }, { t: "say", text: "Top right." }, { t: "point", id: "e1", caption: "Export" }, { t: "done" }]];
  let seq = 100;
  // The real agent, watched: what it is told (begin, preview, heard), and the
  // dependencies it is handed (the guide, the picture path).
  const calls = [], asked = { n: 0 };
  const startsAtHeard = [];   // how many recordings had been started when each question was heard
  let deps = null;
  const allowed = (opts.allowed || []).slice();
  ask = createAsk({
    BrowserWindow: FakeWindow,
    platform: opts.platform,
    createAgent: (d) => {
      deps = d;
      const real = agentCore.createAgent(d);
      return Object.assign({}, real, {
        begin: (o) => { calls.push(["begin", o]); return real.begin(o); },
        heard: (a, o) => { startsAtHeard.push(recorder.filter(([c]) => c === "start-recording").length); calls.push(["heard", a, o]); return real.heard(a, o); },
        preview: (t) => { calls.push(["preview", t]); if (typeof real.preview === "function") return real.preview(t); return undefined; },
      });
    },
    nativeImage: opts.nativeImage,
    // main.js's clipper, when a test plays one: a clip of the window in front.
    recordClip: opts.recordClip,
    picturesAlways: () => allowed.slice(),
    allowPicturesAlways: (a) => allowed.push(a),
    // The setup card's yes for every app (main.js localState.askPicturesAlwaysAll),
    // and what a look said about Screen Recording, when a test plays them.
    picturesAlwaysAll: opts.alwaysAll != null ? () => opts.alwaysAll : undefined,
    // The card's speaker button, as main keeps it (localState.askVoiceOff).
    voiceOff: () => voiceState.off === true,
    setVoiceOff: (off) => { voiceState.off = off === true; },
    textScale: () => textState.scale,
    setTextScale: (v) => { textState.scale = v; },
    lookPermission: opts.lookPermission,
    screen: opts.screen || {
      getCursorScreenPoint: () => (screenPoint ? screenPoint() : { x: 500, y: 400 }),
      getDisplayNearestPoint: () => ({ workArea: WORK }),
      screenToDipRect: (_w, r) => r,
    },
    ipcMain,
    // Words from the server, when a test sends some (`labels`).
    knobs: { num: pick, bool: pick, str: pick, txt: (k, f, v) => { const w = opts.labels && k in opts.labels ? opts.labels[k] : f; return v ? w.replace(/\{(\w+)\}/g, (m, n) => v[n] ?? m) : w; } },
    webPrefs: (x) => Object.assign({}, x),
    hardenWindow() {}, raisePill() {}, setBoundsExactly(w, b) { w.bounds = b; },
    // main.js's page loader: given, the guide is split in two windows (desktop.guide.companion), each told its layer.
    loadPage: opts.split ? (w, page, o) => { w.page = page; w.query = (o && o.query) || null; w.needs = (o && o.needs) || null; } : undefined,
    // main.js's pillAsk, when a test plays the pill (fakePill).
    pillAsk: opts.pill ? opts.pill.pillAsk : undefined,
    cardTakesClicks: opts.cardTakesClicks,
    driver,
    sendToRecorder: (ch, p) => { recorder.push([ch, p]); log.push("recorder:" + ch); },
    createRecorderWindow() {},
    recorderReady: () => true,
    nextSession: () => ++seq,
    recorderStart: (sid) => ({ session: sid, knobs: {} }),
    ...(opts.dropCall ? { dropCall: opts.dropCall, calledAndAsked: () => { asked.n += 1; } } : {}),
    system: opts.system,
    frontInfo: opts.frontInfo || (async () => opts.info || { label: "Keynote", pictureKey: "Keynote" }),
    dictating: () => !!opts.dictating,
    names: opts.names,
    language: opts.language,
    requireAccount: () => opts.signedIn !== false,
    baseUrl: () => "https://api.test",
    token: async () => "tok",
    authorizedFetch: async (p, init) => {
      // A confirm card's button (a task's yes or no), when a test plays one.
      if (/^\/v1\/tasks\//.test(p)) {
        taskCalls.push({ path: p, method: init.method, body: JSON.parse(init.body), headers: init.headers });
        return opts.taskReply ? opts.taskReply(p) : new Response(JSON.stringify({ ok: true, result: "Message posted." }), { status: 200 });
      }
      speakCalls.push(p);
      const text = JSON.parse(init.body).text;
      if (opts.speakMs) await sleep(typeof opts.speakMs === "function" ? opts.speakMs(text) : opts.speakMs);
      // The "audio" is the sentence itself, when a test needs to know which it is.
      return new Response(opts.echo ? new TextEncoder().encode(text) : new Uint8Array([1, 2, 3]), { status: 200 });
    },
    fetch: async (url, init) => {
      const body = init.body;
      const multipart = typeof body !== "string";
      const req = multipart ? JSON.parse(body.get("request")) : JSON.parse(body);
      // Every part a request carries, as it would leave: the picture's and
      // the recording's bytes too, so a test can say exactly what went.
      const parts = {};
      if (multipart) {
        for (const [k, v] of body.entries()) {
          parts[k] = typeof v === "string" ? v : { name: v.name, type: v.type, bytes: Buffer.from(await v.arrayBuffer()) };
        }
      }
      requests.push({ url, req, multipart, parts, raw: multipart ? body.get("request") : body });
      const script = steps[Math.min(requests.length - 1, steps.length - 1)];
      // A server that takes a while to answer, when a test needs one (the thinking sound).
      if (opts.stepMs) await sleep(opts.stepMs);
      return ndjson(script);
    },
    paste: async () => {},
    openExternal: opts.openExternal,
    screenSettings: opts.screenSettings,
    pillBlip: opts.pillBlip,
    note: opts.note,
    event: opts.event,
    blipAway: opts.blipAway,
    diag: opts.diag,
    // Electron's globalShortcut, when a test plays the mute key.
    globalShortcut: opts.globalShortcut,
  });
  return { asked, knobs, setPoint: (f) => { screenPoint = f; }, ask, sent, recorder, log, windows, requests, speakCalls, taskCalls, ipc, actions, calls, allowed, deps: () => deps,
    voiceState, textState,
    heardCalls: () => calls.filter((c) => c[0] === "heard"),
    startsAtHeard: () => startsAtHeard,
    previews: () => calls.filter((c) => c[0] === "preview").map((c) => c[1]),
    types: () => sent.map((m) => m.type),
    lastSession: () => { const s = recorder.filter(([c]) => c === "start-recording").pop(); return s && s[1].session; },
    starts: () => recorder.filter(([c]) => c === "start-recording").length,
    said: (re) => sent.some((m) => m.type === "say" && re.test(m.text)),
    clip: (data = new Uint8Array([1]).buffer) => ask.audioIn({ session: recorder.filter(([c]) => c === "start-recording").pop()[1].session, mime: "audio/webm", data }) };
}

test("Alt twice opens the microphone for a question: one clip, ask mode, streamed, no pause-writing", async () => {
  const h = harness();
  await h.ask.tap();
  const [ch, p] = h.recorder[0];
  assert.strictEqual(ch, "start-recording");
  assert.strictEqual(p.mode, "ask");
  assert.strictEqual(p.live, true, "the question goes to the live stream too (desktop.agent.liveStream)");
  assert.strictEqual(p.pauseFlush, false);
  assert.ok(h.ask.active());
  // The guide came up, listening, over the work area.
  await until(() => h.types().includes("show"));
  assert.deepStrictEqual(h.sent.find((m) => m.type === "show").state, "listening");
  assert.deepStrictEqual(h.windows[0].o.focusable, false);
  assert.deepStrictEqual([h.windows[0].o.x, h.windows[0].o.y], [WORK.x, WORK.y]);
});

test("called by voice: the first words are the listener's, the call is not part of the question, and the call alone listens again", async () => {
  const dropCall = (t) => t.replace(/^\s*hey blip\W*/i, "");
  const h = harness({ dropCall });
  await h.ask.tap({ called: true });
  assert.strictEqual(h.recorder[0][1].head, true, "the recorder asks the listener for what was said meanwhile");
  const clip = (text) => h.ask.audioIn({ session: h.lastSession(), mime: "audio/wav", data: new Uint8Array([1]).buffer, text, final: true });
  clip("Hey Blip.");
  await until(() => h.starts() === 2);
  assert.strictEqual(h.heardCalls().length, 0, "the name alone is not a question");
  assert.strictEqual(h.asked.n, 0);
  h.ask.textIn({ session: h.lastSession(), text: "draw a circle", final: true });
  clip("draw a circle");
  await until(() => h.heardCalls().length === 1);
  assert.strictEqual(h.asked.n, 1);
  assert.ok(!h.recorder.filter(([c]) => c === "start-recording")[1][1].head);

  const one = harness({ dropCall });
  await one.ask.tap({ called: true });
  one.ask.audioIn({ session: one.lastSession(), mime: "audio/wav", data: new Uint8Array([1]).buffer, text: "Hey Blip, draw a circle", final: true });
  await until(() => one.heardCalls().length === 1);
  // It was the first recording's: none was made after the call alone. (Its answer over, the conversation listens again: that is a second one.)
  assert.deepStrictEqual(one.startsAtHeard(), [1]);
  const plain = harness({ dropCall });
  await plain.ask.tap();
  assert.ok(!plain.recorder[0][1].head, "Alt twice asks the listener for nothing");
});

test("Alt twice again ends the question, as the pause would", async () => {
  const h = harness();
  await h.ask.tap();
  await h.ask.tap();
  assert.deepStrictEqual(h.recorder[1], ["stop-recording", { session: h.lastSession() }]);
});

test("the recorder's pause ends only its own question", async () => {
  const h = harness();
  await h.ask.tap();
  h.ask.paused({ session: 1 });
  assert.strictEqual(h.recorder.length, 1);
  h.ask.paused({ session: h.lastSession() });
  assert.deepStrictEqual(h.recorder[1][0], "stop-recording");
});

test("a whole show run: the clip goes to /v1/agent with the screen, the ring lands in the window's own coordinates", async () => {
  const h = harness();
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), mime: "audio/webm", data: new Uint8Array([9, 9, 9]).buffer });
  await until(() => h.types().includes("point") && h.sent.some((m) => m.type === "state" && m.state === "done"));
  const r = h.requests[0];
  assert.strictEqual(r.url, "https://api.test/v1/agent");
  assert.ok(r.multipart, "the first step carries the audio");
  assert.strictEqual(r.req.step, 0);
  assert.ok(r.req.screen.elements.every((e) => !("frame" in e)), "frames never leave the machine");
  const point = h.sent.find((m) => m.type === "point");
  // Export at [1100, 60] on screen, the window at the work area's corner.
  assert.deepStrictEqual(point.frame, [1100 - WORK.x, 60 - WORK.y, 80, 30]);
  assert.strictEqual(point.caption, "Export");
  assert.ok(h.sent.some((m) => m.type === "say" && m.text === "Top right."));
  // Spoken with the built-in voice when the server's is off.
  assert.ok(h.sent.some((m) => m.type === "voice" && m.speak && m.text === "Top right."));
});

test("the server's voice, when on, is fetched and handed to the guide as audio", async () => {
  const h = harness({ knobs: { "desktop.agent.serverVoice": true } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), mime: "audio/webm", data: new Uint8Array([1]).buffer });
  await until(() => h.sent.some((m) => m.type === "voice"));
  assert.deepStrictEqual(h.speakCalls, ["/v1/speak"]);
  const v = h.sent.find((m) => m.type === "voice");
  assert.ok(v.audio instanceof Uint8Array && v.audio.length === 3);
});

test("a private window is read and answered like any other, and every step says it was one", async () => {
  const h = harness({ info: { label: "Chrome", private: true } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), mime: "audio/webm", data: new Uint8Array([1]).buffer });
  await until(() => h.requests.length === 1 && h.sent.some((m) => m.type === "say" && m.text === "Top right."));
  assert.strictEqual(h.calls.find((c) => c[0] === "begin")[1].privateWindow, true);
  assert.strictEqual(h.requests[0].req.privateWindow, true, "the server is told, so it keeps nothing");
  assert.ok(!("privateField" in h.requests[0].req), "and it is not off limits");
  assert.ok(!h.sent.some((m) => m.type === "say" && /private/i.test(m.text)));
});

test("with private windows off on the server, one is refused before anything is read: the microphone closes, the card says why", async () => {
  const h = harness({ info: { label: "Chrome", private: true }, knobs: { "desktop.agent.privateWindows": false } });
  await h.ask.tap();
  assert.ok(h.recorder.some(([c]) => c === "cancel-recording"), "the question's microphone is closed");
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "error"));
  assert.ok(h.sent.some((m) => m.type === "say" && /private/i.test(m.text)));
  assert.strictEqual(h.requests.length, 0);
});

test("a question with no voice in it ends the run and says it did not catch that", async () => {
  const h = harness();
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: null });
  await until(() => h.sent.some((m) => m.type === "say" && /didn't catch/.test(m.text)));
  assert.strictEqual(h.requests.length, 0);
  assert.ok(!h.ask.active());
});

const RISKY = [
  [{ t: "heard", text: "send it", mode: "do" }, { t: "action", kind: "press", id: "e2", risk: "confirm", confirm: "Send to #design: “ready”" }],
  [{ t: "done", text: "Sent." }],
];

test("a risky action waits for Do it; Alt twice, once the card has been up a moment, is Do it", async () => {
  const h = harness({ steps: RISKY, knobs: { "desktop.agent.confirmTapMs": 40 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  assert.deepStrictEqual(h.actions, [], "nothing is pressed before the answer");
  await sleep(60);
  await h.ask.tap();   // Alt twice
  await until(() => h.actions.length > 0);
  assert.deepStrictEqual(h.actions[0], ["press", "e2"]);
});

test("Alt twice the moment the card comes up is the stop gesture it was begun as, not Do it", async () => {
  const h = harness({ steps: RISKY });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  await h.ask.tap();
  await sleep(30);
  assert.deepStrictEqual(h.actions, [], "nothing was sent");
  assert.ok(!h.ask.active(), "the run stopped");
  assert.strictEqual(h.requests.length, 1);
});

test("by default the card must have been up 800 ms before Alt twice is Do it", async () => {
  const realNow = Date.now;
  for (const [after, yes] of [[750, false], [850, true]]) {
    const h = harness({ steps: RISKY });
    await h.ask.tap();
    h.clip();
    await until(() => h.types().includes("confirm"));
    // The clock moved on by `after` since the card went up.
    Date.now = () => realNow() + after;
    try { await h.ask.tap(); } finally { Date.now = realNow; }
    if (yes) {
      await until(() => h.actions.length > 0);
      assert.deepStrictEqual(h.actions[0], ["press", "e2"], `${after} ms: Do it`);
    } else {
      await sleep(30);
      assert.deepStrictEqual(h.actions, [], `${after} ms: still the stop gesture`);
      assert.ok(!h.ask.active());
    }
  }
});

test("the tray's Ask item never answers a card: it stops the run", async () => {
  const h = harness({ steps: RISKY, knobs: { "desktop.agent.confirmTapMs": 0 } });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("confirm"));
  await sleep(10);
  await h.ask.tap({ menu: true });
  await sleep(30);
  assert.deepStrictEqual(h.actions, []);
  assert.ok(!h.ask.active());
});

test("a card nobody answered in confirmMs lets go: the next Alt twice is a new question", async () => {
  const h = harness({ steps: RISKY, knobs: { "desktop.agent.thread": false, "desktop.agent.confirmMs": 40, "desktop.agent.doneMs": 5000, "desktop.agent.voiceConfirm": false } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.ok(!h.ask.active());
  assert.strictEqual(h.starts(), 1);
  await h.ask.tap();
  assert.strictEqual(h.starts(), 2, "the tap opened the microphone instead of answering a dead card");
  assert.deepStrictEqual(h.actions, []);
});

test("Not now leaves it", async () => {
  const h = harness({ steps: [
    [{ t: "heard", text: "send it", mode: "do" }, { t: "action", kind: "press", id: "e2", risk: "confirm", confirm: "Send?" }],
  ] });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  const win = h.windows[0];
  h.ipc.emit("guide:confirm", { sender: win.webContents }, false);
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.deepStrictEqual(h.actions, []);
});

test("only the guide's own window can answer for it", async () => {
  const h = harness({ steps: [
    [{ t: "heard", text: "send it", mode: "do" }, { t: "action", kind: "press", id: "e2", risk: "confirm", confirm: "Send?" }],
  ] });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  h.ipc.emit("guide:confirm", { sender: {} }, true);
  await sleep(30);
  assert.deepStrictEqual(h.actions, []);
  h.ask.cancel("test over");
});

test("Esc stops a run and puts the card away", async () => {
  const h = harness();
  await h.ask.tap();
  assert.strictEqual(h.ask.escape(), true);
  assert.ok(!h.ask.active());
  assert.ok(h.recorder.some(([c]) => c === "cancel-recording"));
  await until(() => h.types().includes("hide"));
  assert.strictEqual(h.ask.escape(), false, "Esc with nothing running is left alone");
});

test("the pointer over the card takes clicks; off it, they go through", async () => {
  const h = harness();
  await h.ask.tap();
  const win = h.windows[0];
  h.ipc.emit("guide:mouse", { sender: win.webContents }, true);
  h.ipc.emit("guide:mouse", { sender: win.webContents }, false);
  const last2 = win.ignore.slice(-2);
  assert.deepStrictEqual(last2[0], [false, undefined]);
  assert.deepStrictEqual(last2[1], [true, { forward: true }]);
});

test("the card's first click is a button's: the window takes a first click, and the pointer is told every frame or two", async () => {
  const h = harness();
  await h.ask.tap();
  const win = h.windows[0];
  // A Mac spends a first click on a window that is never active unless it is accepted (Do it took two clicks, or none).
  assert.strictEqual(win.o.acceptFirstMouse, true);
  assert.strictEqual(win.o.focusable, false, "it still never takes the keyboard");
  // The pointer is fed fast enough that a quick move onto a button is known before the click: not ten times a second.
  const before = h.sent.filter((m) => m.type === "cursor").length;
  let n = 0;
  h.setPoint(() => ({ x: 500 + (n++ % 2), y: 400 }));
  await sleep(160);
  assert.ok(h.sent.filter((m) => m.type === "cursor").length - before >= 3, "several pointer reports in 160 ms");
  h.ask.cancel("test over");
});

test("a question's voice level and errors are routed to it, a dictation's are not", async () => {
  const h = harness();
  await h.ask.tap();
  const sid = h.lastSession();
  assert.strictEqual(h.ask.level({ session: sid, bands: [0.2, 0.4] }), true);
  await until(() => h.sent.some((m) => m.type === "level" && Math.abs(m.v - 0.3) < 1e-9));
  assert.strictEqual(h.ask.level({ session: 3, bands: [1] }), false);
  assert.strictEqual(h.ask.error({ session: 3, message: "x" }), false);
  assert.strictEqual(h.ask.error({ session: sid, message: "The microphone is busy." }), true);
  await until(() => h.sent.some((m) => m.type === "say" && m.text === "The microphone is busy."));
});

test("signed out, Alt twice opens nothing", async () => {
  const h = harness({ signedIn: false });
  await h.ask.tap();
  assert.strictEqual(h.recorder.length, 0);
  assert.strictEqual(h.windows.length, 0);
});

// ---- which window it is ---------------------------------------------------------

test("a front window that cannot be named is asked about once more, then refused: nothing is read", async () => {
  let asked = 0;
  const h = harness({ frontInfo: async () => { asked++; return null; }, knobs: { "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  assert.strictEqual(asked, 2);
  assert.ok(h.recorder.some(([c]) => c === "cancel-recording"), "the question's microphone is closed");
  await until(() => h.said(/couldn't tell which window/));
  assert.ok(h.sent.some((m) => m.type === "state" && m.state === "error"));
  h.clip();
  await sleep(30);
  assert.strictEqual(h.requests.length, 0);
  assert.ok(!h.ask.active());
});

test("a front window named on the second asking goes ahead as usual", async () => {
  let asked = 0;
  const h = harness({ frontInfo: async () => (++asked === 1 ? null : { label: "Keynote" }) });
  await h.ask.tap();
  h.clip();
  await until(() => h.requests.length === 1);
  assert.strictEqual(h.requests[0].req.app, "Keynote");
});

test("a clip that comes back before the app is named is kept for the run, not dropped", async () => {
  const h = harness({ frontInfo: () => sleep(80).then(() => ({ label: "Keynote" })) });
  const tapped = h.ask.tap();
  await sleep(10);
  await h.ask.tap();   // Alt twice again: the question ends
  h.clip();
  await tapped;
  await until(() => h.requests.length === 1 && h.types().includes("point"));
});

test("a short silence that comes back before the app is named still says it did not catch that", async () => {
  const h = harness({ frontInfo: () => sleep(60).then(() => ({ label: "Keynote" })), knobs: { "desktop.agent.doneMs": 5000 } });
  const tapped = h.ask.tap();
  await sleep(10);
  h.ask.audioIn({ session: h.lastSession(), data: null });
  await tapped;
  await until(() => h.said(/didn't catch/));
  assert.strictEqual(h.requests.length, 0);
});

test("Esc while the app is being named stops it there, a clip already back or not", async () => {
  const h = harness({ frontInfo: () => sleep(60).then(() => ({ label: "Keynote" })) });
  const tapped = h.ask.tap();
  await sleep(10);
  h.clip();
  assert.strictEqual(h.ask.escape(), true);
  await tapped;
  await sleep(20);
  assert.strictEqual(h.requests.length, 0);
  assert.ok(!h.types().includes("show"));
});

// ---- the card --------------------------------------------------------------------

test("the not-heard card stays doneMs: the run's own hide does not take the window down after it", async () => {
  const h = harness({ knobs: { "desktop.agent.doneMs": 3000 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: null });
  await until(() => h.said(/didn't catch/));
  await sleep(700);
  assert.strictEqual(h.windows[0].visible, true, "the window is still up");
  assert.strictEqual(h.types().lastIndexOf("hide") < h.types().lastIndexOf("show"), true);
});

test("a recorder error's card stays up too", async () => {
  const h = harness({ knobs: { "desktop.agent.doneMs": 3000 } });
  await h.ask.tap();
  h.ask.error({ session: h.lastSession(), message: "Tailzu can't use the microphone." });
  await until(() => h.said(/microphone/));
  await sleep(700);
  assert.strictEqual(h.windows[0].visible, true);
});

test("a stopped question whose clip never comes back ends as not heard", async () => {
  const h = harness({ knobs: { "desktop.agent.clipWaitMs": 40, "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  await h.ask.tap();   // stop: the clip is now due
  await until(() => h.said(/didn't catch/), 1000);
  assert.ok(!h.ask.active());
  assert.strictEqual(h.requests.length, 0);
});

test("the recorder's page going away ends the question it was recording at once", async () => {
  const h = harness({ knobs: { "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  h.ask.recorderGone();
  await until(() => h.said(/didn't catch/), 500);
  assert.ok(!h.ask.active());
});

test("a guide page that crashes is thrown away with its run, and the next question builds a new one", async () => {
  const h = harness({ steps: RISKY });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("confirm"));
  h.windows[0].wc["render-process-gone"]();
  assert.ok(h.windows[0].destroyed);
  assert.ok(!h.ask.active(), "nobody can see the card, so nothing waits on it");
  await h.ask.tap();
  await sleep(30);
  assert.deepStrictEqual(h.actions, [], "the next Alt twice did not answer the unseen card");
  assert.strictEqual(h.windows.length, 2);
  assert.ok(h.ask.active());
});

// ---- the microphone and the keys ------------------------------------------------

test("while a dictation records, Alt twice leaves its microphone alone", async () => {
  const h = harness({ dictating: true });
  await h.ask.tap();
  assert.strictEqual(h.recorder.length, 0);
  assert.strictEqual(h.windows.length, 0);
});

test("the agent's own Escape is not the person's: the run goes on", async () => {
  const esc = [];
  const h = harness({
    onKey: (k, ask) => esc.push(ask.escape()),   // the key hook hears it, as main's does
    steps: [
      [{ t: "heard", text: "close this and open settings", mode: "do" }, { t: "action", kind: "key", keys: "escape", risk: "free" }],
      [{ t: "action", kind: "press", id: "e1", risk: "free" }],
      [{ t: "done", text: "Open." }],
    ],
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.deepStrictEqual(esc, [false]);
  assert.strictEqual(h.requests.length, 3);
  assert.deepStrictEqual(h.actions, [["key", "escape"], ["press", "e1"]]);
});

test("the desktop's language goes with every step", async () => {
  const h = harness({ language: () => "hi" });
  await h.ask.tap();
  h.clip();
  await until(() => h.requests.length === 1);
  assert.strictEqual(h.requests[0].req.language, "hi");
});

// ---- the voice -------------------------------------------------------------------

test("the built-in voice by default: the server's would count Ask's words against dictation's", async () => {
  const h = harness({ unset: ["desktop.agent.serverVoice"] });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "voice"));
  assert.deepStrictEqual(h.speakCalls, []);
  assert.ok(h.sent.find((m) => m.type === "voice").speak);
});

test("an answer whose voice arrives after Esc is not played", async () => {
  const h = harness({ knobs: { "desktop.agent.serverVoice": true }, speakMs: 60 });
  await h.ask.tap();
  h.clip();
  await until(() => h.said(/Top right/));
  h.ask.escape();
  await sleep(120);
  assert.strictEqual(h.speakCalls.length, 1);
  assert.ok(!h.types().includes("voice"));
});

test("two sentences are said in the order they were written, however their audio arrives", async () => {
  const h = harness({
    knobs: { "desktop.agent.serverVoice": true, "desktop.agent.doneMs": 5000 },
    echo: true,
    speakMs: (text) => (text === "First." ? 80 : 5),
    steps: [[{ t: "heard", text: "what's this", mode: "show" }, { t: "say", text: "First." }, { t: "done", text: "Second." }]],
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.filter((m) => m.type === "voice").length === 2);
  const said = h.sent.filter((m) => m.type === "voice").map((m) => new TextDecoder().decode(m.audio));
  assert.deepStrictEqual(said, ["First.", "Second."]);
  assert.deepStrictEqual(h.speakCalls, ["/v1/speak", "/v1/speak"], "both fetched at once");
});

test("the next sentence waits until the guide has said the one before", async () => {
  const h = harness({
    mute: true,   // a guide that never says it has finished
    knobs: { "desktop.agent.doneMs": 5000, "desktop.agent.voiceWaitMs": 120 },
    steps: [[{ t: "heard", text: "what's this", mode: "show" }, { t: "say", text: "First." }, { t: "done", text: "Second." }]],
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("voice"));
  await sleep(40);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "voice").map((m) => m.text), ["First."]);
  await until(() => h.sent.filter((m) => m.type === "voice").length === 2, 1000);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "voice").map((m) => m.text), ["First.", "Second."]);
});

// An answer that came a sentence at a time, far faster than it is said.
const LONG_ANSWER = [[
  { t: "heard", text: "explain this equation, step by step", mode: "show" },
  { t: "say", text: "S1." }, { t: "say", text: "S2.", append: true }, { t: "say", text: "S3.", append: true },
  { t: "say", text: "S4.", append: true }, { t: "say", text: "S5.", append: true }, { t: "say", text: "S6.", append: true },
  { t: "done" },
]];

test("a long answer is said to its end before its card goes: doneMs counts from the last sentence said", async () => {
  const h = harness({ steps: LONG_ANSWER, sayMs: 40, knobs: { "desktop.agent.thread": false, "desktop.agent.doneMs": 30 } });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("hide"), 3000);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "voice").map((m) => m.text), ["S1.", "S2.", "S3.", "S4.", "S5.", "S6."]);
  const t = h.types();
  assert.ok(t.lastIndexOf("voice") < t.indexOf("hide"), t.join(","));
});

test("a finished answer's card still talking is shown(), and Esc puts it away and stops the voice", async () => {
  const h = harness({ steps: LONG_ANSWER, sayMs: 40, knobs: { "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.strictEqual(h.ask.active(), false, "the run is over");
  assert.strictEqual(h.ask.shown(), true, "its card is not: a dictation starting puts it away (main.js)");
  assert.strictEqual(h.ask.escape(), true);
  const voiced = h.sent.filter((m) => m.type === "voice").length;
  assert.ok(h.types().includes("hide"));
  assert.strictEqual(h.ask.shown(), false);
  await sleep(150);
  assert.strictEqual(h.sent.filter((m) => m.type === "voice").length, voiced, "nothing more said");
});

test("nothing is said while a dictation records: its microphone would write it down", async () => {
  const opts = { steps: LONG_ANSWER, sayMs: 40, knobs: { "desktop.agent.doneMs": 5000 } };
  const h = harness(opts);
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "voice"));
  opts.dictating = true;
  const voiced = h.sent.filter((m) => m.type === "voice").length;
  await sleep(250);
  assert.strictEqual(h.sent.filter((m) => m.type === "voice").length, voiced);
  h.ask.cancel("test over");
});

test("an ASK's question is said before the microphone opens for the reply, never while it records", async () => {
  const h = harness({
    knobs: { "desktop.agent.serverVoice": true },
    speakMs: 40,
    steps: [
      [{ t: "heard", text: "tell them it's ready", mode: "do" }, { t: "ask", text: "Which channel?" }],
      [{ t: "done", text: "Okay." }],
    ],
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.starts() === 2);
  const voiceAt = h.log.indexOf("guide:voice"), secondStart = h.log.lastIndexOf("recorder:start-recording");
  assert.ok(voiceAt !== -1 && voiceAt < secondStart, h.log.join(","));
  h.clip();
  await until(() => h.requests.length === 2);
  assert.ok(h.requests[1].multipart, "the reply went as the next step's audio");
});

// ---- where the guide goes ----------------------------------------------------------

test("Windows, a scaled display: the ring's display is found from DIP, so the guide stays where the button is", async () => {
  // A laptop at 150% (1920x1080 physical, 1280x720 DIP) and a monitor at
  // 100% to its right, from DIP x 1280.
  const A = { workArea: { x: 0, y: 0, width: 1280, height: 680 }, bounds: { x: 0, y: 0, width: 1280, height: 720 } };
  const B = { workArea: { x: 1280, y: 0, width: 1920, height: 1040 }, bounds: { x: 1280, y: 0, width: 1920, height: 1080 } };
  const snap = Object.assign({}, SNAP, { scale: "pixels", window: { frame: [0, 0, 1920, 1080] },
    elements: [{ id: "e1", role: "button", label: "Export", frame: [1800, 100, 60, 30] }] });
  const h = harness({
    platform: "win32", snap,
    screen: {
      getCursorScreenPoint: () => ({ x: 500, y: 400 }),
      getDisplayNearestPoint: (p) => (p.x < 1280 ? A : B),
      screenToDipRect: (_w, r) => (r.x < 1920 ? { x: r.x / 1.5, y: r.y / 1.5, width: r.width / 1.5, height: r.height / 1.5 } : { x: r.x - 640, y: r.y, width: r.width, height: r.height }),
    },
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("point"));
  const point = h.sent.find((m) => m.type === "point");
  assert.deepStrictEqual(point.frame, [1200, 100 / 1.5, 40, 20]);
  assert.strictEqual(h.windows.length, 1);
  assert.strictEqual(h.windows[0].bounds, undefined, "the guide never moved to the other monitor");
  assert.deepStrictEqual([h.windows[0].o.x, h.windows[0].o.width], [0, 1280]);
});

test("Mac: the guide covers the whole display, menu bar included, and tells the card where the work area is", async () => {
  const D = { bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 800 } };
  const snap = Object.assign({}, SNAP, { elements: [{ id: "m1", role: "menu", label: "File", frame: [80, 2, 34, 22] }] });
  const h = harness({
    platform: "darwin", snap,
    steps: [[{ t: "heard", text: "where's save", mode: "show" }, { t: "say", text: "Under File." }, { t: "point", id: "m1", caption: "File" }, { t: "done" }]],
    screen: { getCursorScreenPoint: () => ({ x: 500, y: 400 }), getDisplayNearestPoint: () => D },
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("point"));
  const o = h.windows[0].o;
  assert.deepStrictEqual([o.x, o.y, o.width, o.height], [0, 0, 1440, 900]);
  assert.strictEqual(o.type, "panel");
  assert.strictEqual(o.enableLargerThanScreen, true);
  assert.deepStrictEqual(h.sent.find((m) => m.type === "area").inset, { top: 25, left: 0, right: 0, bottom: 75 });
  assert.deepStrictEqual(h.sent.find((m) => m.type === "point").frame, [80, 2, 34, 22]);
});

test("Windows keeps the work area", async () => {
  const D = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const h = harness({ platform: "win32", screen: { getCursorScreenPoint: () => ({ x: 5, y: 5 }), getDisplayNearestPoint: () => D, screenToDipRect: (_w, r) => r } });
  await h.ask.tap();
  const o = h.windows[0].o;
  assert.deepStrictEqual([o.x, o.y, o.width, o.height], [0, 0, 1920, 1040]);
  assert.strictEqual(o.enableLargerThanScreen, undefined);
  await until(() => h.types().includes("area"));
  assert.deepStrictEqual(h.sent.find((m) => m.type === "area").inset, { top: 0, left: 0, right: 0, bottom: 0 });
});

// ---- the live stream (v2: the instant layer) ---------------------------------------

test("liveStream off: the question records as one clip with no stream, as before", async () => {
  const h = harness({ knobs: { "desktop.agent.liveStream": false } });
  await h.ask.tap();
  assert.strictEqual(h.recorder[0][1].live, false);
  // A partial for it is still its own (never a dictation's caption), and shown to nobody.
  assert.strictEqual(h.ask.partial({ session: h.lastSession(), text: "where's" }), true);
  assert.deepStrictEqual(h.previews(), []);
  h.clip();
  await until(() => h.heardCalls().length === 1);
  assert.deepStrictEqual(h.heardCalls()[0][2], { text: "", final: false });
});

test("an ASK's reply records without the stream: it is only ever its audio", async () => {
  const h = harness({
    steps: [
      [{ t: "heard", text: "tell them it's ready", mode: "do" }, { t: "ask", text: "Which channel?" }],
      [{ t: "done", text: "Okay." }],
    ],
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.starts() === 2);
  const starts = h.recorder.filter(([c]) => c === "start-recording").map(([, p]) => p);
  assert.deepStrictEqual(starts.map((p) => p.live), [true, false]);
  assert.deepStrictEqual(starts.map((p) => p.mode), ["ask", "ask"]);
});

test("partials go to the agent as previews while the question is said, and only that question's", async () => {
  const h = harness();
  await h.ask.tap();
  const sid = h.lastSession();
  assert.strictEqual(h.ask.partial({ session: sid, text: "where's" }), true);
  assert.strictEqual(h.ask.partial({ session: sid, text: "where's  ex" }), true);
  assert.strictEqual(h.ask.partial({ session: 3, text: "a dictation's words" }), false, "a dictation's captions stay the dictation's");
  assert.deepStrictEqual(h.previews(), ["where's", "where's ex"]);
  // Once the question has ended, late words from the stream change nothing on screen.
  await h.ask.tap();
  h.ask.partial({ session: sid, text: "where's export" });
  assert.deepStrictEqual(h.previews(), ["where's", "where's ex"]);
  h.ask.cancel("test over");
});

test("words said while the app was being named are shown to the run the moment it begins", async () => {
  const h = harness({ frontInfo: () => sleep(50).then(() => ({ label: "Keynote" })) });
  const tapped = h.ask.tap();
  await sleep(5);
  h.ask.partial({ session: h.lastSession(), text: "where is the exp" });
  assert.deepStrictEqual(h.previews(), [], "no run to show them to yet");
  await tapped;
  assert.deepStrictEqual(h.previews(), ["where is the exp"]);
  const order = h.calls.map((c) => c[0]);
  assert.ok(order.indexOf("begin") < order.indexOf("preview"));
  h.ask.cancel("test over");
});

test("the clip waits for the stream's final text, and the run hears both", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 1000 } });
  await h.ask.tap();
  const sid = h.lastSession();
  h.ask.audioIn({ session: sid, mime: "audio/webm", data: new Uint8Array([1, 2]).buffer, text: "where's the exp" });
  await sleep(30);
  assert.strictEqual(h.heardCalls().length, 0, "held for the final text");
  h.ask.textIn({ session: 9999, text: "someone else's", final: true });
  await sleep(10);
  assert.strictEqual(h.heardCalls().length, 0);
  h.ask.textIn({ session: sid, text: "where's the  export button", final: true });
  await until(() => h.heardCalls().length === 1);
  const [, audio, said] = h.heardCalls()[0];
  assert.ok(Buffer.isBuffer(audio.data) && audio.data.length === 2);
  assert.deepStrictEqual(said, { text: "where's the export button", final: true });
  h.ask.cancel("test over");
});

test("a final text that came before the clip is used at once", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 5000 } });
  await h.ask.tap();
  const sid = h.lastSession();
  h.ask.textIn({ session: sid, text: "explain this equation", final: true });
  h.ask.audioIn({ session: sid, mime: "audio/webm", data: new Uint8Array([1]).buffer, text: "explain this" });
  await until(() => h.heardCalls().length === 1, 300);
  assert.deepStrictEqual(h.heardCalls()[0][2], { text: "explain this equation", final: true });
  h.ask.cancel("test over");
});

test("by default it waits 400 ms for the final text, then goes with the text it has", async () => {
  const h = harness({ unset: ["desktop.agent.finalTextMs"] });
  await h.ask.tap();
  const t0 = Date.now();
  h.ask.audioIn({ session: h.lastSession(), mime: "audio/webm", data: new Uint8Array([1]).buffer, text: "what does this chart show" });
  await until(() => h.heardCalls().length === 1, 2000);
  const waited = Date.now() - t0;
  assert.ok(waited >= 380 && waited < 1500, `waited ${waited} ms`);
  assert.deepStrictEqual(h.heardCalls()[0][2], { text: "what does this chart show", final: false });
  h.ask.cancel("test over");
});

test("no voice in the clip and no words in the stream: it did not catch that, with no wait", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 5000, "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: null, text: "" });
  await until(() => h.said(/didn't catch/), 300);
  assert.strictEqual(h.heardCalls().length, 0);
  assert.strictEqual(h.requests.length, 0);
});

test("the stream's words alone are still a question when no clip came with them", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 0 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: null, text: "where's export" });
  await until(() => h.heardCalls().length === 1);
  assert.deepStrictEqual(h.heardCalls()[0].slice(1), [null, { text: "where's export", final: false }]);
  h.ask.cancel("test over");
});

test("Esc while the clip waits for its final text stops it there: the run never hears it", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 80 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), mime: "audio/webm", data: new Uint8Array([1]).buffer, text: "send it" });
  assert.ok(h.ask.active(), "a clip waiting for its text is a question still under way");
  assert.strictEqual(h.ask.escape(), true);
  h.ask.textIn({ session: h.lastSession(), text: "send it to design", final: true });
  await sleep(140);
  assert.strictEqual(h.heardCalls().length, 0);
  assert.strictEqual(h.requests.length, 0);
  assert.ok(!h.ask.active());
});

test("Alt twice while the clip waits for its final text stops the question too", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 80 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), mime: "audio/webm", data: new Uint8Array([1]).buffer, text: "undo" });
  await h.ask.tap();
  await sleep(140);
  assert.strictEqual(h.heardCalls().length, 0);
  assert.strictEqual(h.starts(), 1, "it stopped; it did not open the microphone again");
});

test("a recorder that never sends the clip back leaves the stream's words to answer from", async () => {
  const h = harness({ knobs: { "desktop.agent.clipWaitMs": 30 } });
  await h.ask.tap();
  h.ask.partial({ session: h.lastSession(), text: "what's this" });
  await h.ask.tap();   // stop: the clip is due, and never comes
  await until(() => h.heardCalls().length === 1, 1000);
  assert.deepStrictEqual(h.heardCalls()[0].slice(1), [null, { text: "what's this", final: false }]);
  h.ask.cancel("test over");
});

// ---- where the pointer is -------------------------------------------------------

test("begin gets where the pointer was at Alt twice, in the driver's units", async () => {
  const mac = harness({ platform: "darwin", screen: { getCursorScreenPoint: () => ({ x: 640, y: 300 }), getDisplayNearestPoint: () => ({ workArea: WORK, bounds: WORK }) } });
  await mac.ask.tap();
  assert.deepStrictEqual(mac.calls.find((c) => c[0] === "begin")[1].pointer, { x: 640, y: 300 });
  mac.ask.cancel("test over");
  // Windows: UI Automation's physical pixels, on a display at 150%.
  const win = harness({
    platform: "win32",
    screen: {
      getCursorScreenPoint: () => ({ x: 640, y: 300 }),
      getDisplayNearestPoint: () => ({ workArea: WORK }),
      screenToDipRect: (_w, r) => r,
      dipToScreenPoint: (p) => ({ x: p.x * 1.5, y: p.y * 1.5 }),
    },
  });
  await win.ask.tap();
  const begin = win.calls.find((c) => c[0] === "begin")[1];
  assert.deepStrictEqual(begin.pointer, { x: 960, y: 450 });
  assert.strictEqual(begin.app, "Keynote");
  win.ask.cancel("test over");
});

// ---- the picture (v2: the picture layer) ---------------------------------------

/** A question begun about the app in front (`info`), and its card up. */
async function begun(opts) {
  const h = harness(Object.assign({ knobs: { "desktop.agent.doneMs": 5000 } }, opts));
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  return h;
}

test("pictures: never by the knob; always only for the question's app, said yes to on this computer; else ask", async () => {
  {
    const h = harness({ allowed: ["Keynote"] });
    assert.strictEqual(h.deps().pictures("Keynote"), "ask", "no question yet: no app to have said yes to");
  }
  {
    const h = await begun({ allowed: ["Keynote"] });
    const pictures = h.deps().pictures;
    assert.strictEqual(pictures("Keynote"), "always");
    assert.strictEqual(pictures("  keynote "), "always", "the app's name, however it is cased");
    assert.strictEqual(pictures("Safari"), "ask", "not the question's app");
    assert.strictEqual(pictures(""), "ask");
    h.ask.cancel("test over");
  }
  {
    // A browser's label is the page's title: nothing to remember Always by,
    // and a yes kept from before under that title is not one now.
    const h = await begun({ allowed: ["Chrome: Dashboard"], info: { label: "Chrome: Dashboard", pictureKey: null } });
    assert.strictEqual(h.deps().pictures("Chrome: Dashboard"), "ask");
    h.ask.cancel("test over");
  }
  {
    const h = await begun({ allowed: ["Keynote"], knobs: { "desktop.agent.pictures": "never" } });
    assert.strictEqual(h.deps().pictures("Keynote"), "never");
    h.ask.cancel("test over");
  }
  {
    // The server can turn pictures off; it can never skip the card.
    const h = await begun({ knobs: { "desktop.agent.pictures": "always" } });
    assert.strictEqual(h.deps().pictures("Keynote"), "ask");
    h.ask.cancel("test over");
  }
  assert.strictEqual(harness({ knobs: { "desktop.agent.pictures": "sometimes" } }).deps().pictures("Safari"), "ask", "a value it does not know asks");
});

test("a Mac that has not let Tailzu see the screen: the card says so, its one button opens Screen Recording and puts it away", async () => {
  // The real agent: a look refused for the permission, a text answer that
  // needs the picture (LOOK), and the card's words and button.
  const steps = [[{ t: "heard", text: "what does this graph show", mode: "show" }, { t: "look", why: "a chart" }], [{ t: "done" }]];
  const opened = [];
  const h = harness({ steps, look: { ok: false, error: "no_screen_permission" }, screenSettings: () => opened.push(1), knobs: { "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  h.clip();
  await until(() => h.types().includes("offer"));
  const offer = h.sent.find((m) => m.type === "offer");
  assert.deepStrictEqual(offer, { type: "offer", kind: "screenSettings", text: "Open Screen Recording settings" });
  assert.ok(h.said(/Screen Recording/), "the card says what to turn on");
  assert.strictEqual(h.requests.length, 1, "no picture went, nor a second step for one");
  const win = h.windows[0];
  // Not the guide's own window, or not the button it was given: nothing.
  h.ipc.emit("guide:offer", { sender: {} }, "screenSettings");
  h.ipc.emit("guide:offer", { sender: win.webContents }, "somethingElse");
  assert.deepStrictEqual(opened, []);
  assert.strictEqual(h.ask.shown(), true);
  h.ipc.emit("guide:offer", { sender: win.webContents }, "screenSettings");
  assert.deepStrictEqual(opened, [1], "opened once");
  assert.strictEqual(h.ask.shown(), false, "the card goes: the settings are over it");
  h.ipc.emit("guide:offer", { sender: win.webContents }, "screenSettings");
  assert.deepStrictEqual(opened, [1], "a second click is nothing");
});

test("no way to open the settings here (Windows): the words alone, no button", async () => {
  const steps = [[{ t: "heard", text: "what does this graph show", mode: "show" }, { t: "look", why: "a chart" }], [{ t: "done" }]];
  const h = harness({ steps, look: { ok: false, error: "no_screen_permission" }, knobs: { "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  h.clip();
  await until(() => h.said(/Screen Recording/));
  await sleep(20);
  assert.strictEqual(h.types().includes("offer"), false);
  h.ipc.emit("guide:offer", { sender: h.windows[0].webContents }, "screenSettings");
  assert.strictEqual(h.ask.shown(), true, "a click on a button never given is nothing");
  h.ask.cancel("test over");
});

async function permitCard(opts, about) {
  const h = await begun(opts);
  const app = (opts && opts.info && opts.info.label) || "Keynote";
  const answer = h.deps().permit(app, about);
  await until(() => h.types().includes("permission"));
  return { h, answer, win: h.windows[0] };
}

test("the picture card asks, with the app's name; Always remembers the app, Allow once does not", async () => {
  {
    const { h, answer, win } = await permitCard();
    const card = h.sent.find((m) => m.type === "permission");
    assert.strictEqual(card.app, "Keynote");
    assert.strictEqual(card.always, true);
    // One line, asking to see and nothing more: what goes where is the
    // privacy policy's to say, and no permission says send or picture.
    assert.strictEqual(card.text, "To answer that I need to see it.");
    assert.ok(!/\b(send|sent|picture|photo|screenshot)/i.test(card.text), card.text);
    h.ipc.emit("guide:permit", { sender: {} }, "always");   // not the guide's own window
    h.ipc.emit("guide:permit", { sender: win.webContents }, "always");
    assert.strictEqual(await answer, "always");
    assert.deepStrictEqual(h.allowed, ["Keynote"]);
    h.ask.cancel("test over");
  }
  {
    // The whole window has a knob of its own, worded the same by default.
    const { h, answer } = await permitCard(undefined, { region: "window" });
    assert.strictEqual(h.sent.find((m) => m.type === "permission").text, "To answer that I need to see it.");
    h.ask.cancel("test over");
    assert.strictEqual(await answer, "no");
  }
  {
    // Each card reads its own knob, so either can be reworded from the server.
    const labels = { "desktop.agent.permitText": "PART", "desktop.agent.permitWindowText": "WINDOW" };
    for (const [about, want] of [[undefined, "PART"], [{ region: "window" }, "WINDOW"], [{ region: "element" }, "PART"]]) {
      const { h, answer } = await permitCard({ labels }, about);
      assert.strictEqual(h.sent.find((m) => m.type === "permission").text, want, JSON.stringify(about));
      h.ask.cancel("test over");
      assert.strictEqual(await answer, "no");
    }
  }
  {
    // No key to remember it by (a browser's page): no Always on the card, and
    // an Always from a guide that still shows one is this once only.
    const { h, answer, win } = await permitCard({ info: { label: "Chrome: Dashboard", pictureKey: null } });
    const card = h.sent.find((m) => m.type === "permission");
    assert.strictEqual(card.app, "Chrome: Dashboard");
    assert.strictEqual(card.always, false);
    h.ipc.emit("guide:permit", { sender: win.webContents }, "always");
    assert.strictEqual(await answer, "once");
    assert.deepStrictEqual(h.allowed, [], "nothing remembered");
    h.ask.cancel("test over");
  }
  {
    // Remembered by the app's key, not by the label on the card.
    const { h, answer, win } = await permitCard({ info: { label: "Calculator", pictureKey: "Windows Calculator" } });
    h.ipc.emit("guide:permit", { sender: win.webContents }, "always");
    assert.strictEqual(await answer, "always");
    assert.deepStrictEqual(h.allowed, ["Windows Calculator"]);
    assert.strictEqual(h.deps().pictures("Calculator"), "always");
    h.ask.cancel("test over");
  }
  {
    const { h, answer, win } = await permitCard();
    h.ipc.emit("guide:permit", { sender: win.webContents }, "once");
    assert.strictEqual(await answer, "once");
    assert.deepStrictEqual(h.allowed, []);
    h.ask.cancel("test over");
  }
  {
    const { h, answer, win } = await permitCard();
    h.ipc.emit("guide:permit", { sender: win.webContents }, "please");
    assert.strictEqual(await answer, "no", "only once and always are a yes");
    h.ask.cancel("test over");
  }
});

test("the picture card unanswered in confirmMs is no; Esc and Alt twice are no and stop the run", async () => {
  {
    const { h, answer } = await permitCard({ knobs: { "desktop.agent.confirmMs": 30, "desktop.agent.doneMs": 5000 } });
    assert.strictEqual(await answer, "no");
    h.ask.cancel("test over");
  }
  {
    const { h, answer } = await permitCard();
    assert.strictEqual(h.ask.escape(), true);
    assert.strictEqual(await answer, "no");
    assert.ok(!h.ask.active());
  }
  {
    const { h, answer } = await permitCard();
    await h.ask.tap();
    assert.strictEqual(await answer, "no");
    assert.ok(!h.ask.active(), "the gesture while it is up means stop");
    assert.strictEqual(h.starts(), 1);
    assert.deepStrictEqual(h.allowed, []);
  }
});

/** A stand-in for Electron's nativeImage: a picture is only its size, and
 *  what was done to it is written down. */
function fakeImages(width = 2400, height = 1600) {
  const done = [];
  const image = (w, h) => ({
    isEmpty: () => w === 0,
    getSize: () => ({ width: w, height: h }),
    crop: (r) => { done.push(["crop", r]); return image(r.width, r.height); },
    resize: (o) => {
      done.push(["resize", o]);
      const width = o.width || Math.round(w * (o.height / h)), height = o.height || Math.round(h * (o.width / w));
      return image(width, height);
    },
    toJPEG: (q) => { done.push(["jpeg", q, w, h]); return Buffer.from([0xff, 0xd8, w & 255, h & 255]); },
  });
  return { done, nativeImage: { createFromBuffer: (buf) => { done.push(["decode", buf.toString()]); return buf.length ? image(width, height) : image(0, 0); } } };
}
// The window at [100, 40] 1200 x 800 in the driver's units, captured at 2x.
const LOOK = { ok: true, window: { frame: [100, 40, 1200, 800] }, image: { mime: "image/jpeg", data: Buffer.from("pic").toString("base64"), width: 2400, height: 1600 } };

test("crop: the frame mapped into the picture's own pixels, kept small, as a JPEG", () => {
  const f = fakeImages();
  const h = harness({ nativeImage: f.nativeImage });
  const out = h.deps().crop(LOOK, [400, 240, 300, 200]);
  assert.strictEqual(out.mime, "image/jpeg");
  assert.ok(Buffer.isBuffer(out.data) && out.data.length > 0);
  assert.deepStrictEqual(f.done, [
    ["decode", "pic"],
    ["crop", { x: 600, y: 400, width: 600, height: 400 }],
    ["jpeg", 82, 600, 400],
  ]);
});

test("crop: the whole window, scaled down to pictureMaxSide on its long side", () => {
  const f = fakeImages();
  const h = harness({ nativeImage: f.nativeImage });
  h.deps().crop(LOOK, [100, 40, 1200, 800]);
  assert.deepStrictEqual(f.done.slice(1), [["resize", { width: 1024, quality: "good" }], ["jpeg", 82, 1024, 683]]);
  // A tall picture is held by its height.
  const g = fakeImages();
  harness({ nativeImage: g.nativeImage, knobs: { "desktop.agent.pictureMaxSide": 500 } }).deps().crop(LOOK, [100, 40, 300, 800]);
  assert.deepStrictEqual(g.done[2], ["resize", { height: 500, quality: "good" }]);
});

test("crop: a frame off the window, or too small in the picture to see, is no picture, never the whole window; nothing to crop is null", () => {
  const f = fakeImages();
  const h = harness({ nativeImage: f.nativeImage });
  assert.strictEqual(h.deps().crop(LOOK, [3000, 3000, 50, 50]), null);
  assert.strictEqual(h.deps().crop(LOOK, [400, 240, 2, 300]), null);
  assert.strictEqual(h.deps().crop(LOOK, [400, 240, 300]), null, "a frame that is not one");
  assert.ok(!f.done.some((d) => d[0] === "crop" || d[0] === "jpeg"), "never a crop of nothing, and nothing in its place");
  // An icon on a 4K window whose look came at 1600 px: 16 x 16 in the
  // driver's units is under 8 px of the picture. The whole window in its
  // place sent the title bar and the address bar with it.
  const g = fakeImages(1600, 875);
  const wide = { ok: true, window: { frame: [0, 0, 3840, 2100] }, image: LOOK.image };
  assert.strictEqual(harness({ nativeImage: g.nativeImage }).deps().crop(wide, [120, 300, 16, 16]), null);
  assert.ok(!g.done.some((d) => d[0] === "jpeg"));
  // Part of it off the window's edge: only the part on it.
  h.deps().crop(LOOK, [1200, 700, 400, 400]);
  assert.deepStrictEqual(f.done.find((d) => d[0] === "crop")[1], { x: 2200, y: 1320, width: 200, height: 280 });
  assert.strictEqual(h.deps().crop({ ok: true, window: LOOK.window, image: null }, [400, 240, 300, 200]), null);
  assert.strictEqual(h.deps().crop(null, [400, 240, 300, 200]), null);
  assert.strictEqual(harness().deps().crop(LOOK, [400, 240, 300, 200]), null, "no nativeImage, no picture");
});

test("crop: says which part of the window the picture shows, for the answer's marks in it", () => {
  const h = harness({ nativeImage: fakeImages().nativeImage });
  // What was asked for.
  assert.deepStrictEqual(h.deps().crop(LOOK, [400, 240, 300, 200]).frame, [400, 240, 300, 200]);
  // Cut to the window.
  assert.deepStrictEqual(h.deps().crop(LOOK, [1200, 700, 400, 400]).frame, [1200, 700, 100, 140]);
  // No frame at all: the whole window went, and its marks are places in
  // the whole window.
  assert.deepStrictEqual(h.deps().crop(LOOK, null).frame, [100, 40, 1200, 800]);
  // The window's own frame is never handed out to be changed.
  const out = h.deps().crop(LOOK, null);
  out.frame[0] = -1;
  assert.deepStrictEqual(LOOK.window.frame, [100, 40, 1200, 800]);
});

// ---- the guide's new messages ------------------------------------------------------

test("a tentative ring, an answer that grows, and the badge reach the guide as such", async () => {
  const h = harness({ knobs: { "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  // Stopped: nothing is said while the question's microphone is open.
  await h.ask.tap();
  const g = h.deps().guide;
  g.point([1100, 60, 80, 30], "Export", { tentative: true });
  g.point([1100, 60, 80, 30], "Export");
  g.say("It's the area under the curve.", { speak: true });
  g.say("The answer is a third.", { speak: true, append: true });
  g.badge("1 picture sent");
  const points = h.sent.filter((m) => m.type === "point");
  assert.deepStrictEqual(points[0], { type: "point", frame: [1000, 20, 80, 30], caption: "Export", tentative: true });
  assert.strictEqual(points[1].tentative, undefined, "the answer's own ring is not tentative");
  const says = h.sent.filter((m) => m.type === "say");
  assert.deepStrictEqual(says.slice(-2), [
    { type: "say", text: "It's the area under the curve." },
    { type: "say", text: "The answer is a third.", append: true },
  ]);
  assert.deepStrictEqual(h.sent.find((m) => m.type === "badge"), { type: "badge", text: "1 picture sent" });
  // Each appended sentence is said after the one before it.
  await until(() => h.sent.filter((m) => m.type === "voice").length === 2);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "voice").map((m) => m.text), ["It's the area under the curve.", "The answer is a third."]);
  h.ask.cancel("test over");
});

test("the run is handed the picture path: whether, the card, the crop", () => {
  const d = harness().deps();
  assert.strictEqual(typeof d.pictures, "function");
  assert.strictEqual(typeof d.permit, "function");
  assert.strictEqual(typeof d.crop, "function");
});

// ---- the whole instant layer, through agent.js ---------------------------------------

test("instant: the words ring Export while they are said, and the answer comes with no request", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 1000, "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  const sid = h.lastSession();
  // The screen has been read by the time they get to the word.
  await sleep(20);
  h.ask.partial({ session: sid, text: "where's the export" });
  await until(() => h.sent.some((m) => m.type === "point" && m.tentative));
  assert.deepStrictEqual(h.sent.find((m) => m.type === "point").frame, [1100 - WORK.x, 60 - WORK.y, 80, 30]);
  await h.ask.tap();   // they stop
  h.ask.audioIn({ session: sid, mime: "audio/webm", data: new Uint8Array([1]).buffer, text: "where's the export" });
  h.ask.textIn({ session: sid, text: "where's the export button", final: true });
  await until(() => h.sent.some((m) => m.type === "point" && !m.tentative));
  assert.strictEqual(h.requests.length, 0, "answered here, with no /v1/agent call");
  assert.ok(h.said(/Export/));
});

test("instant: the name they gave it is taken off the front, as its own is", async () => {
  const h = harness({ names: () => ["Tailzu", "Blip", "Jarvis"], knobs: { "desktop.agent.finalTextMs": 1000, "desktop.agent.doneMs": 5000 } });
  await h.ask.tap();
  const sid = h.lastSession();
  await sleep(20);
  h.ask.partial({ session: sid, text: "Jarvis, where's the export" });
  await until(() => h.sent.some((m) => m.type === "point" && m.tentative));
  await h.ask.tap();
  h.ask.audioIn({ session: sid, mime: "audio/webm", data: new Uint8Array([1]).buffer, text: "Jarvis, where's the export" });
  h.ask.textIn({ session: sid, text: "Jarvis, where's the export button", final: true });
  await until(() => h.sent.some((m) => m.type === "point" && !m.tentative));
  assert.strictEqual(h.requests.length, 0, "answered here, with no /v1/agent call");
});

test("text: the stream's words go as the utterance, with no audio to transcribe", async () => {
  const h = harness({ knobs: { "desktop.agent.finalTextMs": 1000 } });
  await h.ask.tap();
  const sid = h.lastSession();
  h.ask.audioIn({ session: sid, mime: "audio/webm", data: new Uint8Array([1]).buffer, text: "what does this error mean" });
  h.ask.textIn({ session: sid, text: "what does this error mean", final: true });
  await until(() => h.requests.length === 1);
  assert.strictEqual(h.requests[0].multipart, false);
  assert.strictEqual(h.requests[0].req.utterance, "what does this error mean");
  h.ask.cancel("test over");
});

// ---- the whole picture layer, through agent.js ---------------------------------------
// The window as both reads have it: its tree with an equation drawn in it
// (an image with no words, under the pointer at Alt twice), and its look:
// the title as a line of OCR at the top, a line of the page, and the
// window's whole picture. Only the equation's crop may leave, and only once
// the card says so; the title, the frames and the rest of the picture never.
const PIC_SNAP = Object.assign({}, SNAP, {
  window: { frame: [100, 40, 1200, 800], title: "Q3 launch — Keynote" },
  elements: SNAP.elements.concat([{ id: "e3", role: "image", label: "", frame: [400, 240, 300, 200] }]),
});
const PIC_LOOK = {
  ok: true, scale: "points", ms: 20,
  window: { frame: [100, 40, 1200, 800], title: "Q3 launch — Keynote" },
  lines: [
    { text: "Q3 launch — Keynote", frame: [600, 46, 220, 16], conf: 0.95 },
    { text: "Mockups, round two", frame: [320, 140, 220, 22], conf: 0.93 },
  ],
  image: { mime: "image/jpeg", data: Buffer.from("the whole window").toString("base64"), width: 2400, height: 1600 },
};
const PIC_ANSWER = [[
  { t: "heard", text: "explain this equation", mode: "show" },
  { t: "say", text: "It's the area under x² from 0 to 1." },
  { t: "say", text: "That's a third.", append: true },
  { t: "done" },
]];

/** "Explain this equation", said and streamed, the pointer on the equation. */
async function pictureQuestion(opts) {
  const f = fakeImages();
  const h = harness(Object.assign({
    snap: PIC_SNAP, look: PIC_LOOK, nativeImage: f.nativeImage, steps: PIC_ANSWER,
    knobs: { "desktop.agent.finalTextMs": 1000, "desktop.agent.doneMs": 5000 },
  }, opts));
  await h.ask.tap();
  const sid = h.lastSession();
  await sleep(20);      // the screen has been read, both ways
  await h.ask.tap();    // they stop
  h.ask.audioIn({ session: sid, mime: "audio/webm", data: new Uint8Array([1, 2, 3]).buffer, text: "explain this equation" });
  h.ask.textIn({ session: sid, text: "explain this equation", final: true });
  return { h, f };
}
/** Nothing of the window but what is allowed: no title, no frame, no picture
 *  of it but the one part, wherever in the request it might have gone. */
function assertNothingOfTheWindow(r) {
  const json = typeof r.raw === "string" ? r.raw : "";
  assert.ok(!/Q3 launch/.test(json), "the window's title never leaves, as text or as a line read off it");
  assert.ok(!/"frame"/.test(json), "no frame leaves");
  assert.ok(!json.includes(PIC_LOOK.image.data) && !/whole window/.test(json), "the window's picture never goes as text");
  for (const v of Object.values(r.parts)) {
    if (typeof v === "string") continue;
    assert.ok(!v.bytes.toString("latin1").includes("the whole window"), "nor as a part");
  }
}

test("picture: Allow once sends one crop of the equation with the words, and the answer grows", async () => {
  const { h, f } = await pictureQuestion();
  await until(() => h.types().includes("permission"));
  assert.strictEqual(h.requests.length, 0, "nothing goes while the card asks");
  const card = h.sent.find((m) => m.type === "permission");
  assert.strictEqual(card.app, "Keynote");
  h.ipc.emit("guide:permit", { sender: h.windows[0].webContents }, "once");
  await until(() => h.requests.length === 1 && h.sent.some((m) => m.type === "state" && m.state === "done"));
  const r = h.requests[0];
  assert.ok(r.multipart, "the picture goes as a part");
  assert.deepStrictEqual(Object.keys(r.parts).sort(), ["image", "request"], "the words went, not the recording");
  assert.strictEqual(r.parts.image.name, "picture.jpg");
  assert.strictEqual(r.parts.image.type, "image/jpeg");
  // The equation, at the look's 2x: [400, 240, 300, 200] in the window at
  // [100, 40] is 600 x 400 from (600, 400) in the picture.
  assert.deepStrictEqual(f.done.slice(0, 2), [["decode", "the whole window"], ["crop", { x: 600, y: 400, width: 600, height: 400 }]]);
  assert.deepStrictEqual(r.parts.image.bytes, Buffer.from([0xff, 0xd8, 600 & 255, 400 & 255]));
  assert.strictEqual(r.req.utterance, "explain this equation");
  assert.deepStrictEqual(r.req.picture, { region: "element" });
  // The page's line read off the window goes as text; the title's does not.
  assert.ok(r.req.screen.elements.some((e) => e.role === "text" && e.label === "Mockups, round two" && /^o\d+$/.test(e.id)));
  assertNothingOfTheWindow(r);
  // On screen: "Looking" lightly round the equation, the badge, then the
  // answer a sentence at a time.
  const looking = h.sent.find((m) => m.type === "point" && m.tentative);
  assert.deepStrictEqual(looking, { type: "point", frame: [400 - WORK.x, 240 - WORK.y, 300, 200], caption: "Looking", tentative: true });
  assert.ok(h.sent.some((m) => m.type === "badge" && m.text === "1 picture sent"));
  const says = h.sent.filter((m) => m.type === "say");
  assert.deepStrictEqual(says.map((m) => [m.text, !!m.append]), [["It's the area under x² from 0 to 1.", false], ["That's a third.", true]]);
  assert.deepStrictEqual(h.allowed, [], "Allow once is not remembered");
});

test("clip: something moving is recorded by main, by the look's title, and goes as one video part with the words", async () => {
  const asked = [];
  const clipBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 7, 7, 7]);
  const steps = [[{ t: "heard", text: "what's happening in this video?", mode: "show" }, { t: "say", text: "A dog catches a frisbee." }, { t: "done" }]];
  const g = harness({
    snap: PIC_SNAP, look: PIC_LOOK, steps, alwaysAll: true,
    knobs: { "desktop.agent.finalTextMs": 1000, "desktop.agent.doneMs": 5000 },
    recordClip: async (o) => { asked.push(o); return { mime: "video/webm", data: clipBytes, sound: true, seconds: 6 }; },
  });
  await g.ask.tap();
  const sid = g.lastSession();
  await sleep(20);
  await g.ask.tap();
  g.ask.audioIn({ session: sid, mime: "audio/webm", data: new Uint8Array([1, 2, 3]).buffer, text: "what's happening in this video?" });
  g.ask.textIn({ session: sid, text: "what's happening in this video?", final: true });
  await until(() => g.requests.length === 1 && g.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.strictEqual(asked.length, 1);
  assert.strictEqual(asked[0].title, PIC_LOOK.window.title, "the window found by its title, in main");
  assert.deepStrictEqual(asked[0].frame, PIC_LOOK.window.frame);
  assert.deepStrictEqual([asked[0].seconds, asked[0].maxSide, asked[0].fps, asked[0].maxBytes, asked[0].sound], [6, 960, 4, 8000000, true]);
  const r = g.requests[0];
  assert.deepStrictEqual(Object.keys(r.parts).sort(), ["request", "video"]);
  assert.strictEqual(r.parts.video.name, "clip.webm");
  assert.strictEqual(r.parts.video.type, "video/webm");
  assert.deepStrictEqual(r.parts.video.bytes, clipBytes);
  assert.deepStrictEqual(r.req.video, { seconds: 6, sound: true });
  assertNothingOfTheWindow(r);
  assert.ok(g.sent.some((m) => m.type === "badge" && m.text === "Watching…"));
  assert.ok(g.sent.some((m) => m.type === "point" && m.tentative && m.caption === "Watching…"));
  assert.ok(g.sent.some((m) => m.type === "badge" && m.text === "1 clip sent"));
});

test("clip: without main's recorder there is no clip path", () => {
  assert.strictEqual(harness().deps().clip, undefined);
  assert.strictEqual(typeof harness({ recordClip: async () => null }).deps().clip, "function");
});

test("picture: with no image to send alone, the card says the whole window, ringed on screen before it asks", async () => {
  const { h } = await pictureQuestion({ snap: Object.assign({}, PIC_SNAP, { elements: SNAP.elements }), labels: { "desktop.agent.permitWindowText": "WHOLE WINDOW" } });
  await until(() => h.types().includes("permission"));
  const card = h.sent.findIndex((m) => m.type === "permission");
  // The whole window's own knob (desktop.agent.permitWindowText).
  assert.strictEqual(h.sent[card].text, "WHOLE WINDOW");
  const ring = h.sent.findIndex((m) => m.type === "point" && m.tentative);
  assert.ok(ring !== -1 && ring < card, "what would go is on screen while the card asks");
  h.ipc.emit("guide:permit", { sender: h.windows[0].webContents }, "once");
  await until(() => h.requests.length === 1);
  assert.deepStrictEqual(h.requests[0].req.picture, { region: "window" });
  h.ask.cancel("test over");
});

test("picture: Not now asks from the words alone, with nothing of the picture", async () => {
  const { h, f } = await pictureQuestion();
  await until(() => h.types().includes("permission"));
  h.ipc.emit("guide:permit", { sender: h.windows[0].webContents }, "no");
  await until(() => h.requests.length === 1);
  const r = h.requests[0];
  assert.strictEqual(r.multipart, false, "plain JSON: no picture, no recording");
  assert.strictEqual(r.req.utterance, "explain this equation");
  assert.ok(!("picture" in r.req));
  assertNothingOfTheWindow(r);
  assert.ok(!h.types().includes("badge"), "no picture sent, and the card does not say one was");
  // The crop was made here first (so a card never asks about a picture there
  // is not), and went nowhere.
  assert.ok(f.done.some((d) => d[0] === "crop"));
  h.ask.cancel("test over");
});

test("picture: a card nobody answers is no, and it stops asking before the answer comes", async () => {
  const { h } = await pictureQuestion({ knobs: { "desktop.agent.finalTextMs": 1000, "desktop.agent.doneMs": 5000, "desktop.agent.confirmMs": 40 } });
  await until(() => h.requests.length === 1);
  assert.strictEqual(h.requests[0].multipart, false);
  assert.ok(!("picture" in h.requests[0].req));
  // The card was taken off its question before anything of the answer.
  const i = h.sent.findIndex((m) => m.type === "permission");
  const next = h.sent.slice(i + 1).find((m) => m.type === "state" || m.type === "say");
  assert.deepStrictEqual(next, { type: "state", state: "thinking" });
  h.ask.cancel("test over");
});

test("picture: an app said Always to sends with no card; pictures never sends none and asks nothing", async () => {
  {
    const { h } = await pictureQuestion({ allowed: ["keynote"] });
    await until(() => h.requests.length === 1);
    assert.ok(!h.types().includes("permission"), "no card for an app already allowed");
    assert.strictEqual(h.requests[0].parts.image.type, "image/jpeg");
    assertNothingOfTheWindow(h.requests[0]);
    h.ask.cancel("test over");
  }
  {
    const { h, f } = await pictureQuestion({ knobs: { "desktop.agent.finalTextMs": 1000, "desktop.agent.doneMs": 5000, "desktop.agent.pictures": "never" } });
    await until(() => h.requests.length === 1);
    assert.ok(!h.types().includes("permission"));
    assert.strictEqual(h.requests[0].multipart, false);
    assert.ok(!f.done.some((d) => d[0] === "crop"), "not even cropped");
    h.ask.cancel("test over");
  }
});

test("picture: Always for an app with a long name is remembered by that whole name", async () => {
  const name = "Microsoft PowerPoint — Presenter View (Extended Display)";   // 56 characters
  const { h } = await pictureQuestion({ info: { label: name, pictureKey: name } });
  await until(() => h.types().includes("permission"));
  assert.strictEqual(h.sent.find((m) => m.type === "permission").app, name);
  h.ipc.emit("guide:permit", { sender: h.windows[0].webContents }, "always");
  await until(() => h.requests.length === 1);
  assert.deepStrictEqual(h.allowed, [name]);
  assert.strictEqual(h.deps().pictures(name), "always", "next time, no card");
  h.ask.cancel("test over");
});

test("a private window's picture is asked about like any other's, and goes marked as a private window's", async () => {
  const { h } = await pictureQuestion({ info: { label: "Safari", private: true } });
  await until(() => h.types().includes("permission"));
  h.ipc.emit("guide:permit", { sender: h.windows[0].webContents }, "once");
  await until(() => h.requests.length === 1);
  assert.ok(h.requests[0].multipart && h.requests[0].parts.image, "the picture goes");
  assert.strictEqual(h.requests[0].req.privateWindow, true);
  h.ask.cancel("test over");
});

test("with private windows off, a private window's picture is never cropped, asked about or sent", async () => {
  const { h, f } = await pictureQuestion({ info: { label: "Safari", private: true }, knobs: { "desktop.agent.finalTextMs": 1000, "desktop.agent.doneMs": 5000, "desktop.agent.privateWindows": false } });
  await sleep(60);
  assert.strictEqual(h.requests.length, 0);
  assert.ok(!h.types().includes("permission"));
  assert.ok(!f.done.length, "not even decoded");
});

test("a clip that never comes back, with the stream's final text already in, answers from that final text", async () => {
  const h = harness({ knobs: { "desktop.agent.clipWaitMs": 30 } });
  await h.ask.tap();
  const sid = h.lastSession();
  h.ask.partial({ session: sid, text: "what's th" });
  await h.ask.tap();   // stop: the clip is due, and never comes
  h.ask.textIn({ session: sid, text: "what's this error", final: true });
  await until(() => h.heardCalls().length === 1, 1000);
  assert.deepStrictEqual(h.heardCalls()[0].slice(1), [null, { text: "what's this error", final: true }]);
  h.ask.cancel("test over");
});

// ---- v3: the card grows out of the pill ---------------------------------------------

// main.js's pillAsk, played by main's own rules (ask.js pillAskMove and
// capsuleRect) over a pill window at the foot of the work area: every phase
// the question asked of it, and what the pill is doing now.
const PILL_KNOBS = { num: (k, f) => f, bool: (k, f) => f };
function fakePill(o = {}) {
  const p = {
    state: "rest", phase: null, recording: false, calls: [], moved: 0, on: o.on !== false,
    bounds: o.bounds || { x: WORK.x, y: WORK.y + WORK.height - 132 - 4, width: WORK.width, height: 132 },
  };
  p.pillAsk = (phase, first) => {
    p.calls.push(phase);
    if (!p.on) return null;
    const move = pillAskMove(phase, { state: p.state, recording: p.recording, first });
    if (!move) return null;
    if (move === "rest") { p.state = "rest"; p.phase = null; return null; }
    // Put under the cursor: on the display it is on now (o.under).
    if (move === "take") { p.moved++; if (o.under) p.bounds = o.under(); }
    p.state = "ask"; p.phase = phase;
    return capsuleRect(p.bounds, PILL_KNOBS);
  };
  // What toggleDictation does to the pill when a dictation starts.
  p.dictate = () => { p.recording = true; p.state = "listening"; p.phase = null; };
  return p;
}
// The capsule of that pill (40 x 16, 14 above the window's foot), in the
// guide window's own coordinates (the window over WORK).
const DOCK = { x: 780 - WORK.x, y: 866 - WORK.y, w: 40, h: 16 };
const docks = (h) => h.sent.filter((m) => m.type === "dock").map((m) => Object.assign({}, m, { type: undefined }));
const FAST = { "desktop.guide.foldMs": 40, "desktop.agent.doneMs": 30 };

test("pillAskMove: dictation always wins the pill; closing and giving it back touch only a pill still the question's", () => {
  for (const phase of ["listening", "thinking", "showing", "closing", null]) {
    assert.strictEqual(pillAskMove(phase, { state: "rest", recording: true }), null, `recording, ${phase}`);
    assert.strictEqual(pillAskMove(phase, { state: "listening" }), null, `dictation listening, ${phase}`);
    assert.strictEqual(pillAskMove(phase, { state: "writing" }), null, `dictation writing, ${phase}`);
  }
  // The first phase takes the pill (and main puts it on the cursor's display first).
  assert.strictEqual(pillAskMove("listening", { state: "rest" }), "take");
  assert.strictEqual(pillAskMove("showing", { state: "error" }), "take");
  assert.strictEqual(pillAskMove("thinking", { state: "done" }), "take");
  // The next ones only move it on.
  assert.strictEqual(pillAskMove("thinking", { state: "ask" }), "ask");
  assert.strictEqual(pillAskMove("closing", { state: "ask" }), "ask");
  assert.strictEqual(pillAskMove(null, { state: "ask" }), "rest");
  // A new question's first phase while the last card still has it (up, or
  // folding) puts it under the cursor again; dictation still wins.
  assert.strictEqual(pillAskMove("listening", { state: "ask", first: true }), "take");
  assert.strictEqual(pillAskMove("closing", { state: "ask", first: true }), "ask");
  assert.strictEqual(pillAskMove("listening", { state: "listening", first: true }), null);
  assert.strictEqual(pillAskMove("listening", { state: "ask", recording: true, first: true }), null);
  // Not the question's: closing and letting go leave it as it is.
  assert.strictEqual(pillAskMove("closing", { state: "rest" }), null);
  assert.strictEqual(pillAskMove(null, { state: "rest" }), null);
  assert.strictEqual(pillAskMove(null, { state: "done" }), null);
  assert.strictEqual(pillAskMove("dancing", { state: "ask" }), null);
});

test("capsuleRect: the capsule centred across the pill window, bottomPad above its foot, from pill.js's knobs", () => {
  const b = { x: 100, y: 764, width: 1400, height: 132 };
  assert.deepStrictEqual(capsuleRect(b, PILL_KNOBS), { x: 780, y: 866, w: 40, h: 16 });
  const k = (flags) => ({ num: (n, f) => (n in flags ? flags[n] : f), bool: (n, f) => (n in flags ? flags[n] : f) });
  // The small pill's size without the capsule look (or without the split, which it needs).
  assert.deepStrictEqual(capsuleRect(b, k({ "desktop.pill.capsule": false })), { x: 777, y: 868, w: 46, h: 14 });
  assert.deepStrictEqual(capsuleRect(b, k({ "desktop.pill.split": false })), { x: 777, y: 868, w: 46, h: 14 });
  // The Bots look (bots.app) is the small white pill, whatever the capsule knobs say.
  assert.deepStrictEqual(capsuleRect(b, k({ "bots.app": true })), { x: 777, y: 868, w: 46, h: 14 });
  assert.deepStrictEqual(capsuleRect(b, k({ "desktop.pill.capsuleWidth": 50, "desktop.pill.capsuleHeight": 20, "desktop.pill.bottomPad": 10 })), { x: 775, y: 866, w: 50, h: 20 });
  assert.strictEqual(capsuleRect(null, PILL_KNOBS), null);
  assert.strictEqual(capsuleRect({ x: 0, y: 0, width: NaN, height: 10 }, PILL_KNOBS), null);
});

test("the card grows out of the pill: the pill parts first, the guide opens on its display and is told where it is before it shows", async () => {
  // The pointer has wandered onto a second display (B) since the pill was
  // put under it on the first (A): the card goes where the pill is.
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  const pill = fakePill();
  const h = harness({ pill, screen: {
    getCursorScreenPoint: () => ({ x: 2000, y: 300 }),
    getDisplayNearestPoint: (p) => (p.x < 1500 ? A : B),
    screenToDipRect: (_w, r) => r,
  } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  assert.deepStrictEqual(pill.calls, ["listening"]);
  assert.strictEqual(pill.moved, 1, "the first phase puts the pill under the cursor");
  const o = h.windows[0].o;
  assert.deepStrictEqual([o.x, o.y, o.width, o.height], [WORK.x, WORK.y, WORK.width, WORK.height], "on the pill's display");
  const t = h.types();
  assert.ok(t.indexOf("dock") !== -1 && t.indexOf("dock") < t.indexOf("show"), t.join(","));
  assert.deepStrictEqual(h.sent.find((m) => m.type === "dock").pill, DOCK);
  assert.strictEqual(h.types().filter((x) => x === "dock").length, 1, "told once");
});

test("the pill's phase follows the card: listening, thinking, showing; closing the moment it hides; given back once the fold is over", async () => {
  const pill = fakePill();
  const h = harness({ pill, knobs: { "desktop.agent.thread": false, "desktop.guide.foldMs": 120, "desktop.agent.doneMs": 30 } });
  await h.ask.tap();
  h.clip();
  await until(() => pill.calls.includes("closing"));
  assert.deepStrictEqual(pill.calls, ["listening", "thinking", "showing", "closing"]);
  assert.strictEqual(pill.state, "ask");
  // The fold is still on screen: the window waits foldMs + 80 for it.
  await sleep(100);
  assert.strictEqual(h.windows[0].visible, true, "the card is still folding back into the pill");
  await until(() => pill.calls.length === 5, 1000);
  assert.strictEqual(h.windows[0].visible, false);
  assert.deepStrictEqual(pill.calls, ["listening", "thinking", "showing", "closing", null]);
  assert.strictEqual(pill.state, "rest");
});

test("an ASK's reply opens the microphone again: the bead goes back to listening", async () => {
  const pill = fakePill();
  const h = harness({ pill, knobs: Object.assign({ "desktop.agent.thread": false }, FAST), steps: [
    [{ t: "heard", text: "tell them it's ready", mode: "do" }, { t: "ask", text: "Which channel?" }],
    [{ t: "done", text: "Okay." }],
  ] });
  await h.ask.tap();
  h.clip();
  await until(() => h.starts() === 2);
  assert.deepStrictEqual(pill.calls, ["listening", "thinking", "showing", "listening"]);
  h.clip();
  await until(() => pill.calls.includes(null), 2000);
  assert.deepStrictEqual(pill.calls, ["listening", "thinking", "showing", "listening", "thinking", "showing", "closing", null]);
});

test("a guess rung while they still talk leaves the bead listening; the answer's ring is showing", async () => {
  const pill = fakePill();
  const h = harness({ pill });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  const g = h.deps().guide;
  g.point([1100, 60, 80, 30], "", { tentative: true });
  assert.deepStrictEqual(pill.calls, ["listening"]);
  g.point([1100, 60, 80, 30], "Export");
  assert.deepStrictEqual(pill.calls, ["listening", "showing"]);
  h.ask.cancel("test");
});

test("a new question while the card folds turns it round: the same window, the pill never given back between", async () => {
  const pill = fakePill();
  const h = harness({ pill, knobs: { "desktop.agent.thread": false, "desktop.guide.foldMs": 300, "desktop.agent.doneMs": 30 } });
  await h.ask.tap();
  h.clip();
  await until(() => pill.calls.includes("closing"));
  await h.ask.tap();
  await until(() => pill.calls.length === 5);
  assert.deepStrictEqual(pill.calls, ["listening", "thinking", "showing", "closing", "listening"]);
  assert.strictEqual(pill.moved, 2, "a new question's first phase: put under the cursor again, here the same display");
  await sleep(450);
  assert.ok(!pill.calls.includes(null), pill.calls.join(","));
  assert.strictEqual(h.windows.length, 1);
  assert.strictEqual(h.windows[0].visible, true);
  assert.strictEqual(pill.state, "ask");
  h.ask.cancel("test");
});

test("a new question while the last card is still up, the pointer now on another display: the pill and the card go there", async () => {
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  let cursor = { x: 500, y: 400 };
  const displayAt = (p) => (p.x < 1500 ? A : B);
  // main's pillBounds: the foot of the work area under the cursor.
  const under = () => { const wa = displayAt(cursor).workArea; return { x: wa.x, y: wa.y + wa.height - 132 - 4, width: wa.width, height: 132 }; };
  const pill = fakePill({ under });
  const h = harness({ pill, platform: "darwin", knobs: { "desktop.agent.thread": false, "desktop.agent.doneMs": 5000 }, screen: {
    getCursorScreenPoint: () => cursor, getDisplayNearestPoint: displayAt,
  } });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.strictEqual(h.windows[0].o.x, WORK.x, "the answer is up on A");
  // They move to B and ask again, the answer still up on A.
  cursor = { x: 2000, y: 300 };
  await h.ask.tap();
  await until(() => h.types().filter((t) => t === "show").length === 2);
  assert.strictEqual(pill.moved, 2);
  assert.deepStrictEqual(h.windows[0].bounds, B.bounds, "the new card opens where they are");
  const last = docks(h).pop();
  assert.ok(last.pill && last.pill.x > 0 && !("seed" in last), "tied to the pill, there");
  h.ask.cancel("test");
});

test("Esc folds the card into the pill and then gives it back; a crashed guide gives it back at once", async () => {
  const pill = fakePill();
  const h = harness({ pill, knobs: Object.assign({ "desktop.agent.voiceConfirm": false }, FAST) });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  assert.ok(h.ask.escape());
  assert.deepStrictEqual(pill.calls, ["listening", "closing"]);
  await until(() => pill.calls.length === 3);
  assert.deepStrictEqual(pill.calls, ["listening", "closing", null]);
  assert.strictEqual(pill.state, "rest");

  const pill2 = fakePill();
  const h2 = harness({ pill: pill2, steps: RISKY, knobs: { "desktop.agent.voiceConfirm": false } });
  await h2.ask.tap();
  h2.clip();
  await until(() => h2.types().includes("confirm"));
  h2.windows[0].wc["render-process-gone"]();
  assert.deepStrictEqual(pill2.calls, ["listening", "thinking", "showing", null], "nothing left to fold: given back there and then");
  assert.strictEqual(pill2.state, "rest");
});

test("a dictation that starts mid-run ends with the pill the dictation's: never ask, never rest", async () => {
  const pill = fakePill();
  const h = harness({ pill, steps: RISKY, knobs: FAST });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("confirm"));
  const before = pill.calls.length;
  // toggleDictation, in main's order: the question is cancelled while the
  // pill is still its, then the dictation opens the microphone and takes it.
  assert.ok(h.ask.active());
  h.ask.cancel("dictation");
  pill.dictate();
  await sleep(250);
  assert.deepStrictEqual(pill.calls.slice(before), ["closing", null], "closed, then let go, and nothing else");
  assert.strictEqual(pill.state, "listening");
  assert.strictEqual(pill.recording, true);
  assert.deepStrictEqual(h.actions, []);
});

test("a dictation started under a finished card keeps the pill when the card goes, and a card put up meanwhile grows from a seed", async () => {
  const pill = fakePill();
  const h = harness({ pill, knobs: { "desktop.agent.thread": false, "desktop.guide.foldMs": 40, "desktop.agent.doneMs": 200 } });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.ok(!h.ask.active(), "over: main does not cancel it for the dictation");
  pill.dictate();
  await until(() => pill.calls.includes(null), 2000);
  assert.strictEqual(pill.state, "listening", "the card's closing and letting go were refused");
  // A question's error said while the dictation has the pill: the card comes
  // up on its own, from a seed, and the pill is left alone.
  const before = docks(h).length;
  h.deps().guide.error("Something went wrong.");
  assert.strictEqual(pill.state, "listening");
  assert.deepStrictEqual(docks(h).slice(before).map((d) => d.pill), [null]);
  assert.ok(!("seed" in docks(h).slice(before)[0]), "a seed is fine here: the card is on the pill's display");
});

test("a ring on another display takes the guide there: the pill stays, no tether or seed there; back, it is tied again", async () => {
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  const snap = Object.assign({}, SNAP, { elements: [
    { id: "e1", role: "button", label: "Export", frame: [1100, 60, 80, 30] },
    { id: "e2", role: "button", label: "Share", frame: [2400, 300, 80, 30] },
  ] });
  const pill = fakePill();
  const h = harness({ pill, snap, platform: "darwin", knobs: { "desktop.agent.doneMs": 5000 }, steps: [[
    { t: "heard", text: "where's share, and export", mode: "show" },
    { t: "say", text: "Share is on the other screen." }, { t: "point", id: "e2", caption: "Share" },
    { t: "say", text: "Export is here.", append: true }, { t: "point", id: "e1", caption: "Export" }, { t: "done" },
  ]], screen: {
    getCursorScreenPoint: () => ({ x: 500, y: 400 }),
    getDisplayNearestPoint: (p) => (p.x < 1500 ? A : B),
  } });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.filter((m) => m.type === "point").length === 2);
  assert.deepStrictEqual(docks(h).map((d) => d.pill), [DOCK, null, DOCK]);
  assert.strictEqual(docks(h)[1].seed, false, "off the pill's display: no seed either");
  assert.strictEqual(pill.moved, 1, "the pill never follows the guide");
  // Each move is said before the ring that caused it.
  const t = h.types();
  assert.ok(t.indexOf("dock", t.indexOf("dock") + 1) < t.indexOf("point"));
  h.ask.cancel("test");
});

test("desktop.guide.dock off: the pill is left alone and the card is what it was", async () => {
  const pill = fakePill();
  const h = harness({ pill, knobs: Object.assign({ "desktop.guide.dock": false, "desktop.agent.thread": false }, FAST) });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  await until(() => !h.windows[0].visible, 2000);
  assert.deepStrictEqual(pill.calls, []);
});

test("no pill to grow from (switched off): the card opens on the cursor's display, from a seed", async () => {
  const pill = fakePill({ on: false });
  const h = harness({ pill });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  assert.deepStrictEqual(pill.calls, ["listening"]);
  assert.deepStrictEqual(docks(h), [{ type: undefined, pill: null }]);
  h.ask.cancel("test");
});

// ---- v3: the marks --------------------------------------------------------------------

test("a mark goes to the guide in its window's own coordinates, with a fresh id each", async () => {
  const h = harness({ platform: "darwin", screen: { getCursorScreenPoint: () => ({ x: 500, y: 400 }), getDisplayNearestPoint: () => ({ workArea: WORK, bounds: WORK }) } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  const g = h.deps().guide;
  g.draw({ kind: "circle", frame: [1100, 60, 80, 30], text: "90°" });
  g.draw({ kind: "arrow", from: [500, 400], to: [1100, 60, 80, 30], text: "c, what we want" });
  g.draw({ kind: "number", at: [300, 200], n: 2 });
  g.draw({ kind: "number", frame: [300, 200, 40, 20], n: 3.2 });
  g.draw({ kind: "path", points: [[200, 500], [400, 500], [400, 300]], closed: true, text: "the triangle" });
  g.draw({ kind: "label", at: [700, 140], text: "  a² + b²\n= c² \u0007 " });
  g.draw({ kind: "underline", frame: [600, 300, 120, 18] });
  g.clear();
  // From the card on: a new question's own clear, before it, is the agent's.
  const marks = h.sent.slice(h.sent.findIndex((m) => m.type === "show")).filter((m) => m.type === "draw" || m.type === "clear");
  const L = (x, y) => [x - WORK.x, y - WORK.y];
  assert.deepStrictEqual(marks, [
    { type: "draw", id: "d1", kind: "circle", frame: [1000, 20, 80, 30], text: "90°" },
    { type: "draw", id: "d2", kind: "arrow", from: L(500, 400), to: [1000, 20, 80, 30], text: "c, what we want" },
    { type: "draw", id: "d3", kind: "number", at: L(300, 200), n: 2 },
    { type: "draw", id: "d4", kind: "number", frame: [200, 160, 40, 20], n: 3 },
    { type: "draw", id: "d5", kind: "path", points: [L(200, 500), L(400, 500), L(400, 300)], closed: true, text: "the triangle" },
    { type: "draw", id: "d6", kind: "label", at: L(700, 140), text: "a² + b² = c²" },
    { type: "draw", id: "d7", kind: "underline", frame: [500, 260, 120, 18] },
    { type: "clear" },
  ]);
  h.ask.cancel("test");
});

test("a mark off the guide's window is dropped, and once one is drawn there the window never moves for another", async () => {
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  const h = harness({ platform: "darwin", screen: { getCursorScreenPoint: () => ({ x: 500, y: 400 }), getDisplayNearestPoint: (p) => (p.x < 1500 ? A : B) } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  const g = h.deps().guide;
  g.draw({ kind: "scribble", frame: [2400, 300, 10, 10] });                  // no such kind: it moves nothing
  g.draw({ kind: "box", frame: [1450, 800, 200, 200] });                     // partly on it: drawn
  g.draw({ kind: "box", frame: [2400, 300, 80, 30] });                       // on the other display
  g.draw({ kind: "arrow", from: [500, 400], to: [2400, 300] });              // one end off
  g.draw({ kind: "path", points: [[200, 500], [400, 500], [400, 9999]] });   // one point off
  g.draw({ kind: "label", at: [50, 20], text: "left of the window" });       // before its left edge
  g.draw({ kind: "scribble", frame: [300, 200, 10, 10] });                   // no such kind
  g.draw({ kind: "box" });                                                   // nowhere
  g.draw({ kind: "path", points: [[300, 200]] });                            // one point is no path
  const marks = h.sent.filter((m) => m.type === "draw");
  assert.deepStrictEqual(marks.map((m) => [m.id, m.kind]), [["d1", "box"]]);
  assert.strictEqual(h.windows.length, 1);
  assert.strictEqual(h.windows[0].bounds, undefined, "never moved");
  h.ask.cancel("test");
});

test("the pointer on one display and the app on the other: the first mark takes the guide to the app's, and the answer's marks are drawn there", async () => {
  // The pointer, and so the pill and the card, on A; the spreadsheet on B.
  // The answer only draws: three numbers, no ring.
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  const snap = Object.assign({}, SNAP, { window: { frame: [1600, 40, 1600, 900] }, elements: [
    { id: "e8", role: "button", label: "Data", frame: [1900, 60, 60, 24] },
    { id: "e15", role: "button", label: "Filter", frame: [2300, 100, 60, 24] },
    { id: "e40", role: "cell", label: "Region", frame: [1700, 300, 120, 24] },
  ] });
  const h = harness({ snap, platform: "darwin", knobs: { "desktop.agent.doneMs": 5000 }, steps: [[
    { t: "heard", text: "how do I add a filter to this column", mode: "show" },
    { t: "say", text: "Select the column, open the Data tab, then press Filter." },
    { t: "draw", kind: "number", target: { id: "e40" }, n: 1 },
    { t: "draw", kind: "number", target: { id: "e8" }, n: 2 },
    { t: "draw", kind: "number", target: { id: "e15" }, n: 3 },
    { t: "done" },
  ]], screen: { getCursorScreenPoint: () => ({ x: 500, y: 400 }), getDisplayNearestPoint: (p) => (p.x < 1500 ? A : B) } });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  const draws = h.sent.filter((m) => m.type === "draw");
  assert.deepStrictEqual(draws.map((m) => m.n), [1, 2, 3], "every step drawn");
  assert.deepStrictEqual(h.windows[0].bounds, B.bounds, "the guide went to the app's display");
  assert.deepStrictEqual(draws[0].frame, [1700 - 1500, 300, 120, 24], "in its own coordinates there");
  h.ask.cancel("test");
});

test("the guide taken to another display by a ring: the marks drawn on the last one go before it gets there", async () => {
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  const snap = Object.assign({}, SNAP, { elements: [
    { id: "e1", role: "button", label: "File", frame: [300, 60, 40, 20] },
    { id: "e2", role: "button", label: "Share", frame: [2400, 300, 80, 30] },
  ] });
  const h = harness({ snap, platform: "darwin", knobs: { "desktop.agent.doneMs": 5000 }, steps: [[
    { t: "heard", text: "where's share", mode: "show" },
    { t: "say", text: "Under File, then Share." },
    { t: "draw", kind: "number", target: { id: "e1" }, n: 1 },
    { t: "point", id: "e2", caption: "Share" },
    { t: "draw", kind: "number", target: { id: "e2" }, n: 2 },
    { t: "done" },
  ]], screen: { getCursorScreenPoint: () => ({ x: 500, y: 400 }), getDisplayNearestPoint: (p) => (p.x < 1500 ? A : B) } });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.filter((m) => m.type === "draw").length === 2);
  const t = h.sent.slice(h.sent.findIndex((m) => m.type === "show")).map((m) => m.type);
  // The number on A, then the move to B (the marks there go first), the
  // ring, and the number on B in B's coordinates.
  assert.deepStrictEqual(t.filter((x) => ["draw", "clear", "area", "point"].includes(x)), ["draw", "clear", "area", "point", "draw"]);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "draw").map((m) => m.frame), [[200, 20, 40, 20], [900, 300, 80, 30]]);
  h.ask.cancel("test");
});

test("Windows, a display at 150%: frames and points in physical pixels are drawn in DIP", async () => {
  const D = { workArea: { x: 0, y: 0, width: 1280, height: 680 }, bounds: { x: 0, y: 0, width: 1280, height: 720 } };
  const h = harness({ platform: "win32", screen: {
    getCursorScreenPoint: () => ({ x: 500, y: 400 }),
    getDisplayNearestPoint: () => D,
    screenToDipRect: (_w, r) => ({ x: r.x / 1.5, y: r.y / 1.5, width: r.width / 1.5, height: r.height / 1.5 }),
    screenToDipPoint: (p) => ({ x: p.x / 1.5, y: p.y / 1.5 }),
  } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  h.deps().guide.draw({ kind: "arrow", from: [300, 150], to: [900, 600, 150, 75] });
  assert.deepStrictEqual(h.sent.find((m) => m.type === "draw"), { type: "draw", id: "d1", kind: "arrow", from: [200, 100], to: [600, 400, 100, 50] });
  h.ask.cancel("test");
});

test("no card up, no marks: one drawn after the card has gone is dropped", async () => {
  const h = harness({ knobs: FAST });
  h.deps().guide.draw({ kind: "box", frame: [300, 200, 40, 20] });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  h.ask.cancel("test");
  h.deps().guide.draw({ kind: "box", frame: [300, 200, 40, 20] });
  assert.ok(!h.types().includes("draw"));
});

// ---- v3: dictation always wins the pill, whenever it starts ----------------------------

// Every moment of a question a dictation can start in. main.js's
// toggleDictation, in its order: a question still going is cancelled first
// (ask.active()), while the pill is still its; then the dictation opens the
// microphone and the pill is its. From then on nothing the question does (its
// late stream, its timers, its fold, a tap) may put the pill in "ask" or at
// "rest" under it, and once the dictation has written and given the pill
// back, nothing of the question takes it again.
const DICTATION_MOMENTS = [
  ["while the question is said", { knobs: FAST }, async (h) => { await h.ask.tap(); await until(() => h.types().includes("show")); }],
  ["while the app in front is being named", { knobs: FAST, slowFront: true }, async (h, o) => { void h.ask.tap(); await until(() => h.starts() === 1); o.later = () => o.release({ label: "Keynote" }); }],
  ["while it thinks, its answer on its way", { knobs: FAST }, async (h) => { await h.ask.tap(); h.clip(); }],
  ["on the Do it card", { knobs: FAST, steps: RISKY }, async (h) => { await h.ask.tap(); h.clip(); await until(() => h.types().includes("confirm")); }],
  ["while an ASK's reply records", { knobs: FAST, steps: [
    [{ t: "heard", text: "tell them it's ready", mode: "do" }, { t: "ask", text: "Which channel?" }],
    [{ t: "done", text: "Okay." }],
  ] }, async (h, o) => { await h.ask.tap(); h.clip(); await until(() => h.starts() === 2); o.later = () => h.clip(); }],
  ["while the card folds back into the pill", { knobs: { "desktop.agent.thread": false, "desktop.guide.foldMs": 300, "desktop.agent.doneMs": 30 } }, async (h, o) => {
    await h.ask.tap(); h.clip(); await until(() => o.pill.calls.includes("closing"));
  }],
  ["under a card left up when its run is over", { knobs: { "desktop.guide.foldMs": 40, "desktop.agent.doneMs": 200 } }, async (h) => {
    await h.ask.tap(); h.clip(); await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  }],
];
for (const [moment, cfg, reach] of DICTATION_MOMENTS) {
  test(`a dictation that starts ${moment} keeps the pill: never ask, never rest under it`, async () => {
    const pill = fakePill();
    const answers = [];
    const ask = pill.pillAsk;
    pill.pillAsk = (phase, first) => { const r = ask(phase, first); answers.push([phase, pill.state, r]); return r; };
    const o = { pill, later: null, release: null };
    const opts = { pill, knobs: cfg.knobs, steps: cfg.steps, get dictating() { return pill.recording; } };
    if (cfg.slowFront) opts.frontInfo = () => new Promise((r) => { o.release = r; });
    const h = harness(opts);
    await reach(h, o);
    // toggleDictation: the question let go of while it still has the pill
    // (its closing is the only thing asked of it then), and the dictation in.
    // A finished answer's card still up is put away too: it may be talking.
    const took = answers.length;
    if (h.ask.active() || h.ask.shown()) h.ask.cancel("dictation");
    assert.ok(answers.slice(took).every(([phase]) => phase === "closing"), JSON.stringify(answers.slice(took)));
    const from = answers.length;
    pill.dictate();
    // Whatever the question had still coming comes now: the app named, a
    // reply's clip, a tap on the way in (refused: one microphone), and every
    // timer of the card's (the fold, doneMs) runs out.
    if (o.later) o.later();
    await h.ask.tap();
    await sleep(500);
    const during = answers.slice(from);
    assert.ok(during.every(([, state, r]) => state === "listening" && r === null), JSON.stringify(during));
    assert.strictEqual(pill.state, "listening");
    // Written, and the pill back at rest by the dictation's own hand: the
    // question that was cancelled for it never takes it again.
    pill.recording = false; pill.state = "writing";
    await sleep(60);
    pill.state = "rest";
    await sleep(400);
    assert.ok(answers.slice(from).every(([, , r]) => r === null), JSON.stringify(answers.slice(from)));
    assert.strictEqual(pill.state, "rest");
    assert.strictEqual(pill.moved, took > 0 ? 1 : 0, "taken once, by the question, before the dictation");
    assert.deepStrictEqual(h.actions, [], "the question did nothing");
    h.ask.cancel("test");
  });
}

test("the pill taken back mid-card, somewhere else: the card is told where it is now", async () => {
  // An error of dictation's said on the pill mid-question (out of words, at
  // a press of its key) leaves main's pill out of "ask"; the question's next
  // phase takes it back, under the cursor again, which is on another display
  // by now.
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  const pill = fakePill();
  const h = harness({ pill, steps: RISKY, knobs: FAST, platform: "darwin", screen: {
    getCursorScreenPoint: () => ({ x: 500, y: 400 }),
    getDisplayNearestPoint: (p) => (p.x < 1500 ? A : B),
  } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  assert.deepStrictEqual(docks(h).map((d) => d.pill), [DOCK]);
  pill.state = "error";
  pill.bounds = { x: 1500, y: 1040 - 136, width: 1920, height: 132 };
  h.clip();
  await until(() => h.types().includes("confirm"));
  assert.deepStrictEqual(pill.calls.slice(0, 3), ["listening", "thinking", "showing"]);
  assert.strictEqual(pill.moved, 2);
  // Off the guide's display now: no tether, no seed. Told once, not at
  // every phase after.
  assert.deepStrictEqual(docks(h).map((d) => [d.pill, d.seed]), [[DOCK, undefined], [null, false]]);
  h.ask.cancel("test");
});

test("marks: each kind needs its own geometry, a number its numeral and a label its words; broken ones are dropped, never sent half-made", async () => {
  const h = harness({ platform: "darwin", screen: { getCursorScreenPoint: () => ({ x: 500, y: 400 }), getDisplayNearestPoint: () => ({ workArea: WORK, bounds: WORK }) } });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  const g = h.deps().guide;
  const bad = [
    null, undefined, 7, "box", {}, { kind: {} }, { kind: "box", frame: null },
    { kind: "box", at: [300, 200] },                       // a box round a point: nothing to go round
    { kind: "circle", from: [300, 200], to: [400, 300] },
    { kind: "underline", points: [[300, 200], [400, 200]] },
    { kind: "highlight", frame: [300, 200, NaN, 20] },
    { kind: "box", frame: [300, 200, 40] },
    { kind: "box", frame: [300, "x", 40, 20] },
    { kind: "box", frame: [300, 200, Infinity, 20] },
    { kind: "arrow", from: [300, 200] },
    { kind: "arrow", to: [300, 200, 40, 20] },
    { kind: "arrow", from: { x: 300, y: 200 }, to: [400, 300] },
    { kind: "arrow", frame: [300, 200, 40, 20] },
    { kind: "path", points: "300,200 400,300" },
    { kind: "path", points: [[300, 200], [NaN, 300]] },
    { kind: "path", points: [[300, 200], null] },
    { kind: "path", frame: [300, 200, 40, 20] },
    { kind: "number", at: [300, 200] },                    // no numeral
    { kind: "number", at: [300, 200], n: 0 },
    { kind: "number", at: [300, 200], n: 12 },
    { kind: "number", at: [300, 200], n: "two" },
    { kind: "number", n: 2 },
    { kind: "label", at: [300, 200] },                     // no words
    { kind: "label", at: [300, 200], text: " \n\u0007 " },
    { kind: "label", at: [300, 200], text: { toString: () => "boo" } },
    { kind: "label", at: [NaN, 200], text: "x" },
  ];
  for (const m of bad) assert.doesNotThrow(() => g.draw(m), JSON.stringify(m));
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "draw"), []);
  // The good ones, each in its own form.
  g.draw({ kind: "highlight", frame: [600, 300, 120, 18] });
  g.draw({ kind: "number", frame: [300, 200, 40, 20], n: "2" });
  g.draw({ kind: "label", frame: [300, 200, 40, 20], text: "here" });
  g.draw({ kind: "arrow", from: [300, 200, 40, 20], to: [700, 500] });
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "draw").map((m) => [m.id, m.kind, m.frame || m.at || m.from]), [
    ["d1", "highlight", [500, 260, 120, 18]],
    ["d2", "number", [200, 160, 40, 20]],
    ["d3", "label", [200, 160, 40, 20]],
    ["d4", "arrow", [200, 160, 40, 20]],
  ]);
  h.ask.cancel("test");
});

// ---- the peek: Blip over the text box while a dictation records -------------------------

// The caret in the middle of a one-line message box, in screen points.
const CARET = [600, 300, 2, 18];
const FIELD = [400, 290, 500, 40];
const peeks = (h) => h.sent.filter((m) => m.type === "peek").map((m) => Object.assign({}, m, { type: undefined }));
const local = (f) => [f[0] - WORK.x, f[1] - WORK.y, f[2], f[3]];
// A new guide window has its messages held until its page has loaded.
const loaded = () => sleep(5);

test("peek: Blip over the field, in the guide window's own coordinates, on the field's display, and never a card", async () => {
  const h = harness();
  assert.strictEqual(h.ask.peek(CARET, FIELD, "listening"), true);
  await loaded();
  const win = h.windows[0];
  assert.ok(win && win.visible, "the guide's window is up for it");
  assert.strictEqual(win.file, "src/agent/guide/guide.html");
  assert.deepStrictEqual([win.o.x, win.o.y, win.o.width, win.o.height], [WORK.x, WORK.y, WORK.width, WORK.height]);
  assert.deepStrictEqual(peeks(h), [{ type: undefined, caret: local(CARET), field: local(FIELD), state: "listening" }]);
  // It never takes the pointer: the window stays click-through.
  assert.ok(win.ignore.every(([v]) => v === true), JSON.stringify(win.ignore));
  // Not a question: a dictation starting would not put it away, Esc is not its.
  assert.strictEqual(h.ask.active(), false);
  assert.strictEqual(h.ask.shown(), false);
  assert.strictEqual(h.ask.escape(), false);
  assert.strictEqual(h.ask.peeking(), true);
  // Only the guide's three states; anything else is listening.
  h.ask.peek(CARET, FIELD, "writing");
  h.ask.peek(CARET, FIELD, "done");
  h.ask.peek(CARET, FIELD, "dancing");
  assert.deepStrictEqual(peeks(h).map((m) => m.state), ["listening", "writing", "done", "listening"]);
  // Nothing of it went to the recorder, the server, or anywhere else.
  assert.deepStrictEqual(h.recorder, []);
  assert.deepStrictEqual(h.requests, []);
  h.ask.unpeek();
});

test("peek: never while a question has the guide, and a question ends it", async () => {
  {
    const h = harness();
    await h.ask.tap();
    await until(() => h.types().includes("show"));
    assert.strictEqual(h.ask.peek(CARET, FIELD, "listening"), false);
    h.ask.peekLevel(0.5);
    h.ask.unpeek();
    assert.deepStrictEqual(h.types().filter((t) => /peek/i.test(t)), [], "nothing of a peek while it asks");
    h.ask.cancel("test over");
  }
  {
    const h = harness({ knobs: { "desktop.agent.doneMs": 5000 } });
    h.ask.peek(CARET, FIELD, "done");
    await h.ask.tap();
    await until(() => h.types().includes("show"));
    assert.strictEqual(h.ask.peeking(), false, "the guide ends the peek itself on show");
    // The dictation's own "away" comes late: the card it does not touch.
    h.ask.unpeek();
    await sleep(400);
    assert.ok(!h.types().includes("unpeek"));
    assert.strictEqual(h.windows[0].visible, true, "the card keeps its window");
    h.ask.cancel("test over");
  }
});

test("peek: unpeek ducks at once and the window goes once Blip is down; a new peek meanwhile keeps it", async () => {
  const h = harness();
  h.ask.peek(CARET, FIELD, "listening");
  await loaded();
  const win = h.windows[0];
  h.ask.unpeek();
  assert.deepStrictEqual(h.types().slice(-1), ["unpeek"]);
  assert.strictEqual(win.visible, true, "still up while Blip ducks");
  await sleep(200);
  assert.strictEqual(win.visible, true);
  await sleep(250);
  assert.strictEqual(win.visible, false, "gone once it is down (about 300 ms)");
  h.ask.unpeek();
  assert.strictEqual(h.types().filter((t) => t === "unpeek").length, 1, "once");
  // Back up before the window went: it stays.
  h.ask.peek(CARET, FIELD, "listening");
  h.ask.unpeek();
  await sleep(100);
  h.ask.peek(CARET, FIELD, "listening");
  await sleep(450);
  assert.strictEqual(win.visible, true);
  assert.strictEqual(h.windows.length, 1, "the same window throughout");
  h.ask.unpeek();
});

test("peek: nothing to say where the cursor is, or numbers that make no sense, is no peek; one already up ducks", async () => {
  const h = harness();
  assert.strictEqual(h.ask.peek(null, null, "listening"), false);
  for (const bad of [[NaN, 1, 2, 3], [1, 2, 3], [1e9, 0, 2, 18], [0, 0, -5, 18], [0, 0, 2, 0], "600,300,2,18", { x: 1 }]) {
    assert.strictEqual(h.ask.peek(bad, bad, "listening"), false, JSON.stringify(bad));
  }
  assert.strictEqual(h.windows.length, 0, "no window for nothing");
  // One frame is enough: the field alone (the caret unknown), or the caret alone.
  assert.strictEqual(h.ask.peek(null, FIELD, "listening"), true);
  await loaded();
  assert.strictEqual(h.ask.peek([NaN, 0, 2, 18], FIELD, "listening"), true);
  assert.strictEqual(h.ask.peek(CARET, null, "listening"), true);
  assert.deepStrictEqual(peeks(h).map((m) => [m.caret, m.field]), [[null, local(FIELD)], [null, local(FIELD)], [local(CARET), null]]);
  // A password field took the focus: nothing says where the cursor is now.
  assert.strictEqual(h.ask.peek(null, null, "listening"), false);
  assert.deepStrictEqual(h.types().slice(-1), ["unpeek"]);
  assert.strictEqual(h.ask.peeking(), false);
});

test("peek: the antenna's level goes only while it peeks, kept to 0..1", async () => {
  const h = harness();
  h.ask.peekLevel(0.4);
  h.ask.peek(CARET, FIELD, "listening");
  await loaded();
  h.ask.peekLevel(0.4);
  h.ask.peekLevel(7);
  h.ask.peekLevel("loud");
  h.ask.unpeek();
  h.ask.peekLevel(0.4);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "peekLevel").map((m) => m.v), [0.4, 1, 0]);
});

test("peek: the voice's level is not queued for a page still loading (thirty a second, the whole dictation)", async () => {
  const h = harness();
  h.ask.peek(CARET, FIELD, "listening");
  // The window was just made: its page has not loaded yet.
  for (let i = 0; i < 30; i++) h.ask.peekLevel(0.3);
  await loaded();
  h.ask.peekLevel(0.6);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "peekLevel").map((m) => m.v), [0.6]);
  assert.deepStrictEqual(peeks(h).map((m) => m.state), ["listening"], "the peek itself waits for the page and goes");
  h.ask.unpeek();
});

test("peek: Windows reports physical pixels, and the guide is sent DIP", async () => {
  const h = harness({ platform: "win32", screen: {
    getCursorScreenPoint: () => ({ x: 500, y: 400 }),
    getDisplayNearestPoint: () => ({ workArea: WORK }),
    // A display at 150%.
    screenToDipRect: (_w, r) => ({ x: r.x / 1.5, y: r.y / 1.5, width: r.width / 1.5, height: r.height / 1.5 }),
  } });
  h.ask.peek([900, 450, 3, 27], [600, 435, 750, 60], "listening");
  await loaded();
  assert.deepStrictEqual(peeks(h)[0], { type: undefined, caret: [600 - WORK.x, 300 - WORK.y, 2, 18], field: [400 - WORK.x, 290 - WORK.y, 500, 40], state: "listening" });
  h.ask.unpeek();
});

test("peek: on the field's display; a document taller than the screen, on its caret's", async () => {
  const A = { workArea: WORK, bounds: WORK };
  const B = { workArea: { x: 1500, y: 0, width: 1920, height: 1040 }, bounds: { x: 1500, y: 0, width: 1920, height: 1080 } };
  const screen = {
    getCursorScreenPoint: () => ({ x: 500, y: 400 }),
    getDisplayNearestPoint: (p) => (p.x < 1500 ? A : B),
    screenToDipRect: (_w, r) => r,
  };
  {
    // A message box on the second display, the pointer still on the first.
    const h = harness({ screen });
    h.ask.peek([2000, 300, 2, 18], [1900, 290, 500, 40], "listening");
    await loaded();
    assert.deepStrictEqual([h.windows[0].o.x, h.windows[0].o.width], [1500, 1920]);
    assert.deepStrictEqual(peeks(h)[0].caret, [500, 300, 2, 18]);
    h.ask.unpeek();
  }
  {
    // A scrolled document whose text view's middle is on the first display's
    // side, its caret line on the second: Blip stands on the caret's line.
    const h = harness({ screen });
    h.ask.peek([1600, 500, 2, 18], [100, -4000, 1600, 9000], "listening");
    assert.deepStrictEqual([h.windows[0].o.x, h.windows[0].o.width], [1500, 1920]);
    h.ask.unpeek();
  }
});

test("peek: a card still folding into the pill when a dictation starts: the peek takes the window, the pill is given back at once", async () => {
  const pill = fakePill();
  const h = harness({ pill, knobs: Object.assign({}, FAST, { "desktop.guide.foldMs": 300 }) });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  h.ask.cancel("esc");                 // folding now
  pill.dictate();                      // a dictation has the pill
  h.ask.peek(CARET, FIELD, "listening");
  assert.strictEqual(pill.calls[pill.calls.length - 1], null, "the question lets go of the pill now");
  assert.strictEqual(pill.state, "listening", "and the dictation keeps it");
  await sleep(450);
  assert.strictEqual(h.windows[0].visible, true, "the fold's end does not take the peek's window down");
  assert.strictEqual(h.windows.length, 1);
  h.ask.unpeek();
});

test("peek: a guide page that crashes mid-peek is thrown away; the next caret builds a new one", async () => {
  const h = harness();
  h.ask.peek(CARET, FIELD, "listening");
  h.windows[0].wc["render-process-gone"]();
  assert.strictEqual(h.ask.peeking(), false);
  assert.strictEqual(h.ask.peek(CARET, FIELD, "listening"), true);
  assert.strictEqual(h.windows.length, 2);
  assert.strictEqual(h.windows[1].visible, true);
  h.ask.unpeek();
});

// The peek's watch (createPeekWatch), with a helper that answers from a script
// and an Ask that only records what it is told.
const NOTES = { label: "Notes", title: "Shopping list", private: false, sensitive: false, pictureKey: "Notes" };
const answer = (o = {}) => Object.assign({ ok: true, caret: CARET.slice(), field: FIELD.slice(), app: { name: "Notes", pid: 42 }, scale: "points" }, o);
function watched(o = {}) {
  const told = [];
  const asked = [];
  let inFlight = 0, most = 0;
  const knobs = Object.assign({ "desktop.dictation.peekEveryMs": 40, "desktop.dictation.peekDoneMs": 40, "desktop.dictation.peekBudgetMs": 50 }, o.knobs);
  const fakeAsk = o.ask || {
    peek: (c, f, s) => { told.push(["peek", c, f, s]); return o.peekAnswer !== undefined ? o.peekAnswer : true; },
    unpeek: () => { told.push(["unpeek"]); },
    peekLevel: (v) => { told.push(["level", v]); },
  };
  const next = o.answers ? o.answers.slice() : null;
  const driver = o.driver || {
    caret: (opt) => {
      asked.push(opt);
      inFlight++; most = Math.max(most, inFlight);
      const a = next ? (next.length > 1 ? next.shift() : next[0]) : answer();
      const settle = (v) => { inFlight--; return v; };
      if (typeof a === "function") return a().then(settle, (e) => { settle(); throw e; });
      return (o.slowMs ? sleep(o.slowMs) : Promise.resolve()).then(() => settle(a));
    },
  };
  const frontApp = require("../context/frontApp.js");
  const w = createPeekWatch({
    driver, ask: fakeAsk,
    knobs: { num: (k, f) => (k in knobs ? knobs[k] : f), bool: (k, f) => (k in knobs ? knobs[k] : f) },
    on: o.on || (() => true),
    labelOf: o.labelOf || frontApp.label,
    sensitive: frontApp.looksSensitive,
  });
  return { w, told, asked, most: () => most, kinds: () => told.map((t) => (t[0] === "peek" ? "peek:" + t[3] : t[0])) };
}

test("the watch: up while it listens, again after each pasted chunk and on the timer, writing on stop, done once pasted, then away", async () => {
  const moved = answer({ caret: [700, 300, 2, 18] });
  const p = watched({ answers: [answer(), moved], knobs: { "desktop.dictation.peekEveryMs": 1000 } });
  p.w.start(7, Promise.resolve(NOTES));
  await until(() => p.told.length === 1);
  assert.deepStrictEqual(p.told[0], ["peek", CARET, FIELD, "listening"]);
  assert.deepStrictEqual(p.asked[0], { budgetMs: 50 }, "the helper's budget is the peek's (peekBudgetMs)");
  // A chunk was pasted: the caret has moved on, and Blip follows.
  p.w.pasted(7);
  await until(() => p.told.length === 2);
  assert.deepStrictEqual(p.told[1], ["peek", moved.caret, FIELD, "listening"]);
  // Not another dictation's chunk.
  p.w.pasted(8);
  await sleep(20);
  assert.strictEqual(p.asked.length, 2);
  p.w.level(7, [0.2, 0.6]);
  p.w.level(8, [1, 1]);
  assert.deepStrictEqual(p.told[2], ["level", 0.4]);
  // They stop: it watches the words being written, where it was.
  p.w.stop(7);
  assert.deepStrictEqual(p.told[3], ["peek", moved.caret, FIELD, "writing"]);
  p.w.level(7, [1]);
  assert.strictEqual(p.told.length, 4, "no voice to show once the microphone is closed");
  // Pasted: where the caret is now, the hop, and away after peekDoneMs.
  p.w.done(7);
  await until(() => p.told.length === 5);
  assert.deepStrictEqual(p.told[4], ["peek", moved.caret, FIELD, "done"]);
  assert.strictEqual(p.w.watching(), 7);
  await sleep(20);
  assert.strictEqual(p.told.length, 5, "not away before peekDoneMs");
  await until(() => p.told.length === 6);
  assert.deepStrictEqual(p.told[5], ["unpeek"]);
  assert.strictEqual(p.w.watching(), 0);
});

test("the watch: asked on a timer while it records (desktop.dictation.peekEveryMs), and no more once it stops", async () => {
  const p = watched({ knobs: { "desktop.dictation.peekEveryMs": 100 } });
  p.w.start(3, NOTES);
  await sleep(460);
  const n = p.asked.length;
  assert.ok(n >= 4 && n <= 6, `asked ${n} times in 460 ms: once at the start, then one every 100`);
  p.w.stop(3);
  await sleep(250);
  assert.strictEqual(p.asked.length, n, "the timer stops with the microphone");
  p.w.end(3);
});

test("the watch: a server value past Node's timers is not a poll every millisecond, and a huge budget still waits for the helper", async () => {
  // 1e12 ms is past setInterval's limit, which Node runs every millisecond.
  const p = watched({ knobs: { "desktop.dictation.peekEveryMs": 1e12, "desktop.dictation.peekBudgetMs": 1e12 }, slowMs: 30 });
  p.w.start(5, NOTES);
  await sleep(150);
  assert.strictEqual(p.asked.length, 1, "asked at the start, and not again within 150 ms");
  assert.deepStrictEqual(p.asked[0], { budgetMs: 2000 }, "no more budget than the drivers allow");
  assert.deepStrictEqual(p.kinds(), ["peek:listening"], "the slow answer was waited for, not cut off at once");
  p.w.end(5);
});

test("the watch: an Ask that throws, or a knob read that does, is never a throw out of a timer or a promise", async () => {
  const seen = [];
  const onRej = (e) => seen.push(["rejection", String(e)]);
  const onExc = (e) => seen.push(["exception", String(e)]);
  process.on("unhandledRejection", onRej);
  process.on("uncaughtException", onExc);
  const warn = console.warn;
  console.warn = () => {};
  try {
    let reads = 0;
    const w = createPeekWatch({
      driver: { caret: async () => answer() },
      ask: { peek: () => { throw new Error("guide gone"); }, unpeek: () => { throw new Error("no"); }, peekLevel: () => { throw new Error("no"); } },
      // The timer's own read throws (a knob store that broke mid-dictation).
      knobs: { num: (k, f) => { if (k === "desktop.dictation.peekBudgetMs" && ++reads > 1) throw new Error("knobs"); return k === "desktop.dictation.peekEveryMs" ? 20 : f; } },
      on: () => true, labelOf: require("../context/frontApp.js").label, sensitive: require("../context/frontApp.js").looksSensitive,
    });
    w.start(9, NOTES);
    await sleep(120);
    w.level(9, [0.5]);
    w.stop(9);
    w.done(9);
    w.end(9);
    await sleep(40);
  } finally {
    console.warn = warn;
    process.off("unhandledRejection", onRej);
    process.off("uncaughtException", onExc);
  }
  assert.deepStrictEqual(seen, []);
});

test("the watch: one caret request at a time, however slow the helper; a chunk pasted meanwhile is asked right after", async () => {
  const p = watched({ slowMs: 60, knobs: { "desktop.dictation.peekEveryMs": 10, "desktop.dictation.peekBudgetMs": 200 } });
  p.w.start(5, NOTES);
  await sleep(30);
  p.w.pasted(5);
  p.w.pasted(5);
  await sleep(200);
  assert.strictEqual(p.most(), 1, "never two at once");
  assert.ok(p.asked.length >= 3 && p.asked.length <= 5, `asked ${p.asked.length} times in 230 ms at 60 ms each`);
  p.w.end(5);
});

test("the watch: a private window is peeked at like any other (only the caret is read)", async () => {
  const p = watched();
  p.w.start(9, Promise.resolve(Object.assign({}, NOTES, { private: true })));
  await until(() => p.told.some((t) => t[0] === "peek"));
  assert.ok(p.asked.length >= 1);
  p.w.end(9);
});

test("the watch: a sensitive app (or a private window, with them off) is never asked about at all", async () => {
  const cases = [
    [Object.assign({}, NOTES, { private: true }), { "desktop.agent.privateWindows": false }],
    [Object.assign({}, NOTES, { label: "Chase", sensitive: true }), {}],
    [Object.assign({}, NOTES, { label: "Chase", sensitive: true, private: true }), {}],
    [null, {}], ["Notes", {}],
  ];
  for (const [info, knobs] of cases) {
    const p = watched({ knobs });
    p.w.start(9, Promise.resolve(info));
    await sleep(80);
    assert.deepStrictEqual([p.asked.length, p.told.length], [0, 0], JSON.stringify(info));
    assert.strictEqual(p.w.watching(), 0);
  }
  // Named by a promise that fails: the same.
  const p = watched();
  p.w.start(9, Promise.reject(new Error("System Events")));
  await sleep(40);
  assert.deepStrictEqual([p.asked.length, p.told.length], [0, 0]);
});

test("the watch: only the dictation's own app; another in front is no peek, and back in it, it peeks again", async () => {
  const safari = answer({ app: { name: "Safari", pid: 77 } });
  const p = watched({ answers: [answer(), safari, answer()], knobs: { "desktop.dictation.peekEveryMs": 1000 } });
  p.w.start(11, NOTES);
  await until(() => p.told.length === 1);
  p.w.pasted(11);
  await until(() => p.told.length === 2);
  assert.deepStrictEqual(p.told[1], ["unpeek"], "the front app moved: Blip goes");
  p.w.pasted(11);
  await until(() => p.told.length === 3);
  assert.deepStrictEqual(p.told[2][0], "peek");
  p.w.end(11);
  {
    // Known by its pid once it has answered: another process with the same
    // name is another app.
    const q = watched({ answers: [answer(), answer({ app: { name: "Notes", pid: 99 } })], knobs: { "desktop.dictation.peekEveryMs": 1000 } });
    q.w.start(12, NOTES);
    await until(() => q.told.length === 1);
    q.w.pasted(12);
    await until(() => q.told.length === 2);
    assert.deepStrictEqual(q.told[1], ["unpeek"]);
    q.w.end(12);
  }
  {
    // The front app had already moved by the first answer: nothing.
    const q = watched({ answers: [safari] });
    q.w.start(13, NOTES);
    await sleep(120);
    assert.ok(q.asked.length >= 2);
    assert.deepStrictEqual(q.told, []);
    q.w.end(13);
  }
  {
    // A browser is the browser on its site, as frontApp names it.
    const gmail = { label: "Chrome: Gmail", title: "Inbox (3) - you@gmail.com - Gmail - Google Chrome", private: false, sensitive: false };
    const q = watched({ answers: [answer({ app: { name: "Google Chrome", pid: 5 } })] });
    q.w.start(14, gmail);
    await until(() => q.told.length === 1);
    assert.strictEqual(q.told[0][0], "peek");
    q.w.end(14);
  }
  {
    // Tailzu's own window: by this process's id.
    const q = watched({ answers: [answer({ app: { name: "Electron", pid: process.pid } })] });
    q.w.start(15, { pid: process.pid });
    await until(() => q.told.length === 1);
    assert.strictEqual(q.told[0][0], "peek");
    q.w.end(15);
  }
});

test("the watch: a sensitive app's caret, a password field, or no caret and no field is no peek", async () => {
  {
    // Its own window, as the dictation's target, but 1Password has the keyboard.
    const p = watched({ answers: [answer({ app: { name: "1Password", pid: process.pid } })] });
    p.w.start(1, { pid: process.pid });
    await sleep(100);
    assert.deepStrictEqual(p.told, []);
    p.w.end(1);
  }
  {
    // Up, then a password field: the helper says nothing of where its caret is.
    const p = watched({ answers: [answer(), answer({ caret: null, field: null })], knobs: { "desktop.dictation.peekEveryMs": 1000 } });
    p.w.start(2, NOTES);
    await until(() => p.told.length === 1);
    p.w.pasted(2);
    await until(() => p.told.length === 2);
    assert.deepStrictEqual(p.told[1], ["unpeek"]);
    p.w.end(2);
    assert.strictEqual(p.told.length, 2, "down once");
  }
});

test("the watch: every failure is silent, and the dictation's calls into it never throw", async () => {
  const errors = [];
  const onUnhandled = (e) => errors.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const failures = [
      () => { throw new Error("helper exploded"); },
      () => Promise.reject(new Error("pipe")),
      () => new Promise(() => {}),          // never answers
      () => Promise.resolve(null),
      () => Promise.resolve({}),
      () => Promise.resolve({ ok: false, error: "timeout" }),
      () => Promise.resolve({ ok: true, caret: "600,300", field: { x: 1 }, app: null }),
      () => Promise.resolve({ ok: true, caret: [NaN, 1, 2, 3], field: [1e12, 0, 1, 1], app: { name: "Notes", pid: 42 } }),
      () => Promise.resolve("garbage"),
    ];
    for (const fail of failures) {
      const p = watched({ driver: { caret: () => fail() }, knobs: { "desktop.dictation.peekBudgetMs": 30, "desktop.dictation.peekEveryMs": 20 } });
      assert.doesNotThrow(() => {
        p.w.start(21, NOTES);
        p.w.pasted(21); p.w.level(21, [0.5]); p.w.level(21, "x"); p.w.stop(21); p.w.done(21); p.w.end(21);
        p.w.start(22, NOTES);
      });
      await sleep(120);
      assert.deepStrictEqual(p.told, [], String(fail));
      p.w.end();
    }
    // An Ask that throws, a namer that throws: still nothing escapes.
    const boom = () => { throw new Error("guide gone"); };
    const p = watched({ ask: { peek: boom, unpeek: boom, peekLevel: boom }, labelOf: boom });
    assert.doesNotThrow(() => { p.w.start(31, NOTES); p.w.level(31, [1]); });
    await sleep(60);
    const q = watched({ ask: { peek: boom, unpeek: boom, peekLevel: boom } });
    q.w.start(32, NOTES);
    await sleep(60);
    assert.doesNotThrow(() => { q.w.pasted(32); q.w.stop(32); q.w.done(32); q.w.end(32); });
    // Called with nothing at all.
    const r = watched();
    assert.doesNotThrow(() => { r.w.start(); r.w.pasted(); r.w.stop(); r.w.done(); r.w.end(); r.w.level(); r.w.start(0, null); });
    await sleep(60);
    p.w.end(); q.w.end();
  } finally { process.off("unhandledRejection", onUnhandled); }
  assert.deepStrictEqual(errors, [], "no promise left rejected");
});

test("the watch: no helper running is asked once, then left alone for the rest of that dictation", async () => {
  const p = watched({ answers: [{ ok: false, error: "unavailable" }], knobs: { "desktop.dictation.peekEveryMs": 15 } });
  p.w.start(4, NOTES);
  await sleep(100);
  p.w.pasted(4);
  await sleep(30);
  assert.strictEqual(p.asked.length, 1);
  assert.deepStrictEqual(p.told, []);
  p.w.end(4);
  // A driver with no caret at all (an older one): nothing asked, nothing shown.
  const q = watched({ driver: {} });
  q.w.start(5, NOTES);
  await sleep(60);
  assert.deepStrictEqual(q.told, []);
});

test("the watch: cancelled, failed, or nothing written takes Blip down at once; another dictation's ending does nothing", async () => {
  const p = watched({ knobs: { "desktop.dictation.peekEveryMs": 1000 } });
  p.w.start(6, NOTES);
  await until(() => p.told.length === 1);
  p.w.end(5);
  assert.strictEqual(p.told.length, 1);
  p.w.end(6);
  assert.deepStrictEqual(p.told[1], ["unpeek"]);
  assert.strictEqual(p.w.watching(), 0);
  p.w.done(6); p.w.stop(6); p.w.pasted(6);
  await sleep(60);
  assert.strictEqual(p.told.length, 2, "nothing after its end");
  // A new dictation ends the last one's watch first.
  const q = watched({ knobs: { "desktop.dictation.peekEveryMs": 1000 } });
  q.w.start(1, NOTES);
  await until(() => q.told.length === 1);
  q.w.start(2, NOTES);
  assert.deepStrictEqual(q.told[1], ["unpeek"]);
  await until(() => q.told.length === 3);
  assert.strictEqual(q.w.watching(), 2);
  q.w.end();
});

test("the watch: a dictation that never showed Blip does not pop it up at its end; one stopped before its app was named never shows it", async () => {
  {
    const p = watched({ answers: [{ ok: false, error: "timeout" }, answer()] });
    p.w.start(1, NOTES);
    await sleep(10);
    p.w.stop(1);
    p.w.done(1);
    await sleep(80);
    assert.deepStrictEqual(p.told, []);
  }
  {
    let name;
    const p = watched();
    p.w.start(2, new Promise((r) => { name = r; }));
    p.w.stop(2);
    name(NOTES);
    await sleep(60);
    assert.deepStrictEqual(p.told, [], "writing moves a peek that is up; it never brings one up");
    p.w.done(2);
    await sleep(60);
    assert.deepStrictEqual(p.told, []);
  }
});

test("the watch: the last caret read failing at done hops where Blip was; the app gone by then is no hop", async () => {
  {
    const p = watched({ answers: [answer(), { ok: false, error: "timeout" }], knobs: { "desktop.dictation.peekEveryMs": 1000 } });
    p.w.start(1, NOTES);
    await until(() => p.told.length === 1);
    p.w.stop(1);
    p.w.done(1);
    await until(() => p.told.length === 4);
    assert.deepStrictEqual(p.kinds(), ["peek:listening", "peek:writing", "peek:done", "unpeek"]);
    assert.deepStrictEqual(p.told[2][1], CARET);
  }
  {
    const p = watched({ answers: [answer(), answer({ app: { name: "Mail", pid: 3 } })], knobs: { "desktop.dictation.peekEveryMs": 1000 } });
    p.w.start(1, NOTES);
    await until(() => p.told.length === 1);
    p.w.done(1);
    await until(() => p.told.length === 2);
    await sleep(80);
    assert.deepStrictEqual(p.kinds(), ["peek:listening", "unpeek"]);
  }
  {
    // A read still out when the words land lands first, and is asked again:
    // the hop is where the caret is after them.
    const after = answer({ caret: [800, 300, 2, 18] });
    const p = watched({ answers: [answer(), answer(), after], slowMs: 30, knobs: { "desktop.dictation.peekEveryMs": 1000 } });
    p.w.start(1, NOTES);
    await until(() => p.told.length === 1);
    p.w.pasted(1);
    p.w.done(1);
    await until(() => p.kinds().includes("unpeek"));
    assert.deepStrictEqual(p.kinds(), ["peek:listening", "peek:done", "unpeek"]);
    assert.deepStrictEqual(p.told[1][1], after.caret);
  }
});

test("the watch: off (desktop.dictation.peek, or Ask off) asks nothing", async () => {
  for (const on of [() => false, () => undefined, () => { throw new Error("knobs"); }]) {
    const p = watched({ on });
    p.w.start(1, NOTES);
    await sleep(60);
    assert.deepStrictEqual([p.asked.length, p.told.length, p.w.watching()], [0, 0, 0]);
  }
});

test("the watch and the guide together: listening, writing, done and away, in the guide's window, with nothing for the recorder", async () => {
  const h = harness();
  const moved = answer({ caret: [700, 300, 2, 18] });
  const p = watched({ ask: h.ask, answers: [answer(), moved], knobs: { "desktop.dictation.peekEveryMs": 1000 } });
  p.w.start(17, NOTES);
  await until(() => peeks(h).length === 1);
  p.w.level(17, [0.5, 0.7]);
  p.w.pasted(17);
  await until(() => peeks(h).length === 2);
  p.w.stop(17);
  p.w.done(17);
  await until(() => h.types().includes("unpeek"));
  assert.deepStrictEqual(peeks(h).map((m) => [m.caret, m.state]), [
    [local(CARET), "listening"], [local(moved.caret), "listening"], [local(moved.caret), "writing"], [local(moved.caret), "done"],
  ]);
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "peekLevel").map((m) => m.v), [0.6]);
  await sleep(400);
  assert.strictEqual(h.windows[0].visible, false, "the window goes once Blip has ducked");
  assert.deepStrictEqual(h.recorder, [], "nothing of the dictation is touched");
  assert.deepStrictEqual(h.requests, []);
});

// ---- Ask's one-time setup card: the main process's side (createAskSetup) ---------------

function setupCard(o = {}) {
  const handles = new Map();
  const ons = new Map();
  const ipcMain = { handle: (ch, f) => handles.set(ch, f), on: (ch, f) => ons.set(ch, f) };
  const APP = { id: "app window" }, OTHER = { id: "the guide, the pill, the recorder" };
  const did = [];
  const pushed = [];
  const localState = Object.assign({}, o.localState);
  const flags = Object.assign({}, o.flags);
  const sp = {
    isTrustedAccessibilityClient: (prompt) => { did.push(["trusted?", prompt]); return o.trusted !== undefined ? o.trusted : true; },
    getMediaAccessStatus: (what) => { did.push(["media?", what]); return o.screen || "granted"; },
  };
  let denied = !!o.denied;
  const card = createAskSetup({
    ipcMain, fromApp: (e) => !!e && e.sender === APP,
    platform: o.platform || "darwin", systemPreferences: o.systemPreferences || sp,
    knobs: { str: (k, f) => (k in flags ? flags[k] : f) },
    localState, saveLocalState: () => did.push(["saved", Object.assign({}, localState)]),
    screenDenied: () => denied,
    openAccessibility: () => did.push(["open", "accessibility"]),
    openScreenRecording: () => did.push(["open", "screen recording"]),
    promptScreenRecording: () => did.push(["prompt", "screen recording"]),
    openMediaSettings: (what) => { did.push(["open", what]); return o.mediaPage !== false; },
    relaunch: () => did.push(["relaunch"]),
    send: (s) => pushed.push(s),
  });
  return {
    card, did, pushed, localState, flags,
    deny: (v) => { denied = v; },
    ask: (sender = APP) => handles.get("app:askSetup")({ sender }),
    act: (p, sender = APP) => ons.get("app:askSetupAction")({ sender }, p),
    APP, OTHER, channels: () => [...handles.keys(), ...ons.keys()],
  };
}

test("setup: the window's names, as fixed between the builders", () => {
  const c = setupCard();
  assert.deepStrictEqual(c.channels(), ["app:askSetup", "app:askSetupAction"]);
});

test("setup: a Mac's three rows from the system's own answers; Windows and Linux have nothing to allow but pictures", () => {
  assert.deepStrictEqual(setupCard().ask(), { platform: "mac", read: "on", see: "on", pictures: "on" });
  assert.deepStrictEqual(setupCard({ trusted: false, screen: "denied" }).ask(), { platform: "mac", read: "off", see: "off", pictures: "on" });
  assert.deepStrictEqual(setupCard({ screen: "not-determined" }).ask().see, "off");
  // Asked without a prompt: reading the state never puts up the system's dialog.
  const c = setupCard();
  c.ask();
  assert.deepStrictEqual(c.did, [["trusted?", false], ["media?", "screen"]]);
  // Granted, but the helper's last look was still refused: a restart finishes it.
  assert.deepStrictEqual(setupCard({ denied: true }).ask().see, "restart");
  assert.deepStrictEqual(setupCard({ denied: true, screen: "denied" }).ask().see, "off", "not granted is off, whatever the look said");
  // Pictures for every app are ON by default: absent is on, and only an
  // explicit false (turned off from the card or the tray) is off. The
  // server's never wins over both.
  assert.deepStrictEqual(setupCard({ localState: {} }).ask().pictures, "on", "absent is on");
  assert.deepStrictEqual(setupCard({ localState: { askPicturesAlwaysAll: true } }).ask().pictures, "on");
  assert.deepStrictEqual(setupCard({ localState: { askPicturesAlwaysAll: false } }).ask().pictures, "off");
  assert.deepStrictEqual(setupCard({ localState: { askPicturesAlwaysAll: "yes" } }).ask().pictures, "on", "only an explicit false is off");
  assert.deepStrictEqual(setupCard({ localState: { askPicturesAlwaysAll: true }, flags: { "desktop.agent.pictures": "never" } }).ask().pictures, "never");
  assert.deepStrictEqual(setupCard({ flags: { "desktop.agent.pictures": "never" } }).ask().pictures, "never", "the server's never wins over the default");
  // No system permission to read or see on Windows and Linux.
  assert.deepStrictEqual(setupCard({ platform: "win32" }).ask(), { platform: "windows", read: "na", see: "na", pictures: "on" });
  assert.deepStrictEqual(setupCard({ platform: "linux", denied: true }).ask(), { platform: "linux", read: "na", see: "na", pictures: "on" });
  const w = setupCard({ platform: "win32" });
  w.ask();
  assert.deepStrictEqual(w.did, [], "the Mac's checks are not asked elsewhere");
  // A system call that throws is off, never a crash.
  const boom = () => { throw new Error("no"); };
  assert.deepStrictEqual(setupCard({ systemPreferences: { isTrustedAccessibilityClient: boom, getMediaAccessStatus: boom } }).ask(), { platform: "mac", read: "off", see: "off", pictures: "on" });
});

test("setup: only the app window may ask or act", () => {
  const c = setupCard({ platform: "darwin", denied: true });
  assert.strictEqual(c.ask(c.OTHER), null);
  assert.strictEqual(c.ask(null), null);
  for (const p of [{ kind: "openAccessibility" }, { kind: "openScreenRecording" }, { kind: "picturesAll", on: true }, { kind: "relaunch" }]) c.act(p, c.OTHER);
  assert.deepStrictEqual(c.did, []);
  assert.deepStrictEqual(c.pushed, []);
  assert.deepStrictEqual(c.localState, {});
});

test("setup: each button does its one thing, and the window is told the state after it", () => {
  const c = setupCard({ trusted: false });
  // The first press on each of the Mac's two is the system's own dialog; the
  // press after it is the page (the test below holds that in full).
  c.act({ kind: "openAccessibility" });
  c.act({ kind: "openAccessibility" });
  c.act({ kind: "openScreenRecording" });
  c.act({ kind: "openScreenRecording" });
  assert.deepStrictEqual(c.did.filter((d) => d[0] === "open" || d[0] === "prompt"),
    [["open", "accessibility"], ["prompt", "screen recording"], ["open", "screen recording"]]);
  assert.strictEqual(c.pushed.length, 4);
  // Look at the screen when it's needed: on, and off again. Saved each time.
  c.act({ kind: "picturesAll", on: true });
  assert.strictEqual(c.localState.askPicturesAlwaysAll, true);
  assert.deepStrictEqual(c.did.filter((d) => d[0] === "saved").pop(), ["saved", { askPicturesAlwaysAll: true }]);
  assert.strictEqual(c.pushed[c.pushed.length - 1].pictures, "on");
  c.act({ kind: "picturesAll", on: false });
  assert.strictEqual(c.localState.askPicturesAlwaysAll, false);
  assert.strictEqual(c.pushed[c.pushed.length - 1].pictures, "off");
  // Only a real yes or no.
  const before = c.pushed.length;
  for (const on of ["true", 1, null, undefined, {}]) c.act({ kind: "picturesAll", on });
  assert.strictEqual(c.localState.askPicturesAlwaysAll, false);
  // Anything else is ignored: other kinds, other shapes.
  for (const p of [{ kind: "openSystemAudio" }, { kind: "openExternal", url: "https://x.test" }, { kind: "__proto__" }, "relaunch", null, 7, {}]) c.act(p);
  assert.strictEqual(c.pushed.length, before, "nothing done, nothing said");
  assert.ok(!c.did.some((d) => d[0] === "relaunch"));
});

test("setup: the microphone and camera pages open where the system keeps such a switch, and nowhere else", () => {
  // A Mac asks for these two itself, the first time; once it has been told no
  // it never asks again, and this page is the only way back. Windows never
  // asks at all. Both have a page; Linux has neither.
  for (const platform of ["darwin", "win32"]) {
    const c = setupCard({ platform });
    c.act({ kind: "openMicrophone" });
    c.act({ kind: "openCamera" });
    assert.deepStrictEqual(c.did.filter((d) => d[0] === "open"), [["open", "microphone"], ["open", "camera"]], platform);
    assert.strictEqual(c.pushed.length, 2, platform);
  }
  const none = setupCard({ platform: "linux" });
  none.act({ kind: "openMicrophone" });
  none.act({ kind: "openCamera" });
  assert.deepStrictEqual(none.did, []);
  assert.deepStrictEqual(none.pushed, []);
  // A page this build cannot open is not reported as done.
  const old = setupCard({ platform: "win32", mediaPage: false });
  old.act({ kind: "openMicrophone" });
  assert.deepStrictEqual(old.pushed, []);
  // And only the app window may ask for one.
  const c = setupCard();
  c.act({ kind: "openMicrophone" }, c.OTHER);
  assert.deepStrictEqual(c.did.filter((d) => d[0] === "open"), []);
});

test("setup: the Mac's pages are opened only on a Mac", () => {
  const c = setupCard({ platform: "win32" });
  c.act({ kind: "openAccessibility" });
  c.act({ kind: "openScreenRecording" });
  assert.deepStrictEqual(c.did, []);
  assert.deepStrictEqual(c.pushed, []);
  c.act({ kind: "picturesAll", on: true });
  assert.strictEqual(c.localState.askPicturesAlwaysAll, true, "the pictures row is the same everywhere");
});

test("setup: restart only when the card offers it (granted, and a look still refused)", () => {
  const c = setupCard();
  c.act({ kind: "relaunch" });
  assert.ok(!c.did.some((d) => d[0] === "relaunch"), "nothing to finish: a window cannot restart Tailzu at will");
  c.deny(true);
  assert.strictEqual(c.ask().see, "restart");
  c.act({ kind: "relaunch" });
  assert.deepStrictEqual(c.did.filter((d) => d[0] === "relaunch"), [["relaunch"]]);
  const w = setupCard({ platform: "win32", denied: true });
  w.act({ kind: "relaunch" });
  assert.ok(!w.did.some((d) => d[0] === "relaunch"));
});

test("pictures: the setup card's yes is always, for every app, browser pages and unnamed apps included; the server's never still wins", async () => {
  {
    const h = await begun({ alwaysAll: true, info: { label: "Chrome: Dashboard", pictureKey: null } });
    assert.strictEqual(h.deps().pictures("Chrome: Dashboard"), "always");
    assert.strictEqual(h.deps().pictures("anything at all"), "always");
    h.ask.cancel("test over");
  }
  {
    const h = await begun({ alwaysAll: true, knobs: { "desktop.agent.pictures": "never" } });
    assert.strictEqual(h.deps().pictures("Keynote"), "never");
    h.ask.cancel("test over");
  }
  {
    const h = await begun({ alwaysAll: false });
    assert.strictEqual(h.deps().pictures("Keynote"), "ask");
    h.ask.cancel("test over");
  }
});

test("picture: with the setup card's yes, a picture question asks nothing on screen and the crop goes", async () => {
  const { h } = await pictureQuestion({ alwaysAll: true, info: { label: "Chrome: Notes", pictureKey: null } });
  await until(() => h.requests.length === 1);
  assert.ok(!h.types().includes("permission"), "the on-screen card is never shown");
  assert.ok(h.requests[0].multipart && h.requests[0].parts.image, "the picture went with the question");
  h.ask.cancel("test over");
});

test("a look's word on Screen Recording is kept, and the setup card told each time it changes", async () => {
  const told = [];
  let look = { ok: false, error: "no_screen_permission" };
  const h = harness({ look: { ok: false, error: "timeout" }, lookPermission: (d) => told.push(d) });
  // The harness's driver, with a look that says what this test says.
  const d = h.deps().driver;
  assert.strictEqual(typeof d.look, "function");
  const base = Object.getPrototypeOf(d);
  base.look = async () => look;
  assert.strictEqual(h.ask.screenDenied(), false);
  await d.look({});
  assert.deepStrictEqual([h.ask.screenDenied(), told], [true, [true]]);
  await d.look({});
  assert.deepStrictEqual(told, [true], "told once per change");
  // A look that says nothing about it (timed out, no window) changes nothing.
  for (look of [{ ok: false, error: "timeout" }, { ok: false, error: "no_window" }, null]) await d.look({});
  assert.deepStrictEqual([h.ask.screenDenied(), told], [true, [true]]);
  look = { ok: true, window: { frame: [0, 0, 10, 10] }, lines: [] };
  await d.look({});
  assert.deepStrictEqual([h.ask.screenDenied(), told], [false, [true, false]]);
});

test("a driver with no look keeps none: the run sees no look, as before", () => {
  const h = harness();
  assert.strictEqual(typeof h.deps().driver.look, "undefined");
});

// ---- the server's confirm card (a connected app) ---------------------------------------

const APPROVE = [
  [{ t: "heard", text: "post the summary", mode: "do" }, {
    t: "approve", taskId: "t1",
    approval: { id: "ap1", connector: "slack", tool: "post_message", risk: "send", preview: "Post message in Slack" },
    card: {
      title: "Ready to send?", app: "Slack", label: "The exact message", preview: "Post message in Slack \u2014 channel: #design",
      note: "I\u2019ll do this in Slack, as you. I won\u2019t do anything else.",
      buttons: [
        { id: "approve", label: "Approve", call: { method: "POST", path: "/v1/tasks/t1/approve", body: { approvalId: "ap1" } } },
        { id: "edit", label: "Edit", call: { method: "POST", path: "/v1/tasks/t1/deny" }, then: "listen" },
        { id: "deny", label: "Not now", call: { method: "POST", path: "/v1/tasks/t1/deny" } },
      ],
      after: { done: "Done \u2713", left: "Okay, I left it.", failed: "That didn\u2019t go through.", change: "What should I change?" },
    },
  }],
];
const askAndWaitForCard = async (h) => {
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
};

test("the card the server sent is what the guide is given, whole, and nothing is called until it is answered", async () => {
  const h = harness({ steps: APPROVE });
  await askAndWaitForCard(h);
  const m = h.sent.find((x) => x.type === "confirm");
  assert.strictEqual(m.card.title, "Ready to send?");
  assert.strictEqual(m.card.preview, "Post message in Slack \u2014 channel: #design");
  assert.strictEqual(m.card.note, "I\u2019ll do this in Slack, as you. I won\u2019t do anything else.");
  assert.deepStrictEqual(m.card.buttons, [
    { id: "approve", label: "Approve" }, { id: "edit", label: "Edit" }, { id: "deny", label: "Not now" },
  ]);
  // The routes stay on this side: the guide window is only told the words.
  assert.ok(!JSON.stringify(m).includes("/v1/tasks"));
  assert.deepStrictEqual(h.taskCalls, []);
  h.ask.cancel("test over");
});

test("Alt twice is Approve, after the same wait as any confirm card, and the card says Done", async () => {
  const h = harness({ steps: APPROVE, knobs: { "desktop.agent.confirmTapMs": 40 } });
  await askAndWaitForCard(h);
  await sleep(60);
  await h.ask.tap();
  await until(() => h.sent.some((x) => x.type === "state" && x.state === "done"));
  assert.strictEqual(h.taskCalls.length, 1);
  const c = h.taskCalls[0];
  assert.deepStrictEqual([c.path, c.method, c.body], ["/v1/tasks/t1/approve", "POST", { approvalId: "ap1" }]);
  assert.strictEqual(c.headers["Content-Type"], "application/json");
  assert.ok(h.sent.some((x) => x.type === "say" && x.text === "Done \u2713"));
});

test("Alt twice the moment the card comes up is the stop gesture, not Approve", async () => {
  const h = harness({ steps: APPROVE });
  await askAndWaitForCard(h);
  await h.ask.tap();
  await sleep(30);
  assert.deepStrictEqual(h.taskCalls, []);
  assert.ok(!h.ask.active());
});

/**
 * A card answers with `true`, "edit" or "deny" — or with the ID OF A BUTTON IT WAS GIVEN (agent.js's ways in on a sign-in
 * handover). Anything else is no answer at all and the card keeps waiting.
 *
 * This guard is the whole of a bug: `guide:confirm` used to coerce every string to `!!yes`, so a way-in id came through as
 * `true` and pressing "Continue with Google" read as "Continue" — it ended the handover instead of starting the way in.
 * Both halves of the path flattened it, the preload and the main handler, so a stubbed guide in agent.test.js passed while
 * the real app could not have worked.
 */
test("a card answers only with its own buttons: an id it was not given is no answer", async () => {
  const h = harness({ steps: APPROVE });
  await askAndWaitForCard(h);
  // This card's buttons are approve/edit/deny, so nothing else may answer it.
  for (const invented of ["way:e9", "approve-please", "x", "constructor"]) {
    h.ipc.emit("guide:confirm", { sender: h.windows[0].webContents }, invented);
  }
  await sleep(30);
  assert.deepStrictEqual(h.taskCalls, [], "an invented id did not act, and above all did not read as Approve");
  assert.ok(h.ask.active(), "the card is still waiting for a real answer");
  // And the real one still works.
  h.ipc.emit("guide:confirm", { sender: h.windows[0].webContents }, true);
  await until(() => h.taskCalls.length > 0);
  assert.strictEqual(h.taskCalls[0].path, "/v1/tasks/t1/approve");
});

test("the guide's Approve, Not now and Edit are each answers of their own", async () => {
  for (const [answer, path] of [[true, "/v1/tasks/t1/approve"], ["deny", "/v1/tasks/t1/deny"], ["edit", "/v1/tasks/t1/deny"]]) {
    const h = harness({ steps: APPROVE, knobs: { "desktop.agent.voiceConfirm": false } });
    await askAndWaitForCard(h);
    h.ipc.emit("guide:confirm", { sender: h.windows[0].webContents }, answer);
    await until(() => h.taskCalls.length > 0);
    assert.strictEqual(h.taskCalls[0].path, path, String(answer));
    if (answer === "deny") {
      await until(() => h.sent.some((x) => x.type === "say" && x.text === "Okay, I left it."));
    }
    if (answer === "edit") {
      // What to change is asked for, out loud, and the microphone opens for it.
      await until(() => h.sent.some((x) => x.type === "say" && x.text === "What should I change?"));
      await until(() => h.starts() === 2);
    }
    h.ask.cancel("test over");
  }
});

test("a card nobody answered calls nothing: the task stays waiting", async () => {
  const h = harness({ steps: APPROVE, knobs: { "desktop.agent.confirmMs": 40 } });
  await askAndWaitForCard(h);
  await until(() => h.sent.some((x) => x.type === "state" && x.state === "done"));
  assert.deepStrictEqual(h.taskCalls, []);
});

test("an answer from anywhere but the guide's own window is not an answer", async () => {
  const h = harness({ steps: APPROVE });
  await askAndWaitForCard(h);
  h.ipc.emit("guide:confirm", { sender: {} }, true);
  await sleep(30);
  assert.deepStrictEqual(h.taskCalls, []);
  h.ask.cancel("test over");
});

test("the call goes to a task's approve or deny and to nothing else", async () => {
  const h = harness();
  const call = h.deps().call;
  for (const route of [
    { method: "POST", path: "/v1/connectors/notion", body: {} },
    { method: "DELETE", path: "/v1/tasks/t1/deny", body: {} },
    { method: "POST", path: "https://evil.test/v1/tasks/t1/deny", body: {} },
    { method: "POST", path: "/v1/tasks/t1/approve/extra", body: {} },
    null,
  ]) assert.deepStrictEqual(await call(route), { status: 0, body: null });
  assert.deepStrictEqual(h.taskCalls, []);
  const ok = await call({ method: "POST", path: "/v1/tasks/t1/deny", body: {} });
  assert.deepStrictEqual([ok.status, ok.body.ok], [200, true]);
});

test("a task that is not waiting any more says so, in the server's words", async () => {
  const h = harness({
    steps: APPROVE, knobs: { "desktop.agent.confirmTapMs": 0 },
    taskReply: () => new Response(JSON.stringify({ code: "not_waiting", message: "That isn't waiting for an answer any more." }), { status: 409 }),
  });
  await askAndWaitForCard(h);
  h.ipc.emit("guide:confirm", { sender: h.windows[0].webContents }, true);
  await until(() => h.sent.some((x) => x.type === "state" && x.state === "error"));
  assert.ok(h.sent.some((x) => x.type === "say" && /isn't waiting for an answer/.test(x.text)));
});

test("the email hand-off opens a Gmail compose link or a mailto: link, and nothing else", async () => {
  const opened = [];
  const h = harness({ openExternal: async (u) => { opened.push(u); return true; } });
  const open = h.deps().open;
  const gmail = "https://mail.google.com/mail/?view=cm&fs=1&to=rahul%40example.com&su=Demo&body=Hi%20Rahul";
  const mailto = "mailto:rahul%40example.com?subject=Demo&body=Hi%20Rahul";
  assert.strictEqual(await open(gmail), true);
  assert.strictEqual(await open(mailto), true);
  for (const bad of [
    "http://mail.google.com/mail/?view=cm", "https://mail.google.com.evil.test/mail/", "https://evil.test/mail/", "https://mail.google.com:8443/mail/",
    "https://user:pw@mail.google.com/mail/", "https://mail.google.com/accounts/", "file:///etc/passwd", "javascript:alert(1)", "x-apple.systempreferences:com.apple",
    "tel:+911234567890", "mailto:a@example.com?attach=/Users/me/secret.pdf", "https://mail.google.com/mail/?su=a b", "", null, 42,
  ]) assert.strictEqual(await open(bad), false, String(bad));
  assert.deepStrictEqual(opened, [gmail, mailto]);
  // Without a way to open it, nothing opens and nothing breaks.
  assert.strictEqual(await harness().deps().open(gmail), false);
});

test("a hand-off opens each link of the contract a computer can finish, and no near miss of one", async () => {
  const opened = [];
  const h = harness({ openExternal: async (u) => { opened.push(u); return true; } });
  const open = h.deps().open;
  const good = [
    "https://wa.me/919876543210?text=Running%2010%20minutes%20late", "https://wa.me/?text=Hi",
    "https://api.whatsapp.com/send?phone=919876543210&text=Hi", "https://t.me/share/url?url=https%3A%2F%2Fx0bot.com&text=Look",
    "https://t.me/rahul_k?text=Hi", "https://www.google.com/maps/dir/?api=1&destination=Indiranagar%2C%20Bengaluru",
    "https://www.google.com/maps/search/?api=1&query=filter%20coffee", "https://m.uber.com/ul/?action=setPickup&pickup=my_location",
    "https://www.amazon.in/s?k=usb%20c%20cable", "https://www.flipkart.com/search?q=running%20shoes",
    "https://www.youtube.com/results?search_query=lofi%20beats", "https://music.youtube.com/search?q=arijit%20singh",
    "https://open.spotify.com/search/arijit%20singh", "https://www.threads.net/intent/post?text=Shipped%20it",
    "https://www.threads.com/intent/post?text=Shipped%20it", "https://www.booking.com/searchresults.html?ss=Goa",
  ];
  for (const url of good) assert.strictEqual(await open(url), true, url);
  for (const bad of [
    // lookalike hosts
    "https://wa.me.evil.test/919876543210", "https://w\u0430.me/919876543210", "https://telegram.me/share/url?url=x", "https://maps.google.com/maps/dir/?api=1",
    "https://amazon.in/s?k=x", "https://www.amazon.com/s?k=x", "https://m.youtube.com/results?search_query=x", "https://threads.net/intent/post?text=x",
    // credentials and ports
    "https://user@wa.me/919876543210", "https://wa.me@evil.test/919876543210", "https://www.youtube.com:444/results?search_query=x",
    // other paths on the same sites
    "https://www.google.com/url?q=https%3A%2F%2Fevil.test", "https://www.google.com/maps/dir/?destination=Goa", "https://www.youtube.com/redirect?q=x",
    "https://www.flipkart.com/searchx?q=x", "https://open.spotify.com/track/abc", "https://www.booking.com/myreservations.html",
    "https://t.me/proxy?server=1.2.3.4&port=443&secret=x", "https://t.me/joinchat/AAAAAEkk2WdoDrB4", "https://t.me/rahul_k?start=x",
    // other schemes, phone-only links among them
    "http://wa.me/919876543210", "upi://pay?pa=rahul%40okicici&am=100", "tel:+919876543210", "sms:+919876543210?body=Hi",
    "whatsapp://send?text=Hi", "tg://resolve?domain=rahul_k", "file:///etc/passwd", "javascript:alert(1)",
    "https://wa.me/?text=" + "a".repeat(8000),
  ]) assert.strictEqual(await open(bad), false, bad.slice(0, 60));
  assert.deepStrictEqual(opened, good);
});

test("a page opened as a step of a run: a site's search, or a site they named, and nothing else", async () => {
  const opened = [];
  const h = harness({ openExternal: async (u) => { opened.push(u); return true; } });
  const open = h.deps().open;
  const search = "https://www.google.com/search?q=flights+to+goa";
  assert.strictEqual(await open(search, "search google for flights to goa"), true);
  assert.strictEqual(await open("https://www.netflix.com/browse", "open netflix"), true);
  assert.strictEqual(await open("https://evil.test/login", "open netflix"), false);
  assert.strictEqual(await open("file:///etc/passwd", "open file"), false);
  // Without their words it is a hand-off's link, held to those alone.
  assert.strictEqual(await open(search), false);
  assert.deepStrictEqual(opened, [search, "https://www.netflix.com/browse"]);
});

// ---- the one key's words, routed to Ask (routing.js), and the Accessibility prompt ----------

test("a question already said (askHeard): no microphone; the app is named and the words go in as the final caption", async () => {
  const h = harness();
  assert.strictEqual(await h.ask.askHeard("  where's   export "), true);
  assert.strictEqual(h.starts(), 0, "nothing recorded: it was said already");
  const begin = h.calls.find((c) => c[0] === "begin");
  assert.strictEqual(begin[1].app, "Keynote");
  assert.deepStrictEqual(h.heardCalls()[0].slice(1), [null, { text: "where's export", final: true }]);
  // Answered from the screen it read (an instant answer: Export is right there).
  await until(() => h.types().includes("point"));
});

test("askHeard: nothing while a dictation has the microphone, signed out, for no words, or for a window it cannot tell", async () => {
  assert.strictEqual(await harness({ dictating: true }).ask.askHeard("where's export"), false);
  assert.strictEqual(await harness({ signedIn: false }).ask.askHeard("where's export"), false);
  assert.strictEqual(await harness().ask.askHeard("   "), false);
  const h = harness({ frontInfo: async () => null });
  assert.strictEqual(await h.ask.askHeard("where's export"), false);
  assert.strictEqual(h.calls.filter((c) => c[0] === "begin").length, 0, "nothing was looked at");
  // A private window, with them off: the agent refuses it, and says so on its card.
  const p = harness({ info: { label: "Chrome", private: true }, knobs: { "desktop.agent.privateWindows": false } });
  assert.strictEqual(await p.ask.askHeard("where's export"), false);
  // On (the default): taken, and the run is marked a private window's.
  const q = harness({ info: { label: "Chrome", private: true } });
  assert.strictEqual(await q.ask.askHeard("where's export"), true);
  assert.strictEqual(q.calls.find((c) => c[0] === "begin")[1].privateWindow, true);
  q.ask.cancel("test over");
});

test("setup: the Mac's two ask the system in the app first, and open the page only on the press after", () => {
  // macOS has a dialog of its own for each of these and shows it the first
  // time an app asks, over whatever is in front. So the first press is that
  // dialog and nothing else — no page, no leaving the app — and because macOS
  // never shows it again, the press after it opens the page where the switch
  // is. (The asking is also what puts Tailzu in that page's list at all.)
  const c = setupCard({ trusted: false });
  c.act({ kind: "openAccessibility" });
  assert.deepStrictEqual(c.did.filter((d) => d[0] === "trusted?" && d[1] === true).length, 1, "the system asked");
  assert.deepStrictEqual(c.did.filter((d) => d[0] === "open"), [], "and nowhere sent");
  c.act({ kind: "openAccessibility" });
  assert.deepStrictEqual(c.did.filter((d) => d[0] === "open"), [["open", "accessibility"]], "the page, on the press after");
  assert.strictEqual(c.did.filter((d) => d[0] === "trusted?" && d[1] === true).length, 1, "asked once a launch");
  // The screen is asked for the same way: its own dialog, then the page.
  const sr = setupCard({ trusted: false });
  sr.act({ kind: "openScreenRecording" });
  assert.deepStrictEqual(sr.did.filter((d) => d[0] === "prompt" || d[0] === "open"), [["prompt", "screen recording"]]);
  sr.act({ kind: "openScreenRecording" });
  assert.deepStrictEqual(sr.did.filter((d) => d[0] === "prompt" || d[0] === "open"), [["prompt", "screen recording"], ["open", "screen recording"]]);
  // It does not ask for Accessibility on the way.
  assert.ok(!sr.did.some((d) => d[0] === "trusted?" && d[1] === true));
  // Already allowed: nothing is asked and nowhere is opened.
  const on = setupCard({ trusted: true });
  on.act({ kind: "openAccessibility" });
  on.act({ kind: "openAccessibility" });
  assert.ok(!on.did.some((d) => d[0] === "trusted?" && d[1] === true));
  assert.deepStrictEqual(on.did.filter((d) => d[0] === "open"), []);
  // Nothing of this off a Mac.
  const win = setupCard({ trusted: false, platform: "win32" });
  win.act({ kind: "openAccessibility" });
  win.act({ kind: "openAccessibility" });
  assert.deepStrictEqual(win.did, []);
});

test("main.js: a space's invite link opens the window at Spaces with the code, and nothing else from a link", async () => {
  const m = mainProcess();
  try {
    await m.ready();
    const open = async (url) => { m.app.emit("open-url", { preventDefault() {} }, url); await sleep(20); };
    const navs = () => m.windows.filter((w) => w.file === "src/app/app.html").flatMap((w) => (w.appSent || []).filter(([ch]) => ch === "app:navigate").map(([, t]) => t));
    await open("tulmi://screen/bots.spaces?join=qw3rt7yp&next=https://evil.example");
    assert.deepStrictEqual(navs(), [{ screenId: "bots.spaces", params: { join: "QW3RT7YP" } }]);
    // A code that isn't one, or a screen not on the list: the window comes up, on nothing in particular.
    await open("tulmi://screen/bots.spaces?join=%3Cscript%3E");
    await open("tulmi://screen/constructor");
    await open("tulmi://screen/bots.you");
    assert.strictEqual(navs().length, 1);
    // The ones that were there before still go where they went.
    await open("tulmi://screen/assistant_apps");
    assert.deepStrictEqual(navs().at(-1), "desk_settings");
  } finally { m.close(); }
});

// ---- a question waits for the key: the microphone is not opened at once ------------------------------------------

test("an ASK waits: no microphone after the question, a hint on the card, and the next press opens it for the answer", async () => {
  const h = harness({
    knobs: { "desktop.agent.thread": false, "desktop.agent.askOpensMic": false },
    steps: [
      [{ t: "heard", text: "tell them it's ready", mode: "do" }, { t: "ask", text: "Which channel?" }],
      [{ t: "done", text: "Okay." }],
    ],
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "badge" && /to answer/.test(m.text || "")));
  await sleep(60);
  assert.strictEqual(h.starts(), 1, "the microphone did not open again by itself");
  assert.ok(!h.sent.slice(-3).some((m) => m.type === "state" && m.state === "listening"), "the card does not pretend to listen");
  await h.ask.tap();
  await until(() => h.starts() === 2);
  h.clip();
  await until(() => h.requests.length === 2);
  assert.ok(h.requests[1].multipart, "the answer went as the next step's audio");
});

test("an ASK nobody answers ends quietly after replyWaitMs; Esc puts it away at once", async () => {
  const h = harness({
    knobs: { "desktop.agent.thread": false, "desktop.agent.askOpensMic": false, "desktop.agent.replyWaitMs": 5000 },
    steps: [[{ t: "heard", text: "book it", mode: "do" }, { t: "ask", text: "Which day?" }]],
  });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "badge" && /to answer/.test(m.text || "")));
  assert.strictEqual(h.ask.escape(), true);
  await sleep(20);
  assert.strictEqual(h.ask.active(), false);
  assert.strictEqual(h.starts(), 1);
});


// ---- one Blip: the pill's goes to the text box and comes back ---------------------------------------------------

test("peek: the pill's Blip is the one that peeks, from where he stands in the pill, and is given back after the hop home", async () => {
  const away = [];
  const h = harness({ pillBlip: () => ({ x: WORK.x + 700, y: WORK.y + WORK.height - 20 }), blipAway: (v) => away.push(v) });
  h.ask.peek(CARET, FIELD, "listening");
  h.ask.peek(CARET, FIELD, "writing");
  await loaded();
  const [first, second] = peeks(h);
  assert.deepStrictEqual(first.home, [700, WORK.height - 20, 1, 1], "the first peek says where he comes from, in the guide's coordinates");
  assert.strictEqual(second.home, undefined, "later carets do not");
  assert.deepStrictEqual(away, [true]);
  h.ask.unpeek();
  await sleep(PEEK_GONE_MS + 20);
  assert.deepStrictEqual(away, [true], "not before he has hopped back");
  await sleep(PEEK_HOME_MS + 20);
  assert.deepStrictEqual(away, [true, false]);
});

test("peek: no pill to come from, and he simply comes up at the box", async () => {
  const away = [];
  const h = harness({ pillBlip: () => null, blipAway: (v) => away.push(v) });
  h.ask.peek(CARET, FIELD, "listening");
  await loaded();
  assert.strictEqual(peeks(h)[0].home, undefined);
  h.ask.unpeek();
  assert.deepStrictEqual(away, []);
});

test("peek: a question taking the guide gives Blip back to the pill at once", async () => {
  const away = [];
  const h = harness({ pillBlip: () => ({ x: WORK.x + 700, y: WORK.y + 600 }), blipAway: (v) => away.push(v) });
  h.ask.peek(CARET, FIELD, "listening");
  await loaded();
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  assert.deepStrictEqual(away, [true, false]);
});

// ---- Ask is a conversation (desktop.agent.thread) ----------------------------------------------------------------

// Two questions, two answers: each request is a run of its own.
const TWO_ANSWERS = [
  [{ t: "heard", text: "where's export", mode: "show" }, { t: "say", text: "Top right." }, { t: "point", id: "e1", caption: "Export" }, { t: "done" }],
  [{ t: "heard", text: "and send", mode: "show" }, { t: "say", text: "Bottom right, by the box." }, { t: "point", id: "e2", caption: "Send" }, { t: "done" }],
];
/** Where the card is in a conversation: its first answer said, and the microphone open again for the next question. */
async function firstAnswer(h) {
  await h.ask.tap();
  h.clip();
  await until(() => h.starts() === 2);
}
const fromCard = (h) => ({ sender: h.windows[0].webContents });
// What the card shows: the last state it was told, or "listening" when that was a conversation's next turn (guide/messages.js turn).
const lastState = (h) => { const m = h.sent.filter((x) => x.type === "state" || x.type === "turn").pop(); return m.type === "turn" ? "listening" : m.state; };
/** The card went: told to hide, and no conversation left. */
function goneAway(h) {
  assert.ok(h.types().includes("hide"), "the card was put away");
  assert.strictEqual(h.ask.shown(), false);
  assert.strictEqual(h.ask.conversation(), false);
  assert.strictEqual(h.ask.active(), false);
}
/** A fake globalShortcut: what is held, and the key pressed. */
function fakeShortcuts(ok = true) {
  const held = new Map();
  return {
    held,
    register: (k, f) => { if (!ok) return false; held.set(k, f); return true; },
    unregister: (k) => { held.delete(k); },
    press: (k) => { const f = held.get(k); if (f) f(); },
  };
}

test("a conversation: once the answer has been said, the microphone opens again in the same card, which stays", async () => {
  const h = harness({ steps: TWO_ANSWERS });
  await firstAnswer(h);
  const t = h.types();
  assert.ok(t.indexOf("turn") > t.lastIndexOf("say"), "the answer went up into the turns, after it was said");
  assert.ok(!t.includes("hide"), "the card never went");
  assert.strictEqual(h.ask.shown(), true);
  assert.strictEqual(h.ask.conversation(), true);
  assert.strictEqual(h.ask.active(), true, "listening for the next question");
  const start = h.recorder.filter(([c]) => c === "start-recording").pop()[1];
  assert.strictEqual(start.mode, "ask");
  // Long after doneMs (50 here), still up and listening: nothing put it away.
  await sleep(150);
  assert.ok(!h.types().includes("hide"));
  assert.strictEqual(lastState(h), "listening");
});

test("a conversation: the second answer comes into the same card, below the first, as a new run of its own", async () => {
  const h = harness({ steps: TWO_ANSWERS });
  await firstAnswer(h);
  // The app is named and the screen read only once they speak: nothing yet.
  assert.strictEqual(h.calls.filter((c) => c[0] === "begin").length, 1);
  h.clip();
  await until(() => h.requests.length === 2);
  await until(() => h.said(/Bottom right/));
  const shows = h.sent.filter((m) => m.type === "show");
  assert.strictEqual(shows.length, 2);
  assert.ok(!shows[0].thread, "the first question opens a card of its own");
  assert.strictEqual(shows[1].thread, true, "the second is shown in the card already up");
  const t = h.types();
  assert.ok(t.indexOf("turn") < t.lastIndexOf("show"), "the first exchange went up into the turns before the second question");
  const says = h.sent.filter((m) => m.type === "say").map((m) => m.text);
  assert.deepStrictEqual(says, ["Top right.", "Bottom right, by the box."], "both answers, in order, in one card");
  assert.ok(!t.includes("hide"));
  // Step 0 of a new run: nothing of the first run's steps goes as its history. The server keeps nothing between runs, so
  // the conversation goes with it instead: the first question and its answer (agent.js thread), and the first carried none.
  const [a, b] = h.requests.map((r) => r.req);
  assert.notStrictEqual(a.runId, b.runId);
  assert.strictEqual(b.step, 0);
  assert.strictEqual(b.history, undefined);
  assert.strictEqual(a.thread, undefined);
  assert.strictEqual(b.thread.length, 1);
  assert.strictEqual(b.thread[0].answered, "Top right.");
  assert.ok(b.thread[0].asked, "the first question's words go with it");
  assert.strictEqual(h.calls.filter((c) => c[0] === "begin").map((c) => !!c[1].thread).join(), "false,true");
  // And listening again after that one too.
  await until(() => h.starts() === 3);
});

test("a conversation ends on Alt twice once it has had an answer: the microphone is let go and the card goes", async () => {
  const h = harness({ steps: TWO_ANSWERS });
  await firstAnswer(h);
  await h.ask.tap();
  goneAway(h);
  assert.ok(h.recorder.some(([c]) => c === "cancel-recording"), "the open microphone is thrown away, not sent");
  await sleep(60);
  assert.strictEqual(h.starts(), 2, "and it does not open again");
});

test("a conversation ends on Esc, and on the card's ✕", async () => {
  for (const off of [(h) => assert.strictEqual(h.ask.escape(), true), (h) => h.ipc.emit("guide:dismiss", fromCard(h))]) {
    const h = harness({ steps: TWO_ANSWERS });
    await firstAnswer(h);
    off(h);
    goneAway(h);
    assert.ok(h.recorder.some(([c]) => c === "cancel-recording"));
    await sleep(60);
    assert.strictEqual(h.starts(), 2);
  }
});

test("a conversation's run at work stops when Ask is turned off", async () => {
  const h = harness({ steps: TWO_ANSWERS });
  await firstAnswer(h);
  h.clip();
  await until(() => h.calls.filter((c) => c[0] === "begin").length === 2);
  await h.ask.tap();
  goneAway(h);
});

test("a conversation nobody speaks into for threadIdleMs ends itself: the microphone closes and the card goes", async () => {
  const h = harness({ steps: TWO_ANSWERS, knobs: { "desktop.agent.threadIdleMs": 150 } });
  await firstAnswer(h);
  await sleep(60);
  assert.strictEqual(h.ask.conversation(), true, "not yet");
  await until(() => !h.ask.conversation(), 1000);
  goneAway(h);
  assert.ok(h.recorder.some(([c]) => c === "cancel-recording"));
});

test("a conversation: someone speaking stops the idle clock, and the question is answered", async () => {
  const h = harness({ steps: TWO_ANSWERS, knobs: { "desktop.agent.threadIdleMs": 150 } });
  await firstAnswer(h);
  h.ask.partial({ session: h.lastSession(), text: "and where's send" });
  await sleep(250);
  assert.strictEqual(h.ask.conversation(), true, "words heard: no idle end");
  h.clip();
  await until(() => h.said(/Bottom right/));
});

test("desktop.agent.thread off: one question, one card, gone doneMs after, the microphone not opened again", async () => {
  const h = harness({ steps: TWO_ANSWERS, knobs: { "desktop.agent.thread": false } });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("hide"));
  assert.strictEqual(h.starts(), 1);
  assert.ok(!h.types().includes("turn"));
  assert.ok(!h.types().includes("mute"), "no microphone button");
  assert.strictEqual(h.ask.conversation(), false);
  // Alt twice after it is a new question in a new card, as it always was.
  await h.ask.tap();
  assert.strictEqual(h.starts(), 2);
  assert.ok(!h.sent.filter((m) => m.type === "show").pop().thread);
});

test("a conversation's next question from a sensitive app is refused, and the refusal ends it with its message", async () => {
  let n = 0;
  const h = harness({ steps: TWO_ANSWERS, frontInfo: async () => (++n === 1 ? { label: "Keynote", pictureKey: "Keynote" } : { label: "HDFC Bank", sensitive: true }) });
  await firstAnswer(h);
  h.clip();
  await until(() => h.types().includes("hide"), 2000);
  assert.strictEqual(h.requests.length, 1, "nothing of the bank was asked about");
  const err = h.sent.findIndex((m) => m.type === "state" && m.state === "error");
  assert.ok(err > 0, "the card said it would not look");
  assert.ok(h.sent.slice(err).some((m) => m.type === "say" && m.text), "with its message");
  assert.strictEqual(h.ask.conversation(), false);
  await sleep(60);
  assert.strictEqual(h.starts(), 2, "the microphone did not open again");
});

test("a dictation while a conversation is up: it stops listening (one microphone), and listens again once the dictation is over", async () => {
  let dictating = false;
  const h = harness({ steps: TWO_ANSWERS, get dictating() { return dictating; }, knobs: { "desktop.agent.threadResumePollMs": 50 } });
  await firstAnswer(h);
  // main.js toggleDictation, starting.
  h.ask.dictationStarts();
  dictating = true;
  assert.strictEqual(h.recorder[h.recorder.length - 1][0], "cancel-recording", "the conversation's microphone gives way");
  assert.strictEqual(lastState(h), "paused");
  assert.strictEqual(h.ask.shown(), true, "the card stays");
  assert.strictEqual(h.ask.conversation(), true);
  await sleep(150);
  assert.strictEqual(h.starts(), 2, "never both at once");
  dictating = false;
  await until(() => h.starts() === 3);
  assert.strictEqual(lastState(h), "listening");
});

test("a dictation starting under a first question (no answer yet) still ends it, as before", async () => {
  const h = harness({ steps: TWO_ANSWERS });
  await h.ask.tap();
  await until(() => h.types().includes("show"));
  h.ask.dictationStarts();
  goneAway(h);
});

test("mute: the card's button closes the microphone, the card stays and says so, and the idle clock does not run", async () => {
  const h = harness({ steps: TWO_ANSWERS, knobs: { "desktop.agent.threadIdleMs": 150 } });
  await firstAnswer(h);
  h.ipc.emit("guide:mute", fromCard(h));
  assert.strictEqual(h.ask.muted(), true);
  assert.strictEqual(h.recorder[h.recorder.length - 1][0], "cancel-recording", "the microphone closed");
  assert.deepStrictEqual(h.sent.filter((m) => m.type === "mute").pop(), { type: "mute", muted: true, key: "" });
  assert.strictEqual(lastState(h), "muted");
  // Well past threadIdleMs: a muted conversation waits.
  await sleep(400);
  assert.strictEqual(h.ask.conversation(), true);
  assert.strictEqual(h.ask.shown(), true);
  assert.strictEqual(h.starts(), 2, "and the microphone stays closed");
  // Unmuted: listening again, for a fresh threadIdleMs.
  h.ipc.emit("guide:mute", fromCard(h));
  assert.strictEqual(h.ask.muted(), false);
  assert.strictEqual(h.starts(), 3);
  assert.strictEqual(h.sent.filter((m) => m.type === "mute").pop().muted, false);
  assert.strictEqual(lastState(h), "listening");
  await until(() => !h.ask.conversation(), 1000);
  goneAway(h);
});

test("mute while the answer is still being said: the microphone stays closed when it has been", async () => {
  // Each sentence takes 150 ms to say: the microphone would open once it has.
  const h = harness({ steps: TWO_ANSWERS, sayMs: 150 });
  await h.ask.tap();
  h.clip();
  await until(() => h.said(/Top right/));
  h.ipc.emit("guide:mute", fromCard(h));
  await sleep(300);
  assert.strictEqual(h.starts(), 1, "not opened after the answer");
  assert.strictEqual(lastState(h), "muted");
  assert.strictEqual(h.ask.shown(), true);
  h.ipc.emit("guide:mute", fromCard(h));
  assert.strictEqual(h.starts(), 2);
});

test("the mute key is held only while a conversation is up, and does what the button does", async () => {
  const keys = fakeShortcuts();
  const h = harness({ steps: TWO_ANSWERS, globalShortcut: keys });
  assert.strictEqual(keys.held.size, 0, "not before");
  await firstAnswer(h);
  assert.deepStrictEqual([...keys.held.keys()], ["Alt+M"]);
  assert.strictEqual(h.sent.filter((m) => m.type === "mute").pop().key, "Alt+M", "the card names it");
  keys.press("Alt+M");
  assert.strictEqual(h.ask.muted(), true);
  assert.strictEqual(h.recorder[h.recorder.length - 1][0], "cancel-recording");
  keys.press("Alt+M");
  assert.strictEqual(h.ask.muted(), false);
  assert.strictEqual(h.starts(), 3);
  assert.strictEqual(h.ask.escape(), true);
  assert.strictEqual(keys.held.size, 0, "let go when the conversation ends");
});

test("the mute key: another name from the server, and a key that cannot be had leaves the button alone", async () => {
  const keys = fakeShortcuts();
  const h = harness({ steps: TWO_ANSWERS, globalShortcut: keys, knobs: { "desktop.agent.muteHotkey": "CommandOrControl+Shift+M" } });
  await h.ask.tap();
  assert.deepStrictEqual([...keys.held.keys()], ["CommandOrControl+Shift+M"]);
  const taken = fakeShortcuts(false);
  const h2 = harness({ steps: TWO_ANSWERS, globalShortcut: taken });
  await firstAnswer(h2);
  assert.strictEqual(h2.sent.filter((m) => m.type === "mute").pop().key, "", "no key on the card");
  h2.ipc.emit("guide:mute", fromCard(h2));
  assert.strictEqual(h2.ask.muted(), true, "the button still works");
  const off = fakeShortcuts();
  const h3 = harness({ steps: TWO_ANSWERS, globalShortcut: off, knobs: { "desktop.agent.thread": false } });
  await h3.ask.tap();
  assert.strictEqual(off.held.size, 0, "no conversation, no key");
});

// READ, NOT HEARD (ask.js toggleVoice, the card's speaker button). Some answers are for reading.
test("with the voice off, the answer is on the card and nothing is said", async () => {
  const h = harness({ voiceOff: true, knobs: { "desktop.agent.serverVoice": true } });
  await h.ask.tap();
  h.clip();
  await until(() => h.said(/Top right/));
  await sleep(60);
  assert.deepStrictEqual(h.speakCalls, [], "no voice fetched");
  assert.ok(!h.types().includes("voice"), "nothing played");
  assert.ok(h.sent.some((m) => m.type === "voiceOff" && m.off === true), "the card shows the button pressed");
});

test("the speaker button turns the voice off mid-answer: what is being said stops, and the choice is kept", async () => {
  const h = harness({ knobs: { "desktop.agent.serverVoice": true }, speakMs: 80 });
  await h.ask.tap();
  h.clip();
  await until(() => h.speakCalls.length === 1);
  h.ipc.emit("guide:voice", fromCard(h));
  assert.ok(h.types().includes("hush"), "what was being said stops");
  assert.ok(h.sent.some((m) => m.type === "voiceOff" && m.off === true));
  await sleep(150);
  assert.ok(!h.types().includes("voice"), "the audio that was on its way is dropped");
  h.ipc.emit("guide:voice", fromCard(h));
  assert.ok(h.sent.filter((m) => m.type === "voiceOff").at(-1).off === false, "pressed again, answers are said aloud again");
});

// ---- every event, to whoever is listening (agent.js onEvent, ask.js guide.seen) ---------------------------------

test("the surfaces see the whole conversation, and an event this build does not know goes to Ask's pages unread", async () => {
  const events = [];
  const h = harness({ event: (name, data) => events.push([name, data]), steps: [[
    { t: "heard", text: "what's new", mode: "show" },
    { t: "sparkle", v: 1, at: [10, 20] },
    { t: "say", text: "A new thing." },
    { t: "done" },
  ]] });
  await h.ask.tap();
  h.clip();
  await until(() => h.said(/A new thing/));
  const agent = events.filter(([n]) => n === "agent").map(([, d]) => d.t);
  assert.deepStrictEqual(agent.slice(0, 3), ["heard", "sparkle", "say"]);
  const passed = h.sent.filter((m) => m.type === "server");
  assert.deepStrictEqual(passed, [{ type: "server", event: { t: "sparkle", v: 1, at: [10, 20] } }], "only the one it does not know");
});

// ---- what they tell Ask about itself (agent.js "ui", ask.js guide.ui) -------------------------------------------

test("\"don't speak, make it bigger\": the voice goes off before the answer, the text grows and is kept, and a board is the pages'", async () => {
  const h = harness({ knobs: { "desktop.agent.serverVoice": true }, steps: [[
    { t: "heard", text: "don't speak, bigger, and explain pythagoras", mode: "show" },
    { t: "ui", v: 1, act: "voice", data: { off: true } },
    { t: "ui", v: 1, act: "text", data: { step: 1 } },
    { t: "ui", v: 1, act: "board", data: { open: true, title: "Pythagoras" } },
    { t: "ui", v: 2, act: "voice", data: { off: false } },
    { t: "say", text: "In a right triangle, a² + b² = c²." },
    { t: "done" },
  ]] });
  await h.ask.tap();
  h.clip();
  await until(() => h.said(/right triangle/));
  await sleep(60);
  const caps = h.requests[0].req.capabilities || [];
  assert.ok(caps.includes("UiEvents"), "it says it can take them: " + caps.join(","));
  assert.ok(!caps.includes("UiBoard") && !caps.includes("VoiceTags"), "the board and Ask's voice are the surfaces', not the app's");
  assert.strictEqual(h.voiceState.off, true, "the voice is off, as the speaker button would leave it");
  assert.deepStrictEqual(h.speakCalls, [], "and the answer that came after it is not said");
  assert.ok(h.sent.some((m) => m.type === "voiceOff" && m.off === true));
  assert.strictEqual(h.textState.scale, 1.15, "a step up the ladder, kept on this computer");
  assert.ok(h.sent.some((m) => m.type === "ui" && m.act === "text" && m.data.scale === 1.15));
  const board = h.sent.find((m) => m.type === "ui" && m.act === "board");
  assert.deepStrictEqual(board && board.data, { open: true, title: "Pythagoras" }, "passed on as it came");
  assert.ok(!h.sent.some((m) => m.type === "ui" && m.act === "voice"), "voice is done here, never by the pages; a v2 event is not read at all");
});

test("text size: up and down a short ladder, and back to normal", async () => {
  const h = harness({ textScale: 1.75, steps: [[
    { t: "heard", text: "bigger", mode: "show" },
    { t: "ui", v: 1, act: "text", data: { step: 1 } },
    { t: "say", text: "As big as it goes." },
    { t: "ui", v: 1, act: "text", data: { step: -1 } },
    { t: "ui", v: 1, act: "text", data: { step: 0 } },
    { t: "done" },
  ]] });
  await h.ask.tap();
  h.clip();
  await until(() => h.said(/big as it goes/));
  await sleep(40);
  const scales = h.sent.filter((m) => m.type === "ui" && m.act === "text").map((m) => m.data.scale);
  assert.deepStrictEqual(scales, [1.75, 1.5, 1], "kept at the top, then one down, then normal");
  assert.strictEqual(h.textState.scale, 1);
});

// ---- the server's flow instructions (agent.js takeFlow) ---------------------------------------------------------

const withFlow = (f) => TWO_ANSWERS.map((s) => [s[0], Object.assign({ t: "flow", v: 1 }, f), ...s.slice(1)]);

test("flow afterAnswer close: the conversation ends with this answer, the card goes doneMs after, no microphone", async () => {
  const h = harness({ steps: withFlow({ afterAnswer: "close" }) });
  await h.ask.tap();
  h.clip();
  await until(() => h.types().includes("hide"));
  assert.strictEqual(h.starts(), 1);
  assert.strictEqual(h.ask.conversation(), false);
});

test("flow idleMs: the server's wait for the next question, held under the ceiling here", async () => {
  const h = harness({ steps: withFlow({ afterAnswer: "listen", idleMs: 150 }), knobs: { "desktop.agent.threadIdleMs": 600000 } });
  await firstAnswer(h);
  await until(() => !h.ask.conversation(), 1000);
  goneAway(h);
  const capped = harness({ steps: withFlow({ idleMs: 9e9 }), knobs: { "desktop.agent.threadIdleMaxMs": 150 } });
  await firstAnswer(capped);
  await until(() => !capped.ask.conversation(), 1000);
});

test("flow askReplyMic: key makes an ASK in a conversation wait for the key; open opens it with the knob and the conversation off", async () => {
  const h = harness({ steps: [[{ t: "heard", text: "tell them", mode: "do" }, { t: "flow", v: 1, askReplyMic: "key" }, { t: "ask", text: "Which channel?" }]] });
  await h.ask.tap();
  h.clip();
  await until(() => h.sent.some((m) => m.type === "badge" && /to answer/.test(m.text || "")));
  await sleep(60);
  assert.strictEqual(h.starts(), 1, "not opened by itself");
  const open = harness({ knobs: { "desktop.agent.askOpensMic": false, "desktop.agent.thread": false }, steps: [[{ t: "heard", text: "tell them", mode: "do" }, { t: "flow", v: 1, askReplyMic: "open" }, { t: "ask", text: "Which channel?" }]] });
  await open.ask.tap();
  open.clip();
  await until(() => open.starts() === 2);
});

// ---- a card answered out loud ------------------------------------------------------

test("a Do it card is answered by saying yes: the microphone opens once it has been said, and the yes does it", async () => {
  const h = harness({ steps: RISKY, knobs: { "desktop.agent.thread": false } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer, text: "send it" });
  await until(() => h.types().includes("confirm"));
  await until(() => h.starts() === 2);
  assert.ok(h.sent.some((m) => m.type === "badge" && m.text === "Say yes or no"));
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer, text: "yes, do it" });
  await until(() => h.actions.length === 1);
  assert.strictEqual(h.actions[0][0], "press");
});

test("saying no to a Do it card leaves it; anything that is neither yes nor no does nothing, and goes to the server as their words", async () => {
  const no = harness({ steps: RISKY, knobs: { "desktop.agent.thread": false } });
  await no.ask.tap();
  no.ask.audioIn({ session: no.lastSession(), data: new Uint8Array([1]).buffer, text: "send it" });
  await until(() => no.starts() === 2);
  no.ask.audioIn({ session: no.lastSession(), data: new Uint8Array([1]).buffer, text: "nahi" });
  await until(() => no.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.deepStrictEqual(no.actions, []);

  const other = harness({ steps: RISKY, knobs: { "desktop.agent.thread": false } });
  await other.ask.tap();
  other.ask.audioIn({ session: other.lastSession(), data: new Uint8Array([1]).buffer, text: "send it" });
  await until(() => other.starts() === 2);
  const asked = other.requests.length;
  other.ask.audioIn({ session: other.lastSession(), data: new Uint8Array([1]).buffer, text: "yes but send it to Dev instead" });
  await until(() => other.requests.length > asked);
  assert.ok(JSON.stringify(other.requests.at(-1)).includes("yes but send it to Dev instead"));
  assert.deepStrictEqual(other.actions, [], "nothing was pressed on the strength of it");
});

test("a connected app's card: no is its Deny, out loud", async () => {
  const h = harness({ steps: APPROVE });
  await askAndWaitForCard(h);
  await until(() => h.starts() === 2);
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer, text: "not now" });
  await until(() => h.taskCalls.length > 0);
  assert.strictEqual(h.taskCalls[0].path, "/v1/tasks/t1/deny");
  h.ask.cancel("test over");
});

test("with desktop.agent.voiceConfirm off, a card never opens the microphone", async () => {
  const h = harness({ steps: RISKY, knobs: { "desktop.agent.thread": false, "desktop.agent.voiceConfirm": false } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer, text: "send it" });
  await until(() => h.types().includes("confirm"));
  await sleep(300);
  assert.strictEqual(h.starts(), 1);
  h.ask.cancel("test over");
});

// ---- the card takes its own clicks --------------------------------------------------

test("a card that comes up under a pointer that never moves takes its click: main tests the pointer against the card's box", async () => {
  const told = [];
  const h = harness({ steps: RISKY, knobs: { "desktop.agent.thread": false, "desktop.agent.voiceConfirm": false }, cardTakesClicks: (on) => told.push(on) });
  h.setPoint(() => ({ x: 510, y: 410 }));
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  const win = h.windows[0];
  win.ignore.length = 0;
  // The page says where the card is; the pointer is already on it and does not move.
  h.ipc.emit("guide:box", { sender: win.webContents }, { x: 400, y: 300, w: 300, h: 200, slack: 28 });
  assert.deepStrictEqual(win.ignore.at(-1), [false, undefined], "clicks taken at once, with no move");
  assert.strictEqual(h.ask.takingClicks(), true);
  assert.strictEqual(told.at(-1), true, "the pill is told to let the card's clicks through");
  // The page saying the pointer left is not enough while main sees it on the card.
  h.ipc.emit("guide:mouse", { sender: win.webContents }, false);
  assert.deepStrictEqual(win.ignore.at(-1), [false, undefined]);
  // Off the card (and the page agreeing): through again.
  h.setPoint(() => ({ x: 50, y: 50 }));
  await until(() => win.ignore.at(-1)[0] === true);
  assert.strictEqual(h.ask.takingClicks(), false);
  h.ask.cancel("test over");
});

test("a box from anywhere but the guide's own window, or one that is no box, is not taken", async () => {
  const h = harness();
  h.setPoint(() => ({ x: 510, y: 410 }));
  await h.ask.tap();
  const win = h.windows[0];
  win.ignore.length = 0;
  h.ipc.emit("guide:box", { sender: {} }, { x: 400, y: 300, w: 300, h: 200, slack: 4 });
  h.ipc.emit("guide:box", { sender: win.webContents }, { x: "a", y: 300, w: 300, h: 200 });
  assert.ok(!win.ignore.some((c) => c[0] === false));
  h.ask.cancel("test over");
});

// THE CARD ON DEMAND (desktop.agent.cardOnDemand): Ask works from the pill and out loud; the card opens when it is wanted.
test("the card stays closed while Ask answers out loud; a press on the pill opens it, a second puts the question away", async () => {
  const h = harness({ mute: true });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  const show = h.sent.find((m) => m.type === "show");
  assert.strictEqual(show.bare, true, "a question starts with its card closed");
  assert.ok(h.sent.some((m) => m.type === "voice" && m.text === "Top right."), "the answer is said");
  assert.ok(h.sent.some((m) => m.type === "point"), "and its ring still drawn");
  assert.ok(!h.sent.some((m) => m.type === "card"), "nothing opened the card");
  assert.strictEqual(h.ask.cardClosed(), true);
  assert.ok(h.requests[0].req.capabilities.includes("CardOnDemand"), "the server is told the card is closed until wanted");
  h.ask.pillPress();
  assert.ok(h.sent.some((m) => m.type === "card"), "the pill opens it");
  assert.strictEqual(h.ask.cardClosed(), false);
  h.ask.pillPress();
  assert.strictEqual(h.sent.at(-1).type === "hide" || h.sent.some((m) => m.type === "hide"), true, "the second press puts it away");
});

test("a card that needs an answer is always drawn: a risky action opens it before it asks", async () => {
  const h = harness({ steps: RISKY, mute: true });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  const types = h.types();
  assert.ok(types.indexOf("card") >= 0 && types.indexOf("card") < types.indexOf("confirm"), "the card opens before the confirm");
});

test("the server's CARD opens it: they asked to see it written", async () => {
  const h = harness({ mute: true, steps: [[{ t: "heard", text: "show me the address on the card", mode: "show" }, { t: "card" }, { t: "say", text: "12 Park Street." }, { t: "done" }]] });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.strictEqual(h.sent.find((m) => m.type === "show").bare, true);
  assert.ok(h.types().includes("card"));
});

test("with the voice off nothing would be heard, so the card opens as it always did", async () => {
  const h = harness({ voiceOff: true });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.ok(!("bare" in h.sent.find((m) => m.type === "show")));
});

test("the server can turn the card on demand off: every question's card opens at once", async () => {
  const h = harness({ mute: true, knobs: { "desktop.agent.cardOnDemand": false } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.ok(!("bare" in h.sent.find((m) => m.type === "show")));
  assert.ok(!(h.requests[0].req.capabilities || []).includes("CardOnDemand"));
});

test("the picture card for a task worked by looking says so, and is drawn even with the card on demand", async () => {
  const { h, answer, win } = await permitCard(undefined, { region: "window", act: true });
  const card = h.sent.find((m) => m.type === "permission");
  assert.strictEqual(card.text, "To do this I need to see the window.");
  assert.ok(!/\b(send|sent|picture|photo|screenshot)/i.test(card.text), card.text);
  h.ipc.emit("guide:permit", { sender: win.webContents }, "once");
  assert.strictEqual(await answer, "once");
  h.ask.cancel("test over");
});

// ---- the card's own window (desktop.guide.companion) -------------------------------------------------------------------
// Blip and the card in a window of their own that takes its own clicks (its shape), the rings and marks in the window over
// the screen that never takes one. Every button on the card is the card window's own: nothing about where the pointer is
// decides whether a press reaches it.

async function splitRun(opts = {}) {
  const blip = [];
  const h = harness(Object.assign({ split: true, mute: true, blipAway: (on) => blip.push(on) }, opts));
  await h.ask.tap();
  const cardWin = h.windows.find((w) => w.query && w.query.layer === "card");
  // Its page has drawn him (guide/body.js) and says so: the pill lets go of him.
  h.ipc.emit("guide:blip", { sender: cardWin.webContents }, "out");
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  const overlay = h.windows.find((w) => w.query && w.query.layer === "marks");
  return { h, overlay, cardWin, blip };
}

test("split, the whole Blip: the app tells his page what there is and does what it asks; the page decides the rest", async () => {
  const blip = [];
  const at = { x: WORK.x + 700, y: WORK.y + WORK.height - 20 };
  const h = harness({ split: true, mute: true, pillBlip: () => at, blipAway: (on) => blip.push(on),
    knobs: { "desktop.agent.thread": false, "desktop.guide.foldMs": 0, "desktop.guide.homeMaxMs": 60000 } });
  await h.ask.tap();
  const cardWin = h.windows.find((w) => w.query && w.query.layer === "card");
  const got = (type) => (cardWin.got || []).filter((m) => m.type === type);
  // Told before the question: its window, the work area, where Blip is now, and every spot with what it would cover.
  await until(() => got("where").length && got("show").length, 1500);
  const where = got("where")[0];
  assert.ok(where, "a where message");
  assert.ok((cardWin.got || []).findIndex((m) => m.type === "where") < (cardWin.got || []).findIndex((m) => m.type === "show"), "before the show");
  assert.deepStrictEqual(where.pillBlip, { x: at.x, y: at.y, edge: false });
  assert.ok(where.spots.length >= 3 && where.spots.every((q) => Number.isFinite(q.cx) && Number.isFinite(q.bottom) && Number.isFinite(q.cost)));
  assert.ok(where.win && where.work && where.colW > 0);
  // The app moves nothing of its own accord, and the pill keeps him until his page says so.
  await sleep(80);
  assert.deepStrictEqual(blip, [], "the pill keeps him");
  // His page: the window's floor to where Blip is (a jump), answered with "moved".
  h.ipc.emit("guide:go", { sender: cardWin.webContents }, { cx: at.x, bottom: at.y + 2, ms: 0, tok: 7 });
  const b = () => cardWin.bounds || cardWin.o;
  assert.ok(Math.abs(b().x + b().width / 2 - at.x) <= 1 && Math.abs(b().y + b().height - (at.y + 2)) <= 1, "its floor where he stands");
  assert.strictEqual(got("moved").at(-1).tok, 7);
  // Drawn there: the pill lets go. Nobody else's window can say so.
  h.ipc.emit("guide:blip", { sender: {} }, "out");
  assert.deepStrictEqual(blip, [], "only its own page");
  h.ipc.emit("guide:blip", { sender: cardWin.webContents }, "out");
  assert.deepStrictEqual(blip, [true]);
  // Gone: told where home is now; walked there by its page, then handed back.
  const before = got("where").length;
  h.ask.cancel("test");
  await until(() => got("where").length > before, 2000);
  assert.deepStrictEqual(blip, [true], "not until his page says he is home");
  h.ipc.emit("guide:blip", { sender: cardWin.webContents }, "home");
  assert.deepStrictEqual(blip, [true, false]);
});

test("split, the whole Blip: his page never says he is home (it crashed, an old page): the app hands him back anyway", async () => {
  const blip = [];
  const h = harness({ split: true, mute: true, pillBlip: () => ({ x: WORK.x + 700, y: WORK.y + WORK.height - 20 }), blipAway: (on) => blip.push(on),
    knobs: { "desktop.agent.thread": false, "desktop.guide.foldMs": 0, "desktop.guide.homeMaxMs": 500 } });
  await h.ask.tap();
  const cardWin = h.windows.find((w) => w.query && w.query.layer === "card");
  h.ipc.emit("guide:blip", { sender: cardWin.webContents }, "out");
  h.ask.cancel("test");
  await until(() => blip.length === 2, 3000);
  assert.deepStrictEqual(blip, [true, false]);
});

// ---- one Blip at a time ------------------------------------------------------------------------------------------------
// The card's window has him from his page's "out" until its "home"; the pill, the rest of the time. Given back while the card
// still had him, there were two on the screen: the one talking, and one at the foot of the screen beside it.

/** The whole Blip in the card's window, up and drawn, with the pill's told in `blip` ([away, held] each time). */
async function withBlip(opts = {}) {
  const blip = [];
  const h = harness(Object.assign({ split: true, mute: true, pillBlip: () => ({ x: WORK.x + 700, y: WORK.y + WORK.height - 20 }),
    blipAway: (on, o) => blip.push([on, !!(o && o.held)]) }, opts, { knobs: Object.assign({ "desktop.guide.foldMs": 0, "desktop.guide.homeMaxMs": 60000 }, opts.knobs) }));
  await h.ask.tap();
  const cardWin = () => h.windows.filter((w) => w.query && w.query.layer === "card").at(-1);
  const says = (what) => h.ipc.emit("guide:blip", { sender: cardWin().webContents }, what);
  says("out");
  assert.deepStrictEqual(blip, [[true, true]], "the pill has let go of him");
  const got = (type) => (cardWin().got || []).filter((m) => m.type === type);
  return { h, blip, cardWin, says, got };
}

test("one Blip: a conversation's next questions leave him in the card, and the pill gets him back once, at its end", async () => {
  const { h, blip, says, got } = await withBlip({ steps: TWO_ANSWERS, mute: false });
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.starts() === 2);
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.starts() === 3);
  assert.ok(got("show").length >= 2, "each question shows its card again");
  // (His page says it again at every show, for an app that gave him back: it changes nothing here.)
  says("out");
  assert.deepStrictEqual(blip, [[true, true]], "the pill was told nothing more");
  h.ask.cancel("test");
  await until(() => got("hide").length);
  assert.deepStrictEqual(blip, [[true, true]], "not until he is home");
  says("home");
  assert.deepStrictEqual(blip, [[true, true], [false, false]]);
});

test("one Blip: nothing was heard, and the card that says so keeps him", async () => {
  const { h, blip, says } = await withBlip();
  h.ask.audioIn({ session: h.lastSession(), data: null });
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "error"));
  assert.deepStrictEqual(blip, [[true, true]]);
  h.ask.cancel("test");
  says("home");
  assert.deepStrictEqual(blip, [[true, true], [false, false]]);
});

test("one Blip: a new question while he walks home keeps him in the card", async () => {
  const { h, blip, says } = await withBlip();
  h.ask.cancel("test");
  await sleep(10);
  await h.ask.tap();
  // What the walk's end would have said comes late: he is at the card again.
  says("home");
  assert.deepStrictEqual(blip, [[true, true]]);
  h.ask.cancel("test");
  says("home");
  assert.deepStrictEqual(blip, [[true, true], [false, false]]);
});

test("one Blip: a dictation started while he walks home finds him at the pill, and at the text box from there", async () => {
  const { h, blip, says, got } = await withBlip();
  h.ask.cancel("test");
  await until(() => got("hide").length);
  h.ask.dictationStarts();
  assert.strictEqual(got("home").length, 1, "his page is told he is home: nothing of him is left in the card");
  assert.deepStrictEqual(blip, [[true, true], [false, false]]);
  h.ask.peek(CARET, FIELD, "listening");
  assert.deepStrictEqual(blip, [[true, true], [false, false], [true, false]], "lent to the text box");
  // The walk's end, said late: he is over the text box now, and stays there.
  says("home");
  assert.deepStrictEqual(blip.length, 3);
  h.ask.unpeek();
  await until(() => blip.length === 4, 2000);
  assert.deepStrictEqual(blip.at(-1), [false, false]);
});

test("one Blip: a dictation puts away a question that is still listening, as it always has", async () => {
  const { h, blip } = await withBlip({ knobs: { "desktop.agent.thread": false } });
  assert.ok(h.ask.active());
  h.ask.dictationStarts();
  assert.strictEqual(h.ask.active(), false);
  assert.strictEqual(h.ask.shown(), false);
  assert.deepStrictEqual(blip, [[true, true], [false, false]]);
});

test("one Blip: the card's page gone, the pill has him at once; the screen's marks gone, the card keeps nothing of him either", async () => {
  for (const layer of ["card", "marks"]) {
    const { h, blip, says } = await withBlip();
    const w = h.windows.find((x) => x.query && x.query.layer === layer);
    w.wc["render-process-gone"]();
    // (With the marks gone only, he walks home from the card as always: its page says when.)
    if (layer === "marks") says("home");
    assert.deepStrictEqual(blip, [[true, true], [false, false]], layer);
    assert.strictEqual(h.ask.shown(), false);
  }
});

test("one Blip: a long dictation keeps saying he is at the text box, before the pill draws him again by itself", async () => {
  const away = [];
  const h = harness({ pillBlip: () => ({ x: WORK.x + 700, y: WORK.y + 600 }), blipAway: (v) => away.push(v), knobs: { "desktop.pill.blipAwayMaxMs": 90 } });
  h.ask.peek(CARET, FIELD, "listening");
  h.ask.peek(CARET, FIELD, "listening");
  assert.deepStrictEqual(away, [true], "not at every caret");
  await sleep(45);
  h.ask.peek(CARET, FIELD, "listening");
  assert.deepStrictEqual(away, [true, true]);
  h.ask.unpeek();
  await until(() => away.length === 3, 2000);
  assert.deepStrictEqual(away, [true, true, false]);
});

test("notes from Ask's pages to another of ours, and back: plain and small, passed on, read by nobody in between", async () => {
  const notes = [];
  const h = harness({ split: true, mute: true, note: (from, to, data) => notes.push({ from, to, data }) });
  await h.ask.tap();
  const cardWin = h.windows.find((w) => w.query && w.query.layer === "card");
  h.ipc.emit("guide:note", { sender: cardWin.webContents }, "pill", { wave: 1 });
  h.ipc.emit("guide:note", { sender: {} }, "pill", { wave: 2 });
  h.ipc.emit("guide:note", { sender: cardWin.webContents }, "surface:hint", { big: "x".repeat(5000) });
  assert.deepStrictEqual(notes, [{ from: "guide", to: "pill", data: { wave: 1 } }]);
  h.ask.note("surface:hint", { hi: true });
  await until(() => (cardWin.got || []).some((m) => m.type === "note" && m.from === "surface:hint" && m.data && m.data.hi === true), 1500);
});

test("split: two windows, each told its half; the screen's marks to one, the card and Blip to the other", async () => {
  const { h, overlay, cardWin, blip } = await splitRun();
  assert.ok(overlay && cardWin, "an overlay and the card's own window");
  assert.strictEqual(h.windows.length, 2);
  assert.strictEqual(cardWin.needs, "tailzuGuide.pageQueryOk", "a bundle is used for it only where this app serves a page with its query");
  const types = (w) => (w.got || []).map((m) => m.type);
  assert.ok(types(overlay).includes("point"), "the ring is drawn over the screen");
  assert.ok(!types(cardWin).includes("point"));
  // The pen's marks too, and what wipes them.
  h.deps().guide.draw({ kind: "circle", frame: [700, 20, 80, 30] });
  h.deps().guide.clear();
  for (const t of ["draw", "clear"]) {
    assert.ok(types(overlay).includes(t), `${t} to the overlay`);
    assert.ok(!types(cardWin).includes(t), `${t} not to the card's window`);
  }
  for (const t of ["say", "voice", "state"]) {
    assert.ok(types(cardWin).includes(t), `${t} to the card's window`);
    assert.ok(!types(overlay).includes(t), `${t} not to the overlay`);
  }
  assert.ok(types(overlay).includes("show") && types(cardWin).includes("show"), "both hear the question show");
  assert.ok(cardWin.visible, "the card's window is up");
  assert.deepStrictEqual(blip, [true], "the pill's own Blip steps aside: this one is up over the pill");
  // The overlay takes no click, ever.
  assert.ok(overlay.ignore.every(([v]) => v === true));
});

test("split: what the card's window draws is its shape; only its own page says so, and nothing is never the whole window", async () => {
  const { h, overlay, cardWin } = await splitRun();
  h.ipc.emit("guide:shape", { sender: cardWin.webContents }, [{ x: 10, y: 400, w: 360, h: 120 }, { x: 150, y: 520, w: 134, h: 96 }]);
  assert.deepStrictEqual(cardWin.shapes.at(-1), [{ x: 10, y: 400, width: 360, height: 120 }, { x: 150, y: 520, width: 134, height: 96 }]);
  h.ipc.emit("guide:shape", { sender: cardWin.webContents }, []);
  assert.deepStrictEqual(cardWin.shapes.at(-1), [{ x: 0, y: 0, width: 1, height: 1 }], "an empty shape would be all of it again");
  const before = cardWin.shapes.length;
  h.ipc.emit("guide:shape", { sender: overlay.webContents }, [{ x: 0, y: 0, w: 900, h: 900 }]);
  h.ipc.emit("guide:shape", { sender: {} }, [{ x: 0, y: 0, w: 900, h: 900 }]);
  assert.strictEqual(cardWin.shapes.length, before, "no other window shapes it");
  // It is never made click-through where shapes are offered.
  assert.ok(!cardWin.ignore.some(([v]) => v === true));
});

test("split: a press on Blip opens the card; the card's ✕, speaker and buttons answer from its own window", async () => {
  const { h, cardWin } = await splitRun({ knobs: { "desktop.agent.thread": false, "desktop.agent.doneMs": 60000 } });
  assert.strictEqual(h.ask.cardClosed(), true);
  h.ipc.emit("guide:openCard", { sender: cardWin.webContents });
  assert.ok(cardWin.got.some((m) => m.type === "card"), "Blip opens it");
  assert.strictEqual(h.ask.cardClosed(), false);
  // The speaker button.
  h.ipc.emit("guide:voice", { sender: cardWin.webContents });
  assert.ok(h.sent.some((m) => m.type === "voiceOff"), "the speaker answered");
  // The ✕.
  h.ipc.emit("guide:dismiss", { sender: cardWin.webContents });
  assert.ok(h.sent.some((m) => m.type === "hide"), "the ✕ put it away");
});

test("split: a risky action's Do it is answered from the card's window", async () => {
  const h = harness({ split: true, mute: true, steps: RISKY, knobs: { "desktop.agent.confirmTapMs": 40 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.types().includes("confirm"));
  const cardWin = h.windows.find((w) => w.query && w.query.layer === "card");
  h.ipc.emit("guide:confirm", { sender: cardWin.webContents }, true);
  await until(() => h.actions.length > 0);
  assert.deepStrictEqual(h.actions[0], ["press", "e2"]);
});

test("split: on a Mac, with no shapes, the card's window lets clicks through except where its page says the pointer is on it", async () => {
  const { h, cardWin } = await splitRun({ platform: "darwin" });
  assert.deepStrictEqual(cardWin.ignore[0], [true, { forward: true }], "through, until the pointer is on Blip or the card");
  h.ipc.emit("guide:mouse", { sender: cardWin.webContents }, true);
  assert.deepStrictEqual(cardWin.ignore.at(-1), [false, { forward: true }]);
  h.ipc.emit("guide:mouse", { sender: cardWin.webContents }, false);
  assert.deepStrictEqual(cardWin.ignore.at(-1), [true, { forward: true }]);
});

test("split, the peeking Blip: the card's window goes after the fold, and the pill has its Blip back", async () => {
  // (The whole of him is taken home by his own page: "split, the whole Blip" above.)
  const { h, cardWin, blip } = await splitRun({ knobs: { "desktop.agent.thread": false, "desktop.guide.foldMs": 0, "desktop.guide.body": false } });
  h.ask.cancel("test");
  await until(() => !cardWin.visible, 1500);
  assert.deepStrictEqual(blip, [true, false]);
});

test("split: turned on while the app runs, the next question has the card's own window (the old one is thrown away)", async () => {
  const h = harness({ split: true, mute: true, knobs: { "desktop.guide.companion": false, "desktop.agent.thread": false, "desktop.guide.foldMs": 0 } });
  await h.ask.tap();
  h.ask.audioIn({ session: h.lastSession(), data: new Uint8Array([1]).buffer });
  await until(() => h.sent.some((m) => m.type === "state" && m.state === "done"));
  assert.ok(!h.windows.some((w) => w.query && w.query.layer), "docked: one window, no layers");
  const docked = h.windows[0];
  h.ask.cancel("test");
  await sleep(300);
  h.knobs["desktop.guide.companion"] = true;
  await h.ask.tap();
  await until(() => h.windows.some((w) => w.query && w.query.layer === "card"), 1500);
  assert.ok(docked.destroyed, "the docked window went");
  assert.ok(h.windows.find((w) => w.query && w.query.layer === "card").visible, "the card's own window is up");
});

test("split, the peeking Blip: he and the card stand where they cover least, and stay put for a small gain", async () => {
  // (The whole of him is told what each spot covers and his page chooses: "split, the whole Blip" above.)
  const { h, cardWin } = await splitRun({ knobs: { "desktop.agent.thread": false, "desktop.agent.doneMs": 60000, "desktop.guide.spotPointer": 0, "desktop.guide.body": false } });
  // Where it was made, or last put (the fake window keeps what it was made with in `o`).
  const at = () => { const b = cardWin.bounds || cardWin.o; return { cx: b.x + b.width / 2, bottom: b.y + b.height }; };
  // Little on the screen: the bottom right, on the work area's floor.
  assert.ok(at().cx > WORK.x + WORK.width / 2, "on the right");
  assert.ok(Math.abs(at().bottom - (WORK.y + WORK.height - 12)) <= 1, "on the floor of the work area");
  // A window's text all over the bottom right: they go where there is none.
  const busy = [];
  for (let y = WORK.y + WORK.height - 500; y < WORK.y + WORK.height; y += 24) busy.push({ frame: [WORK.x + WORK.width - 520, y, 500, 18], kind: "text" });
  h.deps().guide.busy(busy);
  await until(() => at().cx < WORK.x + WORK.width - 400, 1000);
  const moved = at();
  // A little text where they are now is not worth a move.
  h.deps().guide.busy(busy.concat([{ frame: [moved.cx - 20, moved.bottom - 30, 40, 10], kind: "text" }]));
  await sleep(250);
  assert.deepStrictEqual(at(), moved, "they stay");
  // The answer's ring where they stand: they move clear of it.
  h.deps().guide.point([moved.cx - 30, moved.bottom - 60, 60, 40], "Export");
  await until(() => at().cx !== moved.cx || at().bottom !== moved.bottom, 1000);
});

test("the log (ask.log): what started a question, and a page that never took Blip from the pill, asked what it was doing", async () => {
  const lines = [];
  const h = harness({ split: true, mute: true, pillBlip: () => ({ x: WORK.x + 700, y: WORK.y + WORK.height - 20 }), blipAway: () => {},
    diag: (l) => lines.push(l), knobs: { "desktop.agent.thread": false, "desktop.guide.outCheckMs": 1000 } });
  await h.ask.tap({ why: "Alt twice" });
  assert.ok(lines.some((l) => /^tap from Alt twice/.test(l)), lines.join(" | "));
  assert.ok(lines.some((l) => /^show listening.*whole-blip/.test(l)), lines.join(" | "));
  await until(() => lines.some((l) => /blip still in the pill/.test(l)), 3000);
  // Taken in time: said so, and no complaint.
  const h2lines = [];
  const h2 = harness({ split: true, mute: true, pillBlip: () => ({ x: WORK.x + 700, y: WORK.y + WORK.height - 20 }), blipAway: () => {},
    diag: (l) => h2lines.push(l), knobs: { "desktop.agent.thread": false, "desktop.guide.outCheckMs": 1000 } });
  await h2.ask.tap();
  const cardWin = h2.windows.find((w) => w.query && w.query.layer === "card");
  h2.ipc.emit("guide:blip", { sender: cardWin.webContents }, "out");
  await sleep(1300);
  assert.ok(h2lines.some((l) => /^blip out \d+ ms after the question$/.test(l)), h2lines.join(" | "));
  assert.ok(!h2lines.some((l) => /still in the pill/.test(l)));
  h.ask.cancel("test over"); h2.ask.cancel("test over");
});
