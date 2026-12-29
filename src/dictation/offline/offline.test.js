// node --test
//
// Dictation with no internet, from the main process: the models fetched ahead, a recording written in the hidden window, and the window
// and its memory let go. The window is played here; the engine itself is Vosk's.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { makeModelStore } = require("../wake/model.js");
const { createOffline } = require("./offline.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 1500) { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error("timed out"); await sleep(3); } }
const EN = { lang: "en", id: "https://m.test/en", url: "https://m.test/en" }, HI = { lang: "hi", id: "https://m.test/hi", url: "https://m.test/hi" };

/** `hears(job)` answers a job as the window would; undefined and it never does. */
function rig(o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "offline-"));
  const on = {}, jobs = [], wins = [], fetched = [];
  let wanted = o.wanted || [EN, HI];
  class Win {
    constructor(opts) {
      this.opts = opts; this.gone = false; this.on = {}; wins.push(this);
      this.webContents = { on: (ev, f) => { this.on[ev] = f; }, once() {}, isLoading: () => false, session: { clearStorageData: async () => { this.cleared = true; } },
        send: (ch, job) => {
          jobs.push(job);
          const readings = job.pcm ? (o.hears || (() => []))(job) : [];
          if (readings !== undefined) setImmediate(() => on["offline:done"]({ sender: this.webContents }, { id: job.id, readings, error: o.error || "" }));
        } };
    }
    loadFile(f) { this.file = f; }
    isDestroyed() { return this.gone; }
    destroy() { this.gone = true; }
  }
  const store = makeModelStore({ dir, keep: () => wanted.map((m) => m.url), fetch: async (u) => {
    fetched.push(u);
    if (o.fetch) return o.fetch(u);
    return { ok: true, status: 200, arrayBuffer: async () => zlib.gzipSync(Buffer.from(u)) };
  } });
  const off = createOffline({ BrowserWindow: Win, ipcMain: { on: (ch, f) => { on[ch] = f; }, handle: (ch, f) => { on[ch] = f; } }, webPrefs: (x) => x || {}, hardenWindow() {}, store, wanted: () => wanted, log() {} });
  return { off, on, jobs, wins, fetched, dir, files: () => (fs.existsSync(dir) ? fs.readdirSync(dir).length : 0), want: (w) => { wanted = w; } };
}
const sound = (s) => new Int16Array(16000 * s).fill(500);
const say = (lang, text, conf) => ({ lang, parts: [{ text, conf, start: 0, end: 2 }] });

test("off until it is turned on; then the models are fetched once, and off again they go", async () => {
  const r = rig();
  r.off.sync(false);
  assert.strictEqual(await r.off.write(sound(1)), null);
  assert.deepStrictEqual([r.fetched.length, r.wins.length], [0, 0]);
  r.off.sync(true);
  assert.strictEqual(r.off.state().phase, "downloading");
  await until(() => r.off.state().phase === "ready");
  r.off.sync(true); r.off.sync(true);
  assert.deepStrictEqual([r.fetched.length, r.files(), r.off.state().ready], [2, 2, true]);
  r.off.sync(false);
  assert.deepStrictEqual([r.files(), r.off.state().ready], [0, false]);
});

test("switched off while a model is on its way: it does not stay", async () => {
  let go;
  const r = rig({ wanted: [EN], fetch: () => new Promise((res) => { go = () => res({ ok: true, status: 200, arrayBuffer: async () => zlib.gzipSync(Buffer.from("m")) }); }) });
  r.off.sync(true);
  await until(() => go);
  r.off.sync(false);
  go();
  await sleep(30);
  assert.deepStrictEqual([r.files(), r.off.state().phase], [0, "off"]);
});

test("a download that fails is said, and not tried again at every tick", async () => {
  const r = rig({ fetch: async () => ({ ok: false, status: 503 }) });
  r.off.sync(true);
  await until(() => r.off.state().phase === "error");
  for (let i = 0; i < 5; i++) r.off.sync(true);
  await sleep(10);
  assert.strictEqual(r.fetched.length, 1);
  assert.match(r.off.state().error, /503/);
});

test("the words are the surer language's, in sentences; nothing said is nothing", async () => {
  let hears = () => [say("en", "year girl meeting", 0.7), say("hi", "यार कल मीटिंग है", 0.95)];
  const r = rig({ hears: (j) => hears(j) });
  r.off.sync(true);
  await until(() => r.off.state().ready && r.off.state().phase === "ready");
  assert.deepStrictEqual(await r.off.write(sound(2)), { text: "यार कल मीटिंग है।" });
  assert.strictEqual(r.jobs[0].pcm.byteLength, 64000);
  hears = () => [{ lang: "en", parts: [] }, { lang: "hi", parts: [] }];
  assert.deepStrictEqual(await r.off.write(sound(2)), { text: "" });
  assert.strictEqual(r.wins.length, 1, "one window for both");
  assert.strictEqual(r.wins[0].opts.webPreferences.partition, "offline", "nothing of it kept on the disk");
  r.off.close();
  assert.deepStrictEqual([r.wins[0].gone, r.wins[0].cleared], [true, true]);
});

test("an engine that failed, or a window that stopped, is null: the recorder then says it could not write", async () => {
  const bad = rig({ error: "out of memory" });
  bad.off.sync(true);
  await until(() => bad.off.state().phase === "ready");
  assert.strictEqual(await bad.off.write(sound(1)), null);
  bad.off.close();
  const gone = rig({ hears: () => undefined });
  gone.off.sync(true);
  await until(() => gone.off.state().phase === "ready");
  const w = gone.off.write(sound(1));
  await until(() => gone.wins.length === 1);
  gone.wins[0].on["render-process-gone"]();
  assert.strictEqual(await w, null);
});

test("a model goes only to the writer's own window, and only one that is wanted", async () => {
  const r = rig({ wanted: [EN], hears: () => [say("en", "hello", 1)] });
  r.off.sync(true);
  await until(() => r.off.state().phase === "ready");
  await r.off.write(sound(1));
  const own = { sender: r.wins[0].webContents };
  assert.ok(r.on["offline:model"](own, EN.id).length);
  assert.strictEqual(r.on["offline:model"]({ sender: {} }, EN.id), null);
  assert.strictEqual(r.on["offline:model"](own, HI.id), null);
  assert.strictEqual(r.on["offline:model"](own, "/etc/passwd"), null);
  r.off.close();
});

test("another language is another download, and the one left behind goes", async () => {
  const r = rig({ wanted: [EN] });
  r.off.sync(true);
  await until(() => r.off.state().phase === "ready");
  r.want([EN, HI]);
  r.off.sync(true);
  await until(() => r.fetched.length === 2 && r.off.state().phase === "ready");
  assert.strictEqual(r.files(), 2, "the first stays beside it");
  r.want([{ ...HI, url: "https://m.test/hi2" }]);
  r.off.sync(true);
  await until(() => r.fetched.length === 3 && r.off.state().phase === "ready");
  assert.strictEqual(r.files(), 1);
});
