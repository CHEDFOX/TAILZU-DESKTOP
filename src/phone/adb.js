/**
 * ADB: GOOGLE'S OWN CONNECTOR TO AN ANDROID PHONE.
 *
 * It is what reaches the phone over a cable or Wi-Fi, once the person turns on USB (or wireless) debugging there and says yes to this
 * computer on the phone. It is not shipped with X0: when the person asks for it, it is downloaded from Google's own address, under
 * Google's terms (the window links them), and kept only if it is byte for byte the release named here.
 *
 *   const a = createAdb({ dir, fetch, log });
 *   a.supported()            a release exists for this computer
 *   a.ready()                it is here
 *   await a.get(progress)    downloads it; progress(0..1)
 *   await a.run(args, o)     { ok, out, err }; never rejects
 *   a.spawn(args, stdio)     a long-lived one
 *   a.track(on)              the phones there are, now and on every change: on([{ serial, state, name, wifi }]); returns stop()
 *   a.pairQr(on)             a QR code to scan on the phone: on.code(rows of booleans), on.done(ok); returns stop()
 *   await a.pairCode(address, code)
 *   a.stop()                 at quit: the background adb goes, if it was this app that started it
 */
"use strict";
const childProcess = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const path = require("path");
const { unzip } = require("../dictation/offline/modelFile.js");

const RELEASE = "37.0.3";
const TERMS_URL = "https://developer.android.com/studio/terms";
const from = (os) => `https://dl.google.com/android/repository/platform-tools_r${RELEASE}-${os}.zip`;
const RELEASES = Object.freeze({
  linux: { url: from("linux"), sha256: "214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1", bytes: 9571024, keep: ["adb", "lib64/libc++.so", "NOTICE.txt"] },
  darwin: { url: from("darwin"), sha256: "df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6", bytes: 16597626, keep: ["adb", "lib64/libc++.dylib", "NOTICE.txt"] },
  win32: { url: from("win"), sha256: "89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d", bytes: 8188601, keep: ["adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt"] },
});
const SERVER_PORT = 5037;

/** A phone's name to adb: what `adb devices` prints, and nothing a shell or an option could be made of. */
const SERIAL = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]()% ]{0,127}$/;
/** "192.168.1.20:37099", as the phone shows it. */
const ADDRESS = /^(?:\d{1,3}\.){3}\d{1,3}:\d{2,5}$/;

/** `adb devices -l`'s lines as phones. The same phone on the cable and on Wi-Fi is one phone, on the cable. */
function parseDevices(text) {
  const all = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = /^(\S.*?)\s+(device|offline|unauthorized|authorizing|connecting|recovery|sideload|bootloader|no permissions.*?)(?:\s+(.*))?$/.exec(line.trim());
    if (!m || !SERIAL.test(m[1]) || /^List of devices/.test(line)) continue;
    const model = /(?:^|\s)model:(\S+)/.exec(m[3] || "");
    const over = /^adb-(.+?)-[A-Za-z0-9]+(?: \(\d+\))?\._adb-tls-connect\._tcp\.?$/.exec(m[1]);
    const wifi = !!over || /:\d+$/.test(m[1]);
    all.push({
      serial: m[1], state: m[2].startsWith("no permissions") ? "no permissions" : m[2],
      name: model ? model[1].replace(/_/g, " ") : "", wifi, id: over ? over[1] : m[1],
    });
  }
  const wired = new Set(all.filter((d) => !d.wifi && d.state === "device").map((d) => d.id));
  return all.filter((d) => !d.wifi || !wired.has(d.id)).map(({ id, ...d }) => d);
}

/** What `adb track-devices` writes: each list with its length in four hex digits before it. `on(text)` for each whole one. */
function trackReader(on) {
  let held = Buffer.alloc(0);
  return (chunk) => {
    held = Buffer.concat([held, chunk]);
    while (held.length >= 4) {
      const n = parseInt(held.toString("latin1", 0, 4), 16);
      if (!Number.isFinite(n)) { held = Buffer.alloc(0); return; }
      if (held.length < 4 + n) return;
      on(held.toString("utf8", 4, 4 + n));
      held = held.subarray(4 + n);
    }
  };
}

