/**
 * THE TVs ON THIS NETWORK. Two questions are put to everything on it, each a kind TVs answer: mDNS ("who is a Google TV's remote door, who
 * takes AirPlay") and SSDP ("who is a Samsung's remote, who is an LG's second screen"). The answers come straight back to the port that
 * asked, so nothing is listened for, no port is taken from the system's own mDNS, and nothing is asked while nobody is looking for a TV.
 *
 *   const stop = look({ found(tv), log })     asks now and again every few seconds until stopped
 *     tv: { kind: "google" | "samsung" | "lg", host, name, port?, mac? }, told once for each address and kind (again if its name comes later)
 *   whatIs(host)                              what kind of TV answers at an address typed by hand, or null
 */
"use strict";
const dgram = require("dgram");
const net = require("net");
const os = require("os");
const { ask, probe } = require("./samsung.js");

const GOOGLE = "_androidtvremote2._tcp.local", MDNS = "224.0.0.251", SSDP = "239.255.255.250";
const SEEKS = ["urn:samsung.com:device:RemoteControlReceiver:1", "urn:lge-com:service:webos-second-screen:1"];

/** An address a TV at home can have. Nothing out on the internet is ever tried, whatever is typed or answers. */
function atHome(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b < 128);
}

// ---- mDNS: a DNS question and its answer ------------------------------------------------------------------------------------------------

const label = (s) => Buffer.concat(s.split(".").map((p) => Buffer.concat([Buffer.from([Buffer.byteLength(p)]), Buffer.from(p)])).concat(Buffer.from([0])));
/** "Who is …?", asking to be answered here and not everybody. */
function question(name) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(1, 4);
  return Buffer.concat([head, label(name), Buffer.from([0, 12, 0x80, 1])]);
}
function nameAt(b, at) {
  const parts = [];
  let end = -1;
  for (let hops = 0; hops < 64; hops += 1) {
    const n = b[at];
    if (n === undefined) throw new Error("cut short");
    if (n === 0) return [parts.join("."), end < 0 ? at + 1 : end, parts];
    if ((n & 0xc0) === 0xc0) { if (end < 0) end = at + 2; at = ((n & 0x3f) << 8) | b[at + 1]; continue; }
    if (at + 1 + n > b.length) throw new Error("cut short");
    parts.push(b.toString("utf8", at + 1, at + 1 + n)); at += 1 + n;
  }
  throw new Error("goes round");
}
/** The TVs in one answer: [{ name, port, host?, bt? }]. */
function answers(b) {
  const srv = new Map(), addr = new Map(), named = new Map();
  let at = 12;
  try {
    for (let i = b.readUInt16BE(4); i > 0; i -= 1) at = nameAt(b, at)[1] + 4;
    for (let i = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10); i > 0; i -= 1) {
      const [who, next, parts] = nameAt(b, at);
      const type = b.readUInt16BE(next), len = b.readUInt16BE(next + 8), data = next + 10, key = who.toLowerCase();
      if (data + len > b.length) break;
      if (type === 12 && key === GOOGLE) { const [full, , p] = nameAt(b, data); named.set(full.toLowerCase(), p[0]); }
      if (type === 33) { srv.set(key, { port: b.readUInt16BE(data + 4), host: nameAt(b, data + 6)[0].toLowerCase() }); if (key.endsWith("." + GOOGLE)) named.set(key, parts[0]); }
      if (type === 1 && len === 4) addr.set(key, [...b.subarray(data, data + 4)].join("."));
      at = data + len;
    }
  } catch { /* what was whole is kept */ }
  return [...named].map(([key, name]) => { const s = srv.get(key) || {}; return { name, port: s.port || 0, host: addr.get(s.host) || "" }; });
}

// ---- SSDP --------------------------------------------------------------------------------------------------------------------------------

