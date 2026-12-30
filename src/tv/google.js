/**
 * A TV WITH GOOGLE TV OR ANDROID TV, as Google's own remote app speaks to it ("Android TV Remote", version 2): two TLS doors on the TV,
 * 6467 to be let in once with the code it shows, 6466 to be its remote from then on. Nothing is installed on the TV and nothing goes
 * through a server. The messages are protobuf, a length before each; the few used here are written out by number. Their layout is known
 * from tronikos/androidtvremote2 (Apache-2.0), read, not copied. (docs/third-party/tv.md)
 *
 * WHO IS WHO. The TV knows this computer by its certificate, made here once (identity) and kept sealed; there is no password. Being let in
 * proves both ends: the code on the screen is part of a hash of both certificates, so the certificate the TV had then is the TV's, and one
 * that answers later with another is not trusted with a word (`seal`).
 */
"use strict";
const crypto = require("crypto");
const tls = require("tls");

const PAIR_PORT = 6467, REMOTE_PORT = 6466;

// ---- Protobuf, as much as is needed -----------------------------------------------------------------------------------------------------

function varint(n) {
  const out = [];
  let v = BigInt(n);
  if (v < 0n) v += 1n << 64n;
  do { const b = Number(v & 127n); v >>= 7n; out.push(v ? b | 128 : b); } while (v);
  return Buffer.from(out);
}
/** [[field, value], ...]: a number, words or bytes, or another such list for a message inside. */
function encode(fields) {
  const parts = [];
  for (const [no, v] of fields) {
    if (typeof v === "number") parts.push(varint(no << 3), varint(v));
    else { const b = Array.isArray(v) ? encode(v) : Buffer.from(v); parts.push(varint((no << 3) | 2), varint(b.length), b); }
  }
  return Buffer.concat(parts);
}
/** One number at `at`: [value, where the next begins], null when it is not all there. */
function readVarint(b, at) {
  let v = 0n;
  for (let i = 0; i < 10; i += 1) {
    if (at + i >= b.length) return null;
    const x = b[at + i];
    v |= BigInt(x & 127) << BigInt(7 * i);
    if (!(x & 128)) return [Number(BigInt.asIntN(64, v)), at + i + 1];
  }
  throw new Error("not a number");
}
/** A message as { field: [values] }: numbers as they are, everything else as bytes. */
function decode(b) {
  const out = {};
  let at = 0;
  while (at < b.length) {
    const tag = readVarint(b, at);
    if (!tag) throw new Error("cut short");
    at = tag[1];
    const no = tag[0] >>> 3, kind = tag[0] & 7;
    let v;
    if (kind === 0) { const r = readVarint(b, at); if (!r) throw new Error("cut short"); [v, at] = r; }
    else if (kind === 2) { const r = readVarint(b, at); if (!r || r[0] < 0 || r[1] + r[0] > b.length) throw new Error("cut short"); v = b.subarray(r[1], r[1] + r[0]); at = r[1] + r[0]; }
    else if (kind === 5 || kind === 1) { const n = kind === 5 ? 4 : 8; if (at + n > b.length) throw new Error("cut short"); v = b.subarray(at, at + n); at += n; }
    else throw new Error("not a field");
    (out[no] = out[no] || []).push(v);
  }
  return out;
}
const inside = (m, no) => (m && m[no] && Buffer.isBuffer(m[no][0]) ? decode(m[no][0]) : null);
const number = (m, no) => (m && m[no] && typeof m[no][0] === "number" ? m[no][0] : 0);
const words = (m, no) => (m && m[no] && Buffer.isBuffer(m[no][0]) ? m[no][0].toString("utf8") : "");
/** Messages out of a stream, each with its length before it. */
function createReader(on) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const len = readVarint(buf, 0);
      if (!len) return;
      if (len[0] < 0 || len[0] > 1 << 20) throw new Error("too long");
      if (buf.length < len[1] + len[0]) return;
      const m = buf.subarray(len[1], len[1] + len[0]);
      buf = buf.subarray(len[1] + len[0]);
      on(decode(m));
    }
  };
}
const framed = (fields) => { const b = encode(fields); return Buffer.concat([varint(b.length), b]); };

