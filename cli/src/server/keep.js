// What this server knows about its connection: ~/.config/xode/server.json, only its owner's (600).
//   { server, id, name, token, lookOnly }

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { configDir } = require("../config");
const { addSecret } = require("../api/redact");
const { writeFileAtomic, readJson } = require("../util/atomicWrite");

const fileOf = (env = process.env) => path.join(configDir(env), "server.json");

function read(env) {
  const j = readJson(fileOf(env), null);
  if (!j || typeof j.token !== "string" || typeof j.server !== "string") return null;
  addSecret(j.token);
  return j;
}
const write = (env, o) => writeFileAtomic(fileOf(env), JSON.stringify(o, null, 2) + "\n", 0o600);
function forget(env) { try { fs.unlinkSync(fileOf(env)); return true; } catch { return false; } }

/** "Ubuntu 24.04.1 LTS", from /etc/os-release; else the kernel's name. */
function osName() {
  try {
    const m = /^PRETTY_NAME="?([^"\n]*)"?$/m.exec(fs.readFileSync("/etc/os-release", "utf8"));
    if (m && m[1]) return m[1].slice(0, 80);
  } catch { /* not a Linux that says */ }
  return `${os.type()} ${os.release()}`.slice(0, 80);
}

module.exports = { read, write, forget, fileOf, osName };
