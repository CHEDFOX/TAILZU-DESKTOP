// THIS SERVER, CONNECTED TO X0: dials out, waits to be asked, runs what ops.js knows how to do, says how it went. Nothing listens
// here, so no port is opened.
//
//   wss://<server>/v1/servers/connect     Authorization: Bearer xsv_…
//   X0 -> here     { t: "ready", name }   { t: "do", id, op, args }   { t: "stop", id }   { t: "ack", id }   { t: "removed" }
//   here -> X0     { t: "hello", v, version, os, lookOnly, jobs }   { t: "out", id, text }   { t: "done", id, … }   { t: "refused", id, message }
//   both ways      { t: "ping" } / { t: "pong" }
//
// What it is sent is an op's name and its arguments, never a script. A job's id is run once, however often it is sent. An ended job
// is said again after every reconnection until X0 says it has it. Set to look only (--look-only), every change is refused HERE,
// whatever X0 says: the setting is this server's and nothing sent can lift it.
//
// run() resolves "removed" (the person took this server out of X0: do not come back) or "stopped" (the process is ending).

"use strict";

const { connectWs } = require("../net/ws");
const { build, OpError } = require("./ops");
const { createJobs } = require("./jobs");
const pkg = require("../../package.json");

const PING_MS = 25_000;
const SILENT_MS = 90_000;
const BATCH_MS = 700;
const VERSION = 1;

function createAgent({ server, token, lookOnly = false, osName = "", log = () => {}, connect = connectWs, env = process.env, waits = { first: 1000, most: 60_000 }, pingMs = PING_MS, silentMs = SILENT_MS }) {
  let conn = null;
  let over = null;
  let wake = null;
  const waiting = new Map();
  const seen = new Set();
  let batch = null;

  const send = (o) => (conn ? conn.send(JSON.stringify(o)) : false);
  const flush = () => { clearTimeout(batch); batch = null; for (const [id, text] of waiting) send({ t: "out", id, text: text.slice(-32 * 1024) }); waiting.clear(); };
  const jobs = createJobs({
    env,
    onOut: (id, text) => { waiting.set(id, ((waiting.get(id) || "") + text).slice(-64 * 1024)); if (!batch) batch = setTimeout(flush, BATCH_MS); },
    onDone: (id, result) => { waiting.delete(id); send({ t: "done", id, ...result }); },
  });

  function onDo(m) {
    if (typeof m.id !== "string" || !m.id || m.id.length > 100) return;
    if (seen.has(m.id)) return;
    seen.add(m.id);
    if (seen.size > 5000) seen.delete(seen.values().next().value);
    let b;
    try { b = build(m.op, m.args); } catch (err) {
      send({ t: "refused", id: m.id, message: err instanceof OpError ? err.message : "That couldn't be started." });
      return;
    }
    if (b.change && lookOnly) { send({ t: "refused", id: m.id, message: "This server only lets X0 look. That was chosen on the server itself." }); return; }
    // Only what changes the server is worth a line in its own log: who did what, kept where the server's owner looks.
    if (b.change) log(`${m.op}: ${String((m.args && (m.args.command || m.args.path || `${m.args.action} ${m.args.name}`)) || "").replace(/\s+/g, " ").slice(0, 300)}`);
    jobs.start({ id: m.id, script: b.script, timeoutSec: b.timeoutSec, raw: m.op === "raw" });
  }

  function onMessage(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (m.t === "ping") send({ t: "pong" });
    else if (m.t === "ready") log(`Connected to X0${m.name ? ` as ${m.name}` : ""}.`);
    else if (m.t === "do") onDo(m);
    else if (m.t === "stop") jobs.stop(String(m.id));
    else if (m.t === "ack") jobs.forget(String(m.id));
    else if (m.t === "removed") finish("removed");
  }

  function finish(why) {
    if (over) return;
    over = why;
    if (why === "removed") jobs.stopAll();
    if (conn) conn.close(1000, why);
    if (wake) wake();
  }

  /** One connection, from the dial to its end. */
  async function once() {
    const c = await connect(server.replace(/^http/, "ws") + "/v1/servers/connect", { headers: { Authorization: `Bearer ${token}`, "User-Agent": `xode/${pkg.version} (${process.platform})` }, maxPayload: 4 * 1024 * 1024 });
    if (over) { c.close(1000, over); return; }
    conn = c;
    let heard = Date.now();
    const beat = setInterval(() => {
      if (Date.now() - heard > silentMs) { c.terminate(); return; }
      send({ t: "ping" });
    }, pingMs);
    await new Promise((resolve) => {
      c.on("message", (text) => { heard = Date.now(); onMessage(text); });
      c.on("error", () => { /* "close" follows */ });
      c.on("close", ({ code }) => { if (code === 4410) finish("removed"); resolve(); });
      const all = jobs.list();
      send({ t: "hello", v: VERSION, version: pkg.version, os: osName, lookOnly, jobs: all.filter((j) => j.running).map((j) => j.id) });
      for (const j of all) if (j.result) send({ t: "done", id: j.id, ...j.result });
    });
    clearInterval(beat);
    conn = null;
    return Date.now();
  }

  async function run() {
    let misses = 0;
    let told = "";
    while (!over) {
      const began = Date.now();
      try {
        await once();
        if (!over) log("The connection to X0 ended. Trying again.");
        if (Date.now() - began > 60_000) misses = 0;
      } catch (err) {
        // 410 is X0's word that this server was taken out. Anything else is a bad moment, on either side.
        if (err.status === 410) { over = "removed"; break; }
        if (err.message !== told) { told = err.message; log(`Couldn't reach X0: ${err.message}`); }
      }
      if (over) break;
      misses += 1;
      const wait = Math.min(waits.most, waits.first * 2 ** Math.min(misses - 1, 10));
      // Spread out: after X0 restarts, every server comes back over a while and not in one second.
      await new Promise((resolve) => { const t = setTimeout(resolve, wait / 2 + Math.random() * wait / 2); wake = () => { clearTimeout(t); resolve(); }; });
      wake = null;
    }
    clearTimeout(batch);
    return over;
  }

  return { run, stop: () => { jobs.stopAll(); finish("stopped"); } };
}

module.exports = { createAgent };
