"use strict";
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const wire = require("./wire.js");
const { createAdb, parseDevices, trackReader, readQr, RELEASES } = require("./adb.js");
const { frontOf } = require("./session.js");
const { createPhone } = require("./phone.js");
const V = require("./view.js");
const frontApp = require("../context/frontApp.js");

const u32 = (...v) => Buffer.concat(v.map((n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }));

// ---- wire.js: the bytes, against scrcpy's own tests (app/tests/test_control_msg_serialize.c, 5.2) --------------------------------

test("a touch is what scrcpy's own client sends for a finger", () => {
  assert.deepStrictEqual([...wire.touch({ kind: "down", x: 100, y: 200, width: 1080, height: 1920 })], [
    2, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe, 0, 0, 0, 0x64, 0, 0, 0, 0xc8, 0x04, 0x38, 0x07, 0x80, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]);
  const up = wire.touch({ kind: "up", x: 5000, y: -3, width: 1080, height: 1920, second: true });
  assert.strictEqual(up[1], 1);
  assert.strictEqual(up.readBigInt64BE(2), -3n);
  assert.strictEqual(up.readInt32BE(10), 1079);   // held inside the picture
  assert.strictEqual(up.readInt32BE(14), 0);
  assert.strictEqual(up.readUInt16BE(22), 0);     // no pressure once it is up
});
test("a scroll, a key, the clipboard: the same bytes scrcpy's own tests expect", () => {
  assert.deepStrictEqual([...wire.scroll({ x: 260, y: 1026, width: 1080, height: 1920, dx: 16, dy: -16 })],
    [3, 0, 0, 1, 4, 0, 0, 4, 2, 4, 0x38, 7, 0x80, 0x7f, 0xff, 0x80, 0, 0, 0, 0, 0]);
  assert.deepStrictEqual([...wire.key(66, false, 0x41, 5)], [0, 1, 0, 0, 0, 0x42, 0, 0, 0, 5, 0, 0, 0, 0x41]);
  assert.deepStrictEqual([...wire.paste("hello")], [9, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 5, ...Buffer.from("hello")]);
  assert.deepStrictEqual([...wire.copy()], [8, 1]);
  assert.deepStrictEqual([...wire.copy(true)], [8, 2]);
});
test("plain letters are typed; another script, an emoji or a long piece is pasted, and never cut through a character", () => {
  assert.strictEqual(wire.typed("hi there")[0], 1);
  for (const s of ["नमस्ते", "é", "👍", "x".repeat(301), "two\nlines"]) assert.strictEqual(wire.typed(s)[0], 9, s.slice(0, 9));
  const long = wire.paste("é".repeat(200000));
  assert.ok(long.length <= 1 << 18);
  assert.ok(!long.subarray(14).toString("utf8").includes("\ufffd"));
});

