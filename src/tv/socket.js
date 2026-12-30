// The line to a Samsung or an LG on the person's own network: text both ways, over a WebSocket.
//
// Its own, and not the runner's (src/runner/ws.js, whose frames it borrows): a TV signs its own certificate, and an old one has only
// "ws:", so nothing here can say who the other end is. The runner's line, which carries work to and from the server, must never be opened
// that way. This one is opened to an address of the home network and nowhere else.

"use strict";

const crypto = require("crypto");
const http = require("http");
const https = require("https");
const net = require("net");
const { EventEmitter } = require("events");
const { encodeFrame, createFrameReader } = require("../runner/ws.js");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MOST = 8 * 1024 * 1024;
const SELF = "127.0.0.1"; // this computer: the TVs the tests play

/** An address a TV at home can have. Nothing out on the internet is ever tried, whatever is typed or answers. */
function atHome(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b < 128);
}

/** Opens the line. Resolves { send(text), terminate() } with the events "message" (text), "error" and "close"; rejects when it can't. */
function openTv(url, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), secure = u.protocol === "wss:";
    if ((!secure && u.protocol !== "ws:") || !(atHome(u.hostname) || u.hostname === SELF)) { reject(new Error("That is not a TV on this network.")); return; }
    const key = crypto.randomBytes(16).toString("base64");
    const req = (secure ? https : http).request({
      host: u.hostname, port: u.port || (secure ? 443 : 80), path: u.pathname + u.search, agent: false, timeout: timeoutMs,
      ...(secure ? { rejectUnauthorized: false } : {}),
      headers: { Host: u.host, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13" },
    });
    req.on("timeout", () => req.destroy(new Error("The TV did not answer in time.")));
    req.on("error", reject);
    req.on("response", (res) => { res.resume(); reject(new Error("The TV refused the connection (" + res.statusCode + ").")); });
    req.on("upgrade", (res, socket, head) => {
      const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
      if (String(res.headers["sec-websocket-accept"]) !== accept) { socket.destroy(); reject(new Error("The TV's handshake was wrong.")); return; }
      req.setTimeout(0);
      socket.setTimeout(0);
      resolve(line(socket, head));
    });
    req.end();
  });
}

function line(socket, head) {
  const on = new EventEmitter();
  let open = true, parts = [], size = 0;
  const done = () => { if (!open) return; open = false; on.emit("close"); };
  const drop = () => { done(); socket.destroy(); };
  const write = (opcode, data) => { if (!open || socket.destroyed) return false; socket.write(encodeFrame(opcode, data, true)); return true; };
  const reader = createFrameReader({
    maxPayload: MOST,
    onError: drop,
    onFrame: ({ fin, opcode, payload }) => {
      if (opcode === 0x9) { write(0xA, payload); return; }
      if (opcode === 0x8) { write(0x8, payload.subarray(0, 2)); done(); socket.end(); return; }
      if (opcode > 0x1) return;
      if (opcode === 0x1) { parts = []; size = 0; }
      parts.push(payload);
      size += payload.length;
      if (size > MOST) { drop(); return; }
      if (fin) { const said = Buffer.concat(parts).toString("utf8"); parts = []; size = 0; on.emit("message", said); }
    },
  });
  socket.setNoDelay(true);
  socket.on("data", (d) => reader.push(d));
  socket.on("error", (e) => { on.emit("error", e); done(); });
  socket.on("end", () => socket.end());
  socket.on("close", done);
  // What came along with the answer is read once whoever opened it listens.
  if (head && head.length) setImmediate(() => reader.push(head));
  return Object.assign(on, { send: (text) => write(0x1, String(text)), terminate: drop });
}

module.exports = { openTv, atHome };
