// BLIP ON THE SCREEN WHEN THE COMPUTER STARTS: the app started with it, no window, only him (--hidden).
//
// It was a switch that stayed off until someone found it ("Start with the computer" in Settings, "Start at login" in the
// tray), so on most computers nothing started the app, and Blip came only once it was opened. Now it starts with the
// computer unless the person says no (desktop.autoStart.on, the server's word for those who never said), and a no holds
// wherever it was said: the switch (config.json's `autoStart: false`), Windows' own list (Settings > Apps > Startup, Task
// Manager), a Mac's Login Items. So the app puts itself in the computer's list ONCE (remembered in desktop-state.json,
// `loginStart`), and from then on only the switch writes there: gone from the list later, it was taken out, and stays out.
// (It wrote at every start before, which on Windows undid an "off" made in Windows' own list.) What cannot be told is left
// alone.
//
// Where the list is:
//   WINDOWS, THE SITE'S INSTALLER  the Run key, in a value named after the app, and Windows' own "off" for it beside it
//     (StartupApproved). Both are read by NAME, with reg.exe: Electron finds a value only by the path in it, and took one with
//     an older program name for none, so it turned back on what the person had turned off. Written through Electron, with the
//     path in quotes: Electron 31 adds none, and "X0 Bot.exe" has a space in it.
//   WINDOWS, THE MICROSOFT STORE  a startup task of the package (build/startup-task.xml): a package's Run key is its own
//     copy, which Windows never reads. A task passes no argument, so it starts TzStart.exe (native/TzStart.cs), which starts
//     the app with --hidden; the same program, run by the app, says what the task is set to and turns it on or off.
//     (A computer with both copies has both in its lists, and one of them running: oneCopy.js.)
//   A MAC  its login item, through Electron (macOS 13 and later: SMAppService).
//   LINUX  a .desktop file in the person's autostart folder, which every desktop starts at sign-in (freedesktop.org's
//     autostart specification). Electron has no call for it.
//
// Every effect is a dependency (main.js passes its own), so all of it runs in the tests with fakes:
//   d.platform, d.packaged, d.store, d.exe (on Linux the AppImage itself), d.version, d.systemRoot
//   d.autostart, d.argv  Linux: the person's autostart folder, and what this run was started with
//   d.app            Electron's app (get/setLoginItemSettings, isInApplicationsFolder)
//   d.execFile       child_process's
//   d.helper         TzStart.exe's path (the Store copy), "" when it is not there
//   d.choice()       the switch: true, false, undefined (never said), null (config.json cannot be read)
//   d.byDefault()    whether it starts for someone who never said (the server's word)
//   d.hidden()       this run was started with the computer
//   d.load(), d.save(v)  what is remembered: { where, on, version }, and `tried` while it would not go in; or null
//   d.changed()      optional: what the switch shows has changed
//   d.refused()      optional: turned on here, but off in the computer's own settings, where only the person can turn it on
//   d.log(line)      optional
"use strict";
const fs = require("fs");
const path = require("path");
const { readAnswer } = require("./storeUpdate.js");

/** The Run value's name: the AppUserModelId main.js sets, which Electron names it after (build/installer.nsh removes it). */
const LOGIN_NAME = "space.tailzu.desktop";
const ARGS = ["--hidden"];
/** A computer that will not have it in its list (an antivirus, a policy) is asked at this many starts, not at every one. */
const TRIES = 3;
const CV = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion";

// Each place below answers read() with what the computer's list says of this app: "on"; "off", in the list and turned off
// there, by the person or a policy; "none", not in it; null, it could not be told. on() and off() are the switch: they write
// it, and answer with what it says then.

/** Windows' Run key: the site's copy. */
function runKey(d) {
  const item = () => ({ path: `"${d.exe}"`, args: ARGS });
  // Our value in a key: its data, "" when it is not there, undefined for no such key (or refused), null when reg.exe did not answer.
  const value = (key) => new Promise((done) => {
    d.execFile(path.win32.join(d.systemRoot || "C:\\Windows", "System32", "reg.exe"), ["query", key],
      { windowsHide: true, timeout: 10000, encoding: "latin1", maxBuffer: 4 << 20 }, (err, out) => {
        if (err) return done(err.code === 1 ? undefined : null);
        const mine = String(out).split(/\r?\n/).map((l) => /^\s+(\S+)\s+REG_\w+\s*(.*)$/.exec(l)).find((m) => m && m[1] === LOGIN_NAME);
        done(mine ? mine[2] : "");
      });
  });
  async function read() {
    const [run, mark] = await Promise.all([value(CV + "\\Run"), value(CV + "\\Explorer\\StartupApproved\\Run")]);
    if (run === null || mark === null) return null;
    // No Run key at all, or reg.exe not allowed to look (an administrator can say so): its parent key tells which.
    if (run === undefined && (await value(CV)) == null) return null;
    // Windows' "off" is an odd first byte (03, 07), kept when the value itself is gone; an even one, or no mark, is on.
    if (parseInt(String(mark || "").slice(0, 2), 16) % 2 === 1) return "off";
    return run ? "on" : "none";
  }
  return {
    where: "run", read,
    // Also takes Windows' own "off" away: only for the switch, turned on by the person now.
    on: () => { d.app.setLoginItemSettings({ openAtLogin: true, ...item() }); return read(); },
    off: () => { d.app.setLoginItemSettings({ openAtLogin: false }); return read(); },
    // An older build's value: the path without quotes, or an older program name.
    stale: () => d.app.getLoginItemSettings(item()).openAtLogin !== true,
    // Taken out by the switch, it is in none of Windows' lists: nothing but this app puts it back.
    onlyOurs: true,
  };
}

