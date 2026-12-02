// The Store copy's self-update (storeUpdate.js), played with a fake clock, timers and Store.
const test = require("node:test");
const assert = require("node:assert");
const { createStoreUpdate, scriptFor, readAnswer, helperTemplate, MIN_GAP_MS } = require("./storeUpdate.js");

const MIN = 60_000, HOUR = 3_600_000;
const flush = () => new Promise((r) => setImmediate(r));

function rig(o = {}) {
  let t = 1_000_000_000, version = o.version || "0.4.1347";
  const timers = [];
  const runs = [], logs = [], restarts = [], told = [], readies = [];
  let state = o.state || {};
  const r = {
    store: o.store || { updates: 0, canSilent: true, download: "Completed", install: "Completed" },
    idle: 3600, busy: "",
  };
  const make = () => createStoreUpdate({
    isStore: () => o.isStore !== false,
    version: () => version,
    run: async (action, opts) => {
      runs.push([action, opts]);
      if (r.store.fail) return { ok: false, action, error: r.store.fail, hresult: "0x80073D54" };
      const base = { ok: true, action, updates: r.store.updates, canSilent: r.store.canSilent, version: version + ".0" };
      if (r.store.updates && r.store.next) base.next = r.store.next;
      if (!r.store.updates) return base;
      if (action === "request") return Object.assign(base, { state: r.store.request || "Completed" });
      if (!r.store.canSilent) return Object.assign(base, { state: "NotAllowed" });
      return Object.assign(base, { state: action === "install" ? r.store.install : r.store.download });
    },
    settings: () => Object.assign({}, o.settings),
    idleSeconds: () => r.idle,
    busy: async () => r.busy,
    loadState: () => JSON.parse(JSON.stringify(state)),
    saveState: (s) => { state = JSON.parse(JSON.stringify(s)); },
    restart: (x) => restarts.push(x),
    notAllowed: (v) => told.push(v),
    onReady: (v) => readies.push(v),
    log: (l) => logs.push(l),
    now: () => t,
    later: (f, ms) => { const h = { at: t + ms, f, done: false }; timers.push(h); return h; },
    cancel: (h) => { if (h) h.done = true; },
  });
  r.s = make();
  // A restart: the old process and its timers are gone.
  r.make = () => { for (const h of timers) h.done = true; r.s = make(); return r.s; };
  /** Moves the clock on, firing every timer that comes due, in order. */
  r.advance = async (ms) => {
    const end = t + ms;
    for (;;) {
      const due = timers.filter((h) => !h.done && h.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      t = Math.max(t, due.at);
      due.done = true;
      due.f();
      for (let i = 0; i < 5; i++) await flush();
    }
    t = end;
  };
  Object.assign(r, { runs, logs, restarts, told, readies, state: () => state, setVersion: (v) => { version = v; } });
  return r;
}

test("not the Store's copy: nothing is offered, nothing runs", async () => {
  const r = rig({ isStore: false });
  assert.strictEqual(r.s.offer({ latest: "0.4.1350" }), false);
  await r.advance(HOUR);
  assert.deepStrictEqual(r.runs, []);
});

test("a newer build named: the Store is asked at once, downloads, and it goes in at the first quiet moment, to come back", async () => {
  const r = rig();
  r.store.updates = 1;
  r.busy = "dictation";
  assert.strictEqual(r.s.offer({ latest: "0.4.1350" }), true);
  await r.advance(2000);
  assert.deepStrictEqual(r.runs.map((x) => x[0]), ["download"]);
  assert.strictEqual(r.s.staged(), true);
  await r.advance(5 * MIN);
  assert.strictEqual(r.runs.filter((x) => x[0] === "install").length, 0, "never on top of a dictation");
  r.busy = "";
  await r.advance(2 * MIN);
  const installs = r.runs.filter((x) => x[0] === "install");
  assert.strictEqual(installs.length, 1);
  assert.deepStrictEqual(installs[0][1], { relaunch: true });
  // The fake Store answered with the app still running: it restarts itself onto the new version.
  assert.deepStrictEqual(r.restarts, [{ relaunch: true }]);
});

test("the Store does not have it yet: asked again later, never more than Microsoft allows", async () => {
  const r = rig({ settings: { retryMinutes: 45, maxChecksPerDay: 8 } });
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(24 * HOUR);
  const checks = r.runs.filter((x) => x[0] === "download");
  assert.ok(checks.length >= 2, "asked again while the server names a newer build");
  assert.ok(checks.length <= 8, `at most 8 a day, not ${checks.length}`);
  // Never two within Microsoft's 30 minutes, across a restart too.
  const at = r.state().checks;
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= MIN_GAP_MS);
  r.make();
  const before = r.runs.length;
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(5 * MIN);
  assert.ok(r.runs.length - before <= 1);
});

