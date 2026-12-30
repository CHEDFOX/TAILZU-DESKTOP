/**
 * DICTATION WITH NO INTERNET: what was said, written on this computer.
 *
 * The server writes far better than a computer can alone, so it always goes first. When it cannot be reached, the recorder
 * (recorder/offline.js) hands the recording here, and a speech engine in a hidden window (writer.js, the same engine that hears "hey Blip")
 * writes the words. They are plain: what was said, in sentences, with nothing polished. Nothing leaves this computer.
 *
 *   const o = createOffline({ BrowserWindow, ipcMain, webPrefs, hardenWindow, store, wanted, log });
 *   o.sync(on)      called on a clock by the main process: on, the models are downloaded ahead, while there is internet; off, they go
 *   o.warm()        a dictation began with no internet: the models are loaded while the person talks
 *   o.write(pcm)    16 kHz 16-bit samples -> { text }, "" when nothing was said, or null when it could not write
 *   o.state()       { on, ready, phase, error } for the tray, the settings window and the log
 *
 * `wanted()` names the models (languages.js). They are big in memory, so the window goes `desktop.offline.idleMs` after its last job.
 */
const fs = require("fs");
const { num } = require("../../../knobs.js");
const { tidy, best } = require("./tidy.js");

const RATE = 16000;

function createOffline(deps) {
  const d = deps || {};
  const log = (line) => { try { if (typeof d.log === "function") d.log(line); } catch { /* never stops the writing */ } };

  let on = false;
  let phase = "off";        // off · downloading · ready · error
  let error = "";
  let failedAt = 0;
  let preparing = null;
  let win = null;
  let idle = null;
  let seq = 0;
  const jobs = new Map();   // id → what to do with its answer

  const wanted = () => { try { return d.wanted() || []; } catch { return []; } };
  const here = () => wanted().filter((m) => d.store.cached(m.url));
  const from = (e) => !!win && !win.isDestroyed() && e && e.sender === win.webContents;

  function answer(id, v) {
    const go = jobs.get(id);
    jobs.delete(id);
    if (go) go(v);
  }

  /** The window goes, its models with it, and the engine's own unpacked copies in the window's store. */
  function close() {
    clearTimeout(idle);
    const w = win;
    win = null;
    for (const id of [...jobs.keys()]) answer(id, null);
    if (!w || w.isDestroyed()) return;
    const store = w.webContents.session;
    try { w.destroy(); } catch { /* gone */ }
    try { if (store && store.clearStorageData) Promise.resolve(store.clearStorageData()).catch(() => {}); } catch { /* memory only: gone with the app */ }
  }

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    // A session of its own, in memory only, as the wake listener's: nothing of it is written to the disk.
    const w = win = new d.BrowserWindow({
      show: false, focusable: false, skipTaskbar: true,
      webPreferences: d.webPrefs({ backgroundThrottling: false, partition: "offline" }),
    });
    if (typeof d.hardenWindow === "function") d.hardenWindow(w);
    w.webContents.on("render-process-gone", () => { if (win === w) { log("the offline writer's window stopped"); close(); } });
    w.loadFile("src/dictation/offline/writer.html");
    return w;
  }

  /** One job for the window: what each model heard, or null when it did not answer in time. */
  function ask(pcm, models) {
    clearTimeout(idle);
    const w = ensureWindow(), id = ++seq;
    const job = { id, pcm: pcm ? pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) : null, models: models.map((m) => ({ id: m.id, lang: m.lang })) };
    return new Promise((resolve) => {
      const most = num("desktop.offline.timeoutMs", 60000) + (pcm ? (pcm.length / RATE) * 3000 : 0);
      const timer = setTimeout(() => { if (jobs.has(id)) { log("the offline writer did not answer"); close(); } }, most);
      jobs.set(id, (v) => { clearTimeout(timer); resolve(v); });
      const wc = w.webContents;
      const send = () => { if (!w.isDestroyed()) wc.send("offline:job", job); };
      if (typeof wc.isLoading === "function" && wc.isLoading()) wc.once("did-finish-load", send); else send();
    }).finally(() => {
      clearTimeout(idle);
      if (jobs.size) return;
      idle = setTimeout(close, num("desktop.offline.idleMs", 60000));
      if (idle.unref) idle.unref();
    });
  }

  d.ipcMain.handle("offline:model", (e, id) => {
    if (!from(e)) return null;
    // Only a model of the ones wanted now, named by its address: never a path.
    const m = here().find((x) => x.id === id);
    try { return m ? fs.readFileSync(d.store.cached(m.url)) : null; } catch (err) { log(`model unreadable: ${err.message}`); return null; }
  });
  d.ipcMain.on("offline:done", (e, v) => {
    if (!from(e) || !v || typeof v !== "object") return;
    if (v.error) log(`the engine: ${String(v.error).slice(0, 200)}`);
    const readings = (Array.isArray(v.readings) ? v.readings : []).map((r) => ({
      lang: String((r && r.lang) || ""),
      parts: (Array.isArray(r && r.parts) ? r.parts : []).map((p) => ({ text: String((p && p.text) || "").slice(0, 20000), conf: Number(p && p.conf) || 0, start: Number(p && p.start) || 0, end: Number(p && p.end) || 0 })),
    }));
    answer(v.id, readings.length ? readings : v.error ? null : []);
  });

  /** The models that are missing, fetched one after the other. */
  function prepare() {
    if (preparing) return;
    const missing = wanted().filter((m) => !d.store.cached(m.url));
    if (!missing.length) { phase = "ready"; error = ""; return; }
    if (failedAt && Date.now() - failedAt < num("desktop.offline.retryAfterMs", 300000)) return;
    phase = "downloading"; failedAt = 0;
    preparing = (async () => {
      for (const m of missing) await d.store.ensure(m.url);
      if (on) { phase = "ready"; error = ""; }
      log("offline dictation is ready");
    })().catch((err) => {
      failedAt = Date.now(); error = String((err && err.message) || err);
      if (on) phase = "error";
      log(`offline model: ${error}`);
    }).finally(() => {
      preparing = null;
      // Switched off while it was on its way: it does not stay.
      if (!on) d.store.clear();
    });
  }

  return {
    sync(next) {
      if (next) { on = true; prepare(); return; }
      if (!on && phase === "off") return;
      on = false; phase = "off"; error = ""; failedAt = 0;
      close();
      if (!preparing) d.store.clear();
    },
    warm() { if (on && here().length) void ask(null, here()); },
    async write(pcm) {
      const models = on ? here() : [];
      if (!models.length || !pcm || !pcm.length) return null;
      const readings = await ask(pcm, models);
      return readings ? { text: tidy(best(readings)) } : null;
    },
    state() { return { on, ready: on && here().length > 0, phase, error }; },
    close,
  };
}

module.exports = { createOffline };
