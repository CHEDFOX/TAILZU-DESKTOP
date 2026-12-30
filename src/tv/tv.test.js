// The TV: the bytes and words each kind is spoken to in, against a TV of each kind played here on this computer, and what the window and Ask
// do with them.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const tls = require("node:tls");
const { EventEmitter } = require("node:events");
const google = require("./google.js");
const samsung = require("./samsung.js");
const lg = require("./lg.js");
const find = require("./find.js");
const { appNamed, inList } = require("./apps.js");
const { createTv, wake, ACTS, PRESS } = require("./tv.js");
const { encodeFrame, createFrameReader } = require("../runner/ws.js");
const { openTv } = require("./socket.js");

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const until = async (f, ms = 4000) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error("never: " + f); await new Promise((r) => setTimeout(r, 5)); } };
const hex = (s) => s.replace(/\s/g, "");
const ME = google.identity(), TV = google.identity("atvremote/x/y/Living Room TV/AA:BB:CC:00:11:22");

// ---- Google TV --------------------------------------------------------------------------------------------------------------------------

test("google: the messages are, byte for byte, what the library this was read from sends", () => {
  const is = (fields, want) => assert.strictEqual(google.framed(fields).toString("hex"), hex(want));
  is([[1, 2], [2, 200], [10, [[1, "atvremote"], [2, "Test"]]]], "18 08 02 10 c8 01 52 11 0a 09 61 74 76 72 65 6d 6f 74 65 12 04 54 65 73 74");
  is([[1, 2], [2, 200], [20, [[1, [[1, 3], [2, 6]]], [3, 1]]]], "10 08 02 10 c8 01 a2 01 08 0a 04 08 03 10 06 18 01");
  is([[1, 2], [2, 200], [30, [[1, [[1, 3], [2, 6]]], [2, 1]]]], "10 08 02 10 c8 01 f2 01 08 0a 04 08 03 10 06 10 01");
  is([[1, [[1, 615], [2, [[3, 1], [4, "1"], [5, "atvremote"], [6, "1.0.0"]]]]]], "1e 0a 1c 08 e7 04 12 17 18 01 22 01 31 2a 09 61 74 76 72 65 6d 6f 74 65 32 05 31 2e 30 2e 30");
  is([[10, [[1, 24], [2, 3]]]], "06 52 04 08 18 10 03");
  is([[21, [[1, 1], [2, 2], [3, [[1, 1], [2, [[1, 2], [2, 2], [3, "hi"]]]]]]]], "15 aa 01 12 08 01 10 02 1a 0c 08 01 12 08 08 02 10 02 1a 02 68 69");
});

/** A Google TV, both its doors: lets in who answers its code, and is the remote's other end. */
async function googleTv(o = {}) {
  const got = [], socks = new Set();
  let known = o.known || null, code = "", remote = null, inside = 0;
  const opts = { cert: TV.cert, key: TV.key, requestCert: true, rejectUnauthorized: false };
  const secret = (s, tail) => { const h = crypto.createHash("sha256"); for (const c of [s.getPeerCertificate(), s.getCertificate()]) { const m = c.modulus, e = c.exponent.replace(/^0x/, ""); h.update(Buffer.from(m, "hex")).update(Buffer.from(e.length & 1 ? "0" + e : e, "hex")); } return h.update(tail).digest(); };
  const door = (fn) => tls.createServer(opts, (s) => { socks.add(s); s.on("error", () => {}); s.on("close", () => socks.delete(s)); fn(s); });
  const say = (s, f) => s.write(google.framed(f)), ok = [[1, 2], [2, 200]];
  const pairing = door((s) => {
    const read = google.createReader((m) => {
      if (m[10]) say(s, [...ok, [11, [[1, "TV"]]]]);
      if (m[20]) say(s, [...ok, [20, [[1, [[1, 3], [2, 6]]], [3, 1]]]]);
      if (m[30]) { const tail = crypto.randomBytes(2); code = Buffer.concat([secret(s, tail).subarray(0, 1), tail]).toString("hex").toUpperCase(); s.want = secret(s, tail); say(s, [...ok, [31, []]]); }
      if (m[40]) { const right = google.inside(m, 40)[1][0].equals(s.want); if (right) known = s.getPeerCertificate().fingerprint256; say(s, right ? [...ok, [41, [[1, s.want]]]] : [[1, 2], [2, 402]]); }
    });
    s.on("data", read);
  });
  const door2 = door((s) => {
    if (known !== s.getPeerCertificate().fingerprint256) return s.destroy();
    remote = s; inside += 1;
    // In two pieces, as a network may bring it.
    const first = google.framed([[1, [[1, 879], [2, [[1, "Chromecast"], [2, "Google"]]]]]]);
    s.write(first.subarray(0, 5)); setTimeout(() => s.write(first.subarray(5)), 5);
    s.on("data", google.createReader((m) => { got.push(m); if (m[1]) say(s, [[2, []]]); if (m[2]) { say(s, [[40, [[1, 1]]]]); say(s, [[50, [[6, 50], [7, 20], [8, 0]]]]); } }));
  });
  return { pairPort: await listen(pairing), port: await listen(door2), code: () => code, got, say: (f) => say(remote, f), inside: () => inside, cut: () => remote.destroy(), stop() { for (const s of socks) s.destroy(); pairing.close(); door2.close(); } };
}