test("an offer with nothing newer still checks on the periodic clock, not every minute", async () => {
  const r = rig({ version: "0.4.1350", settings: { periodicHours: 6 } });
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(2 * HOUR);
  assert.strictEqual(r.runs.length, 1, "one check at launch, then the periodic clock");
  await r.advance(5 * HOUR);
  assert.strictEqual(r.runs.length, 2);
});

test("updates there but not allowed silently (auto-updates off, metered): said once per version, nothing installed", async () => {
  const r = rig();
  r.store.updates = 1; r.store.canSilent = false;
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(20 * HOUR);
  assert.deepStrictEqual(r.told, ["0.4.1350"]);
  assert.strictEqual(r.runs.filter((x) => x[0] === "install").length, 0);
  assert.strictEqual(r.s.staged(), false);
});

test("a failure (no package identity, a PowerShell that would not start) changes nothing and is logged", async () => {
  const r = rig();
  r.store.fail = "The process has no package identity.";
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(2000);
  assert.strictEqual(r.s.staged(), false);
  assert.ok(r.logs.some((l) => /check failed: The process has no package identity/.test(l)));
  assert.deepStrictEqual(r.restarts, []);
});

test("an install that did not finish leaves the app as it was and tries again later", async () => {
  const r = rig({ settings: { retryMinutes: 45 } });
  r.store.updates = 1; r.store.install = "OtherError";
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(3 * MIN);
  assert.strictEqual(r.runs.filter((x) => x[0] === "install").length, 1);
  assert.deepStrictEqual(r.restarts, []);
  assert.strictEqual(r.s.staged(), false);
  assert.ok(r.logs.some((l) => /install did not finish: OtherError/.test(l)));
  await r.advance(50 * MIN);
  assert.ok(r.runs.filter((x) => x[0] === "download").length >= 2, "asked again");
});

test("at a quit a staged update goes in, without coming back; the next launch says what it updated to, once", async () => {
  const r = rig();
  r.store.updates = 1; r.busy = "ask";
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(2000);
  assert.strictEqual(r.s.staged(), true);
  const job = r.s.atQuit();
  assert.ok(job && typeof job.then === "function");
  r.store.install = "Deploying";   // Windows closed the app mid-install: the answer never mattered
  await job;
  assert.deepStrictEqual(r.runs.filter((x) => x[0] === "install")[0][1], { relaunch: false });
  // The new version starts.
  r.setVersion("0.4.1350");
  r.state().from = "0.4.1347";
  const s2 = r.make();
  assert.deepStrictEqual(s2.afterLaunch(), { updated: "0.4.1350", from: "0.4.1347", relaunched: false });
  assert.strictEqual(s2.afterLaunch(), null, "said once");
  assert.strictEqual(r.make().atQuit(), null, "nothing staged any more");
});

