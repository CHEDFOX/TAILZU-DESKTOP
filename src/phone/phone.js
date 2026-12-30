/**
 * THE PHONE ON THIS COMPUTER: its window, and what happens in it (main process).
 *
 * An Android phone's screen is shown live and worked with this mouse and keyboard, over a cable or Wi-Fi, with nothing installed on it
 * (session.js, over Google's adb, adb.js). An iPhone is shown and worked by Apple's own iPhone Mirroring on a Mac, which this opens:
 * Apple gives no other app that reach. Ask works in either window as it does in any.
 *
 *   const phone = createPhone({ BrowserWindow, ipcMain, screen, shell, clipboard, knobs, webPrefs, hardenWindow, fitToDisplay, ... });
 *   phone.open()            the window, new or brought forward
 *   phone.sensitive(label)  whether `label` is this window's while a money, health or password app is in front on the phone, or while
 *                           which app is in front is not known: frontApp.js asks, so Ask and dictation never read it
 *   phone.shows(title)      whether `title` is this window's, showing a phone: a picture and no controls, to be worked by looking
 *   phone.stop()            at quit
 *
 * What goes where: the picture comes from the phone to this window and nowhere else. Nothing is kept, and the server is told nothing.
 */
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const wire = require("./wire.js");
const { createAdb, SERIAL, TERMS_URL } = require("./adb.js");
const { createSession } = require("./session.js");

const IPHONE_APP = "/System/Applications/iPhone Mirroring.app";
/** Android has no names to read, only packages ("com.google.android.apps.nbu.paisa.user"): the money, health and password ones by what
 *  theirs hold, besides every word frontApp.js knows. */
const PRIVATE_APPS = /bank|wallet|paisa|\bpay|pay\b|phonepe|paytm|\bupi\b|money|finance|invest|trading|broker|zerodha|groww|crypto|coin|bofa|wellsfargo|capitalone|americanexpress|squareup\.cash|cashapp|password|bitwarden|keepass|authenticator|vault|health|medic|clinic|insur/i;

const squash = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const BAR = 48;