test("google: let in by the code on the screen; a wrong one is caught here; then it is the remote", async () => {
  const tv = await googleTv(), seen = [];
  const paired = await new Promise((resolve, reject) => {
    const p = google.pair({ host: "127.0.0.1", port: tv.pairPort, id: ME, name: "X0 Bot" }, {
      code: () => { seen.push(p.submit("12"), p.submit("zz1234")); const c = tv.code(), off = ((parseInt(c.slice(0, 2), 16) + 1) % 256).toString(16).padStart(2, "0"); seen.push(p.submit(off + c.slice(2))); seen.push(p.submit(" " + c.toLowerCase())); },
      done: resolve, fail: (why) => reject(new Error(why)),
    });
  });
  assert.deepStrictEqual(seen, ["short", "short", "wrong", ""]);
  assert.strictEqual(paired.name, "Living Room TV"); assert.strictEqual(paired.mac, "AA:BB:CC:00:11:22");
  const states = [];
  let ready = null, ended = null;
  const c = google.connect({ host: "127.0.0.1", port: tv.port, id: ME, seal: paired.seal }, { ready: (v) => { ready = v; }, state: (v) => states.push(v), end: (w) => { ended = w; } });
  await until(() => states.length >= 2);
  assert.strictEqual(ready.seal, paired.seal);
  assert.deepStrictEqual(states, [{ on: true }, { volume: 40, volumeMax: 50, muted: false }].map((x) => (x.volume ? { volume: 40, volumeMax: 50, muted: false } : x)));
  // What both ends have, and no more: voice (8) was offered and not taken.
  assert.strictEqual(google.number(google.inside(tv.got[0], 1), 1), 879 & (1 | 2 | 4 | 32 | 64 | 512));
  tv.got.length = 0;
  tv.say([[8, [[1, 7], [2, 1]]]]);
  await until(() => tv.got.length); assert.strictEqual(google.number(google.inside(tv.got[0], 9), 1), 7);
  tv.say([[20, [[1, [[1, 4], [12, "com.netflix.ninja"]]], [2, [[1, 9], [2, ""]]]]]]);
  await until(() => states.some((s) => s.app)); assert.deepStrictEqual(states.at(-1), { app: "com.netflix.ninja", typing: true });
  tv.got.length = 0;
  assert.strictEqual(c.press("up"), true); assert.strictEqual(c.press("nonsense"), false); assert.strictEqual(c.type("नमस्ते"), true); assert.strictEqual(c.open("https://www.youtube.com"), true);
  assert.strictEqual(c.setVolume(44), true); assert.strictEqual(c.power(true), true); assert.strictEqual(c.power(false), true);
  await until(() => tv.got.length >= 6);
  const keys = tv.got.filter((m) => m[10]).map((m) => { const k = google.inside(m, 10); return [google.number(k, 1), google.number(k, 2)]; });
  assert.deepStrictEqual(keys.sort((a, b) => a[0] - b[0]), [[19, 3], [24, 3], [24, 3], [26, 3]], "up, two louder (20 to 22 of 50), and power only when it changes something");
  const typed = google.inside(tv.got.find((m) => m[21]), 21), edit = google.inside(google.inside(typed, 3), 2);
  assert.deepStrictEqual([google.number(typed, 1), google.number(typed, 2), google.words(edit, 3), google.number(edit, 1)], [4, 9, "नमस्ते", 6]);
  assert.strictEqual(google.words(google.inside(tv.got.find((m) => m[90]), 90), 1), "https://www.youtube.com");
  tv.cut();
  await until(() => ended !== null); assert.strictEqual(ended, "away");
  tv.stop();
});

test("google: a TV that does not know this computer, one that is another than it was, and none at all", async () => {
  const tv = await googleTv(), id = new crypto.X509Certificate(ME.cert).fingerprint256;
  const why = (port, seal) => new Promise((r) => google.connect({ host: "127.0.0.1", port, id: ME, seal, timeoutMs: 1000 }, { ready: () => r("ready"), state() {}, end: r }));
  assert.strictEqual(await why(tv.port, undefined), "unpaired");
  tv.stop();
  const again = await googleTv({ known: id });
  assert.strictEqual(await why(again.port, "AA:BB"), "changed", "not a word goes to it");
  assert.deepStrictEqual(again.got, []);
  again.stop();
  assert.strictEqual(await why(again.port, undefined), "away");
});

test("google: messages that are not whole, too long or not messages do not hang or break the reader", () => {
  const got = [], read = google.createReader((m) => got.push(m)), m = google.framed([[8, [[1, 300]]]]);
  for (const b of m) read(Buffer.from([b]));
  assert.strictEqual(google.number(google.inside(got[0], 8), 1), 300);
  assert.throws(() => google.createReader(() => {})(Buffer.from([0xff, 0xff, 0xff, 0x7f])), /too long/);
  assert.throws(() => google.decode(Buffer.from([0x0a, 0x05, 1])), /cut short/);
  assert.throws(() => google.decode(Buffer.from([0x0b])), /not a field/);
  assert.deepStrictEqual(google.whoIs("atvremote/a/b/TV/00:00:00:00:00:00"), { name: "TV", mac: "" });
  assert.deepStrictEqual(google.whoIs("something"), { name: "", mac: "" });
});

