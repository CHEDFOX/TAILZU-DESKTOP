/**
 * SURFACES: NEW THINGS ON THE SCREEN, FROM THE SERVER.
 *
 * The pill, Ask's card and Blip at rest are pages the server can change (uiBundle.js), but only those three, in windows
 * the app made for them. A new thing on the screen (a new card, a new character, a new kind of hint) was a release.
 * Surfaces make it a bundle and a setting: a page the UI bundle carries at src/surfaces/<name>/index.html runs when the
 * server's desktop.surfaces names it, in a window of its own that this file makes and the page drives.
 *
 * What a surface's page can do (preload tailzuSurface), and nothing more:
 *   draw          in its window: transparent, over everything, never the keyboard's; on every display's work area
 *   bounds        move and size its window (DIP, kept on the displays' work areas), at once or over up to 8 s
 *   show          be shown, or hidden
 *   shape/mouse   say what it has drawn: the system gives it the clicks there and the app below every other (where
 *                 shapes are not offered, a Mac, it says when the pointer is on something of its own instead)
 *   note          a note (plain data, 4 KB) to another of our pages: "pill", "guide", "surface:<name>"
 *   act           one of the app's own actions: "ask" (a question, as Alt twice), "askQuiet" (a task from the phone, done
 *                 with nothing of Ask's on the screen) and "askStop" (that task, stopped), "dictate" (start or stop),
 *                 "openApp" (the app's window), "openUrl" (https only, in the browser)
 *   request       POST to our own API, as the signed-in user, under /v1/surface/ only: a new thing's data comes from
 *                 the server's endpoints for it, and the page never sees the token
 * and what it is told: "hello" (its name, the displays, its own settings, desktop.surface.<name>), "event" (the app at
 * work: the pill's state, Ask's phases, dictation, the displays changing), "note" (from another page), and the knobs.
 *
 * WHY IT IS SAFE: a surface is a bundle page and only that (never a built-in file, never another address), with the
 * bundle's checks (uiBundle.js: our origin, the server's hash, every file verified, no network but through `request`),
 * the same sandboxed window and isolated preload as the others, and every message checked here for the window it came
 * from. A new POWER on the computer (the microphone, the keyboard, reading the screen) is still a release; a new thing
 * made from these is not.
 */
const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const API_RE = /^\/v1\/surface\/[A-Za-z0-9._~\-/]{1,160}$/;
const ACTS = new Set(["ask", "askQuiet", "askStop", "dictate", "openApp", "openUrl"]);
const MAX_NOTE = 4096, MAX_REPLY = 256 * 1024, MAX_SURFACES = 8;

/** Plain data of at most `max` bytes as JSON, or undefined. */
function plain(v, max = MAX_NOTE) {
  try { const j = JSON.stringify(v === undefined ? null : v); return j && j.length <= max ? JSON.parse(j) : undefined; } catch { return undefined; }
}
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * @param {object} o
 * @param {Function} o.BrowserWindow, o.ipcMain, o.screen   Electron's
 * @param {object} o.knobs            knobs.js
 * @param {() => object} o.uiBundle   uiBundle.js's loader (hasSurface, load)
 * @param {Function} o.webPrefs, o.hardenWindow, o.setBoundsExactly   windows.js
 * @param {string} [o.platform]
 * @param {(name: string, arg: string|null, from: string) => boolean} o.act        the app's own actions
 * @param {(path: string, body: any, from: string) => Promise<object>} o.request   POST to our API as the user
 * @param {(from: string, to: string, data: any) => void} o.note                   a note to another page
 * @param {Function} [o.log]
 */