const HEAD = Buffer.concat([Buffer.from([0]), Buffer.concat([Buffer.from("Pixel 8"), Buffer.alloc(57)]), Buffer.from("h264")]);
const SPS = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x29, 0xda, 0, 0, 0, 1, 0x68, 1]);
const STREAM = Buffer.concat([HEAD, u32(0x80000000, 720, 1600), u32(0x40000000, 0, SPS.length), SPS, u32(0x20000000, 0, 3), Buffer.from([1, 2, 3]), u32(0, 16667, 2), Buffer.from([4, 5]), u32(0x80000000, 1600, 720)]);
function read(chunks) {
  const got = [], r = wire.createReader({ name: (n) => got.push(["name", n]), size: (s) => got.push(["size", s.width, s.height]), config: (c) => got.push(["config", c.codec, c.data.length]),
    frame: (f) => got.push(["frame", f.key, f.at, [...f.data].join()]), bad: (w) => got.push(["bad", w]) });
  for (const c of chunks) r.push(c);
  return got;
}
test("the picture's stream reads the same however it is cut: the name, the size, the codec, frames, and a turned phone", () => {
  const want = [["name", "Pixel 8"], ["size", 720, 1600], ["config", "avc1.42c029", SPS.length], ["frame", true, 0, "1,2,3"], ["frame", false, 16667, "4,5"], ["size", 1600, 720]];
  assert.deepStrictEqual(read([STREAM]), want);
  assert.deepStrictEqual(read([...STREAM].map((b) => Buffer.from([b]))), want);
  assert.deepStrictEqual(read([STREAM.subarray(0, 70), STREAM.subarray(70, 111), STREAM.subarray(111)]), want);
});
test("a stream gone wrong is said once and read no further", () => {
  const got = read([Buffer.concat([HEAD, u32(0, 0, 0xffffff00)]), STREAM]);
  assert.strictEqual(got.filter((x) => x[0] === "bad").length, 1);
  assert.strictEqual(got[got.length - 1][0], "bad");
  assert.deepStrictEqual(read([Buffer.concat([Buffer.alloc(65), u32(1)])]).map((x) => x[0]), ["bad"]);
});
test("what the phone says back: its clipboard, whole, past an acknowledgement", () => {
  const got = [], r = wire.createReplies({ clipboard: (t) => got.push(t), bad: (w) => got.push("bad " + w) });
  const text = Buffer.from("नमस्ते"), all = Buffer.concat([Buffer.from([1]), Buffer.alloc(8), Buffer.from([0]), u32(text.length), text]);
  for (const b of all) r.push(Buffer.from([b]));
  assert.deepStrictEqual(got, ["नमस्ते"]);
});
test("the phone's program in the app is the release it says it is", () => {
  const data = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "phone", "scrcpy-server"));
  assert.strictEqual(crypto.createHash("sha256").update(data).digest("hex"), wire.SERVER_SHA256);
});

// ---- adb.js ------------------------------------------------------------------------------------------------------------------------

test("adb's list as phones: each state, a name, and one phone on both the cable and Wi-Fi told once", () => {
  assert.deepStrictEqual(parseDevices([
    "List of devices attached",
    "R5CT10ABCDE            device usb:1-1 product:b0q model:SM_S908B device:b0q transport_id:1",
    "adb-R5CT10ABCDE-x9YzQ1._adb-tls-connect._tcp device product:b0q model:SM_S908B transport_id:4",
    "adb-39081FDJH00-Ab12Cd (2)._adb-tls-connect._tcp device product:shiba model:Pixel_8 transport_id:5",
    "ZY22                   unauthorized usb:1-2 transport_id:2",
    "0123456789ABCDEF       no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-3 transport_id:3",
    "192.168.1.20:5555      offline transport_id:7", ""].join("\n")), [
    { serial: "R5CT10ABCDE", state: "device", name: "SM S908B", wifi: false },
    { serial: "adb-39081FDJH00-Ab12Cd (2)._adb-tls-connect._tcp", state: "device", name: "Pixel 8", wifi: true },
    { serial: "ZY22", state: "unauthorized", name: "", wifi: false },
    { serial: "0123456789ABCDEF", state: "no permissions", name: "", wifi: false },
    { serial: "192.168.1.20:5555", state: "offline", name: "", wifi: true },
  ]);
  assert.deepStrictEqual(parseDevices("-s	device\n$(reboot)	device"), []);
});
test("adb's running list, in whole lists however it comes", () => {
  const got = [], push = trackReader((t) => got.push(t));
  for (const c of ["00", "05abc", "de0000", "0002hi"]) push(Buffer.from(c));
  assert.deepStrictEqual(got, ["abcde", "", "hi"]);
});
test("the code adb draws in a terminal, read back square by square", () => {
  // A 21-square pattern with a dark frame, drawn as adb draws it: two rows to a line, a border, a last half line.
  const n = 21, code = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_2, x) => x === 0 || y === 0 || x === n - 1 || y === n - 1 ? (x + y) % 7 !== 3 : (x * y) % 3 === 0));
  code[0][0] = code[n - 1][n - 1] = true;
  const wide = n + 8, light = Array(wide).fill(false), rows = [...Array(4).fill(light), ...code.map((r) => [...Array(4).fill(false), ...r, ...Array(4).fill(false)]), ...Array(4).fill(light)];
  const lines = [];
  for (let y = 0; y < rows.length; y += 2) lines.push("\x1b[97;40m" + rows[y].map((d, x) => { const b = rows[y + 1] ? rows[y + 1][x] : true; return d ? (b ? " " : "▄") : b ? "▀" : "█"; }).join("") + "\x1b[0m");
  const text = "Scan QR code to pair device:\n\n" + lines.join("\n") + "\n\nWaiting for device to scan QR code...\n";
  assert.deepStrictEqual(readQr(text), code);
  assert.deepStrictEqual(readQr(text.replace(/\n/g, "\r\n")), code);
  assert.strictEqual(readQr("adb: usage: pair HOST[:PORT] [PAIRING CODE]"), null);
  assert.strictEqual(readQr(text.split("\n").slice(0, 9).join("\n")), null);
});

