// Finding xode on this computer: the setting, the PATH, then the places npm puts it when an editor opened from the dock has a
// shorter PATH than a terminal.

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/** o: { given (the setting), env, platform, home, exists } Resolves the full path, or "". */
function findXode({ given = "", env = process.env, platform = process.platform, home = os.homedir(), exists = isFile } = {}) {
  const win = platform === "win32";
  const at = win ? path.win32 : path.posix;
  const name = win ? "xode.cmd" : "xode";
  const own = given.trim().replace(/^~(?=[\\/]|$)/, home);
  if (own) return at.isAbsolute(own) && exists(own) ? own : "";
  const dirs = String(env.PATH || env.Path || "").split(win ? ";" : ":");
  const usual = win
    ? [env.APPDATA && at.join(env.APPDATA, "npm")]
    : ["/usr/local/bin", "/opt/homebrew/bin", at.join(home, ".npm-global/bin"), at.join(home, ".local/bin"), at.join(home, ".volta/bin")];
  // Only full paths: a bare "." or an empty entry on the PATH would be the project's own folder.
  for (const d of [...dirs, ...usual]) if (d && at.isAbsolute(d) && exists(at.join(d, name))) return at.join(d, name);
  return "";
}

module.exports = { findXode };