// ---- Samsung and LG: a WebSocket's other end ---------------------------------------------------------------------------------------------

async function wsTv(on, rest, secure) {
  const socks = new Set();
  const answer = rest || ((_q, r) => { r.statusCode = 404; r.end(); }), s = secure ? https.createServer({ cert: TV.cert, key: TV.key }, answer) : http.createServer(answer);
  s.on("connection", (c) => { socks.add(c); c.on("error", () => {}); });
  s.on("upgrade", (q, sock) => {
    sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + crypto.createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\r\n\r\n");
    let hear = () => {};
    const line = { url: q.url, send: (v) => sock.write(encodeFrame(1, typeof v === "string" ? v : JSON.stringify(v))), hear: (f) => { hear = f; }, close: () => sock.destroy() };
    const r = createFrameReader({ expectMasked: true, onFrame: (f) => { if (f.opcode === 1) hear(f.payload.toString("utf8")); }, onError() {} });
    sock.on("data", (d) => r.push(d));
    on(line);
  });
  const port = await listen(s);
  return { port, stop() { for (const c of socks) c.destroy(); s.close(); } };
}
// Nothing listens at the secure door of these, so each goes on to its plain one, as with an old TV.
const NONE = 1;

test("samsung: asked once, the token let in with after; keys, words, apps and the sound as it takes them", async () => {
  const got = [], urls = [], soaps = [];
  let line = null;
  const tv = await wsTv((l) => { urls.push(l.url); line = l; l.hear((t) => { const m = JSON.parse(t); got.push(m); if (m.params.event === "ed.installedApp.get") l.send({ event: "ed.installedApp.get", data: { data: [{ appId: "111299001912", app_type: 2, name: "YouTube" }, { appId: "3202", app_type: 4, name: "JioHotstar" }] } }); }); },
    (q, r) => { let b = ""; q.on("data", (d) => { b += d; }); q.on("end", () => { if (q.url === "/api/v2/") return r.end(JSON.stringify({ device: { type: "Samsung SmartTV", name: "[TV] Hall", modelName: "UA55", wifiMac: "aa:bb:cc:dd:ee:ff", TokenAuthSupport: "true", PowerState: "on" } })); soaps.push([q.headers.soapaction, /<DesiredVolume>(\d+)</.exec(b)[1]]); r.end("<ok/>"); }); });
  const ports = { port: NONE, plainPort: tv.port, restPort: tv.port, soapPort: tv.port };
  assert.deepStrictEqual(await samsung.probe("127.0.0.1", { restPort: tv.port }), { name: "[TV] Hall", model: "UA55", mac: "AA:BB:CC:DD:EE:FF", token: true, on: true });
  let asking = 0, ready = null, ended = null;
  const states = [];
  const c = samsung.connect({ host: "127.0.0.1", name: "X0 Bot", ...ports }, { asking: () => { asking += 1; }, ready: (v) => { ready = v; }, state: (v) => states.push(v), end: (w) => { ended = w; } });
  await until(() => asking);
  assert.strictEqual(c.press("up"), false, "nothing before it lets us in");
  assert.strictEqual(new URLSearchParams(urls[0].split("?")[1]).get("name"), Buffer.from("X0 Bot").toString("base64"));
  line.send({ event: "ms.channel.connect", data: { token: 12345678 } });
  await until(() => ready); assert.deepStrictEqual(ready, { token: "12345678" });
  await until(() => got.length); await new Promise((r) => setTimeout(r, 20)); got.length = 0;
  assert.ok(c.press("volumeup")); assert.ok(c.press("back")); assert.ok(c.type("héllo")); assert.ok(c.open(appNamed("hotstar"))); assert.ok(c.open(appNamed("Netflix")));
  assert.strictEqual(c.open(appNamed("Unheard Of")), false);
  await until(() => got.length >= 5);
  assert.deepStrictEqual(got[0], { method: "ms.remote.control", params: { Cmd: "Click", DataOfCmd: "KEY_VOLUP", Option: "false", TypeOfRemote: "SendRemoteKey" } });
  assert.strictEqual(got[1].params.DataOfCmd, "KEY_RETURN");
  assert.deepStrictEqual(got[2].params, { Cmd: Buffer.from("héllo").toString("base64"), DataOfCmd: "base64", TypeOfRemote: "SendInputString" });
  assert.deepStrictEqual(got[3].params, { event: "ed.apps.launch", to: "host", data: { action_type: "NATIVE_LAUNCH", appId: "3202", metaTag: "" } }, "by the TV's own list");
  assert.strictEqual(got[4].params.data.appId, "3201907018807", "else by the known one");
  assert.strictEqual(await c.setVolume(20), true); assert.deepStrictEqual(soaps, [['"urn:schemas-upnp-org:service:RenderingControl:1#SetVolume"', "20"]]);
  assert.strictEqual(await c.power(true), true); assert.strictEqual(await c.power(false), true);
  await until(() => got.some((m) => m.params.DataOfCmd === "KEY_POWER")); assert.strictEqual(got.filter((m) => m.params.DataOfCmd === "KEY_POWER").length, 1);
  line.send({ event: "ms.remote.imeStart" }); await until(() => states.length); assert.deepStrictEqual(states, [{ typing: true }]);
  c.close(); assert.strictEqual(ended, "");
  let two = null;
  const safe = await wsTv((l) => { urls.push(l.url); l.send({ event: "ms.channel.connect", data: { id: "x" } }); }, null, true);
  const d = samsung.connect({ host: "127.0.0.1", name: "X0 Bot", token: "12345678", ...ports, port: safe.port }, { asking: () => { asking += 1; }, ready: (v) => { two = v; }, state() {}, end() {} });
  await until(() => two); assert.deepStrictEqual([two, asking], [{ token: "12345678" }, 1]);
  assert.strictEqual(new URLSearchParams(urls.at(-1).split("?")[1]).get("token"), "12345678");
  d.close(); safe.stop();
  const knocked = urls.length;
  assert.strictEqual(await new Promise((r) => samsung.connect({ host: "127.0.0.1", name: "X0 Bot", token: "12345678", ...ports }, { asking() {}, ready() {}, state() {}, end: r })), "away");
  assert.strictEqual(urls.length, knocked, "the plain door, which would ask again, is not tried");
  tv.stop();
});
test("samsung: a no, nobody there, and what is not a Samsung", async () => {
  const tv = await wsTv((l) => l.send({ event: "ms.channel.unauthorized" }), (_q, r) => r.end("{\"device\":{\"type\":\"Speaker\"}}"));
  const why = (o) => new Promise((r) => samsung.connect({ host: "127.0.0.1", name: "X0", port: NONE, ...o }, { asking() {}, ready: () => r("ready"), state() {}, end: r }));
  assert.strictEqual(await why({ plainPort: tv.port }), "refused");
  assert.strictEqual(await why({ plainPort: NONE }), "away");
  assert.strictEqual(await samsung.probe("127.0.0.1", { restPort: tv.port }), null);
  tv.stop();
});