// ---- This computer's certificate ----------------------------------------------------------------------------------------------------------

const der = (tag, ...parts) => {
  const b = Buffer.concat(parts), n = b.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...len]), b]);
};
/** A certificate signed by itself, for ten years: { cert, key }, as PEM. Node makes keys and signatures; the paper round them is written here. */
function identity(name = "X0 Bot", now = new Date()) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048, publicExponent: 65537 });
  const oid = (hex) => der(6, Buffer.from(hex, "hex"));
  const rsaSha256 = der(0x30, oid("2a864886f70d01010b"), Buffer.from([5, 0]));
  const who = der(0x30, der(0x31, der(0x30, oid("550403"), der(0x0c, Buffer.from(name, "utf8")))));
  const at = (d) => der(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"));
  // A day early: a TV whose clock is a little behind.
  const from = new Date(+now - 864e5), to = new Date(+now + 3650 * 864e5);
  const body = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])), rsaSha256, who,
    der(0x30, at(from), at(to)), who, publicKey.export({ type: "spki", format: "der" }));
  const all = der(0x30, body, rsaSha256, der(3, Buffer.from([0]), crypto.sign("sha256", body, privateKey)));
  return { cert: "-----BEGIN CERTIFICATE-----\n" + all.toString("base64").match(/.{1,64}/g).join("\n") + "\n-----END CERTIFICATE-----\n", key: privateKey.export({ type: "pkcs8", format: "pem" }) };
}
const hexed = (h) => { const s = String(h || "").replace(/^0x/i, ""); return Buffer.from(s.length & 1 ? "0" + s : s, "hex"); };
/** What the TV expects for the code it shows: the hash of both certificates' numbers and the code's last four letters; null when the code's
 *  first two, which are that hash's own first byte, say it was typed wrong. */
function secretFor(mine, theirs, code) {
  const h = crypto.createHash("sha256");
  for (const c of [mine, theirs]) h.update(hexed(c.modulus)).update(hexed(c.exponent));
  const out = h.update(Buffer.from(code.slice(2), "hex")).digest();
  return out[0] === parseInt(code.slice(0, 2), 16) ? out : null;
}
/** "atvremote/x/y/Living Room TV/AA:BB:CC:DD:EE:FF": the TV's name for itself and its address, for waking it. */
function whoIs(cn) {
  const s = String(cn || ""), mac = /([0-9A-F]{2}(?::[0-9A-F]{2}){5})\s*$/i.exec(s);
  const parts = s.split("/");
  return { name: parts.length >= 5 ? parts[3].trim() : "", mac: mac && !/^(?:00:){5}00$|^02(?::00){5}$/.test(mac[1]) ? mac[1].toUpperCase() : "" };
}

function dial(o, port, on) {
  const socket = tls.connect({ host: o.host, port, cert: o.id.cert, key: o.id.key, rejectUnauthorized: false, minVersion: "TLSv1.2", timeout: o.timeoutMs || 8000 });
  socket.setNoDelay(true); socket.setKeepAlive(true, 15000);
  socket.on("timeout", () => socket.destroy(Object.assign(new Error("no answer"), { code: "ETIMEDOUT" })));
  const read = createReader(on.message);
  socket.on("data", (d) => { try { read(d); } catch (e) { socket.destroy(e); } });
  return socket;
}
/** Why a door did not open, as one word: "unpaired" (it does not know us), "away" (nothing there). */
const whyOf = (e) => (e && (/^ERR_SSL|^EPROTO/.test(e.code || "") || /certificate|handshake|alert/i.test(e.message || "")) ? "unpaired" : "away");

// ---- Being let in -------------------------------------------------------------------------------------------------------------------------