/** A zip of stored files, as small as one is. */
function zipOf(files) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), data = Buffer.from(text), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, data); dir.push(c, n); at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "x0-phone-"));
test("Google's tool: only the pinned release is kept, only the files it needs, and a wrong one leaves nothing behind", async () => {
  const zip = zipOf({ "platform-tools/adb": "#!adb", "platform-tools/fastboot": "no", "platform-tools/NOTICE.txt": "n" });
  const sha256 = crypto.createHash("sha256").update(zip).digest("hex");
  const make = (release, body = zip) => { const dir = tmp(); return { dir, a: createAdb({ dir, platform: "linux", arch: "x64", releases: { linux: release }, fetch: async () => ({ ok: true, status: 200, body: [body.subarray(0, 40), body.subarray(40)] }) }) }; };
  const good = make({ url: "u", sha256, bytes: zip.length, keep: ["adb", "NOTICE.txt"] });
  assert.strictEqual(good.a.ready(), false);
  const told = [];
  await Promise.all([good.a.get((p) => told.push(p)), good.a.get()]);
  assert.strictEqual(good.a.ready(), true);
  assert.strictEqual(told[told.length - 1], 1);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(good.a.bin)).sort(), ["NOTICE.txt", "adb"]);
  const swapped = make({ url: "u", sha256: "0".repeat(64), bytes: zip.length, keep: ["adb"] });
  await assert.rejects(swapped.a.get(), /not the release/);
  assert.deepStrictEqual(fs.readdirSync(swapped.dir), []);
  const bigger = make({ url: "u", sha256, bytes: 50, keep: ["adb"] });
  await assert.rejects(bigger.a.get(), /more came/);
});
test("each system has its release, from Google, and Linux on ARM has none", () => {
  for (const [os_, r] of Object.entries(RELEASES)) { assert.match(r.url, /^https:\/\/dl\.google\.com\/android\/repository\//, os_); assert.match(r.sha256, /^[0-9a-f]{64}$/); }
  assert.strictEqual(createAdb({ dir: "x", platform: "linux", arch: "arm64" }).supported(), false);
  assert.strictEqual(createAdb({ dir: "x", platform: "win32", arch: "arm64" }).supported(), true);
});
test("pairing by a code: an address or a code that cannot be one never reaches adb", async () => {
  const a = createAdb({ dir: tmp(), spawn: () => { throw new Error("ran"); } });
  assert.deepStrictEqual(await a.pairCode("example.com:1", "123456"), { ok: false, why: "address" });
  assert.deepStrictEqual(await a.pairCode("192.168.1.20:37099", "12345"), { ok: false, why: "code" });
});

// ---- session.js --------------------------------------------------------------------------------------------------------------------

test("which app the phone shows, from its own lines: the app, a dialog over it, the system's shade alone", () => {
  assert.strictEqual(frontOf("  mCurrentFocus=Window{25be58a u0 com.android.settings/com.android.settings.Settings}\n  mFocusedApp=AppWindowToken{3412c0e token=Token{2bce209 ActivityRecord{afc1710 u0 com.android.settings/.Settings t2}}}"), "com.android.settings");
  assert.strictEqual(frontOf("mCurrentFocus=Window{1 u0 NotificationShade}\nmFocusedApp=ActivityRecord{2 u0 com.chase.sig.android/.Home t91}"), "com.chase.sig.android");
  assert.strictEqual(frontOf("mCurrentFocus=Window{1 u0 com.google.android.permissioncontroller/x.Y}\nmFocusedApp=ActivityRecord{2 u10 com.phonepe.app/.Home t91}"), "com.google.android.permissioncontroller com.phonepe.app");
  assert.strictEqual(frontOf("mCurrentFocus=null"), "");
});

// ---- view.js -----------------------------------------------------------------------------------------------------------------------

test("a click on the picture is that place on the phone, in a window of any shape", () => {
  const size = { width: 720, height: 1600 }, box = V.fit({ width: 1000, height: 800 }, size);
  assert.deepStrictEqual([box.width, box.height, box.x, box.y], [360, 800, 320, 0]);
  assert.deepStrictEqual(V.place({ x: 320 + 180, y: 400 }, box, size), { x: 360, y: 800, inside: true });
  assert.deepStrictEqual(V.place({ x: 100, y: 900 }, box, size), { x: 0, y: 1599, inside: false });
  assert.deepStrictEqual(V.across({ x: 0, y: 0 }, size), { x: 719, y: 1599 });
});
test("keys: the phone's own, copy and cut, paste left to the page, and characters left to come as text", () => {
  const k = (key, o = {}) => ({ key, ...o });
  assert.deepStrictEqual(V.keyOf(k("Enter")), { key: "enter", meta: [] });
  assert.deepStrictEqual(V.keyOf(k("Escape")), { key: "back", meta: [] });
  assert.deepStrictEqual(V.keyOf(k("ArrowLeft", { shiftKey: true, ctrlKey: true })), { key: "left", meta: ["shift", "ctrl"] });
  assert.deepStrictEqual(V.keyOf(k("c", { ctrlKey: true })), { copy: true });
  assert.strictEqual(V.keyOf(k("c", { ctrlKey: true }), true), null);
  assert.deepStrictEqual(V.keyOf(k("c", { metaKey: true }), true), { copy: true });
  assert.strictEqual(V.keyOf(k("v", { ctrlKey: true })), "own");
  assert.deepStrictEqual(V.keyOf(k("a", { ctrlKey: true })), { key: "a", meta: ["ctrl"] });
  assert.strictEqual(V.keyOf(k("h")), null);
  assert.strictEqual(V.keyOf(k("@", { ctrlKey: true, altKey: true })), null);   // AltGr writes a character
  assert.deepStrictEqual(V.notches({ deltaX: 0, deltaY: 100, deltaMode: 0 }), { dx: -0, dy: -1 });
});

// ---- phone.js: the window and what decides -------------------------------------------------------------------------------------------

function rig(o = {}) {
  const ipc = new EventEmitter(), sent = [], sessions = [], wins = [];
  let onList = null;
  const flags = o.flags || {};
  class Win extends EventEmitter {
    constructor(opts) { super(); this.opts = opts; this.b = { x: 100, y: 50, width: 420, height: 800 }; this.webContents = Object.assign(new EventEmitter(), { send: (c, v) => sent.push([c, v]) }); wins.push(this); }
    isDestroyed() { return !!this.dead; } isMinimized() { return false; } isVisible() { return true; } isMaximized() { return false; } isFullScreen() { return false; }
    show() {} focus() {} loadFile(f) { this.file = f; } setTitle(t) { this.title = t; } getBounds() { return this.b; } setBounds(b) { this.b = b; } getContentSize() { return [this.b.width, this.b.height - 28]; } setAspectRatio() {}
    destroy() { this.dead = true; this.emit("closed"); } close() { this.destroy(); }
  }
  const adb = { supported: () => true, megabytes: () => 10, isReady: o.ready !== false, ready: () => adb.isReady, get: async () => { if (o.noNet) throw new Error("offline"); adb.isReady = true; }, track: (on) => { onList = on; return () => { onList = null; }; }, stop: () => { adb.stopped = true; }, pairQr: () => () => {}, pairCode: async () => ({ ok: true }) };
  const phone = createPhone({
    BrowserWindow: Win, ipcMain: ipc, screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }) }, webPrefs: (x) => x, hardenWindow() {},
    fitToDisplay: (width, height) => ({ width, height }), payload: () => ({}), dir: tmp(), programs: o.programs !== false, platform: o.platform || "win32", exists: () => !!o.mirroring, adb,
    knobs: { num: (_k, d) => d, bool: (k, d) => (k in flags ? flags[k] : d), list: (k, d) => (k in flags ? flags[k] : d), txt: (_k, d, v) => d.replace(/\{(\w+)\}/g, (_m, n) => v[n]) },
    clipboard: (t) => sent.push(["copied", t]), looksSensitive: (t) => frontApp.looksSensitive(t), openPath: async (p) => { sent.push(["opened", p]); return ""; }, openExternal() {},
    createSession: (s) => { const it = { ...s, bytes: [], send: (b) => it.bytes.push(b), look() { it.looks = (it.looks || 0) + 1; }, close: () => s.on.end("") }; sessions.push(it); return it; },
  });
  const e = () => ({ sender: wins[wins.length - 1].webContents });
  return { phone, sent, sessions, wins, adb, ipc, state: () => sent.filter((x) => x[0] === "phone:state").pop()[1], list: (l) => onList && onList(l),
    ready: () => ipc.emit("phone:ready", e()), do: (n, v) => ipc.emit("phone:do", e(), n, v), input: (m, from) => ipc.emit("phone:input", from || e(), m), tick: () => new Promise((r) => setImmediate(r)) };
}
const PIXEL = { serial: "P8", state: "device", name: "Pixel 8", wifi: false };
/** A rig with a phone open. */
function opened(o) { const r = rig(o); r.phone.open(); r.ready(); r.list([PIXEL]); r.sessions[0].on.size({ width: 720, height: 1600 }); return r; }

