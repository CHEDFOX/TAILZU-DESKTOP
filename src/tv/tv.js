/**
 * THE TV, FROM THIS COMPUTER (main process): its remote's window, and the TV as Ask works it ("turn the TV down", "open YouTube on the TV").
 *
 * TVs on the same network are found (find.js), let this computer in once, with a code or an Allow on their own screen, and are worked by a
 * small driver for each kind: Google TV and Android TV (google.js), Samsung (samsung.js), LG (lg.js). Nothing is installed on a TV, and
 * everything goes from this computer to the TV: our server hears of a TV only the words Ask was given.
 *
 *   const tv = createTv({ BrowserWindow, ipcMain, knobs, webPrefs, hardenWindow, fitToDisplay, payload, store, name, ... })
 *   tv.open()                       the window, new or brought forward
 *   tv.has()                        whether a TV has let this computer in: only then is Ask told it can work one
 *   tv.can(act)                     whether `act` is one of ACTS
 *   tv.run(act, { value, text })    does it on the TV used last: { ok, note } or { ok: false, error }
 *   tv.stop()                       at quit
 *
 * WHAT IS KEPT, sealed as the sign-in is (main/sessionFile.js): this computer's certificate, and for each TV its name, address and the key
 * it gave. "Forget" throws a TV's away.
 */
"use strict";
const crypto = require("crypto");
const dgram = require("dgram");
const os = require("os");
const google = require("./google.js");
const samsung = require("./samsung.js");
const lg = require("./lg.js");
const find = require("./find.js");
const { appNamed } = require("./apps.js");

const DRIVERS = { google, samsung, lg };
const PRESS = new Set(["up", "down", "left", "right", "ok", "back", "home", "menu", "playpause", "play", "pause", "stop", "next", "previous", "rewind", "forward", "volumeup", "volumedown", "mute",
  "channelup", "channeldown", "input", "settings", "enter", "erase", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
/** What Ask can have done: every button, and these. */
const ACTS = new Set([...PRESS, "on", "off", "volume", "unmute", "open", "type"]);
const TEXT_MAX = 500;
const squash = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wakes a TV that is off but listening: its own address sixteen times over, called out to the whole network. */
function wake(mac, o = {}) {
  const m = squash(mac).replace(/[^0-9a-f]/gi, "");
  if (m.length !== 12) return Promise.resolve(false);
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(Buffer.from(m, "hex"))]);
  const to = ["255.255.255.255"];
  for (const i of Object.values((o.interfaces || os.networkInterfaces)()).flat()) {
    if (!i || (i.family !== "IPv4" && i.family !== 4) || i.internal || !find.atHome(i.address)) continue;
    const a = i.address.split(".").map(Number), n = String(i.netmask).split(".").map(Number);
    to.push(a.map((x, k) => (x & n[k]) | (~n[k] & 255)).join("."));
  }
  return new Promise((resolve) => {
    const s = (o.dgram || dgram).createSocket("udp4");
    const done = (v) => { try { s.close(); } catch { /* closed */ } resolve(v); };
    s.on("error", () => done(false));
    s.bind(0, () => {
      try { s.setBroadcast(true); } catch { return done(false); }
      let left = to.length * 3;
      for (let k = 0; k < 3; k += 1) for (const t of to) s.send(packet, 9, t, () => { left -= 1; if (!left) done(true); });
    });
  });
}