function createSurfaces(o) {
  const platform = o.platform || process.platform;
  const log = (line) => { try { if (o.log) o.log("surfaces: " + line); } catch { /* the line only */ } };
  const shapes = () => platform !== "darwin" && o.knobs.bool("desktop.surfaces.shape", true);
  /** name → { win, ready, queue, glide } */
  const wins = new Map();
  const retryAt = new Map();

  /** The surfaces the server names, that the bundle in use carries. */
  function wanted() {
    if (!o.knobs.bool("desktop.surfaces.enabled", true)) return [];
    // The relay (the server's messenger, and Ask's voice), the board (a lesson) and the tasks card (asked on the phone), unless the server names others.
    const list = o.knobs.list("desktop.surfaces", ["relay", "board", "tasks"]);
    const names = (Array.isArray(list) ? list : []).filter((n) => typeof n === "string" && NAME_RE.test(n));
    const b = o.uiBundle();
    return [...new Set(names)].filter((n) => b && typeof b.hasSurface === "function" && b.hasSurface(n)).slice(0, MAX_SURFACES);
  }
  /** Each surface the server names is running, and nothing else is. Called at launch, on new knobs, on a new bundle. */
  function sync() {
    const want = new Set(wanted());
    for (const n of [...wins.keys()]) if (!want.has(n)) close(n);
    for (const n of want) if (!wins.has(n) && Date.now() >= (retryAt.get(n) || 0)) open(n);
  }
  /** A new bundle: every surface made again from it. */
  function reload() { for (const n of [...wins.keys()]) close(n); sync(); }

  function displays() {
    let primary = null;
    try { primary = o.screen.getPrimaryDisplay().id; } catch { /* none */ }
    return (o.screen.getAllDisplays ? o.screen.getAllDisplays() : [o.screen.getPrimaryDisplay()]).map((d) => ({
      id: d.id, primary: d.id === primary, scale: d.scaleFactor || 1,
      work: { x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height },
      bounds: { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    }));
  }
  // What this app is and can do (`app`: its version, and what a surface may rely on it for, as words: "askText" an "ask" act
  // with words runs them, "askQuiet" it runs them with nothing on the screen, "machine" the lock/unlock events, "act" the act
  // results), so a page of the bundle can be written for apps with and without a feature.
  const hello = (name) => ({ type: "hello", name, displays: displays(), config: plain(o.knobs.obj("desktop.surface." + name, {}), 16384) || {},
    app: { version: String(o.appVersion || ""), can: Array.isArray(o.can) ? o.can.slice(0, 32) : [] } });

  function open(name) {
    const area = o.screen.getPrimaryDisplay().workArea;
    const w = new o.BrowserWindow({
      x: area.x, y: area.y, width: area.width, height: area.height,
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, focusable: false, resizable: false,
      movable: false, minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false, show: false,
      ...(platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: o.webPrefs({ backgroundThrottling: false }),
    });
    const s = { name, win: w, ready: false, queue: [], glide: null };
    wins.set(name, s);
    try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* one space */ }
    try { w.setAlwaysOnTop(true, o.knobs.str("desktop.surfaces.level", "floating")); } catch { /* default level */ }
    try { w.setIgnoreMouseEvents(true, { forward: true }); } catch { /* takes nothing until it says */ }
    if (shapes() && typeof w.setShape === "function") { try { w.setShape([{ x: 0, y: 0, width: 1, height: 1 }]); } catch { /* no shapes */ } }
    o.hardenWindow(w);
    w.webContents.on("did-finish-load", () => {
      if (wins.get(name) !== s) return;
      s.ready = true;
      w.webContents.send("surface", hello(name));
      for (const m of s.queue.splice(0)) w.webContents.send("surface", m);
    });
    w.webContents.on("render-process-gone", (_e, d) => {
      log(name + "'s page went away (" + ((d && d.reason) || "gone") + "); made again in a while");
      retryAt.set(name, Date.now() + Math.max(1000, o.knobs.num("desktop.surfaces.retryMs", 30000)));
      close(name);
    });
    w.on("closed", () => { if (wins.get(name) === s) wins.delete(name); });
    let how = "none";
    try { how = o.uiBundle().load(w, "surface:" + name); } catch (e) { log(name + ": " + ((e && e.message) || e)); }
    if (how !== "bundle") close(name);
  }
  function close(name) {
    const s = wins.get(name);
    wins.delete(name);
    if (!s) return;
    clearInterval(s.glide);
    try { if (!s.win.isDestroyed()) s.win.destroy(); } catch { /* gone */ }
  }
  function send(name, m) {
    const s = wins.get(name);
    if (!s || s.win.isDestroyed()) return;
    if (s.ready) s.win.webContents.send("surface", m); else s.queue.push(m);
  }
  /** The app at work, to every surface: { type: "event", name, data }. */
  function event(name, data) {
    const d = plain(data);
    if (d === undefined) return;
    for (const n of wins.keys()) send(n, { type: "event", name, data: d });
  }
  /** A note from another page to the surface `name`. */
  function deliver(name, from, data) { const d = plain(data); if (d !== undefined && wins.has(name)) send(name, { type: "note", from, data: d }); }
  function knobsChanged(k) { for (const [, s] of wins) if (s.ready && !s.win.isDestroyed()) s.win.webContents.send("knobs", k); sync(); }
  function displaysChanged() { const d = displays(); for (const n of wins.keys()) send(n, { type: "displays", displays: d }); }

  const sOf = (e) => { for (const [, s] of wins) if (!s.win.isDestroyed() && e && e.sender === s.win.webContents) return s; return null; };
  /** A rectangle kept on the displays: whole pixels, at least 1, inside the box round every work area. */
  function keptRect(r) {
    if (!r || ![r.x, r.y, r.width, r.height].every(isNum)) return null;
    const ds = displays();
    const L = Math.min(...ds.map((d) => d.work.x)), T = Math.min(...ds.map((d) => d.work.y));
    const R = Math.max(...ds.map((d) => d.work.x + d.work.width)), B = Math.max(...ds.map((d) => d.work.y + d.work.height));
    const width = Math.round(Math.max(1, Math.min(R - L, r.width))), height = Math.round(Math.max(1, Math.min(B - T, r.height)));
    return { x: Math.round(Math.max(L, Math.min(R - width, r.x))), y: Math.round(Math.max(T, Math.min(B - height, r.y))), width, height };
  }

  o.ipcMain.on("surface:show", (e, on) => {
    const s = sOf(e); if (!s) return;
    try { if (on) s.win.showInactive(); else s.win.hide(); } catch { /* gone */ }
  });
  o.ipcMain.on("surface:bounds", (e, r, ms) => {
    const s = sOf(e); if (!s) return;
    const to = keptRect(r); if (!to) return;
    clearInterval(s.glide);
    const t = Math.max(0, Math.min(8000, Number(ms) || 0));
    const from = s.win.getBounds();
    if (!t || !s.win.isVisible()) { o.setBoundsExactly(s.win, to); return; }
    let i = 0;
    const steps = Math.max(2, Math.round(t / 20));
    s.glide = setInterval(() => {
      if (s.win.isDestroyed()) { clearInterval(s.glide); return; }
      i++;
      const u = i / steps, k = u * u * (3 - 2 * u), lerp = (a, b) => Math.round(a + (b - a) * k);
      try { s.win.setBounds({ x: lerp(from.x, to.x), y: lerp(from.y, to.y), width: lerp(from.width, to.width), height: lerp(from.height, to.height) }); } catch { /* gone */ }
      if (i >= steps) { clearInterval(s.glide); o.setBoundsExactly(s.win, to); }
    }, 20);
  });
  o.ipcMain.on("surface:shape", (e, rects) => {
    const s = sOf(e); if (!s || !shapes() || typeof s.win.setShape !== "function") return;
    const r = (Array.isArray(rects) ? rects : []).slice(0, 16)
      .filter((q) => q && [q.x, q.y, q.w, q.h].every(isNum) && q.w > 0 && q.h > 0)
      .map((q) => ({ x: Math.round(q.x), y: Math.round(q.y), width: Math.round(q.w), height: Math.round(q.h) }));
    try {
      s.win.setShape(r.length ? r : [{ x: 0, y: 0, width: 1, height: 1 }]);
      // Shaped, it takes every click in its shape and none outside it: never click-through.
      s.win.setIgnoreMouseEvents(!r.length, { forward: true });
    } catch { /* no shapes here */ }
  });
  o.ipcMain.on("surface:mouse", (e, inside) => {
    const s = sOf(e); if (!s || shapes()) return;
    try { s.win.setIgnoreMouseEvents(!inside, { forward: true }); } catch { /* gone */ }
  });
  o.ipcMain.on("surface:note", (e, to, data) => {
    const s = sOf(e); if (!s) return;
    const d = plain(data);
    if (d !== undefined && typeof to === "string") o.note("surface:" + s.name, to, d);
  });
  o.ipcMain.on("surface:act", (e, name, arg) => {
    const s = sOf(e); if (!s || !ACTS.has(name)) return;
    const a = arg == null ? null : String(arg).slice(0, 2000);
    if (name === "openUrl" && !(a && /^https:\/\/[^\s]+$/i.test(a))) return;
    try { o.act(name, a, "surface:" + s.name); } catch (err) { log(s.name + " " + name + ": " + ((err && err.message) || err)); }
  });
  o.ipcMain.handle("surface:request", async (e, p, body) => {
    const s = sOf(e);
    if (!s) return { ok: false, status: 0, error: "not a surface" };
    if (typeof p !== "string" || !API_RE.test(p) || p.includes("..") || p.includes("//")) return { ok: false, status: 0, error: "not a surface path" };
    const b = plain(body, 64 * 1024);
    if (b === undefined) return { ok: false, status: 0, error: "too big" };
    try {
      const r = await o.request(p, b, s.name);
      return plain(r, MAX_REPLY + 1024) || { ok: false, status: 0, error: "the answer is too big" };
    } catch (err) { return { ok: false, status: 0, error: String((err && err.message) || err).slice(0, 200) }; }
  });

  return { sync, reload, event, deliver, knobsChanged, displaysChanged, names: () => [...wins.keys()], isSurface: (e) => !!sOf(e) };
}

module.exports = { createSurfaces, plain, NAME_RE, ACTS, MAX_REPLY };
