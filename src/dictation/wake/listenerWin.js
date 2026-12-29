/**
 * THE WAKE LISTENER'S WINDOW, FROM THE MAIN PROCESS: when the microphone is open for it, and what a call it hears does.
 *
 * The listening is listener.js, in a hidden window of its own; what counts as a call is calling.js; whether a call
 * starts anything is wake.js. This holds them together:
 *
 *   const l = createWakeListener({ BrowserWindow, ipcMain, webPrefs, hardenWindow, models, names, log,
 *                                  onCall, onSpeech });
 *   l.sync(want)   called on a clock by the main process: true while listening is allowed right now (the person's switch
 *                  on and nothing else holding the microphone), false otherwise. Only a change does anything.
 *   l.off()        the person's switch went off, or a sign-out: the window and its model go, and the memory with them.
 *   l.tail(until)  what was said from the last call on, up to `until` (the wall clock): { pcm, rate, call }, or null. The
 *                  listener is kept open for it (hold) while the question opens its own microphone, a few seconds at most.
 *   l.state()      { want, phase, error } for the tray and the log.
 *
 * The window has a session of its own that lives in memory only (partition "wake", no "persist:"), so the speech
 * engine's own store of the unpacked model is never written to the disk, and nothing of it is left behind.
 * The model file itself is models.js's, under the app's data folder, fetched once.
 */
const fs = require("fs");
const { makeCalling } = require("./calling.js");
const { num, str, list, obj } = require("../../../knobs.js");