function createPhone(o) {
  const { num, bool, txt } = o.knobs;
  const platform = o.platform || process.platform;
  const log = (line) => { try { if (o.log) o.log(line); } catch { /* the line only */ } };
  const adb = o.adb || createAdb({ dir: o.dir, fetch: o.fetch, log });

  let win = null, up = false, session = null, untrack = null, unpair = null, looking = null;
  let phones = [], size = null, front = null, title = "", lastBox = null;
  /** Left by hand, or it ended by itself: not opened again until the person asks, or the phone goes and comes back. */
  const left = new Set();
  const blank = () => ({ tab: "android", phase: "wait", phones: [], name: "", progress: 0, qr: null, pairing: "", why: "", refused: false, dark: false });
  let state = blank();

  const here = () => !!win && !win.isDestroyed();
  const from = (e) => here() && e && e.sender === win.webContents;
  const tell = (channel, v) => { if (here() && up) try { win.webContents.send(channel, v); } catch { /* the window went */ } };
  function set(more) {
    Object.assign(state, more);
    tell("phone:state", { ...state, android: androidCan(), iphone: iphoneCan(), mb: adb.megabytes() });
  }

  /** Whether this copy, on this computer, can show an Android phone; else why not. */
  function androidCan() {
    if (!o.programs || !bool("desktop.phone.android", true)) return "copy";
    return adb.supported() ? "" : "computer";
  }
  function iphoneCan() {
    if (platform !== "darwin") return "mac";
    return (o.exists || fs.existsSync)(IPHONE_APP) ? "" : "system";
  }

  // ---- Finding a phone -------------------------------------------------------------------------------------------------------------

  function watch() {
    if (untrack || androidCan() || !adb.ready()) return;
    untrack = adb.track((list) => { phones = list; for (const s of [...left]) if (!list.some((p) => p.serial === s)) left.delete(s); settle(); });
  }
  /** Where things are, from the phones there are. While a phone is open, or opening, its own session says. */
  function settle() {
    if (!here() || session || state.phase === "getting") return;
    if (androidCan()) return set({ phase: "none" });
    if (!adb.ready()) return set({ phase: "tool" });
    watch();
    const open = phones.filter((p) => p.state === "device"), fresh = open.filter((p) => !left.has(p.serial));
    const shown = open.map((p) => ({ serial: p.serial, name: p.name || p.serial, wifi: p.wifi }));
    if (state.phase === "failed" && open.some((p) => p.serial === state.serial)) return set({ phones: shown });
    if (open.length === 1 && fresh.length === 1) return start(open[0]);
    if (open.length) return set({ phase: "pick", phones: shown });
    if (phones.some((p) => p.state === "unauthorized" || p.state === "authorizing")) return set({ phase: "allow", phones: [] });
    if (phones.some((p) => p.state === "no permissions")) return set({ phase: "failed", why: "permissions", phones: [] });
    return set({ phase: "wait", phones: [] });
  }

  async function get() {
    if (state.phase === "getting" || androidCan()) return;
    set({ phase: "getting", progress: 0 });
    let told = 0;
    try {
      await adb.get((p) => { if (p - told >= 0.02 || p >= 1) { told = p; set({ progress: p }); } });
      state.phase = "wait";
    } catch (e) {
      log("phone: " + ((e && e.message) || e));
      state.phase = "tool"; state.why = "download";
    }
    settle();
  }

  // ---- A phone, open ---------------------------------------------------------------------------------------------------------------

  /** The phone's end of it, on this disk as a file adb can send: packed in the app it is inside the archive, which only we can read. */
  function serverFile() {
    const data = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "phone", "scrcpy-server"));
    if (crypto.createHash("sha256").update(data).digest("hex") !== wire.SERVER_SHA256) throw new Error("the phone's program is damaged");
    const to = path.join(o.dir, "scrcpy-server-" + wire.SERVER_VERSION);
    let same = false;
    try { same = fs.readFileSync(to).equals(data); } catch { /* not there yet */ }
    if (!same) { fs.mkdirSync(o.dir, { recursive: true }); fs.writeFileSync(to, data); }
    return to;
  }

  function start(p) {
    let server;
    try { server = serverFile(); } catch (e) { log("phone: " + e.message); set({ phase: "failed", why: "start", serial: p.serial }); return; }
    pairEnd();
    size = null; front = null;
    // Named before anything shows: what Ask may read of this window is decided by its title (isMine).
    titled(p.name || p.serial);
    set({ phase: "connecting", name: p.name || p.serial, serial: p.serial, why: "", refused: false, dark: false });
    const s = session = (o.createSession || createSession)({
      adb, serial: p.serial, server, log,
      quality: { maxSize: num("desktop.phone.maxSize", 1600), bitRate: num("desktop.phone.bitRate", 8000000), fps: num("desktop.phone.fps", 60) },
      on: {
        name: (name) => { if (session === s && !p.name && name) titled(name); },
        size: (v) => { if (session !== s) return; const first = !size; size = v; if (first) { set({ phase: "live" }); keepLooking(); } shape(first); tell("phone:size", v); },
        config: (v) => { if (session === s) tell("phone:config", v); },
        frame: (v) => { if (session === s) tell("phone:frame", v); },
        clipboard: (text) => { if (session === s && text) o.clipboard(text); },
        front: (names) => { if (session === s) front = names || null; },
        refused: () => { if (session === s) set({ refused: true }); },
        end: (why) => { if (session === s) ended(p, why); },
      },
    });
  }
  function ended(p, why) {
    const was = size;
    session = null; size = null; front = null;
    clearInterval(looking); looking = null;
    if (!here()) return;
    titled("");
    if (was) unshape();
    // The cable out, or the phone out of reach: adb's own list says so in a moment, and the phone opens again by itself when it is back.
    // Still there all the same, and it ended: tried again only when asked, or this would go round for ever.
    // (The list may have said it is gone already, before its sockets closed: then there is nothing to hold back.)
    const there = phones.some((x) => x.serial === p.serial && x.state === "device");
    if (there) left.add(p.serial);
    if (why) set({ phase: "failed", why: why === "gone" ? "gone" : "start", serial: p.serial });
    else state.phase = "wait";
    if (!why || !there) settle();
  }
  function keepLooking() {
    clearInterval(looking);
    const look = () => { if (session && here() && win.isVisible() && !win.isMinimized()) session.look(); };
    look();
    looking = setInterval(look, Math.max(300, num("desktop.phone.frontMs", 1000)));
    if (looking.unref) looking.unref();
  }

  // ---- The window ------------------------------------------------------------------------------------------------------------------

  function titled(name) {
    title = name ? txt("desktop.phone.titleOpen", "{phone} on this computer", { phone: squash(name).slice(0, 60) }) : txt("desktop.phone.title", "Your phone on this computer");
    if (here()) win.setTitle(title);
  }
  /** The window takes the phone's shape: as tall as it was (or as the display lets it be), turned when the phone is. */
  function shape(first) {
    if (!here() || !size || win.isMaximized() || win.isFullScreen()) return;
    const area = o.screen.getDisplayMatching(win.getBounds()).workArea;
    const [cw, ch] = win.getContentSize(), b = win.getBounds();
    const edgeW = b.width - cw, edgeH = b.height - ch;
    if (first) lastBox = b;
    const long = first ? area.height * 0.9 - edgeH - BAR : Math.max(cw, ch - BAR);
    let scale = Math.min(long / Math.max(size.width, size.height), (area.width * 0.95 - edgeW) / size.width, (area.height * 0.95 - edgeH - BAR) / size.height);
    if (!(scale > 0)) scale = 1;
    const w = Math.max(260, Math.round(size.width * scale)), h = Math.max(260, Math.round(size.height * scale) + BAR);
    if (platform === "darwin") try { win.setAspectRatio(size.width / size.height, { width: 0, height: BAR }); } catch { /* bars at the sides */ }
    const x = Math.round(Math.min(Math.max(b.x + (b.width - w - edgeW) / 2, area.x), area.x + area.width - w - edgeW));
    const y = Math.round(Math.min(Math.max(b.y + (first ? (b.height - h - edgeH) / 2 : 0), area.y), area.y + area.height - h - edgeH));
    win.setBounds({ x, y, width: w + edgeW, height: h + edgeH });
  }
  function unshape() {
    if (platform === "darwin") try { win.setAspectRatio(0); } catch { /* as it was */ }
    if (lastBox && !win.isMaximized() && !win.isFullScreen()) win.setBounds(lastBox);
    lastBox = null;
  }

  function open() {
    if (here()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
    state = blank(); up = false; left.clear();
    if (platform === "darwin" && androidCan()) state.tab = "iphone";
    const box = o.fitToDisplay(num("desktop.phone.width", 420), num("desktop.phone.height", 760));
    const w = win = new o.BrowserWindow({
      ...box, minWidth: 260, minHeight: 260, title: txt("desktop.phone.title", "Your phone on this computer"),
      backgroundColor: "#151210", show: false, autoHideMenuBar: true, fullscreenable: true,
      // The picture is decoded and drawn as it comes, in front or behind.
      webPreferences: o.webPrefs({ backgroundThrottling: false }),
    });
    titled("");
    o.hardenWindow(w);
    // The page's own title would take the place of the phone's name.
    w.on("page-title-updated", (e) => e.preventDefault());
    w.once("ready-to-show", () => { if (win === w && !w.isDestroyed()) { w.show(); w.focus(); } });
    w.webContents.on("render-process-gone", () => { if (win === w) try { w.destroy(); } catch { /* gone */ } });
    w.on("closed", () => { if (win === w) shut(); });
    w.loadFile("src/phone/phone.html");
  }
  /** The window gone: the phone let go of, and nothing of this left running but adb, which the next open finds quicker. */
  function shut() {
    win = null; up = false;
    pairEnd();
    if (untrack) untrack();
    untrack = null; phones = [];
    clearInterval(looking); looking = null;
    const s = session;
    session = null; size = null; front = null;
    if (s) s.close();
  }

  // ---- Wi-Fi ---------------------------------------------------------------------------------------------------------------------

  function pairEnd() {
    if (unpair) unpair();
    unpair = null;
    state.qr = null; state.pairing = "";
  }
  function pair() {
    pairEnd();
    if (!adb.ready()) return;
    set({ pairing: "code" });
    unpair = adb.pairQr({
      code: (rows) => set({ qr: rows, pairing: "scan" }),
      // Paired: adb connects to it by itself, and its list says so.
      done: (ok) => { unpair = null; set({ qr: null, pairing: ok ? "paired" : "failed" }); },
    });
  }

  // ---- What the page asks, each checked ----------------------------------------------------------------------------------------------

  const DO = {
    tab: (v) => { if (v === "android" || v === "iphone") { set({ tab: v }); if (v === "android") settle(); } },
    get: () => { state.why = ""; void get(); },
    terms: () => o.openExternal(TERMS_URL),
    pair,
    pairStop: () => { pairEnd(); set({}); },
    pairCode: async (v) => {
      if (unpair) { unpair(); unpair = null; }
      set({ qr: null, pairing: "asking" });
      const r = await adb.pairCode(v && v.address, v && v.code);
      set({ pairing: r.ok ? "paired" : "bad_" + (r.why || "refused") });
    },
    open: (serial) => { const p = phones.find((x) => x.serial === serial && x.state === "device"); if (p && SERIAL.test(serial) && !session) { left.delete(serial); start(p); } },
    retry: () => { if (session) return; if (state.serial) left.delete(state.serial); state.phase = "wait"; settle(); },
    leave: () => { if (session) session.close(); },
    iphone: async () => { if (iphoneCan()) return; const bad = await o.openPath(IPHONE_APP); if (bad) set({ why: "iphone" }); else if (here()) win.close(); },
  };
  const isPoint = (v) => v && [v.x, v.y, v.width, v.height].every(Number.isFinite);
  const PRESS = new Set(["back", "home", "recents", "enter", "backspace", "delete", "tab", "up", "down", "left", "right", "lineStart", "lineEnd", "pageUp", "pageDown", "a", "y", "z", "volumeUp", "volumeDown"]);
  /** One thing done on the picture or the keyboard, as the bytes for the phone. */
  function bytesOf(m) {
    if (!m || typeof m !== "object") return null;
    switch (m.kind) {
      case "down": case "move": case "up": return isPoint(m) ? wire.touch(m) : null;
      case "scroll": return isPoint(m) && Number.isFinite(m.dx) && Number.isFinite(m.dy) ? wire.scroll(m) : null;
      case "text": return typeof m.text === "string" && m.text ? wire.typed(m.text) : null;
      case "paste": return typeof m.text === "string" && m.text ? wire.paste(m.text) : null;
      case "copy": return wire.copy(m.cut === true);
      case "key":
        if (!PRESS.has(m.key)) return null;
        if (m.key === "back") return wire.backOrWake();
        return wire.press(wire.KEY[m.key], (Array.isArray(m.meta) ? m.meta : []).reduce((a, k) => a | (Object.hasOwn(wire.META, k) ? wire.META[k] : 0), 0));
      case "dark": set({ dark: m.on === true }); return wire.display(m.on !== true);
      case "turn": return wire.rotate();
      case "fresh": return wire.fresh();
      default: return null;
    }
  }

  o.ipcMain.on("phone:ready", (e) => { if (!from(e)) return; up = true; tell("knobs", o.payload()); set({}); settle(); });
  o.ipcMain.on("phone:do", (e, name, v) => { if (from(e) && typeof name === "string" && Object.hasOwn(DO, name)) void DO[name](v); });
  o.ipcMain.on("phone:input", (e, m) => { if (!from(e) || !session || state.phase !== "live") return; const b = bytesOf(m); if (b) session.send(b); });

  const isMine = (label) => !!title && here() && state.phase === "live" && squash(label).endsWith(title);
  return {
    open,
    can: () => bool("desktop.phone.enabled", true) && (!androidCan() || platform === "darwin"),
    knobsChanged: (k) => { tell("knobs", k); set({}); },
    shows: isMine,
    sensitive: (label) => isMine(label) && (front === null || PRIVATE_APPS.test(front) || o.looksSensitive(front.replace(/[._]/g, " "))
      || o.knobs.list("desktop.phone.privateApps", []).some((x) => typeof x === "string" && x && front.toLowerCase().includes(x.toLowerCase()))),
    stop: () => { if (here()) try { win.destroy(); } catch { /* gone */ } shut(); adb.stop(); },
  };
}

module.exports = { createPhone, PRIVATE_APPS, BAR };