test("lg: asked once, its key let in with after; the buttons on a line of their own, to this TV only", async () => {
  const got = [], pressed = [];
  let main = null, elsewhere = false;
  const tv = await wsTv((l) => {
    if (l.url === "/pointer") return l.hear((t) => pressed.push(t));
    main = l;
    l.hear((t) => {
      const m = JSON.parse(t);
      got.push(m);
      const ok = (payload) => l.send({ id: m.id, type: "response", payload: { returnValue: true, ...payload } });
      if (m.type === "register") return m.payload["client-key"] ? l.send({ id: m.id, type: "registered", payload: { "client-key": m.payload["client-key"] } }) : l.send({ id: m.id, type: "response", payload: { pairingType: "PROMPT", returnValue: true } });
      if (/getVolume/.test(m.uri)) return ok({ volumeStatus: { volume: 12, muteStatus: false } });
      if (/getForegroundAppInfo/.test(m.uri)) return ok({ appId: "netflix" });
      if (/listLaunchPoints/.test(m.uri)) return ok({ launchPoints: [{ id: "youtube.leanback.v4", title: "YouTube" }, { id: "com.hotstar", title: "JioHotstar" }] });
      if (/getinfo/.test(m.uri)) return ok({ wifiInfo: { macAddress: "aa:bb:cc:dd:ee:01" } });
      if (/getPointerInputSocket/.test(m.uri)) return ok({ socketPath: elsewhere ? "ws://10.9.9.9/pointer" : `ws://127.0.0.1:${tv.port}/pointer` });
      if (/turnOff/.test(m.uri)) return l.send({ id: m.id, type: "error", error: "401 insufficient permissions" });
      ok({});
    });
  });
  const run = (o, on) => lg.connect({ host: "127.0.0.1", port: NONE, plainPort: tv.port, ...o }, on);
  let asking = 0, ready = null;
  const states = [];
  const c = run({}, { asking: () => { asking += 1; }, ready: (v) => { ready = v; }, state: (v) => states.push(v), end() {} });
  await until(() => asking);
  const manifest = got[0].payload.manifest;
  assert.ok(!manifest.signed && !manifest.signatures, "asked in our own words, with nobody else's pass");
  assert.strictEqual(await c.press("up"), false);
  main.send({ id: "register", type: "registered", payload: { "client-key": "k1" } });
  await until(() => states.length >= 3); assert.deepStrictEqual(ready, { key: "k1" });
  assert.deepStrictEqual(states, [{ volume: 12, muted: false }, { app: "netflix" }, { mac: "AA:BB:CC:DD:EE:01" }]);
  got.length = 0;
  assert.strictEqual(await c.press("up"), true); assert.strictEqual(await c.press("ok"), true);
  await until(() => pressed.length >= 2); assert.deepStrictEqual(pressed, ["type:button\nname:UP\n\n", "type:button\nname:ENTER\n\n"]);
  assert.strictEqual(got.filter((m) => /Pointer/.test(m.uri)).length, 1, "one line, kept");
  assert.strictEqual(await c.press("mute"), true); assert.strictEqual(await c.setVolume(30), true); assert.strictEqual(await c.type("dune"), true); assert.strictEqual(await c.open(appNamed("jio hotstar")), true);
  assert.deepStrictEqual(got.slice(1).map((m) => [m.uri, m.payload]), [["ssap://audio/setMute", { mute: true }], ["ssap://audio/setVolume", { volume: 30 }], ["ssap://com.webos.service.ime/insertText", { text: "dune", replace: 0 }], ["ssap://system.launcher/launch", { id: "com.hotstar" }]]);
  assert.strictEqual(await c.power(false), false, "it said no, and that is what is said");
  c.close();
  elsewhere = true;
  let two = null;
  const d = run({ key: "k1" }, { asking: () => { asking += 1; }, ready: (v) => { two = v; }, state() {}, end() {} });
  await until(() => two); assert.strictEqual(asking, 1);
  assert.strictEqual(await d.press("up"), false, "a line to another address is not opened");
  d.close(); tv.stop();
});