/** The package's startup task: the Store's copy. */
function startupTask(d) {
  const STATES = { Enabled: "on", EnabledByPolicy: "on", DisabledByUser: "off", DisabledByPolicy: "off", Disabled: "none" };
  const ask = (step) => new Promise((done) => {
    d.execFile(d.helper, [step], { windowsHide: true, timeout: 30000, encoding: "utf8" }, (err, out) => {
      const a = readAnswer(out);
      if (!a || !a.ok) d.log(`the startup task did not answer "${step}": ${(a && (a.error || a.hresult)) || (err && err.message) || "nothing"}`);
      done(a && a.ok ? STATES[a.state] || null : null);
    });
  });
  return {
    where: "task",
    // (Windows never lets the app undo a person's "off": asked to turn it on, the task stays as it is and says so.)
    read: () => ask("state"), on: () => ask("on"), off: () => ask("off"),
  };
}

/** A Mac's login item. */
function macItem(d) {
  // macOS gives the item to whichever copy looked at it last, so one opened from its disk image, or straight from Downloads,
  // does not even look: the item would go when that copy does. One the person turned on themselves may be anywhere.
  const here = () => d.app.isInApplicationsFolder() || d.choice() === true;
  const now = () => {
    const s = d.app.getLoginItemSettings();
    if (s.status === "requires-approval") return "off";   // switched off in Login Items (macOS 13 and later say so)
    return s.openAtLogin ? "on" : "none";
  };
  return {
    where: "mac",
    read: () => (here() ? now() : null),
    on: () => { d.app.setLoginItemSettings({ openAtLogin: true }); return now(); },
    off: () => { d.app.setLoginItemSettings({ openAtLogin: false }); return now(); },
    // Whether an app replaced by its update keeps its item is Apple's to say: there when the last version ran and gone in this
    // one, the update lost it. (Windows' two are known to keep theirs.)
    updatesMayLose: true,
  };
}

/** Linux: our own file in the autostart folder. */
function autostartFile(d) {
  const file = path.posix.join(d.autostart, LOGIN_NAME + ".desktop");
  // A program's path in quotes, as Exec wants it: \ " ` $ behind a backslash (doubled, as every backslash in these files is),
  // and a percent sign twice.
  const quoted = `"${d.exe.replace(/["`$\\]/g, "\\$&").replace(/\\/g, "\\\\").replace(/%/g, "%%")}"`;
  // What this run needed to start at all, the next one needs too: many computers run an AppImage only without the sandbox.
  const needs = d.argv.filter((a) => /^--(no-sandbox|disable-gpu|ozone-platform[\w=-]*)$/.test(a));
  // (TryExec: a computer the AppImage was deleted from skips the file.)
  const text = ["[Desktop Entry]", "Type=Application", "Name=X0 Bot", `Exec=${[quoted, ...needs, ...ARGS].join(" ")}`,
    `TryExec=${d.exe.replace(/\\/g, "\\\\")}`, "Terminal=false", ""].join("\n");
  /** Its own group's keys. */
  function keys() {
    const all = fs.readFileSync(file, "utf8").split(/^\[/m).find((g) => g.startsWith("Desktop Entry]")) || "";
    return Object.fromEntries([...all.matchAll(/^([\w-]+)[ \t]*=[ \t]*(.*?)\s*$/gm)].map((m) => [m[1], m[2]]));
  }
  function read() {
    if (!fs.existsSync(file)) return "none";
    const k = keys();
    // Switched off in the desktop's own settings: KDE's and Xfce's write the first, GNOME's the second.
    return k.Hidden === "true" || k["X-GNOME-Autostart-enabled"] === "false" ? "off" : "on";
  }
  return {
    where: "autostart", read,
    on: () => { fs.mkdirSync(d.autostart, { recursive: true }); fs.writeFileSync(file, text); return read(); },
    off: () => { fs.rmSync(file, { force: true }); return read(); },
    // Another AppImage's (this one was moved, or fetched again under another name), or without what this run needed.
    stale: () => { const exec = keys().Exec || ""; return ![quoted, ...needs].every((x) => exec.includes(x)); },
    onlyOurs: true,
  };
}

