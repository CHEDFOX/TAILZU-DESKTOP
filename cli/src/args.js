// The command line: words to start the session with, -p for one answer, a command (doctor, update, and the older login,
// logout, status, stop, help), and the flags. `xode server` has words and flags of its own.

"use strict";

const COMMANDS = new Set(["login", "logout", "status", "stop", "help", "chat", "doctor", "update"]);
const SERVER_WAYS = ["connect", "run", "status", "remove"];

/** What follows `xode server`: { command: "server", sub, name, lookOnly, noService } or { error }. */
function serverArgs(argv) {
  const out = { command: "server", sub: "", name: "", lookOnly: false, noService: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--name" || a.startsWith("--name=")) {
      out.name = a === "--name" ? argv[++i] || "" : a.slice("--name=".length);
      if (!out.name.trim() || out.name.startsWith("-")) return { error: "--name needs a name." };
    } else if (a === "--look-only") out.lookOnly = true;
    else if (a === "--no-service") out.noService = true;
    else if (a === "--help" || a === "-h") return { command: "help" };
    else if (a.startsWith("-") || out.sub) return { error: `Unknown option ${a}. Try xode --help.` };
    else out.sub = a;
  }
  if (!SERVER_WAYS.includes(out.sub)) return { error: `xode server takes one of: ${SERVER_WAYS.join(", ")}.` };
  if (out.sub !== "connect" && (out.name || out.lookOnly || out.noService)) return { error: `Those options are for xode server connect.` };
  return out;
}

/** { command, message, project, fresh, noRunner, help, version } or { error }. command "print" for -p. */
function parseArgs(argv) {
  // "xode server is down" is a sentence for Xode; "xode server status" is this command.
  if (argv[0] === "server" && (argv.length === 1 || SERVER_WAYS.includes(argv[1]) || argv[1].startsWith("-"))) return serverArgs(argv.slice(1));
  const out = { command: "chat", message: "", project: "", fresh: false, noRunner: false, help: false, version: false, print: false };
  const words = [];
  let forced = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") { words.push(...argv.slice(i + 1)); forced = true; break; }
    if (a === "--project") {
      const v = argv[i + 1];
      if (!v || v.startsWith("-")) return { error: "--project needs a project id." };
      out.project = v;
      i += 1;
    } else if (a.startsWith("--project=")) out.project = a.slice("--project=".length);
    else if (a === "-p" || a === "--print") out.print = true;
    else if (a === "--new") out.fresh = true;
    else if (a === "--no-runner") out.noRunner = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--version" || a === "-v") out.version = true;
    else if (a.startsWith("-") && a.length > 1) return { error: `Unknown option ${a}. Try xode --help.` };
    else words.push(a);
  }
  if (out.help) { out.command = "help"; return out; }
  if (out.print) {
    out.command = "print";
    out.message = words.join(" ").trim();
    return out;
  }
  if (words.length && COMMANDS.has(words[0]) && !forced) {
    out.command = words[0];
    if (out.command !== "chat" && words.length > 1) return { error: `xode ${out.command} takes no words after it.` };
    if (out.command === "chat") out.message = words.slice(1).join(" ").trim();
  } else {
    out.message = words.join(" ").trim();
  }
  return out;
}

module.exports = { parseArgs };