// ---- Finding them -------------------------------------------------------------------------------------------------------------------------

test("find: a Google TV by its mDNS answer, whole or cut, and a Samsung or an LG by its SSDP one", () => {
  const name = (s) => Buffer.concat([...s.split(".").map((p) => Buffer.concat([Buffer.from([Buffer.byteLength(p)]), Buffer.from(p)])), Buffer.from([0])]);
  const rec = (who, type, data) => { const h = Buffer.alloc(10); h.writeUInt16BE(type, 0); h.writeUInt16BE(1, 2); h.writeUInt32BE(120, 4); h.writeUInt16BE(data.length, 8); return Buffer.concat([who, h, data]); };
  const head = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 3]);
  // The service's name at 12, pointed at from then on, as real answers are packed.
  const inst = Buffer.concat([Buffer.from([14]), Buffer.from("Living Room TV"), Buffer.from([0xc0, 12])]), host = name("Android.local");
  const b = Buffer.concat([head, rec(name(find.GOOGLE), 12, inst), rec(inst, 33, Buffer.concat([Buffer.from([0, 0, 0, 0, 0x19, 0x42]), host])), rec(inst, 16, Buffer.from("\x04bt=x")), rec(host, 1, Buffer.from([192, 168, 1, 7]))]);
  assert.deepStrictEqual(find.answers(b), [{ name: "Living Room TV", port: 6466, host: "192.168.1.7" }]);
  assert.deepStrictEqual(find.answers(b.subarray(0, b.length - 6)), [{ name: "Living Room TV", port: 6466, host: "" }]);
  const loop = Buffer.concat([head, Buffer.from([0xc0, 12, 0, 12, 0, 1])]);
  assert.deepStrictEqual(find.answers(loop), []); assert.deepStrictEqual(find.answers(Buffer.alloc(3)), []);
  const q = find.question(find.GOOGLE); assert.strictEqual(q.readUInt16BE(4), 1); assert.strictEqual(q.readUInt16BE(q.length - 2), 0x8001, "answered to us, not to everybody");
  assert.deepStrictEqual(find.reply("HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.9:1754/\r\nST: urn:lge-com:service:webos-second-screen:1\r\n\r\n"), { kind: "lg", at: "http://192.168.1.9:1754/" });
  assert.strictEqual(find.reply("HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\n\r\n"), null);
});
test("find: only addresses a TV at home can have", () => {
  for (const ip of ["192.168.1.20", "10.0.0.4", "172.16.3.1", "169.254.1.1", "100.64.0.2"]) assert.ok(find.atHome(ip), ip);
  for (const ip of ["8.8.8.8", "172.32.0.1", "127.0.0.1", "192.168.1", "tv.example.com", "", "::1", "192.168.1.20:80"]) assert.ok(!find.atHome(ip), ip);
});
test("find: asks on every network this computer is on, tells each TV once, and stops", async () => {
  const sockets = [], found = [];
  const fake = { createSocket: () => { const s = Object.assign(new EventEmitter(), { sent: [], bind(_p, a, f) { s.at = a; f(); }, setMulticastInterface(a) { s.out = a; }, setMulticastTTL() {}, send(b, port, to, cb) { s.sent.push([port, to]); cb(); }, close() { s.closed = true; } }); sockets.push(s); return s; } };
  const stop = find.look({ dgram: fake, interfaces: () => ({ lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }], a: [{ family: "IPv4", address: "192.168.1.5" }, { family: "IPv6", address: "fe80::1" }], v: [{ family: "IPv4", address: "10.8.0.2" }] }), found: (v) => found.push(v) });
  assert.deepStrictEqual(sockets.map((s) => [s.at, s.out]), [["192.168.1.5", "192.168.1.5"], ["10.8.0.2", "10.8.0.2"]]);
  assert.deepStrictEqual(sockets[0].sent, [[5353, "224.0.0.251"], [1900, "239.255.255.250"], [1900, "239.255.255.250"]]);
  const lgSays = Buffer.from("HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.200:1/\r\nST: urn:lge-com:service:webos-second-screen:1\r\n\r\n");
  sockets[0].emit("message", lgSays, { address: "8.8.8.8" });
  stop(); assert.ok(sockets.every((s) => s.closed));
  sockets[0].emit("message", lgSays, { address: "192.168.1.9" });
  assert.deepStrictEqual(found, []);
});