function createLoginStart(d0) {
  const d = Object.assign({ changed() {}, refused() {}, log() {} }, d0);
  const place = !d.packaged ? null
    : d.platform === "win32" ? (d.store ? (d.helper ? startupTask(d) : null) : runKey(d))
      : d.platform === "darwin" ? macItem(d) : d.platform === "linux" ? autostartFile(d) : null;
  let last = null;                    // the list as last read
  let presses = 0;                    // of the switch
  let tail = Promise.resolve();
  const failed = (e) => { d.log("the login start: " + ((e && e.message) || e)); return null; };
  /** One thing at a time, so the switch pressed twice, or a look while the list is written, never cross. Never rejects. */
  const inTurn = (f) => (tail = tail.then(f).catch(failed));
  const attempt = async (f) => { try { return await f(); } catch (e) { return failed(e); } };

  /** What is remembered of THIS list: the Store copy's first launch brings the site's copy's file over, notes and all. */
  const note = () => { const r = d.load(); return r && place && r.where === place.where ? r : null; };
  /** With them, the no the person had said to the site's copy in Windows' own list. */
  const broughtNo = () => { const r = d.load(); return !!r && r.on === false && !r.tried; };
  function remember(on) {
    const r = note();
    if (!r || r.on !== on || r.version !== d.version) d.save({ where: place.where, on, version: d.version });
  }

  /** What the switch shows: what the computer's list says; while that cannot be told, what was asked for. */
  function shown() {
    if (last !== null) return last === "on";
    const said = d.choice();
    return said === undefined ? !!(note() || {}).on : said === true;
  }
  /** What the list says, as of press `n` of the switch. Read or written before the last press, it says nothing of that one: shown,
   *  it put the switch back for a moment (the click that brings the window to the front has the list read, and is often on it). */
  function put(v, n = presses) {
    if (n !== presses) return v;
    const was = shown();
    last = v;
    if (shown() !== was) d.changed();
    return v;
  }
  const look = async () => { const n = presses; return put(place ? await attempt(() => place.read()) : null, n); };
  const write = async (on, n = presses) => put(await attempt(() => (on ? place.on() : place.off())), n);

  /** At a start of the app: into the list if it belongs there and never was. */
  const atStart = () => inTurn(async () => {
    if (!place) return;
    const at = await look(), said = d.choice(), before = note();
    if (at === null) return d.log("it cannot be told whether it starts with the computer; left as it is");
    if (at === "off") { remember(false); return d.log("off in the computer's own settings; left so"); }
    if (at === "on") {
      // (Not while Windows is starting its list, of which this run is one: it says not to write there then.)
      if (!d.hidden()) {
        if (said === false && place.onlyOurs) { await write(false); return d.log("off in config.json: taken out of the computer's list"); }
        if (said !== false && place.stale && await attempt(() => place.stale())) { await write(true); d.log("written again as it should be"); }
      }
      remember(true);
      return d.log("starts with the computer");
    }
    // Not in the list.
    if (said === false || said === null) return d.log(said === null ? "config.json cannot be read; left as it is" : "off in Settings");
    const lost = place.updatesMayLose && before && before.on && before.version !== d.version;
    const tried = (before && before.tried) || 0;
    if (before && !lost && !(tried > 0 && tried < TRIES)) { remember(false); return d.log(tried ? "would not go into the computer's list; left so" : "taken out of the computer's list; left so"); }
    if (d.hidden()) return d.log("started hidden, though not by the computer's list; left so");
    if (!before && broughtNo()) { remember(false); return d.log("turned off in the site's copy; left so"); }
    if (said === undefined && !d.byDefault()) return d.log("does not start with the computer (the server's word)");
    const now = await write(true);
    if (now === "on" || now === "off") remember(now === "on");
    else d.save({ where: place.where, on: false, version: d.version, tried: tried + 1 });
    d.log(now === "on" ? "starts with the computer from now on" : `could not be put in the computer's list (${now || "it cannot be told"})`);
  });

  /** The switch, already saved. Resolves once the list is written and read again. */
  function set(on) {
    if (!place) return Promise.resolve();
    const n = ++presses;
    put(on ? "on" : "none");          // shown at once; what the list then says corrects it
    return inTurn(async () => {
      const now = await write(on, n);
      if (now === "on" || now === "off") remember(now === "on");
      d.log(`switched ${on ? "on" : "off"}: ${now || "it cannot be told"}`);
      if (on && now === "off" && n === presses) d.refused();
    });
  }

  /** The app itself is gone (a Mac's Trash): out of the list, and a yes forgotten, so a copy put back goes in again. (A no is
   *  kept. A package takes its task along, and Linux's file is skipped without its program.) */
  function gone() {
    if ((note() || {}).on) d.save(null);
    if (place && /^(run|mac)$/.test(place.where)) { try { place.off(); } catch { /* best effort */ } }
  }

  /** Read again: they may have been in the computer's own settings. An off or a removal seen now is remembered now (once this
   *  version has had its look at the start: a Mac's update is told there from a removal). */
  const refresh = () => inTurn(async () => {
    const now = await look(), r = note();
    if (now !== null && r && r.version === d.version) remember(now === "on");
  });

  return { atStart, set, shown, gone, refresh };
}

module.exports = { createLoginStart, LOGIN_NAME };