const search = (what) => Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP}:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${what}\r\n\r\n`);
function reply(text) {
  if (!/^HTTP\/1\.1 200/i.test(text)) return null;
  const of = (h) => (new RegExp(`^${h}:\\s*(.+?)\\s*$`, "im").exec(text) || [])[1] || "";
  const st = of("ST");
  return st === SEEKS[0] ? { kind: "samsung", at: of("LOCATION") } : st === SEEKS[1] ? { kind: "lg", at: of("LOCATION") } : null;
}
const unXml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
/** The name an LG gives itself on the page its answer points at (only ever a page of its own). */
async function lgName(host, at) {
  let u;
  try { u = new URL(at); } catch { return ""; }
  if (u.protocol !== "http:" || u.hostname !== host) return "";
  const m = /<friendlyName>([^<]{1,80})</i.exec((await ask(host, Number(u.port) || 80, u.pathname + u.search)) || "");
  return m ? unXml(m[1]).trim() : "";
}

function look(o) {
  let over = false;
  const known = new Map(), sockets = [];
  const allowed = o.allowed || atHome;
  function found(tv) {
    if (over || !allowed(tv.host)) return;
    const key = tv.kind + " " + tv.host, was = known.get(key);
    if (was && (was.name || !tv.name)) return;
    known.set(key, tv);
    o.found(tv);
  }
  async function met(kind, host, at) {
    if (!allowed(host) || known.has(kind + " " + host)) return;
    if (kind === "samsung") { const p = await probe(host); if (p) found({ kind, host, name: p.name, mac: p.mac, model: p.model }); }
    else found({ kind, host, name: await lgName(host, at) });
  }
  function heard(b, from) {
    if (over) return;
    if (b.length > 4 && b.toString("latin1", 0, 5) === "HTTP/") { const r = reply(b.toString("utf8")); if (r) void met(r.kind, from.address, r.at); return; }
    for (const a of answers(b)) found({ kind: "google", host: a.host || from.address, name: a.name, port: a.port || undefined });
  }
  const asks = [[question(GOOGLE), 5353, MDNS], ...SEEKS.map((s) => [search(s), 1900, SSDP])];
  function sayAll() { for (const s of sockets) for (const [b, port, to] of asks) s.send(b, port, to, () => { /* a network with no multicast: the next */ }); }
  // One for each network this computer is on: a question goes out of one door only, and it may be the wrong one (a VPN, a virtual one).
  const homes = Object.values((o.interfaces || os.networkInterfaces)()).flat().filter((i) => i && (i.family === "IPv4" || i.family === 4) && !i.internal && atHome(i.address));
  for (const i of homes.slice(0, 6)) {
    const s = (o.dgram || dgram).createSocket("udp4");
    s.on("error", (e) => { if (o.log) o.log("tv: looking on " + i.address + ": " + (e.code || e.message)); try { s.close(); } catch { /* closed */ } const at = sockets.indexOf(s); if (at >= 0) sockets.splice(at, 1); });
    s.on("message", heard);
    s.bind(0, i.address, () => { if (over) return; try { s.setMulticastInterface(i.address); s.setMulticastTTL(2); } catch { /* the system's choice */ } sockets.push(s); for (const [b, port, to] of asks) s.send(b, port, to, () => {}); });
  }
  const again = setInterval(sayAll, o.everyMs || 4000);
  if (again.unref) again.unref();
  return () => { if (over) return; over = true; clearInterval(again); for (const s of sockets.splice(0)) try { s.close(); } catch { /* closed */ } };
}

/** Whether anything answers at a port. */
function answersAt(host, port, ms = 1200) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: ms });
    const say = (v) => { s.destroy(); resolve(v); };
    s.on("connect", () => say(true)); s.on("timeout", () => say(false)); s.on("error", () => say(false));
  });
}
async function whatIs(host, o = {}) {
  if (!(o.allowed || atHome)(host)) return null;
  const [google, samsung, lgNew, lgOld] = await Promise.all([answersAt(host, 6466), probe(host), answersAt(host, 3001), answersAt(host, 3000)]);
  if (google) return { kind: "google", host, name: "" };
  if (samsung) return { kind: "samsung", host, name: samsung.name, mac: samsung.mac, model: samsung.model };
  return lgNew || lgOld ? { kind: "lg", host, name: "" } : null;
}

module.exports = { look, whatIs, atHome, question, answers, reply, GOOGLE };