test("apps: by the names people say, by the TV's own list, and one nobody listed", () => {
  assert.strictEqual(appNamed("the netflix app".replace("the ", "")).name, "Netflix");
  for (const s of ["hotstar", "Jio Hotstar", "Disney+ Hotstar"]) assert.strictEqual(appNamed(s).name, "JioHotstar");
  assert.strictEqual(appNamed("disney plus").name, "Disney+"); assert.strictEqual(appNamed("prime").name, "Prime Video");
  assert.deepStrictEqual(appNamed("Sun NXT"), { name: "Sun NXT" }); assert.strictEqual(appNamed("  "), null);
  assert.strictEqual(appNamed("sun nxt", [{ name: "Sun NXT", google: "https://www.sunnxt.com" }]).google, "https://www.sunnxt.com");
  assert.strictEqual(inList(appNamed("prime"), [{ id: "1", name: "Prime Video" }]).id, "1"); assert.strictEqual(inList({ name: "YouTube" }, [{ id: "2", name: "YouTube Kids" }, { id: "3", name: "YouTube" }]).id, "3");
  assert.strictEqual(inList({ name: "TV" }, [{ id: "9", name: "TV Guide" }]), null);
});

test("wake: the TV's address sixteen times over, to the whole of each network", async () => {
  const sent = [];
  const fake = { createSocket: () => Object.assign(new EventEmitter(), { bind(_p, f) { f(); }, setBroadcast() {}, send(b, port, to, cb) { sent.push([b, port, to]); setImmediate(cb); }, close() {} }) };
  assert.strictEqual(await wake("AA:BB:CC:DD:EE:FF", { dgram: fake, interfaces: () => ({ a: [{ family: "IPv4", address: "192.168.1.5", netmask: "255.255.255.0" }] }) }), true);
  assert.deepStrictEqual([...new Set(sent.map((s) => s[2]))], ["255.255.255.255", "192.168.1.255"]); assert.strictEqual(sent[0][1], 9);
  assert.strictEqual(sent[0][0].toString("hex"), "f".repeat(12) + "aabbccddeeff".repeat(16));
  assert.strictEqual(await wake("nonsense"), false);
});

// ---- The window and Ask ------------------------------------------------------------------------------------------------------------------

function rig(o = {}) {
  const said = [], conns = [], pairs = [], woken = [], ipc = new EventEmitter();
  let win = null, disk = o.disk || null, finder = null;
  class BrowserWindow extends EventEmitter { constructor() { super(); win = this; this.webContents = Object.assign(new EventEmitter(), { send: (c, v) => said.push([c, v]) }); } isDestroyed() { return !!this.gone; } destroy() { this.gone = true; this.emit("closed"); } show() {} focus() {} isMinimized() { return false; } loadFile(f) { this.file = f; } }
  const connect = (kind) => (a, on) => { const c = { kind, a, on, did: [], press: (k, l) => { c.did.push(l ? k + "…" : k); return true; }, type: (t) => { c.did.push(["type", t]); return true; }, open: (x) => { c.did.push(["open", x]); return !!x; }, setVolume: (n) => { c.did.push(["volume", n]); return true; }, power: (v) => { c.did.push(["power", v]); return true; }, close: () => { c.closed = true; } }; conns.push(c); return c; };
  const drivers = { google: { connect: connect("google"), pair: (a, on) => { const p = { a, on, codes: [], submit: (c) => { p.codes.push(c); return c === "ABCDEF" ? "" : "wrong"; }, close: () => { p.closed = true; } }; pairs.push(p); return p; } }, samsung: { connect: connect("samsung") }, lg: { connect: connect("lg") } };
  const flags = Object.assign({ "desktop.tv.wakeMs": 1, "desktop.tv.reachMs": 60 }, o.flags);
  const tv = createTv({
    BrowserWindow, ipcMain: ipc, drivers, webPrefs: (x) => x, hardenWindow() {}, fitToDisplay: (width, height) => ({ width, height }), payload: () => ({}), name: () => "X0 Bot",
    knobs: { num: (k, d) => flags[k] ?? d, bool: (k, d) => flags[k] ?? d, list: (k, d) => flags[k] ?? d, txt: (_k, d) => d },
    store: { load: () => (disk ? JSON.parse(JSON.stringify(disk)) : null), save: (v) => { disk = JSON.parse(JSON.stringify(v)); return true; } },
    look: (x) => { finder = x; return () => { finder = null; }; }, whatIs: o.whatIs || (async () => null), wake: async (m) => { woken.push(m); return true; },
  });
  const state = () => said.filter((s) => s[0] === "tv:state").at(-1)?.[1];
  const tick = () => new Promise((r) => setImmediate(() => setImmediate(r)));
  return { tv, said, conns, pairs, woken, state, tick, disk: () => disk, finder: () => finder, win: () => win, ready: () => ipc.emit("tv:ready", { sender: win.webContents }), act: (n, v) => ipc.emit("tv:do", { sender: win.webContents }, n, v), stranger: (n, v) => ipc.emit("tv:do", { sender: {} }, n, v) };
}
const opened = (o) => { const r = rig(o); r.tv.open(); r.ready(); return r; };
const HALL = { id: "h", kind: "google", name: "Hall", host: "192.168.1.7", seal: "S", mac: "AA:BB:CC:DD:EE:FF", at: 5 };
const DISK = { id: ME, tvs: [{ id: "s", kind: "samsung", name: "Bedroom", host: "192.168.1.8", token: "t", at: 2 }, HALL] };

