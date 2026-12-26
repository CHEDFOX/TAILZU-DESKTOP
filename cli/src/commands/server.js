// xode server: this machine, connected to X0 Bot as one of the person's servers.
//
//   xode server connect    a code to approve in X0 Bot, then the service that keeps the connection up.
//                          --name <name>   --look-only (X0 may look and never change anything)   --no-service
//   xode server run        the connection itself, in the foreground (what the service runs)
//   xode server status     is it connected, as what, may X0 change things
//   xode server remove     takes this server out of X0 and the service off this machine

"use strict";

const os = require("os");
const path = require("path");
const { createClient } = require("../api/client");
const { startLink, waitForApproval } = require("../auth/link");
const keep = require("../server/keep");
const { createService, REMOVED } = require("../server/service");
const { createAgent } = require("../server/agent");
const { shortPath } = require("../util/shortPath");

const WHY = {
  denied: "It was turned down in X0 Bot. Nothing was connected.",
  expired: "The code ran out before it was approved. Run this again for a new one.",
  used: "That code was already used. Run this again for a new one.",
  failed: "It didn't go through. Run this again to try once more.",
};
const SCRIPT = path.resolve(__dirname, "..", "..", "bin", "xode.js");

/** What X0 has for the key kept here, or null when it no longer takes it. Rejects when X0 can't be asked. */
async function self(kept) {
  try { return await createClient({ server: kept.server, token: kept.token }).get("/v1/servers/self", { timeoutMs: 15_000 }); } catch (err) {
    if (err.status === 401 || err.status === 410) return null;
    throw err;
  }
}

function startService({ out, service, args }) {
  if (args.noService) { out.line("Connected. Keep this running for X0 to reach this server:"); out.line("  xode server run"); return 0; }
  if (!service.available()) {
    out.line("This server has no systemd to keep the connection up. Have whatever starts your programs run this:");
    out.line(`  ${process.execPath} ${SCRIPT} server run`);
    return 0;
  }
  const r = service.install({ node: process.execPath, script: SCRIPT });
  if (!r.ok) { out.error(`The service couldn't be started: ${r.message}. Until it is, run: xode server run`); return 1; }
  out.good("X0 Bot can reach this server now. It stays connected after a restart.");
  if (r.message) out.note(r.message);
  out.line("To take it out: remove it in X0 Bot, or run xode server remove.");
  return 0;
}

async function connect({ server, out, env, args, service }) {
  const had = keep.read(env);
  if (had) {
    let mine;
    try { mine = await self(had); } catch (err) { out.error(err.message); return 1; }
    if (mine) {
      out.line(`This server is already in X0 Bot as ${mine.name}.`);
      if (args.lookOnly && !had.lookOnly) { keep.write(env, { ...had, lookOnly: true }); out.line("X0 may now only look."); }
      return startService({ out, service, args });
    }
    keep.forget(env);
  }
  const client = createClient({ server });
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  process.once("SIGINT", stop);
  try {
    const link = await startLink(client, { kind: "server", deviceName: args.name || os.hostname(), signal: ctl.signal });
    const where = String(link.deviceUrl || "https://x0bot.com/device").replace(/^https?:\/\//, "").replace(/\/+$/, "");
    out.line(`To connect this server, open ${where} and enter the code`);
    out.line(`  ${out.paint.bold(out.paint.cyan(link.code))}`);
    if (link.deviceUrlWithCode) out.line(`(or open ${link.deviceUrlWithCode})`);
    // Said before the yes, on the machine it is about: what this account may do is what X0 will be able to do.
    const who = os.userInfo().username;
    out.line(args.lookOnly ? "X0 will be able to look around this server, and to change nothing." : `X0 will be able to do what ${who} can do here. It asks you before every change.`);
    out.line("Waiting for you to approve it in X0 Bot…");
    const r = await waitForApproval(client, link, { signal: ctl.signal });
    if (r.status !== "approved") { out.error(WHY[r.status] || WHY.failed); return 1; }
    keep.write(env, { server, id: r.serverId, token: r.serverToken, lookOnly: !!args.lookOnly });
  } catch (err) {
    if (err.code === "cancelled") { out.line("Cancelled. Nothing was connected."); return 0; }
    out.error(err.message);
    return 1;
  } finally { process.removeListener("SIGINT", stop); }
  return startService({ out, service, args });
}

async function run({ out, env }) {
  const kept = keep.read(env);
  if (!kept) { out.error("This server isn't connected to X0 Bot. Run: xode server connect"); return REMOVED; }
  const agent = createAgent({ server: kept.server, token: kept.token, lookOnly: kept.lookOnly === true, osName: keep.osName(), env, log: (l) => out.line(l) });
  const stop = () => agent.stop();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const why = await agent.run();
  if (why !== "removed") return 0;
  keep.forget(env);
  out.line("This server was taken out of X0 Bot. Run xode server connect to put it back.");
  return REMOVED;
}

async function status({ out, env, service }) {
  const kept = keep.read(env);
  if (!kept) { out.line("This server isn't connected to X0 Bot. Run: xode server connect"); return 1; }
  let mine;
  try { mine = await self(kept); } catch (err) { out.error(err.message); return 1; }
  if (!mine) { out.line("This server was taken out of X0 Bot. Run xode server connect to put it back."); return 1; }
  out.line(`In X0 Bot as ${mine.name}`);
  out.line(mine.online ? "Connected now" : "Not connected now");
  out.line(kept.lookOnly || mine.lookOnly ? "X0 may only look" : "X0 may make changes, and asks you before each one");
  if (service.installed()) out.line(`Service ${service.name}: ${service.state()} (its log: ${service.logs()})`);
  return mine.online ? 0 : 1;
}

async function remove({ out, env, service }) {
  const kept = keep.read(env);
  if (kept) {
    try { await createClient({ server: kept.server, token: kept.token }).request("DELETE", "/v1/servers/self", undefined, { timeoutMs: 15_000 }); } catch (err) {
      // Gone already is what was wanted. Otherwise it stays on the person's list, so they are told: the key here goes all the same.
      if (err.status !== 401 && err.status !== 410) out.note(`X0 couldn't be told (${err.message}) Remove it in X0 Bot as well.`);
    }
  }
  const off = service.remove();
  const gone = keep.forget(env);
  out.line(off || gone ? `This server is no longer connected to X0 Bot. ${shortPath(keep.fileOf(env))} is deleted.` : "This server wasn't connected to X0 Bot.");
  return 0;
}

const WAYS = { connect, run, status, remove };

async function server(o) {
  if (process.platform !== "linux" && o.args.sub !== "status" && !o.env.XODE_SERVER_ANY_OS) { o.out.error("Only a Linux server can be connected for now."); return 1; }
  return WAYS[o.args.sub]({ ...o, service: o.service || createService({ env: o.env }) });
}

module.exports = { server };