const OK = 200, SHOWN = 6;
const HEX = [[1, 3], [2, SHOWN]];
const said = (fields) => framed([[1, 2], [2, OK], ...fields]);

/**
 * o: { host, port?, id: identity(), name: what the TV calls this computer, timeoutMs? }
 * on: { code(): it shows its code; done({ seal, name, mac }); fail(why) "away" | "refused" }
 * → { submit(code) → "" | "short" | "wrong" (typed wrong, seen here before it is sent), close() }
 */
function pair(o, on) {
  let over = false, showing = false, waiting = null;
  const end = (fn, v) => { if (over) return; over = true; clearTimeout(waiting); socket.destroy(); fn(v); };
  const wait = (ms) => { clearTimeout(waiting); waiting = setTimeout(() => end(on.fail, showing ? "refused" : "away"), ms); };
  const socket = dial(o, o.port || PAIR_PORT, {
    message(m) {
      if (over) return;
      if (number(m, 2) !== OK) return end(on.fail, "refused");
      if (m[11]) return void socket.write(said([[20, [[1, HEX], [3, 1]]]]));
      if (m[20]) return void socket.write(said([[30, [[1, HEX], [2, 1]]]]));
      if (m[31]) { showing = true; clearTimeout(waiting); return on.code(); }
      if (m[41]) { const c = socket.getPeerCertificate(); end(on.done, { seal: c.fingerprint256, ...whoIs(c.subject && c.subject.CN) }); }
    },
  });
  socket.on("secureConnect", () => { socket.setTimeout(0); socket.write(said([[10, [[1, "atvremote"], [2, String(o.name || "X0 Bot").slice(0, 40)]]]])); wait(o.timeoutMs || 8000); });
  socket.on("error", () => end(on.fail, showing ? "refused" : "away"));
  socket.on("close", () => end(on.fail, showing ? "refused" : "away"));
  return {
    submit(code) {
      const c = String(code || "").replace(/\s/g, "").toUpperCase();
      if (!/^[0-9A-F]{6}$/.test(c)) return "short";
      if (!showing || over) return "wrong";
      const secret = secretFor(socket.getCertificate(), socket.getPeerCertificate(), c);
      if (!secret) return "wrong";
      socket.write(said([[40, [[1, secret]]]]));
      wait(o.timeoutMs || 8000);
      return "";
    },
    close() { end(() => {}); },
  };
}

// ---- Its remote ----------------------------------------------------------------------------------------------------------------------------

const KEYS = {
  up: 19, down: 20, left: 21, right: 22, ok: 23, back: 4, home: 3, menu: 82, playpause: 85, play: 126, pause: 127, stop: 86, next: 87, previous: 88, rewind: 89, forward: 90,
  volumeup: 24, volumedown: 25, mute: 164, channelup: 166, channeldown: 167, input: 178, settings: 176, enter: 66, erase: 67,
  0: 7, 1: 8, 2: 9, 3: 10, 4: 11, 5: 12, 6: 13, 7: 14, 8: 15, 9: 16,
};
const POWER = 26, SLEEP = 223, WAKE = 224;
/** What this end can do, as bits: answer its pings, keys, text, power, volume, open a link. */
const ABLE = 1 | 2 | 4 | 32 | 64 | 512;

/**
 * o: { host, port?, id, seal?, timeoutMs? }
 * on: { ready({ seal, name, mac }), state({ on?, volume?, volumeMax?, muted?, app?, typing? }), end(why) "unpaired" | "away" | "changed" | "" }
 * → { press(key, long?), type(text), open(link), setVolume(0-100), power(on), close() }: each true when it was sent.
 */