test("the window: a TV found, its code typed, its remote; and it is remembered", async () => {
  const r = opened();
  assert.strictEqual(r.state().phase, "list"); assert.strictEqual(r.tv.has(), false);
  r.finder().found({ kind: "google", host: "192.168.1.7", name: "Hall", port: 6466 }); r.finder().found({ kind: "lg", host: "192.168.1.9", name: "" });
  const [hall] = r.state().tvs; assert.deepStrictEqual(r.state().tvs.map((t) => [t.name, t.kind, t.known]), [["Hall", "google", false], ["", "lg", false]]);
  r.stranger("choose", hall.id); assert.strictEqual(r.pairs.length, 0, "another window's word is nothing");
  r.act("choose", hall.id);
  assert.strictEqual(r.pairs[0].a.host, "192.168.1.7"); r.pairs[0].on.code(); assert.deepStrictEqual([r.state().phase, r.state().need], ["pair", "code"]);
  r.act("code", "000000"); assert.strictEqual(r.state().bad, "wrong"); r.act("code", "ABCDEF"); assert.strictEqual(r.state().bad, "");
  r.pairs[0].on.done({ seal: "SEAL", name: "Hall TV", mac: "AA:BB:CC:00:11:22" });
  assert.strictEqual(r.conns[0].a.seal, "SEAL"); r.conns[0].on.ready({ seal: "SEAL", name: "", mac: "" }); r.conns[0].on.state({ on: true, volume: 40, muted: false }); await r.tick();
  assert.deepStrictEqual([r.state().phase, r.state().volume, r.state().tv.name], ["remote", 40, "Hall"]);
  assert.strictEqual(r.finder(), null, "nothing is looked for once there is one"); assert.strictEqual(r.tv.has(), true);
  assert.deepStrictEqual(r.disk().tvs.map((t) => [t.name, t.seal, t.mac]), [["Hall", "SEAL", "AA:BB:CC:00:11:22"]]);
  r.act("press", { key: "up" }); r.act("press", { key: "ok", long: true }); r.act("press", { key: "rm -rf" }); r.act("press", { key: "constructor" }); r.act("open", "hotstar"); r.act("type", "dune\n2"); await r.tick(); await r.tick();
  assert.deepStrictEqual(r.conns[0].did, ["up", "ok…", ["open", "https://www.hotstar.com"], ["type", "dune 2"]]);
  r.act("forget"); assert.deepStrictEqual([r.disk().tvs, r.conns[0].closed, r.tv.has()], [[], true, false]);
  r.tv.stop();
});
test("the window: opens on the TV used last; one that has forgotten us shows a new code; a dropped line comes back by itself", async () => {
  const r = opened({ disk: DISK });
  assert.strictEqual(r.conns[0].a.host, "192.168.1.7");
  r.conns[0].on.end("unpaired"); await r.tick(); assert.strictEqual(r.pairs.length, 1); assert.deepStrictEqual(r.conns.length, 1);
  r.pairs[0].on.done({ seal: "S2", name: "", mac: "" }); r.conns[1].on.ready({}); await r.tick();
  r.conns[1].on.end("away"); await r.tick(); assert.strictEqual(r.state().phase, "connecting");
  await until(() => r.conns.length === 3, 3000); r.conns[2].on.ready({}); await r.tick(); assert.strictEqual(r.state().phase, "remote");
  r.act("list"); assert.ok(r.conns[2].closed);
  // The router gave it another address: the same TV all the same.
  r.finder().found({ kind: "google", host: "192.168.1.77", name: "Hall", port: 6466 });
  assert.strictEqual(r.disk().tvs.find((t) => t.name === "Hall").host, "192.168.1.77"); assert.strictEqual(r.state().tvs.length, 2);
  r.tv.stop();
});
test("the window: a Samsung or an LG asks on its own screen; a no is said; an address by hand is a home's or nothing", async () => {
  const asked = [], r = opened({ whatIs: async (h) => { asked.push(h); return h === "192.168.1.8" ? { kind: "samsung", host: h, name: "Bedroom", mac: "AA:AA:AA:AA:AA:AA" } : null; } });
  r.act("address", "8.8.8.8"); assert.deepStrictEqual([asked, r.state().bad], [[], "address"]);
  r.act("address", "192.168.1.9"); await r.tick(); assert.strictEqual(r.state().bad, "nothing");
  r.act("address", "192.168.1.8"); await r.tick(); r.conns[0].on.asking(); await r.tick(); assert.deepStrictEqual([r.state().phase, r.state().need], ["pair", "allow"]);
  r.conns[0].on.end("refused"); await r.tick(); assert.deepStrictEqual([r.state().phase, r.state().why, r.tv.has()], ["failed", "refused", false]);
  r.act("again"); r.conns[1].on.ready({ token: "" }); await r.tick(); assert.deepStrictEqual([r.state().phase, r.tv.has()], ["remote", true], "one that gives no token is known all the same");
  r.tv.stop();
});
test("Ask: works the TV used last with no window, says so when it can't, and never makes one ask", async () => {
  const none = rig(); assert.deepStrictEqual([none.tv.has(), (await none.tv.run("off")).ok], [false, false]);
  const r = rig({ disk: DISK }); assert.ok(r.tv.has() && r.tv.can("volume") && !r.tv.can("format"));
  const doing = r.tv.run("volumeup"); r.conns[0].on.ready({}); r.conns[0].on.state({ volume: 40, muted: true });
  assert.deepStrictEqual(await doing, { ok: true, note: "done" }); assert.deepStrictEqual(r.conns[0].did, ["volumeup", "volumeup", "volumeup", "volumeup"], "loud enough to hear");
  r.conns[0].did.length = 0;
  assert.ok((await r.tv.run("mute")).ok); assert.deepStrictEqual(r.conns[0].did, [], "muted already"); assert.ok((await r.tv.run("unmute")).ok); assert.deepStrictEqual(r.conns[0].did, ["mute"]);
  assert.ok((await r.tv.run("volume", { value: 130 })).ok); assert.deepStrictEqual(r.conns[0].did.at(-1), ["volume", 100]); assert.ok((await r.tv.run("off")).ok); assert.deepStrictEqual(r.conns[0].did.at(-1), ["power", false]);
  assert.deepStrictEqual(await r.tv.run("open", { text: "Unheard Of" }), { ok: false, error: "this TV would not open that app" });
  assert.strictEqual(r.conns.length, 1, "one line, kept for the next words");
  r.conns[0].on.end("away"); await r.tick();
  assert.match((await r.tv.run("home")).error, /isn’t answering/);
  const again = r.tv.run("home"); r.conns.at(-1).on.end("unpaired"); assert.strictEqual((await again).ok, false); assert.strictEqual(r.pairs.length, 0, "no code on the TV for words said across the room");
  r.tv.stop();
});
test("Ask: a TV that is off is woken by its address, and waited for", async () => {
  const r = rig({ disk: DISK, flags: { "desktop.tv.wakeMs": 1 } });
  const on = r.tv.run("on"); r.conns[0].on.end("away");
  await until(() => r.conns.length === 2); r.conns[1].on.ready({});
  assert.strictEqual((await on).ok, true); assert.deepStrictEqual([r.woken, r.conns[1].did], [["AA:BB:CC:DD:EE:FF"], [["power", true]]]);
  r.tv.stop();
});
test("off with its knob: nothing is found, nothing is done", async () => {
  const r = rig({ disk: DISK, flags: { "desktop.tv.enabled": false } });
  assert.deepStrictEqual([r.tv.enabled(), r.tv.has(), (await r.tv.run("off")).ok, r.conns.length], [false, false, false, 0]);
  for (const k of PRESS) assert.ok(ACTS.has(k));
  r.tv.stop();
});

