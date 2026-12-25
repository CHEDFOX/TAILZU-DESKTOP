// Keeping the connection up without anybody signed in: one systemd service, x0-server. For root it is the machine's; for anyone else
// it is their own (systemd --user), kept running after they sign out (linger).
//
//   available() ; install({ node, script }) -> { ok, message } ; remove() ; state() -> "active" | "inactive" | …

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const NAME = "x0-server";
/** The exit that means "taken out of X0": systemd does not start it again after this one. */
const REMOVED = 77;

const word = (s) => `"${String(s).replace(/[\\"]/g, "\\$&").replace(/%/g, "%%")}"`;

function unit({ node, script, root, env = process.env }) {
  const keep = env.XDG_CONFIG_HOME ? `Environment=${word(`XDG_CONFIG_HOME=${env.XDG_CONFIG_HOME}`)}\n` : "";
  return `[Unit]
Description=X0 Bot's connection to this server
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
ExecStart=${word(node)} ${word(script)} server run
Environment=${word(`HOME=${os.homedir()}`)}
${keep}Restart=always
RestartSec=5
RestartPreventExitStatus=${REMOVED}
OOMPolicy=continue

[Install]
WantedBy=${root ? "multi-user.target" : "default.target"}
`;
}

function createService({ env = process.env, exec = spawnSync, uid = process.getuid ? process.getuid() : 0, systemDir = "/etc/systemd/system", running = () => fs.existsSync("/run/systemd/system") } = {}) {
  const root = uid === 0;
  const file = root ? path.join(systemDir, `${NAME}.service`) : path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user", `${NAME}.service`);
  // A shell reached by `su` has no XDG_RUNTIME_DIR, and systemctl --user can't find the person's systemd without it.
  const callEnv = root ? env : { ...env, XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR || `/run/user/${uid}` };
  const ctl = (...args) => exec("systemctl", [...(root ? [] : ["--user"]), ...args], { encoding: "utf8", env: callEnv, timeout: 30_000 });
  const said = (r) => String((r && (r.stderr || (r.error && r.error.message))) || "").trim().split("\n").pop() || "it gave no reason";

  return {
    name: NAME, file, root,
    available: () => running() && (root || ctl("show-environment").status === 0),
    install({ node, script }) {
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, unit({ node, script, root, env }), { mode: 0o644 }); } catch (err) { return { ok: false, message: err.message }; }
      let r = ctl("daemon-reload");
      if (r.status === 0) r = ctl("enable", `${NAME}.service`);
      if (r.status === 0) r = ctl("restart", `${NAME}.service`);
      if (r.status !== 0) return { ok: false, message: said(r) };
      const linger = root ? null : exec("loginctl", ["enable-linger"], { encoding: "utf8", env: callEnv, timeout: 30_000 });
      return { ok: true, message: linger && linger.status !== 0 ? "It stops when you sign out of this server: ask its administrator to run loginctl enable-linger for your account." : "" };
    },
    remove() {
      if (!fs.existsSync(file)) return false;
      ctl("disable", "--now", `${NAME}.service`);
      try { fs.unlinkSync(file); } catch { /* gone */ }
      ctl("daemon-reload");
      return true;
    },
    installed: () => fs.existsSync(file),
    state: () => String(ctl("is-active", `${NAME}.service`).stdout || "").trim() || "unknown",
    logs: () => `journalctl ${root ? "" : "--user "}-u ${NAME}`,
  };
}

module.exports = { createService, unit, REMOVED, NAME };