/**
 * The QR code `adb pair --qr` draws in a terminal, as rows of true (dark) and false: each character is two squares, one above the
 * other, a filled half being light. The blank border it draws is dropped. null when there is no whole code in the text.
 */
function readQr(text) {
  const lines = String(text || "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).filter((l) => /^[█▀▄ ]{21,}$/.test(l));
  if (!lines.length || lines.some((l) => l.length !== lines[0].length)) return null;
  let rows = [];
  for (const l of lines) {
    rows.push([...l].map((c) => c === " " || c === "▄"));
    rows.push([...l].map((c) => c === " " || c === "▀"));
  }
  // Not the code's: the light border, and the line below it, whose lower half is the terminal showing through (all "dark").
  const border = (r) => !r.includes(true) || !r.includes(false);
  while (rows.length && border(rows[0])) rows.shift();
  while (rows.length && border(rows[rows.length - 1])) rows.pop();
  if (!rows.length) return null;
  const left = Math.min(...rows.map((r) => (r.includes(true) ? r.indexOf(true) : Infinity))), right = Math.max(...rows.map((r) => r.lastIndexOf(true)));
  rows = rows.map((r) => r.slice(left, right + 1));
  const n = rows.length;
  return n >= 21 && (n - 21) % 4 === 0 && rows[0].length === n ? rows : null;
}

function createAdb(deps) {
  const d = Object.assign({ platform: process.platform, arch: process.arch, releases: RELEASES, spawn: childProcess.spawn, env: process.env }, deps);
  const log = (line) => { try { if (d.log) d.log("adb: " + line); } catch { /* the line only */ } };
  const home = path.join(d.dir, "platform-tools-" + RELEASE);
  const bin = path.join(home, d.platform === "win32" ? "adb.exe" : "adb");
  // Google makes no adb for Linux on ARM.
  const release = () => (d.platform === "linux" && d.arch !== "x64" ? null : d.releases[d.platform] || null);
  let getting = null, ours = false, checked = null;
  const alive = new Set();

  const ready = () => { try { return fs.statSync(bin).size > 0; } catch { return false; } };

  async function download(progress) {
    const r = release();
    if (!r) throw new Error("no adb for this computer");
    const res = await d.fetch(r.url);
    if (!res.ok || !res.body) throw new Error("Google's server said " + res.status);
    const parts = [];
    let got = 0;
    for await (const chunk of res.body) {
      got += chunk.length;
      if (got > r.bytes) throw new Error("more came than the release has");
      parts.push(Buffer.from(chunk));
      try { progress(got / r.bytes); } catch { /* the bar only */ }
    }
    const zip = Buffer.concat(parts);
    if (crypto.createHash("sha256").update(zip).digest("hex") !== r.sha256) throw new Error("what came is not the release");
    // Written beside its place and moved there whole, so a stop half way never leaves half a program to run.
    const tmp = home + ".part";
    await fs.promises.rm(tmp, { recursive: true, force: true });
    for (const f of await unzip(zip, 200 << 20)) {
      const name = f.name.replace(/^platform-tools\//, "");
      if (!r.keep.includes(name)) continue;
      const to = path.join(tmp, name);
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      await fs.promises.writeFile(to, f.data, { mode: 0o755 });
    }
    await fs.promises.rm(home, { recursive: true, force: true });
    await fs.promises.rename(tmp, home);
    if (!ready()) throw new Error("the release has no adb in it");
    log("got " + RELEASE);
  }
  /** One download at a time; a second asker waits for the first. Rejects with why. */
  function get(progress = () => {}) {
    if (ready()) return Promise.resolve();
    if (!getting) getting = download(progress).finally(() => { getting = null; });
    return getting;
  }

  /** Whether somebody's adb (Android Studio's, say) is already at work here: then it is not ours to end. */
  function begin() {
    if (!checked) {
      checked = new Promise((resolve) => {
        const s = net.connect({ host: "127.0.0.1", port: SERVER_PORT });
        const end = (there) => { s.destroy(); ours = !there; resolve(); };
        s.setTimeout(1000, () => end(false));
        s.once("connect", () => end(true)); s.once("error", () => end(false));
      });
    }
    return checked;
  }

  function spawnAdb(args, stdio = ["ignore", "pipe", "pipe"]) {
    const child = d.spawn(bin, args, { stdio, windowsHide: true, env: d.env });
    alive.add(child);
    const gone = () => alive.delete(child);
    child.on("error", gone); child.on("exit", gone);
    return child;
  }

  async function run(args, o = {}) {
    await begin();
    return new Promise((resolve) => {
      let child, out = "", err = "", done = false;
      const end = (ok, why) => { if (done) return; done = true; clearTimeout(timer); resolve({ ok, out, err: err || why || "" }); };
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } end(false, "timeout"); }, o.ms || 15000);
      try { child = spawnAdb(args); } catch (e) { end(false, String((e && e.message) || e)); return; }
      child.stdout.on("data", (b) => { if (out.length < 1 << 20) out += b; });
      child.stderr.on("data", (b) => { if (err.length < 1 << 16) err += b; });
      child.on("error", (e) => end(false, e.message));
      // `exit`, not `close`: the adb this one may leave running in the background holds the pipes open.
      child.on("exit", (code) => setImmediate(() => end(code === 0)));
    });
  }

  function track(on) {
    let stopped = false, child = null, timer = null;
    const go = async () => {
      // A command of its own first: it starts the background adb if none is, and says so where nobody parses it.
      await run(["start-server"], { ms: 30000 });
      if (stopped) return;
      try { child = spawnAdb(["track-devices", "-l"], ["ignore", "pipe", "ignore"]); } catch { again(); return; }
      child.stdout.on("data", trackReader((text) => { if (!stopped) on(parseDevices(text)); }));
      child.on("error", again); child.on("exit", again);
    };
    const again = () => { if (stopped || timer) return; timer = setTimeout(() => { timer = null; void go(); }, 2000); };
    void go();
    return () => { stopped = true; clearTimeout(timer); if (child) try { child.kill(); } catch { /* gone */ } };
  }

  function pairQr(on) {
    let text = "", shown = false, stopped = false, child = null;
    const end = (ok) => { if (stopped) return; stopped = true; on.done(ok); };
    void begin().then(() => {
      if (stopped) return;
      try { child = spawnAdb(["pair", "--qr"]); } catch { end(false); return; }
      const heard = (b) => {
        text += b.toString("utf8");
        if (!shown) { const rows = readQr(text); if (rows && /\n\s*\n/.test(text.slice(text.lastIndexOf("█")))) { shown = true; on.code(rows); } }
      };
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      child.stdout.on("data", heard); child.stderr.on("data", heard);
      child.on("error", () => end(false));
      child.on("exit", (code) => { if (!stopped && !/success/i.test(text)) log("pair: " + text.replace(/[█▀▄]/g, "").trim().slice(-160)); end(code === 0 && /success/i.test(text)); });
    });
    return () => { stopped = true; if (child) try { child.kill(); } catch { /* gone */ } };
  }

  async function pairCode(address, code) {
    const at = String(address || "").trim(), c = String(code || "").replace(/\s+/g, "");
    if (!ADDRESS.test(at)) return { ok: false, why: "address" };
    if (!/^\d{6}$/.test(c)) return { ok: false, why: "code" };
    const r = await run(["pair", at, c], { ms: 20000 });
    return { ok: r.ok && /success/i.test(r.out), why: r.ok ? "" : "refused" };
  }

  function stop() {
    for (const c of [...alive]) try { c.kill(); } catch { /* gone */ }
    if (!checked || !ours || !ready()) return;
    // Not waited for: the app is quitting.
    try { d.spawn(bin, ["kill-server"], { stdio: "ignore", windowsHide: true, detached: true, env: d.env }).unref(); } catch { /* it stays */ }
  }

  return { supported: () => !!release(), megabytes: () => (release() ? Math.round(release().bytes / 1e6) : 0), ready, get, run, spawn: spawnAdb, track, pairQr, pairCode, stop, bin };
}

module.exports = { createAdb, parseDevices, trackReader, readQr, SERIAL, RELEASES, TERMS_URL };