// ---- the line itself --------------------------------------------------------------------------------------------------------------------

test("a TV's line opens on the home network only, and the runner's line does not take a certificate nobody vouches for", async (t) => {
  for (const u of ["ws://example.com/x", "wss://8.8.8.8:8002/x", "http://192.168.1.4/x", "ws://localhost/x"]) await assert.rejects(openTv(u), /not a TV on this network/, u);
  const s = https.createServer({ cert: TV.cert, key: TV.key });
  s.on("upgrade", (q, sock) => {
    sock.on("error", () => {});
    const accept = crypto.createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    // What it says comes in the same breath as its answer, and in two pieces.
    sock.write(Buffer.concat([Buffer.from("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n"),
      Buffer.from([0x01, 2]), Buffer.from("he"), Buffer.from([0x80, 3]), Buffer.from("llo")]));
  });
  const port = await listen(s);
  t.after(() => { s.closeAllConnections(); s.close(); });
  const { connectWs } = require("../runner/ws.js");
  await assert.rejects(connectWs(`wss://127.0.0.1:${port}/x`), /certificate/i);
  const line = await openTv(`wss://127.0.0.1:${port}/x`), said = [];
  let closed = 0;
  line.on("message", (m) => said.push(m));
  line.on("close", () => { closed += 1; });
  await until(() => said.length);
  assert.deepStrictEqual(said, ["hello"]);
  assert.strictEqual(line.send("hi"), true);
  line.terminate();
  assert.strictEqual(line.send("hi"), false);
  assert.strictEqual(closed, 1);
});