test("nothing is downloaded until it is asked for; then the phone's steps, and one phone opens by itself", async () => {
  const r = rig({ ready: false });
  r.phone.open(); r.ready();
  assert.strictEqual(r.state().phase, "tool");
  r.do("get"); await r.tick();
  assert.strictEqual(r.state().phase, "wait");
  r.list([{ ...PIXEL, state: "unauthorized" }]);
  assert.strictEqual(r.state().phase, "allow");
  r.list([PIXEL]);
  assert.strictEqual(r.state().phase, "connecting");
  assert.strictEqual(r.sessions.length, 1);
  r.sessions[0].on.size({ width: 720, height: 1600 });
  assert.strictEqual(r.state().phase, "live");
  const b = r.wins[0].getBounds();
  assert.ok(Math.abs(b.width / (b.height - 28 - 48) - 720 / 1600) < 0.01, "the window takes the phone's shape");
  assert.ok(b.y >= 0 && b.y + b.height <= 1000);
  assert.strictEqual(r.wins[0].title, "Pixel 8 on this computer");
  r.phone.stop();
});
test("a download that fails says so and can be asked for again", async () => {
  const r = rig({ ready: false, noNet: true });
  r.phone.open(); r.ready(); r.do("get"); await r.tick(); await r.tick();
  assert.deepStrictEqual([r.state().phase, r.state().why], ["tool", "download"]);
  r.phone.stop();
});
test("two phones are asked about; the one picked opens", () => {
  const r = rig();
  r.phone.open(); r.ready(); r.list([PIXEL, { ...PIXEL, serial: "S24", name: "SM S921B", wifi: true }]);
  assert.strictEqual(r.state().phase, "pick");
  assert.strictEqual(r.sessions.length, 0);
  r.do("open", "nobody"); assert.strictEqual(r.sessions.length, 0);
  r.do("open", "S24"); assert.strictEqual(r.sessions[0].serial, "S24");
  r.phone.stop();
});
test("the cable out and in again: the phone opens again by itself; one that only stopped is not tried for ever; one let go stays let go", () => {
  const r = opened();
  r.sessions[0].on.end("gone"); r.list([]);
  assert.strictEqual(r.state().phase, "wait");
  r.list([PIXEL]);
  assert.strictEqual(r.sessions.length, 2);
  r.sessions[1].on.end("start");
  r.list([PIXEL]); r.list([PIXEL]);
  assert.strictEqual(r.sessions.length, 2);
  assert.strictEqual(r.state().phase, "failed");
  r.do("retry");
  assert.strictEqual(r.sessions.length, 3);
  r.sessions[2].on.size({ width: 720, height: 1600 });
  r.do("leave"); r.list([PIXEL]);
  assert.strictEqual(r.state().phase, "pick");
  assert.strictEqual(r.sessions.length, 3);
  r.phone.stop();
});
test("the list says the phone is gone before its sockets close: it opens again by itself all the same", () => {
  const r = opened();
  r.list([]); r.sessions[0].on.end("gone");
  assert.strictEqual(r.state().phase, "wait");
  r.list([{ ...PIXEL, state: "offline" }]); r.list([PIXEL]);
  assert.strictEqual(r.sessions.length, 2);
  r.phone.stop();
});
test("what is done in the window reaches the phone, checked; from any other window, or malformed, nothing does", () => {
  const r = opened(), s = r.sessions[0];
  r.input({ kind: "down", x: 10, y: 20, width: 720, height: 1600 });
  r.input({ kind: "text", text: "ok" });
  r.input({ kind: "key", key: "back" });
  r.input({ kind: "key", key: "a", meta: ["ctrl", "__proto__"] });
  assert.deepStrictEqual(s.bytes.map((b) => b[0]), [2, 1, 4, 0]);
  assert.strictEqual(s.bytes[3].readInt32BE(10), 0x3000);
  for (const m of [null, {}, { kind: "down" }, { kind: "down", x: NaN, y: 1, width: 1, height: 1 }, { kind: "key", key: "power" }, { kind: "key", key: "constructor" }, { kind: "text", text: 5 }]) r.input(m);
  r.input({ kind: "text", text: "no" }, { sender: {} });
  assert.strictEqual(s.bytes.length, 4);
  s.on.clipboard("from the phone");
  assert.deepStrictEqual(r.sent.filter((x) => x[0] === "copied"), [["copied", "from the phone"]]);
  r.phone.stop();
});
test("with a bank, a wallet or a password app on the phone, or not known what, the window is never read; any other app, it is", () => {
  const r = opened({ flags: { "desktop.phone.privateApps": ["com.my.diary"] } }), say = r.sessions[0].on.front, mine = "Pixel 8 on this computer";
  assert.strictEqual(r.phone.sensitive(mine), true, "before the phone has said what it shows");
  for (const a of ["com.chase.sig.android", "com.wf.wellsfargomobile", "com.google.android.apps.nbu.paisa.user", "net.one97.paytm", "com.phonepe.app", "com.sbi.lotusintouch", "com.x8bit.bitwarden", "com.azure.authenticator", "com.snapwork.hdfc", "com.my.diary", "com.google.android.permissioncontroller com.venmo"]) {
    say(a); assert.strictEqual(r.phone.sensitive(mine), true, a);
  }
  for (const a of ["com.whatsapp", "com.instagram.android", "com.android.settings", "com.google.android.youtube", "com.android.launcher3"]) {
    say(a); assert.strictEqual(r.phone.sensitive(mine), false, a);
    assert.strictEqual(r.phone.sensitive("X0 Bot " + mine), false);
  }
  say("com.chase.sig.android");
  assert.strictEqual(r.phone.sensitive("X0 Bot  " + mine), true);
  assert.strictEqual(r.phone.sensitive("Notes"), false);
  assert.strictEqual(r.phone.shows(mine), true);
  assert.strictEqual(r.phone.shows("Notes"), false);
  say(""); assert.strictEqual(r.phone.sensitive(mine), true, "the phone stopped saying");
  r.sessions[0].on.end("gone");
  assert.strictEqual(r.phone.sensitive(mine), false);
  r.phone.stop();
});
test("frontApp asks it: a window of ours that shows a bank's app is sensitive there too, and one that cannot answer is", () => {
  frontApp.alsoSensitive((l) => l === "Pixel 8 on this computer");
  try {
    assert.strictEqual(frontApp.looksSensitive("Pixel 8 on this computer"), true);
    assert.strictEqual(frontApp.looksSensitive("Notes"), false);
    frontApp.alsoSensitive(() => { throw new Error("x"); });
    assert.strictEqual(frontApp.looksSensitive("Notes"), true);
  } finally { frontApp.alsoSensitive(null); }
});
test("an iPhone: opened in Apple's own app on a Mac that has it, and said plainly everywhere else", async () => {
  const mac = rig({ platform: "darwin", mirroring: true });
  mac.phone.open(); mac.ready();
  assert.strictEqual(mac.state().iphone, "");
  mac.do("iphone"); await mac.tick();
  assert.deepStrictEqual(mac.sent.filter((x) => x[0] === "opened"), [["opened", "/System/Applications/iPhone Mirroring.app"]]);
  assert.strictEqual(mac.wins[0].dead, true);
  const old = rig({ platform: "darwin" }); old.phone.open(); old.ready();
  assert.strictEqual(old.state().iphone, "system"); old.phone.stop();
  const pc = rig(); pc.phone.open(); pc.ready();
  assert.strictEqual(pc.state().iphone, "mac"); pc.do("iphone"); await pc.tick();
  assert.ok(!pc.sent.some((x) => x[0] === "opened")); pc.phone.stop();
});
test("the Mac App Store's copy starts no adb, opens on the iPhone, and is still offered", () => {
  const r = rig({ platform: "darwin", mirroring: true, programs: false });
  assert.strictEqual(r.phone.can(), true);
  r.phone.open(); r.ready();
  assert.deepStrictEqual([r.state().tab, r.state().phase, r.state().android], ["iphone", "none", "copy"]);
  r.do("get");
  assert.strictEqual(r.state().phase, "none");
  r.phone.stop();
});
test("closing the window lets the phone go; quitting ends adb", () => {
  const r = opened();
  let closed = 0;
  r.sessions[0].close = () => { closed++; };
  r.wins[0].destroy();
  assert.strictEqual(closed, 1);
  assert.strictEqual(r.phone.shows("Pixel 8 on this computer"), false);
  r.phone.open(); r.ready(); r.list([PIXEL]);
  assert.strictEqual(r.sessions.length, 2);
  r.phone.stop();
  assert.strictEqual(r.adb.stopped, true);
});