function connect(o, on) {
  let over = false, ready = false, able = ABLE, quiet = null, isOn = null;
  const ime = { app: 0, field: 0 }, vol = { level: 0, max: 0 };
  const end = (why) => { if (over) return; over = true; clearTimeout(quiet); socket.destroy(); on.end(why); };
  /** It asks if we are there every few seconds. Silent for longer, the line is dead whatever the socket thinks. */
  const heard = () => { clearTimeout(quiet); quiet = setTimeout(() => end("away"), o.quietMs || 20000); if (quiet.unref) quiet.unref(); };
  const send = (fields) => { if (over || !ready) return false; socket.write(framed(fields)); return true; };
  const socket = dial(o, o.port || REMOTE_PORT, {
    message(m) {
      if (over) return;
      heard();
      if (m[1]) { able = ABLE & number(inside(m, 1), 1); socket.write(framed([[1, [[1, able], [2, [[3, 1], [4, "1"], [5, "atvremote"], [6, "1.0.0"]]]]]])); }
      else if (m[2]) socket.write(framed([[2, [[1, able]]]]));
      else if (m[8]) socket.write(framed([[9, [[1, number(inside(m, 8), 1)]]]]));
      else if (m[40]) {
        isOn = number(inside(m, 40), 1) === 1;
        if (!ready) { ready = true; const c = socket.getPeerCertificate(); on.ready({ seal: c.fingerprint256, ...whoIs(c.subject && c.subject.CN) }); }
        on.state({ on: isOn });
      } else if (m[50]) {
        const v = inside(m, 50);
        vol.level = number(v, 7); vol.max = number(v, 6);
        on.state({ volume: vol.max ? Math.round(100 * vol.level / vol.max) : 0, volumeMax: vol.max, muted: number(v, 8) === 1 });
      } else if (m[20]) {
        const k = inside(m, 20), app = inside(k, 1), field = inside(k, 2);
        ime.app = number(app, 1); ime.field = number(field, 1);
        on.state({ app: words(app, 12), typing: !!field });
      } else if (m[22]) { const field = inside(inside(m, 22), 2); if (field) { ime.field = number(field, 1); on.state({ typing: true }); } }
      else if (m[21]) { const e = inside(m, 21); if (!ime.app) ime.app = number(e, 1); if (!ime.field) ime.field = number(e, 2); }
    },
  });
  socket.on("secureConnect", () => {
    socket.setTimeout(0);
    if (o.seal && socket.getPeerCertificate().fingerprint256 !== o.seal) return end("changed");
    heard();
  });
  socket.on("error", (e) => end(whyOf(e)));
  // Let in to the line and shown out of it before a word: how some answer a certificate they do not know.
  socket.on("close", () => end(ready ? "away" : "unpaired"));
  const key = (code, how = 3) => send([[10, [[1, code], [2, how]]]]);
  return {
    press(name, long) {
      const code = KEYS[name];
      if (!code) return false;
      if (long === true) { const sent = key(code, 1); if (sent) setTimeout(() => key(code, 2), 600); return sent; }
      return key(code);
    },
    type(text) { const n = text.length; return !!n && send([[21, [[1, ime.app], [2, ime.field], [3, [[1, 1], [2, [[1, n], [2, n], [3, text]]]]]]]]); },
    open: (link) => (able & 512 ? send([[90, [[1, link]]]]) : false),
    /** It takes only louder and quieter, and says where it is: as many presses as it takes, a little apart so none is lost. */
    setVolume(percent) {
      if (!vol.max || !ready) return false;
      const by = Math.round(percent / 100 * vol.max) - vol.level, step = by > 0 ? KEYS.volumeup : KEYS.volumedown;
      for (let i = 0; i < Math.min(Math.abs(by), 100); i += 1) setTimeout(() => key(step), i * 40);
      return true;
    },
    power(want) { if (want === isOn) return ready; return key(isOn === null ? (want ? WAKE : SLEEP) : POWER); },
    close() { end(""); },
  };
}

module.exports = { pair, connect, identity, secretFor, whoIs, encode, decode, createReader, framed, inside, number, words, KEYS, PAIR_PORT, REMOTE_PORT };
