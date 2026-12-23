// The computer's own acts (src/agent/system.js) on a real Windows or Mac: every script is parsed by the system that would run
// it, and the harmless ones are run. Nothing that ends a session, locks, or empties anything is ever run here.
//   node scripts/systemCheck.js
"use strict";
const { spawnSync, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { commandsFor, createSystem, ACTS } = require("../src/agent/system.js");

const run = (cmd, args, input) => { const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 60000, input }); return { ok: r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}`.trim().slice(0, 600) }; };
let bad = 0;
const say = (ok, what, out) => { if (!ok) bad += 1; console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && out ? `\n     ${out}` : ""}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "syscheck-"));

async function main() {
  const sys = createSystem({ execFile, log: (m) => console.log("    ", m) });
  if (process.platform === "win32") {
    const ps = (s) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", s]);
    for (const act of ACTS) for (const [i, w] of commandsFor(act, 40).entries()) {
      if (w.cmd !== "powershell.exe") { say(fs.existsSync(w.cmd), `${act}: ${w.cmd} is there`); continue; }
      const f = path.join(dir, `${act}${i}.ps1`);
      fs.writeFileSync(f, w.args.at(-1));
      const r = ps(`$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${f}',[ref]$null,[ref]$e); if($e.Count){$e|ForEach-Object{$_.Message}; exit 1}`);
      say(r.ok, `${act}[${i}] parses`, r.out);
    }
    // The type behind the volume compiles (a runner has no speakers, so its call may still fail).
    const type = commandsFor("mute")[0].args.at(-1).split("\n").slice(0, -1).join("\n");
    const t = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", `${type}\n'compiled ' + [Speakers].Name`]);
    say(/compiled Speakers/.test(t.out), "the speakers' type compiles", t.out);
    for (const [act, want] of [["lightmode", 1], ["darkmode", 0], ["lightmode", 1]]) {
      const r = await sys.run(act);
      const v = ps("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize').AppsUseLightTheme").out;
      say(r.ok && v === String(want), `${act} is set`, `${JSON.stringify(r)} ${v}`);
    }
    for (const act of ["volume", "volumeup", "mute", "unmute", "playpause", "showdesktop"]) { const r = await sys.run(act, 40); say(r.ok, `${act} runs`, JSON.stringify(r)); }
  } else if (process.platform === "darwin") {
    for (const act of ACTS) for (const [i, w] of commandsFor(act, 40).entries()) {
      if (!/osascript$/.test(w.cmd)) { say(fs.existsSync(w.cmd), `${act}: ${w.cmd} is there`); continue; }
      const r = run("/usr/bin/osacompile", ["-o", path.join(dir, `${act}${i}.scpt`), ...w.args]);
      say(r.ok, `${act}[${i}] compiles`, r.out);
    }
    const r = await sys.run("volume", 40);
    say(r.ok, "volume runs", JSON.stringify(r));
  }
  console.log(bad ? `${bad} wrong` : "all good");
  process.exit(bad ? 1 : 0);
}
void main();