function createWakeListener(deps) {
  const d = deps || {};
  const log = (line) => { try { if (typeof d.log === "function") d.log(line); } catch { /* never stops listening */ } };

  let win = null;
  let want = false;        // what the clock last asked for
  let running = false;     // whether the window was told to listen
  let phase = "off";       // off · downloading · loading · listening · idle · error
  let error = "";
  let preparing = null;    // the model download, while it runs
  let modelPath = null;
  let failedAt = 0;        // the last failure, so a broken download is not retried every second
  let calling = null;
  let callingKey = "";
  // The last call that counted, on the recognizer's clock (seconds): where it began and where it ended.
  let call = null;
  let holdUntil = 0;       // the microphone stays open until then for the question's first words (hold)
  let asked = 0;
  const tails = new Map();   // id → what to do with the audio asked for

  /**
   * The phrases and scores, the server's (desktop.wake.*), and the names it answers to; made again when they change.
   * The fallbacks are calling.js's DEFAULTS, written out here so the knob manifest carries them (calling.test.js checks
   * the two say the same).
   */
  function callingNow() {
    const o = {
      names: typeof d.names === "function" ? d.names() : [],
      sounds: list("desktop.wake.sounds", ["x zero", "ex zero", "x oh", "ex oh", "x o", "x you", "x bot", "x zero bot", "blip", "blip bot", "tail zoo"]),
      greetings: list("desktop.wake.greetings", ["hey", "hi", "hello", "ok", "okay", "yo", "oi", "excuse me", "listen", "hey there", "hello there"]),
      addresses: list("desktop.wake.addresses", ["buddy", "bot", "robot", "assistant", "friend", "mate", "dude", "boss", "computer", "helper"]),
      summons: list("desktop.wake.summons", ["are you there", "you there", "are you listening", "wake up", "i need you", "i need your help", "need your help", "can you help me", "could you help me", "help me", "help me out", "come here", "i have a question", "quick question", "got a minute", "listen up", "where are you"]),
      scores: obj("desktop.wake.scores", { name: 0.95, address: 0.8, summons: 0.7, greeting: 0.35, mention: 0.4 }),
      pauseS: num("desktop.wake.pauseS", 0.35),
    };
    const key = JSON.stringify(o);
    if (!calling || key !== callingKey) { calling = makeCalling(o); callingKey = key; }
    return calling;
  }

  const from = (e) => !!win && !win.isDestroyed() && e && e.sender === win.webContents;

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    win = new d.BrowserWindow({
      show: false, focusable: false, skipTaskbar: true,
      // Audio is fed to the engine on the audio thread's clock, but its results come back on timers, which a hidden
      // window would run once a second.
      webPreferences: d.webPrefs({ backgroundThrottling: false, partition: "wake" }),
    });
    if (typeof d.hardenWindow === "function") d.hardenWindow(win);
    const w = win;
    w.webContents.on("render-process-gone", () => {
      if (win !== w) return;
      win = null; running = false; phase = "error"; error = "the listener stopped"; failedAt = Date.now();
      try { w.destroy(); } catch { /* already gone */ }
      log("listener window gone; it is made again on the next tick");
    });
    // Named whole, as the app's other pages are (relative to the app's root).
    if (d.page) w.loadFile(d.page);
    else w.loadFile("src/dictation/wake/listener.html");
    return w;
  }

  function send(payload) {
    const w = ensureWindow();
    const wc = w.webContents;
    if (typeof wc.isLoading === "function" && wc.isLoading()) wc.once("did-finish-load", () => { if (!w.isDestroyed()) wc.send("listener:run", payload); });
    else wc.send("listener:run", payload);
  }

  function run(on) {
    running = on;
    send(on
      ? { run: true, grammar: callingNow().grammar(), constraints: obj("desktop.wake.constraints", {}) }
      : { run: false });
  }

  /** The model on the disk, downloaded first if it is not. The server names it; another name is another download. */
  function prepare() {
    const url = str("desktop.wake.model", "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz");
    const have = d.models.cached(url);
    if (have) { modelPath = have; return Promise.resolve(have); }
    if (preparing) return preparing;
    phase = "downloading";
    log("downloading the speech model");
    preparing = d.models.ensure(url)
      .then((p) => { modelPath = p; return p; })
      .catch((e) => { phase = "error"; error = String(e && e.message || e); failedAt = Date.now(); log(`model: ${error}`); return null; })
      .finally(() => { preparing = null; });
    return preparing;
  }

  function onHeard(v) {
    if (!running || !v || typeof v !== "object") return;
    // Kept open only for the question's first words: what it hears now is the question, not another call.
    if (holdUntil) return;
    const c = callingNow();
    const fed = Number(v.fed) || 0;
    if (typeof v.partial === "string") {
      const s = c.scorePartial(v.partial);
      if (s.score > 0) {
        report(s, "partial");
        // A partial has no word timings: the recognizer says a word about a third of a second after it was said.
        const end = Math.max(0, fed - num("desktop.wake.partialLagS", 0.3));
        call = { from: Math.max(0, end - 0.45 * s.phrase.split(" ").length), end };
        d.onCall(s);
      }
      // Anything else they say confirms a call that is waiting for them to go on (wake.js decides; alone it is nothing).
      else d.onSpeech();
      return;
    }
    if (v.final && typeof v.final === "object") {
      const s = c.score(v.final);
      if (s.score <= 0) { d.onSpeech(); return; }
      report(s, "final");
      if (Number.isFinite(s.end)) call = { from: Math.max(0, s.start - 0.1), end: s.end };
      else call = { from: Math.max(0, fed - 2), end: fed };
      // They went on talking in the same breath: that is the speech a likely call waits for.
      Promise.resolve(d.onCall(s)).then((r) => { if (r === "waiting" && s.rest > 0) d.onSpeech(); });
    }
  }

  /** The phrase only, never anything around it: the recognizer has nothing else to say, and the log keeps nothing else. */
  function report(s, how) { log(`heard "${s.phrase}" (${s.kind}, ${s.score}, ${how})`); }

  d.ipcMain.handle("listener:model", (e) => {
    if (!from(e) || !modelPath) return null;
    try { return fs.readFileSync(modelPath); } catch (err) { log(`model unreadable: ${err.message}`); return null; }
  });
  d.ipcMain.on("listener:heard", (e, v) => { if (from(e)) onHeard(v); });
  d.ipcMain.on("listener:tail", (e, v) => {
    if (!from(e) || !v || typeof v !== "object") return;
    const go = tails.get(v.id);
    tails.delete(v.id);
    if (go) go(v.pcm && v.pcm.byteLength ? { pcm: v.pcm, rate: Number(v.rate) || 16000, call: Number(v.call) || 0 } : null);
  });
  d.ipcMain.on("listener:status", (e, v) => {
    if (!from(e) || !v || typeof v !== "object") return;
    const st = String(v.state || "");
    // The microphone went away: opened again on the next tick, not a minute later.
    if (st === "lost") { log(`listener: ${String(v.error || "").slice(0, 200)}; opening it again`); running = false; phase = "idle"; return; }
    if (st === "error") { error = String(v.error || "").slice(0, 300); phase = "error"; failedAt = Date.now(); running = false; log(`listener: ${error}`); }
    else if (st === "listening" || st === "loading" || st === "idle") { phase = st; if (st === "listening") error = ""; }
  });

  return {
    sync(next) {
      want = !!next;
      // The question's own microphone is opening: this one is still giving it its first words.
      if (holdUntil && Date.now() < holdUntil) return;
      holdUntil = 0;
      if (!want) { if (running) run(false); return; }
      if (running) return;
      // After a failure, wait before trying again (desktop.wake.retryAfterMs), rather than every tick.
      if (failedAt && Date.now() - failedAt < num("desktop.wake.retryAfterMs", 15000)) return;
      failedAt = 0;
      if (modelPath && fs.existsSync(modelPath)) { run(true); return; }
      void prepare().then((p) => { if (p && want && !running) run(true); });
    },
    /** A call started a question: keep the microphone until its first words have been taken (tail), or this long. */
    hold(ms) { if (running) holdUntil = Date.now() + ms; },
    /** What was said from the call on, up to `until`; the microphone is let go of once it has been given. */
    tail(until) {
      const c = call; call = null;
      if (!running || !c || !win || win.isDestroyed()) { holdUntil = 0; return Promise.resolve(null); }
      const id = ++asked;
      return new Promise((resolve) => {
        const t = setTimeout(() => { if (tails.delete(id)) resolve(null); }, 1200);
        tails.set(id, (r) => { clearTimeout(t); resolve(r); });
        win.webContents.send("listener:tail", { id, from: c.from, callEnd: c.end, until });
      }).then((r) => { holdUntil = 0; if (!want && running) run(false); return r; });
    },
    off() {
      holdUntil = 0; call = null;
      want = false; running = false; phase = "off"; error = "";
      if (win && !win.isDestroyed()) { try { win.destroy(); } catch { /* gone */ } }
      win = null;
    },
    /** What was said without the call it opened with ("" when that was all of it). */
    dropCall(text) { return callingNow().dropCall(text); },
    state() { return { want, running, phase, error }; },
  };
}

/** The model a listener uses until the server names another: Vosk's small US English model, as the browser engine reads it. */
const DEFAULT_MODEL = "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz";

module.exports = { createWakeListener, DEFAULT_MODEL };
