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

  /**
   * The phrases and scores, the server's (desktop.wake.*), and the names it answers to; made again when they change.
   * The fallbacks are calling.js's DEFAULTS, written out here so the knob manifest carries them (calling.test.js checks
   * the two say the same).
   */
  function callingNow() {
    const o = {
      names: typeof d.names === "function" ? d.names() : [],
      sounds: list("desktop.wake.sounds", ["x zero", "ex zero", "x oh", "ex oh", "x o", "blip", "tail zoo"]),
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
    const c = callingNow();
    if (typeof v.partial === "string") {
      const s = c.scorePartial(v.partial);
      if (s.score > 0) { report(s, "partial"); d.onCall(s); }
      // Anything else they say confirms a call that is waiting for them to go on (wake.js decides; alone it is nothing).
      else d.onSpeech();
      return;
    }
    if (v.final && typeof v.final === "object") {
      const s = c.score(v.final);
      if (s.score <= 0) { d.onSpeech(); return; }
      report(s, "final");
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
  d.ipcMain.on("listener:status", (e, v) => {
    if (!from(e) || !v || typeof v !== "object") return;
    const st = String(v.state || "");
    if (st === "error") { error = String(v.error || "").slice(0, 300); phase = "error"; failedAt = Date.now(); running = false; log(`listener: ${error}`); }
    else if (st === "listening" || st === "loading" || st === "idle") { phase = st; if (st === "listening") error = ""; }
  });

  return {
    sync(next) {
      want = !!next;
      if (!want) { if (running) run(false); return; }
      if (running) return;
      // After a failure, wait before trying again (desktop.wake.retryMs), rather than every tick.
      if (failedAt && Date.now() - failedAt < num("desktop.wake.retryMs", 60000)) return;
      failedAt = 0;
      if (modelPath && fs.existsSync(modelPath)) { run(true); return; }
      void prepare().then((p) => { if (p && want && !running) run(true); });
    },
    off() {
      want = false; running = false; phase = "off"; error = "";
      if (win && !win.isDestroyed()) { try { win.destroy(); } catch { /* gone */ } }
      win = null;
    },
    state() { return { want, running, phase, error }; },
  };
}

/** The model a listener uses until the server names another: Vosk's small US English model, as the browser engine reads it. */
const DEFAULT_MODEL = "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz";

module.exports = { createWakeListener, DEFAULT_MODEL };
