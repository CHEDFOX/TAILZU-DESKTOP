// Where a program is, by its full path.
//
// A bare name given to spawn is looked for in the folder the command runs in before the PATH on Windows, and that folder can be
// somebody's repository: a `git.exe` checked into it would run instead of git. So the PATH is read here, and only its absolute
// folders. A program that is not found keeps its name, and starting it fails the way it always did (ENOENT).

"use strict";

const fs = require("fs");
const path = require("path");

const found = new Map();

function programPath(name, searchPath = process.env.PATH || process.env.Path, platform = process.platform) {
  if (platform !== "win32") return name;
  const key = name + "\0" + (searchPath || "");
  const kept = found.get(key);
  if (kept) return kept;
  for (const dir of String(searchPath || "").split(";")) {
    if (!path.win32.isAbsolute(dir)) continue;
    for (const ext of [".exe", ".com"]) {
      const p = path.win32.join(dir, name + ext);
      try { if (fs.statSync(p).isFile()) { found.set(key, p); return p; } } catch { /* not here */ }
    }
  }
  // Never the bare name: Windows would look in the working folder. This path is in no folder, so it fails as not found.
  return path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", name + ".exe");
}

module.exports = { programPath };