test("the phone is asked what it shows once at a time, and each answer is its own", () => {
  const { EventEmitter: E } = require("node:events");
  const net = require("node:net");
  return new Promise((resolve, reject) => {
    // The phone's end, played: a listener that sends the first byte, the name, the codec and a size, as scrcpy's does.
    const conns = [];
    const srv = net.createServer((c) => { conns.push(c); c.on("error", () => {}); if (conns.length === 1) c.write(Buffer.concat([HEAD, u32(0x80000000, 720, 1600)])); }).listen(0, "127.0.0.1", () => {
      const asked = [], fronts = [], calls = [];
      let eyes = null;
      const child = () => Object.assign(new E(), { stdout: new E(), stderr: new E(), stdin: Object.assign(new E(), { write: (x) => asked.push(x) }), kill() { this.killed = true; } });
      const adb = {
        run: async (a) => { calls.push(a.slice(2).join(" ")); return { ok: true, out: a.includes("tcp:0") ? String(srv.address().port) + "\n" : "", err: "" }; },
        spawn: (a) => { const c = child(); if (/dumpsys/.test(a[a.length - 1])) eyes = c; else calls.push(a.slice(2).join(" ")); return c; },
      };
      const noop = () => {};
      const s = require("./session.js").createSession({ adb, serial: "P8", server: "/x/server", on: {
        name: noop, config: noop, frame: noop, clipboard: noop, refused: noop, front: (f) => fronts.push(f),
        end: (why) => { try { assert.strictEqual(why, ""); srv.close(); resolve(); } catch (e) { reject(e); } },
        size: () => setImmediate(() => {
          try {
            s.look(); s.look(); s.look();
            assert.strictEqual(asked.length, 1);
            eyes.stdout.emit("data", "  mCurrentFocus=Window{1 u0 com.wha");
            s.look();
            eyes.stdout.emit("data", "tsapp/x.Y}\n.\n");
            s.look();
            assert.strictEqual(asked.length, 2);
            eyes.stdout.emit("data", ".\n");
            assert.deepStrictEqual(fronts, ["com.whatsapp", ""]);
            assert.match(calls[2], /^shell CLASSPATH=\/data\/local\/tmp\/x0-mirror-[0-9a-f]{8}\.jar app_process \/ com\.genymobile\.scrcpy\.Server 5\.2 scid=[0-9a-f]{8} .*audio=false clipboard_autosync=false/);
            s.close();
            assert.match(calls[3], /^forward --remove tcp:\d+$/);
            for (const c of conns) c.destroy();
          } catch (e) { reject(e); }
        }),
      } });
    });
  });
});