function createTv(o) {
  const { num, bool, txt, list } = o.knobs;
  const drivers = o.drivers || DRIVERS, look = o.look || find.look, whatIs = o.whatIs || find.whatIs, waking = o.wake || wake;
  const log = (line) => { try { if (o.log) o.log(line); } catch { /* the line only */ } };
  const enabled = () => bool("desktop.tv.enabled", true);

  let win = null, up = false, stopLooking = null, idle = null;
  /** What is kept: { id: this computer's certificate, tvs: [{ id, kind, name, host, port?, mac?, seal?, token?, key?, at }] }. Read when first needed. */
  let kept = null;
  /** TVs that answered since the window opened, known or not. */
  let around = [];
  /** The TV in hand: { tv, conn, ready, pairing, tries, state, waiting: [fn(ok)] }. */
  let live = null;
  const blank = () => ({ phase: "list", need: "", why: "", tv: null, on: null, volume: null, muted: false, app: "", typing: false, checking: false, bad: "" });
  let state = blank();

  const here = () => !!win && !win.isDestroyed();
  const from = (e) => here() && e && e.sender === win.webContents;
  const tell = (channel, v) => { if (here() && up) try { win.webContents.send(channel, v); } catch { /* the window went */ } };

  function data() {
    if (!kept) {
      const v = o.store.load();
      kept = v && Array.isArray(v.tvs) ? { id: v.id || null, tvs: v.tvs.filter((t) => t && drivers[t.kind] && typeof t.host === "string") } : { id: null, tvs: [] };
    }
    return kept;
  }
  const save = () => { if (!o.store.save(data())) log("tv: could not keep it: " + (o.store.lastError ? o.store.lastError() : "")); };
  function me() {
    const d = data();
    if (!d.id || !d.id.cert || !d.id.key) { d.id = google.identity(); save(); }
    return d.id;
  }
  /** The TVs this computer is let in to, the one used last first. */
  const mine = () => data().tvs.filter((t) => t.seal || t.token !== undefined || t.key).sort((a, b) => (b.at || 0) - (a.at || 0));

  function set(more) {
    Object.assign(state, more);
    const known = mine();
    const shown = known.map((t) => ({ id: t.id, name: t.name, kind: t.kind, known: true }))
      .concat(around.filter((a) => !known.some((t) => same(t, a))).map((a) => ({ id: a.id, name: a.name, kind: a.kind, known: false })));
    tell("tv:state", { ...state, tvs: shown, looking: !!stopLooking });
  }

  // ---- Which TV is which -----------------------------------------------------------------------------------------------------------

  /** The same TV, whatever address the router gave it today. */
  const same = (a, b) => a.kind === b.kind && ((a.mac && b.mac && a.mac === b.mac) || a.host === b.host || (!!a.name && a.name === b.name && !(a.mac && b.mac)));
  function met(tv) {
    const old = data().tvs.find((t) => same(t, tv));
    if (old && (old.host !== tv.host || (tv.port && old.port !== tv.port) || (tv.mac && !old.mac))) {
      Object.assign(old, { host: tv.host }, tv.port ? { port: tv.port } : {}, tv.mac ? { mac: tv.mac } : {});
      save();
    }
    const was = around.find((a) => a.kind === tv.kind && a.host === tv.host);
    if (was) { if (tv.name) was.name = tv.name; } else around.push({ id: crypto.randomBytes(6).toString("hex"), ...tv });
    set({});
  }
  function lookNow() {
    if (stopLooking || !enabled()) return;
    stopLooking = look({ found: met, log });
  }
  function lookNoMore() { if (stopLooking) stopLooking(); stopLooking = null; }

  // ---- A TV in hand ----------------------------------------------------------------------------------------------------------------

  const waited = (l, ok) => { for (const f of l.waiting.splice(0)) f(ok); };
  function drop() {
    const l = live;
    live = null;
    clearTimeout(idle);
    if (!l) return;
    clearTimeout(l.again);
    if (l.pairing) l.pairing.close();
    if (l.conn) l.conn.close();
    waited(l, false);
  }
  /** Kept a while after Ask used it, so the next words are quick; the window keeps it as long as it is open. */
  function rest() {
    clearTimeout(idle);
    idle = setTimeout(() => { if (!here()) drop(); }, Math.max(5000, num("desktop.tv.idleMs", 300000)));
    if (idle.unref) idle.unref();
  }
  const brief = (tv) => ({ id: tv.id, name: tv.name || nameOf(tv.kind), kind: tv.kind });
  const nameOf = (kind) => (kind === "samsung" ? "Samsung TV" : kind === "lg" ? "LG TV" : "Google TV");

  /** Begins with a TV, known or new. `asking`: whether it may put a question on its screen (only when the person chose it in the window). */
  function start(tv, asking) {
    drop();
    const l = live = { tv, conn: null, ready: false, pairing: null, tries: 0, asking, waiting: [], again: null };
    state = { ...blank(), phase: "connecting", tv: brief(tv) };
    set({});
    if (tv.kind === "google" && !tv.seal) { if (asking) pairGoogle(l); else ended(l, "unpaired"); } else dial(l);
    return l;
  }
  function pairGoogle(l) {
    if (l !== live) return;
    l.conn = null; l.ready = false;
    set({ phase: "connecting", need: "", bad: "" });
    const p = l.pairing = drivers.google.pair({ host: l.tv.host, id: me(), name: o.name() }, {
      code: () => { if (l === live) set({ phase: "pair", need: "code" }); },
      done: (v) => { if (l !== live) return; l.pairing = null; Object.assign(l.tv, { seal: v.seal, ...(v.name && !l.tv.name ? { name: v.name } : {}), ...(v.mac ? { mac: v.mac } : {}) }); keep(l.tv); set({ phase: "connecting", need: "", checking: false, tv: brief(l.tv) }); dial(l); },
      fail: (why) => { if (l !== live) return; l.pairing = null; ended(l, why); },
    });
    return p;
  }
  /** In, or in again: written down as the one used last. */
  function keep(tv) {
    tv.at = Date.now();
    const d = data();
    if (!d.tvs.includes(tv)) { d.tvs = d.tvs.filter((t) => !same(t, tv)); d.tvs.push(tv); }
    save();
  }
  function dial(l) {
    const tv = l.tv;
    let asked = false;
    l.again = null;
    const mineNow = () => l === live && l.conn === conn;
    const conn = drivers[tv.kind].connect({ host: tv.host, port: tv.kind === "google" ? tv.port : undefined, id: tv.kind === "google" ? me() : undefined, seal: tv.seal, token: tv.token, key: tv.key, name: o.name() }, {
      asking: () => setImmediate(() => {
        if (!mineNow()) return;
        asked = true;
        // A TV that has forgotten us puts its question up by itself. It is the person's to answer only if they are at it.
        if (l.asking) set({ phase: "pair", need: "allow" });
      }),
      ready: (v) => setImmediate(() => {
        if (!mineNow()) return;
        l.ready = true; l.tries = 0;
        Object.assign(tv, v.seal && !tv.seal ? { seal: v.seal } : {}, v.token !== undefined ? { token: v.token } : {}, v.key ? { key: v.key } : {}, v.mac && !tv.mac ? { mac: v.mac } : {}, v.name && !tv.name ? { name: v.name } : {});
        keep(tv);
        lookNoMore();
        set({ phase: "remote", need: "", why: "", tv: brief(tv) });
        waited(l, true);
        if (!here()) rest();
      }),
      state: (v) => setImmediate(() => {
        if (!mineNow()) return;
        if (v.mac && !tv.mac) { tv.mac = v.mac; save(); }
        const { on, volume, muted, app, typing } = v;
        set(Object.fromEntries(Object.entries({ on, volume, muted, app, typing }).filter(([, x]) => x !== undefined)));
      }),
      end: (why) => setImmediate(() => {
        if (!mineNow()) return;
        l.conn = null;
        const was = l.ready;
        l.ready = false;
        if (why === "") return;
        log(`tv: ${tv.kind} ${why}${was ? " after it was open" : ""}`);
        // It was open and dropped (the TV slept, the Wi-Fi blinked): tried again by itself a few times, further apart each time.
        if (was && why === "away" && here() && l.tries < 4) { l.tries += 1; set({ phase: "connecting" }); l.again = setTimeout(() => { if (l === live) dial(l); }, 700 * 2 ** l.tries); return; }
        if (l.tries && l.tries < 4 && why === "away" && here()) { l.tries += 1; l.again = setTimeout(() => { if (l === live) dial(l); }, 700 * 2 ** l.tries); return; }
        if (tv.kind === "google" && (why === "unpaired" || why === "changed") && l.asking) { delete tv.seal; return void pairGoogle(l); }
        ended(l, asked && why === "away" ? "refused" : why);
      }),
    });
    l.conn = conn;
  }
  function ended(l, why) {
    waited(l, false);
    set({ phase: "failed", why: why || "away", need: "", checking: false });
    // It may only have a new address: looked for while the window says so.
    if (here() && why === "away") lookNow();
  }

  // ---- Doing something on it -------------------------------------------------------------------------------------------------------

  /** Connected and ready, or not: waits for one being opened, opens the one used last. */
  function reach(ms) {
    if (live && live.ready) return Promise.resolve(true);
    if (!live || (!live.conn && !live.pairing && !live.again)) {
      const tv = (live && live.tv) || mine()[0];
      if (!tv) return Promise.resolve(false);
      start(tv, false);
    }
    const l = live;
    return new Promise((resolve) => {
      const late = setTimeout(() => done(false), ms);
      const done = (ok) => { clearTimeout(late); const i = l.waiting.indexOf(done); if (i >= 0) l.waiting.splice(i, 1); resolve(ok); };
      l.waiting.push(done);
    });
  }
  async function turnOn() {
    // One that keeps its line open while it sleeps is told by it; one that does not is woken by its address, and takes a while to come up.
    if (await reach(2500)) return live.conn.power(true);
    const tv = (live && live.tv) || mine()[0];
    if (!tv || !tv.mac) return false;
    set({ phase: "connecting", why: "" });
    for (let i = 0; i < num("desktop.tv.wakeTries", 8); i += 1) {
      if (!(await waking(tv.mac))) return false;
      await sleep(num("desktop.tv.wakeMs", 1500));
      if (live && live.tv !== tv) return false;
      if (await reach(3000)) { await live.conn.power(true); return true; }
    }
    return false;
  }
  async function doIt(act, v = {}) {
    if (act === "on") return turnOn();
    if (!(await reach(num("desktop.tv.reachMs", 8000)))) return false;
    const c = live.conn;
    if (!here()) rest();
    if (act === "off") return c.power(false);
    if (act === "volume") return Number.isFinite(v.value) ? c.setVolume(Math.max(0, Math.min(100, Math.round(v.value)))) : false;
    // "Mute" said twice is mute still: only pressed when it would change something, or when where it is is not known.
    if (act === "mute" || act === "unmute") return v.asked && state.volume !== null && state.muted === (act === "mute") ? true : c.press("mute");
    if (act === "open") { const app = appNamed(v.text, list("desktop.tv.apps", [])); return app ? c.open(live.tv.kind === "google" ? app.google || "" : app) : false; }
    if (act === "type") { const s = String(v.text || "").replace(/[\r\n]+/g, " ").slice(0, TEXT_MAX); return s ? c.type(s) : false; }
    if (!PRESS.has(act)) return false;
    // "Louder", said, is worth hearing: one press of a remote's is not.
    const times = v.asked && /^volume(up|down)$/.test(act) ? Math.max(1, Math.min(20, num("desktop.tv.volumeStep", 4))) : 1;
    let ok = false;
    for (let i = 0; i < times; i += 1) { if (i) await sleep(60); ok = await c.press(act, v.long === true); }
    return ok;
  }
  const did = async (act, v) => { try { return (await doIt(act, v)) === true; } catch (e) { log(`tv: ${act}: ${(e && e.message) || e}`); return false; } };

  // ---- The window ------------------------------------------------------------------------------------------------------------------

  function open() {
    if (here()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
    up = false; around = [];
    if (!live) state = blank();
    const w = win = new o.BrowserWindow({
      ...o.fitToDisplay(num("desktop.tv.width", 340), num("desktop.tv.height", 648)), minWidth: 300, minHeight: 420, title: txt("desktop.tv.title", "TV remote"),
      backgroundColor: "#151210", show: false, autoHideMenuBar: true, maximizable: false, fullscreenable: false, webPreferences: o.webPrefs({}),
    });
    o.hardenWindow(w);
    w.on("page-title-updated", (e) => e.preventDefault());
    w.once("ready-to-show", () => { if (win === w && !w.isDestroyed()) { w.show(); w.focus(); } });
    w.webContents.on("render-process-gone", () => { if (win === w) try { w.destroy(); } catch { /* gone */ } });
    w.on("closed", () => { if (win !== w) return; win = null; up = false; lookNoMore(); if (live && live.ready) rest(); else drop(); });
    w.loadFile("src/tv/tv.html");
  }
  /** What the window opens on: the TV used last, or the list. */
  function begin() {
    if (live && live.ready) return set({});
    const last = mine()[0];
    if (last) return void start(last, true);
    lookNow(); set({ phase: "list" });
  }

  const one = (id) => data().tvs.find((t) => t.id === id) || around.find((t) => t.id === id);
  const DO = {
    list: () => { drop(); state = blank(); lookNow(); set({}); },
    choose: (id) => { const tv = one(id); if (tv) start(data().tvs.find((t) => same(t, tv)) || { ...tv }, true); },
    again: () => { if (live) start(live.tv, true); },
    async address(v) {
      const host = squash(v);
      if (!(o.allowed || find.atHome)(host)) return set({ bad: "address" });
      set({ checking: true, bad: "" });
      const tv = await whatIs(host);
      set({ checking: false, bad: tv ? "" : "nothing" });
      if (tv) { met(tv); const a = around.find((x) => x.kind === tv.kind && x.host === tv.host); if (a) DO.choose(a.id); }
    },
    code: (v) => { if (!live || !live.pairing) return; const bad = live.pairing.submit(v); set({ bad, checking: !bad }); },
    forget: () => { if (!live) return; const tv = live.tv; drop(); const d = data(); d.tvs = d.tvs.filter((t) => t !== tv); save(); state = blank(); lookNow(); set({}); },
    press: (v) => { if (v && PRESS.has(v.key)) void did(v.key, { long: v.long === true }); },
    power: () => { if (state.phase === "remote" && state.on !== false) void did("off"); else void did("on").then((ok) => { if (!ok && state.phase !== "remote") set({ phase: "failed", why: "off" }); }); },
    volume: (v) => { if (Number.isFinite(v)) void did("volume", { value: v }); },
    open: (v) => { if (typeof v === "string") void did("open", { text: v }).then((ok) => tell("tv:said", { ok, app: v.slice(0, 60) })); },
    type: (v) => { if (typeof v === "string") void did("type", { text: v }); },
  };
  o.ipcMain.on("tv:ready", (e) => { if (!from(e)) return; up = true; tell("knobs", o.payload()); begin(); });
  o.ipcMain.on("tv:do", (e, name, v) => { if (from(e) && typeof name === "string" && Object.hasOwn(DO, name)) void DO[name](v); });

  return {
    open,
    enabled,
    has: () => enabled() && mine().length > 0,
    can: (act) => ACTS.has(act),
    knobsChanged: (k) => { tell("knobs", k); set({}); },
    async run(act, v = {}) {
      if (!enabled() || !ACTS.has(act)) return { ok: false, error: "not something I can do" };
      if (!mine().length) return { ok: false, error: "no TV is connected to X0 on this computer" };
      const ok = await did(act, { ...v, asked: true });
      if (ok) return { ok: true, note: "done" };
      return { ok: false, error: !live || !live.ready ? "the TV isn’t answering" : act === "open" ? "this TV would not open that app" : "the TV didn’t take it" };
    },
    stop() { if (here()) try { win.destroy(); } catch { /* gone */ } win = null; lookNoMore(); drop(); },
  };
}

module.exports = { createTv, wake, ACTS, PRESS };