test("the script carries only numbers and fixed words; its answer is read from the last JSON line", () => {
  const s = scriptFor("install", { hwnd: "12; Remove-Item C:\\", appPid: 4321, appId: "Tailzu'; evil", exeName: "X0 Bot", relaunch: true });
  assert.match(s, /^\$Action = 'install'$/m);
  assert.match(s, /^\$Hwnd = \[long\]0$/m);
  assert.match(s, /^\$AppPid = 4321$/m);
  assert.match(s, /^\$AppId = 'Tailzu evil'$/m);
  assert.match(s, /^\$Relaunch = \$true$/m);
  assert.ok(!s.includes("`"), "no PowerShell escapes that a JS template would eat");
  assert.throws(() => scriptFor("rm"));
  assert.ok(Buffer.from(s, "utf16le").toString("base64").length < 32000, "fits a Windows command line");
  assert.deepStrictEqual(readAnswer('WARNING: something\r\n{"ok":true,"updates":1}\r\n'), { ok: true, updates: 1 });
  assert.strictEqual(readAnswer("not json"), null);
  assert.match(helperTemplate(), /Start-Process 'shell:AppsFolder\\__FAMILY__!__APP__'/);
  assert.match(scriptFor("request", { hwnd: 1234 }), /^\$Action = 'request'$/m);
  assert.match(scriptFor("request", {}), /RequestDownloadAndInstallStorePackageUpdatesAsync/);
});

test("the Store will not put it in by itself: the card offers the version the Store has, and the window is told", async () => {
  const r = rig();
  r.store.updates = 1; r.store.canSilent = false; r.store.next = "0.4.1349";
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(2000);
  // What the Store really has, not the site's latest: the Store certifies each build later.
  assert.strictEqual(r.s.ready(), "0.4.1349");
  assert.deepStrictEqual(r.readies, ["0.4.1349"]);
  // Across a restart too.
  assert.strictEqual(r.make().ready(), "0.4.1349");
  // The Store then has nothing (put in from the Store app itself): the card goes.
  r.store.updates = 0;
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(7 * HOUR);
  assert.strictEqual(r.s.ready(), "");
  assert.deepStrictEqual(r.readies, ["0.4.1349", ""]);
});

test("without the Store's own number the card names the server's latest; a build already there offers nothing", async () => {
  const r = rig();
  r.store.updates = 1; r.store.canSilent = false;
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(2000);
  assert.strictEqual(r.s.ready(), "0.4.1350");
  r.setVersion("0.4.1350");
  assert.strictEqual(r.make().ready(), "", "this build is the card's version: no card");
});

test("the card's button: the Store's window puts it in and the app comes back, opening its window", async () => {
  const r = rig();
  r.store.updates = 1; r.store.canSilent = false; r.store.next = "0.4.1350";
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(2000);
  const res = await r.s.request();
  assert.deepStrictEqual(res, { ok: true });
  assert.deepStrictEqual(r.runs.filter((x) => x[0] === "request")[0][1], { relaunch: true });
  assert.deepStrictEqual(r.restarts, [{ relaunch: true }]);
  assert.strictEqual(r.s.ready(), "");
  r.setVersion("0.4.1350");
  assert.deepStrictEqual(r.make().afterLaunch(), { updated: "0.4.1350", from: "0.4.1347", relaunched: true, fromCard: true });
});

test("the card's button: no in the Store's window, nothing waiting, or a failure all leave the app as it was", async () => {
  const r = rig();
  r.store.updates = 1; r.store.canSilent = false; r.store.next = "0.4.1350";
  r.s.offer({ latest: "0.4.1350" });
  await r.advance(2000);
  r.store.request = "Canceled";
  assert.deepStrictEqual(await r.s.request(), { ok: false, reason: "canceled" });
  assert.strictEqual(r.s.ready(), "0.4.1350", "still offered");
  r.store.request = "OtherError";
  assert.deepStrictEqual(await r.s.request(), { ok: false, reason: "failed" });
  r.store.fail = "no window of ours to show the Store over";
  assert.deepStrictEqual(await r.s.request(), { ok: false, reason: "failed" });
  delete r.store.fail;
  r.store.updates = 0;
  assert.deepStrictEqual(await r.s.request(), { ok: false, reason: "none" });
  assert.strictEqual(r.s.ready(), "");
  assert.deepStrictEqual(r.restarts, []);
  assert.strictEqual(r.make().afterLaunch(), null, "nothing was put in");
  assert.deepStrictEqual(await rig({ isStore: false }).s.request(), { ok: false, reason: "unsupported" });
});
