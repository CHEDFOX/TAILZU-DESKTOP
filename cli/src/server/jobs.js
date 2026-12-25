// The scripts running on this server right now, and the last ones that ended: each is its own process group, so stopping one stops
// everything it started. A job outlives the connection: the network going away for a minute does not stop a deploy, and what it
// printed is still here when X0 is back.
//
//   start({ id, script, timeoutSec, raw }) ; stop(id) ; known(id) ; list() ; forget(id) ; stopAll()
//   onOut(id, text) as it prints ; onDone(id, result) once, result = { code, ms, timedOut, stopped, out, omitted }

"use strict";

const os = require("os");
const { spawn } = require("child_process");
const { collector } = require("./output");

const KEEP_ENDED = 50;
const RAW_MAX = 512 * 1024;

function createJobs({ onOut = () => {}, onDone = () => {}, env = process.env, shell = "/bin/sh" } = {}) {
  /** id -> { child?, timer?, result? } */
  const jobs = new Map();

  const kill = (job, signal) => { try { process.kill(-job.child.pid, signal); } catch { /* gone */ } };
  const end = (job) => {
    kill(job, "SIGTERM");
    const hard = setTimeout(() => kill(job, "SIGKILL"), 5000);
    hard.unref();
  };

  function start({ id, script, timeoutSec, raw = false }) {
    if (jobs.has(id)) return false;
    const began = Date.now();
    const job = { child: null, timer: null, result: null, timedOut: false, stopped: false };
    jobs.set(id, job);
    // A file's own bytes are not cleaned: they are what an edit is made from, and cleaning them would write [hidden] into the file.
    let bytes = "";
    const out = raw ? null : collector({ onText: (s) => onOut(id, s) });
    const finish = (code, note) => {
      if (job.result) return;
      clearTimeout(job.timer);
      if (out) { if (note) out.write(note + "\n"); out.end(); }
      job.result = { code, ms: Date.now() - began, timedOut: job.timedOut, stopped: job.stopped, out: out ? out.text() : bytes || note || "", omitted: out ? out.omitted : 0 };
      job.child = null;
      const ended = [...jobs].filter(([, j]) => j.result);
      for (const [old] of ended.slice(0, Math.max(0, ended.length - KEEP_ENDED))) jobs.delete(old);
      onDone(id, job.result);
    };
    const childEnv = { ...env, HOME: env.HOME || os.homedir(), TERM: "dumb", DEBIAN_FRONTEND: "noninteractive", GIT_TERMINAL_PROMPT: "0" };
    for (const k of Object.keys(childEnv)) if (/^(XODE_|npm_|NODE_OPTIONS$|INVOCATION_ID$|JOURNAL_STREAM$|NOTIFY_SOCKET$)/.test(k)) delete childEnv[k];
    let child;
    try {
      // The script goes in on stdin, not as an argument: a file being written is longer than an argument may be, and `ps` shows arguments.
      child = spawn(shell, ["-s"], { cwd: childEnv.HOME, env: childEnv, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) { finish(127, err.message); return true; }
    job.child = child;
    const take = (d) => { if (out) out.write(d); else if (bytes.length < RAW_MAX) bytes += d; };
    child.stdout.setEncoding("utf8").on("data", take);
    child.stderr.setEncoding("utf8").on("data", take);
    child.stdin.on("error", () => { /* it ended before reading it all */ });
    child.on("error", (err) => finish(127, err.message));
    // "exit", then a moment for the last of the output: "close" alone waits for ever on a daemon that kept the pipe.
    child.on("exit", (code, signal) => {
      const status = code === null ? 128 + (os.constants.signals[signal] || 0) : code;
      const late = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish(status); }, 1500);
      child.on("close", () => { clearTimeout(late); finish(status); });
    });
    job.timer = setTimeout(() => { job.timedOut = true; end(job); }, timeoutSec * 1000);
    child.stdin.end(script);
    return true;
  }

  return {
    start,
    stop(id) { const j = jobs.get(id); if (!j || !j.child) return false; j.stopped = true; end(j); return true; },
    known: (id) => jobs.has(id),
    list: () => [...jobs].map(([id, j]) => ({ id, running: !j.result, result: j.result })),
    forget(id) { const j = jobs.get(id); if (j && j.result) jobs.delete(id); },
    stopAll() { for (const j of jobs.values()) if (j.child) { j.stopped = true; kill(j, "SIGTERM"); } },
  };
}

module.exports = { createJobs };
