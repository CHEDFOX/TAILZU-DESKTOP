// CI ONLY (login-check.yml): IS BLIP ON THE SCREEN AFTER THE COMPUTER STARTS, WITH NOBODY OPENING THE APP? On a real Windows,
// with the real installer and the real Store package (src/main/loginStart.js, native/TzStart.cs). Not shipped.
//
//   node scripts/loginCheck.js site     dist/Tailzu-Setup.exe, installed as a person installs it
//   node scripts/loginCheck.js store    dist/Tailzu.appx (built with a name of this check's own), registered as a package
//   node scripts/loginCheck.js both     the two of them on one computer: one X0 Bot at a time (src/main/oneCopy.js)
//
// Each: the app opened by hand once, then closed as a computer that is turned off closes it; then Windows' own shell is
// started afresh with its word that it has started this session's apps taken back, so that WINDOWS starts what is in its
// list, as after signing in; then the screen itself is read. Blip is what is on it while the app runs and gone when it is
// closed. Then the app is turned off as Windows' own settings turn it off, and it has to stay off.
// Where a Windows will not run its list again, what it would run is run from here, and the line says so.
//
// One line a case; the run fails if any does. LOGIN_CHECK_DIR keeps the pictures, the app's start.log and what was seen.
"use strict";
const { execFileSync, spawn, spawnSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { LOGIN_NAME } = require("../src/main/loginStart.js");

const which = process.argv[2];
const OUT = path.join(process.env.LOGIN_CHECK_DIR || path.join(os.tmpdir(), "login-check"), which || "");
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, "login-check.log");
fs.writeFileSync(LOG, "");
const say = (line) => { console.log(line); try { fs.appendFileSync(LOG, line + "\n"); } catch { /* the console has it */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what, more) => { if (!ok) failed++; say(`${ok ? "ok  " : "FAIL"}  ${what}${more ? "  (" + more + ")" : ""}`); return ok; };
/** Until it is so (what it answered), or null when the time is up. */
async function until(f, ms, every = 500) { for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v; if (Date.now() > end) return null; await sleep(every); } }

// ---- Windows' own things --------------------------------------------------------------------------------------------
const APP = "X0 Bot.exe";
const CV = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion";
const RUN = CV + "\\Run", APPROVED = CV + "\\Explorer\\StartupApproved\\Run";
const reg = (...a) => { const r = spawnSync("reg.exe", a, { encoding: "latin1" }); return r.status === 0 ? r.stdout : null; };
/** A value's data, or null. */
function value(key, name) {
  const m = String(reg("query", key, "/v", name) || "").split(/\r?\n/).map((l) => /^\s+.+?\s{4}REG_\w+\s{4}(.*)$/.exec(l)).find(Boolean);
  return m ? m[1].trim() : null;
}
const PS = path.join(OUT, "eyes.ps1");
fs.writeFileSync(PS, String.raw`
param([string]$do, [string]$a, [string]$b, [int]$x, [int]$y, [int]$w, [int]$h)
$ErrorActionPreference = 'Stop'
if ($do -eq 'procs') {
  @(Get-CimInstance Win32_Process -Filter "Name='$a'" | ForEach-Object { @{ pid = $_.ProcessId; parent = $_.ParentProcessId; cmd = [string]$_.CommandLine; exe = [string]$_.ExecutablePath } }) | ConvertTo-Json -Compress -Depth 3
  exit 0
}
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Text; using System.Drawing; using System.Runtime.InteropServices;
public static class TzEyes {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  // The windows on the screen of these processes, front to back: x, y, width, height, on top of all or not, title.
  public static string Windows(string pids) {
    var want = new System.Collections.Generic.HashSet<string>(pids.Split(','));
    var o = new StringBuilder();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (!IsWindowVisible(h) || !want.Contains(p.ToString())) return true;
      RECT r; GetWindowRect(h, out r);
      var t = new StringBuilder(200); GetWindowText(h, t, 200);
      o.AppendLine(r.L + "," + r.T + "," + (r.R - r.L) + "," + (r.B - r.T) + "," + ((GetWindowLong(h, -20) & 8) != 0 ? 1 : 0) + "," + t);
      return true;
    }, IntPtr.Zero);
    return o.ToString();
  }
  // How many pixels of a rectangle differ between two pictures of the screen.
  public static int Differ(string a, string b, int x, int y, int w, int h) {
    using (var A = new Bitmap(a)) using (var B = new Bitmap(b)) {
      int n = 0;
      for (int j = Math.Max(0, y); j < Math.Min(y + h, A.Height); j++) for (int i = Math.Max(0, x); i < Math.Min(x + w, A.Width); i++) {
        Color p = A.GetPixel(i, j), q = B.GetPixel(i, j);
        if (Math.Abs(p.R - q.R) + Math.Abs(p.G - q.G) + Math.Abs(p.B - q.B) > 48) n++;
      }
      return n;
    }
  }
}
'@
[void][TzEyes]::SetProcessDPIAware()
if ($do -eq 'look') {
  $s = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $m = New-Object System.Drawing.Bitmap $s.Width, $s.Height
  $g = [System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen($s.X, $s.Y, 0, 0, $m.Size); $m.Save($a, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $m.Dispose()
  [Console]::Out.WriteLine("$($s.Width)x$($s.Height)")
  if ($b) { [Console]::Out.Write([TzEyes]::Windows($b)) }
}
if ($do -eq 'differ') { [Console]::Out.WriteLine([TzEyes]::Differ($a, $b, $x, $y, $w, $h)) }
`);
const ps = (...a) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", PS, ...a.map(String)], { encoding: "utf8", timeout: 90000 }).trim();
const psRun = (code) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", code], { encoding: "utf8", timeout: 180000 }).trim();
/** The processes of a program: [{ pid, parent, cmd, exe }]. */
function procs(name) { try { const v = JSON.parse(ps("procs", name) || "[]"); return [].concat(v); } catch { return []; } }
/** The app itself, not the helpers Chromium starts beside it: every copy of it that runs. */
const appsRunning = () => procs(APP).filter((p) => !/--type=/.test(p.cmd));
const appRunning = () => appsRunning()[0] || null;

/** The screen now: its picture kept, and the app's windows on it. */
function look(name) {
  const file = path.join(OUT, name + ".png");
  const [size, ...rows] = ps("look", file, procs(APP).map((p) => p.pid).join(",") || "0").split(/\r?\n/).filter(Boolean);
  const windows = rows.map((l) => { const [x, y, w, h, top, ...t] = l.split(","); return { x: +x, y: +y, w: +w, h: +h, top: top === "1", title: t.join(",") }; });
  say(`      ${name}: screen ${size}; ${windows.map((w) => `${w.w}x${w.h} at ${w.x},${w.y}${w.top ? " on top" : ""}${w.title ? ` "${w.title}"` : ""}`).join("; ") || "no window of the app"}`);
  return { file, windows };
}
/** Closed as a computer being turned off closes it: no goodbye. */
async function kill() { spawnSync("taskkill", ["/F", "/T", "/IM", APP]); await until(() => !procs(APP).length, 20000); }

/** Windows' shell started afresh, as after signing in, so that it starts what is in its list. */
async function signIn() {
  const info = CV + "\\Explorer\\SessionInfo";
  const seen = String(reg("query", info, "/s") || "").split(/\r?\n/).filter((l) => /^HKEY/.test(l));
  say("      this session has: " + (seen.map((l) => l.replace(/^.*SessionInfo\\?/, "")).filter(Boolean).join(", ") || "no word of what was started"));
  spawnSync("taskkill", ["/F", "/IM", "explorer.exe"]);
  for (const l of seen) if (/StartupHasBeenRun|RunStuffHasBeenRun/.test(l)) reg("delete", l.trim(), "/f");
  // At once, not some seconds after the shell is idle: this says when Windows starts its list, never whether.
  for (const v of ["StartupDelayInMSec", "WaitForIdleState"]) reg("add", CV + "\\Explorer\\Serialize", "/v", v, "/t", "REG_DWORD", "/d", "0", "/f");
  if (!(await until(() => procs("explorer.exe").length, 8000))) spawn("explorer.exe", [], { detached: true, stdio: "ignore" }).unref();
  await until(() => procs("explorer.exe").length, 15000);
}

// ---- a stand-in for the server: the look the Bots app has, everything else as the app has it built in ----------------
let asked = 0;
const server = http.createServer((q, r) => {
  q.resume();
  if (!q.url.startsWith("/v1/app/bootstrap")) { r.statusCode = 404; r.end("{}"); return; }
  asked++;
  r.setHeader("content-type", "application/json");
  r.end(JSON.stringify({ labels: {}, flags: { "bots.app": true } }));
});
const listen = () => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));

/**
 * The computer starts, and nobody touches it. `byHand`, when this Windows does not run its list again: what it would run.
 */
async function computerStarts(name, log, byHand) {
  const lines = () => { try { return fs.readFileSync(log(), "utf8").split("\n").filter(Boolean); } catch { return []; } };
  const before = lines().length;
  await signIn();
  let up = await until(appRunning, 45000);
  check(true, `${name}: ${up ? "Windows itself started the app" : "(this Windows did not run its list again: what it would run is run from here)"}`, up ? `by process ${up.parent}: ${up.cmd}` : "");
  if (!up) { byHand(); up = await until(appRunning, 30000); }
  if (!check(!!up && /--hidden/.test(up.cmd), `${name}: the app runs, told that the computer started it`, up ? up.cmd : "not running")) return;
  // As long as it takes him to stand there: his page loaded, and the settling after a start (3 s, 10 s).
  const there = await until(() => lines().slice(before).some((l) => /Blip: /.test(l)), 40000);
  const up1 = look(`${name}-blip`);
  check(!up1.windows.some((w) => w.w >= 380 && w.h >= 500 && !w.top), `${name}: no window opened`);
  const his = up1.windows.filter((w) => w.top);
  check(his.length > 0, `${name}: Blip's window is on the screen`);
  await kill();
  await sleep(1500);
  const down = look(`${name}-after`);
  const px = his.reduce((n, w) => n + Number(ps("differ", up1.file, down.file, w.x, w.y, w.w, w.h)), 0);
  check(px > 200, `${name}: BLIP IS SEEN ON THE SCREEN, the app never opened`, px + " pixels of him");
  for (const l of lines().slice(before)) say("      start.log: " + l);
  check(!!there && lines().slice(before).some((l) => /started with the computer$/.test(l)), `${name}: start.log says so`);
}

// ---- the site's copy --------------------------------------------------------------------------------------------------
async function installSite(port) {
  const setup = path.resolve("dist", "Tailzu-Setup.exe");
  const data = path.join(process.env.APPDATA, "tailzu-desktop"), log = () => path.join(data, "start.log");
  const r = spawnSync(setup, ["/S"], { timeout: 240000 });
  const root = path.join(process.env.LOCALAPPDATA, "Programs");
  const dir = await until(() => (fs.existsSync(root) ? fs.readdirSync(root) : []).map((d) => path.join(root, d)).find((d) => fs.existsSync(path.join(d, APP)) && fs.existsSync(path.join(d, "Uninstall " + APP))), 60000);
  if (!check(!!dir, "installed", dir || `status ${r.status} ${r.error || ""}`)) return null;
  const exe = path.join(dir, APP), wanted = `"${exe}" --hidden`;
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, "config.json"), JSON.stringify({ baseUrl: "http://127.0.0.1:" + port }));
  const open = () => spawn(exe, [], { detached: true, stdio: "ignore", cwd: dir }).unref();
  const remove = () => spawnSync(path.join(dir, "Uninstall " + APP), ["/S"], { timeout: 120000 });
  return { exe, wanted, log, open, remove };
}
async function site(port) {
  const it = await installSite(port);
  if (!it) return;
  const { exe, wanted, log, open, remove } = it;

  open();
  check(await until(() => value(RUN, LOGIN_NAME) === wanted, 60000), "opened once by hand: in Windows' list, its path in quotes", String(value(RUN, LOGIN_NAME)));
  check(asked > 0, "it asked the server first");
  await sleep(4000);
  const first = look("opened-by-hand");
  check(first.windows.some((w) => w.w >= 380 && w.h >= 400 && !w.top), "opened by hand it opens its window");
  await kill();

  await computerStarts("site", log, () => spawn(value(RUN, LOGIN_NAME), [], { shell: true, detached: true, stdio: "ignore" }).unref());

  // Turned off, as Task Manager and Settings > Apps > Startup write it.
  reg("add", APPROVED, "/v", LOGIN_NAME, "/t", "REG_BINARY", "/d", "030000001122334455667788", "/f");
  await signIn();
  await sleep(12000);
  check(!appRunning(), "turned off in Windows' own list: Windows does not start it");
  for (let i = 0; i < 2; i++) {
    const n = asked;
    open();
    await until(() => asked > n, 40000);
    await sleep(6000);
    await kill();
  }
  check(value(APPROVED, LOGIN_NAME) === "030000001122334455667788", "opened twice more, it is still off there", String(value(APPROVED, LOGIN_NAME)));
  for (const l of fs.readFileSync(log(), "utf8").split("\n").filter(Boolean).slice(-6)) say("      start.log: " + l);

  remove();
  check(await until(() => !fs.existsSync(exe), 60000), "uninstalled");
  // (The files go first, the list a moment later: build/installer.nsh.)
  check(await until(() => value(RUN, LOGIN_NAME) === null && value(APPROVED, LOGIN_NAME) === null, 30000), "and gone from Windows' list with it", `${value(RUN, LOGIN_NAME)}, ${value(APPROVED, LOGIN_NAME)}`);
}

// ---- the Microsoft Store's copy ----------------------------------------------------------------------------------------
async function installStore(port) {
  const kits = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
  const makeappx = fs.readdirSync(kits).map((v) => path.join(kits, v, "x64", "makeappx.exe")).filter((f) => fs.existsSync(f)).sort().pop();
  const dir = path.join(OUT, "package");
  const un = spawnSync(makeappx, ["unpack", "/p", path.resolve("dist", "Tailzu.appx"), "/d", dir, "/o"], { encoding: "utf8" });
  if (!check(un.status === 0, "the package is whole (makeappx unpacks it)", un.status ? un.stdout.slice(-300) : "")) return null;
  const manifest = path.join(dir, "AppxManifest.xml"), xml = fs.readFileSync(manifest, "utf8");
  const task = /<desktop:StartupTask[^>]*TaskId="([^"]+)"/.exec(xml);
  check(!!task, "its manifest has the startup task", (/<desktop:Extension[\s\S]*?<\/desktop:Extension>/.exec(xml) || [""])[0].replace(/\s+/g, " "));
  // As a developer's copy, from its folder: a package needs a signature otherwise, and the Store's is given by the Store.
  reg("add", "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock", "/t", "REG_DWORD", "/f", "/v", "AllowDevelopmentWithoutDevLicense", "/d", "1");
  for (const f of ["AppxBlockMap.xml", "AppxSignature.p7x", "[Content_Types].xml"]) fs.rmSync(path.join(dir, f), { force: true });
  const real = path.join(process.env.APPDATA, "Tailzu Store");
  // New here: what the check before put beside the package, and the app wrote there, is not part of it and outlives it.
  fs.rmSync(real, { recursive: true, force: true });
  fs.mkdirSync(real, { recursive: true });
  fs.writeFileSync(path.join(real, "config.json"), JSON.stringify({ baseUrl: "http://127.0.0.1:" + port }));
  const name = /<Identity[^>]*\sName="([^"]+)"/.exec(xml)[1];
  try { psRun(`Add-AppxPackage -Register '${manifest}'`); } catch (e) { check(false, "registered as a package", String(e.stderr || e.message).slice(0, 600)); return null; }
  const pfn = psRun(`(Get-AppxPackage -Name '${name}').PackageFamilyName`);
  if (!check(!!pfn, "registered as a package", pfn)) return null;
  const kept = path.join(process.env.LOCALAPPDATA, "Packages", pfn, "LocalCache", "Roaming", "Tailzu Store", "start.log");
  const log = () => (fs.existsSync(kept) ? kept : path.join(real, "start.log"));
  const left = path.join(process.env.LOCALAPPDATA, "Packages", pfn, "LocalCache");
  check(!fs.existsSync(kept) && !fs.existsSync(path.join(real, "start.log")), "nothing is left of a Store copy removed before");
  const TASK = `HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData\\${pfn}\\${task ? task[1] : "?"}`;
  const state = () => ({ "0x0": "off (never turned on)", "0x1": "off (by the person)", "0x2": "on" })[value(TASK, "State")] || String(value(TASK, "State"));
  const open = () => spawn("explorer.exe", [`shell:AppsFolder\\${pfn}!Tailzu`], { detached: true, stdio: "ignore" }).unref();
  const startIt = () => psRun(`Invoke-CommandInDesktopPackage -PackageFamilyName '${pfn}' -AppId 'Tailzu' -Command '${path.join(dir, "app", "resources", "TzStart.exe")}'`);
  const remove = () => { try { psRun(`Get-AppxPackage -Name '${name}' | Remove-AppxPackage`); } catch { /* the machine is thrown away */ }
    check(!fs.existsSync(left), "the package gone, its own data is gone with it: put back, it is new here", `its log was in ${log()}`);
  };
  return { dir, log, TASK, state, open, startIt, remove };
}
async function store(port) {
  const it = await installStore(port);
  if (!it) return;
  const { log, TASK, state, open, startIt, remove } = it;
  const tail = (n) => { try { for (const l of fs.readFileSync(log(), "utf8").split("\n").filter(Boolean).slice(-n)) say("      start.log: " + l); } catch (e) { say("      no start.log: " + e.message); } };
  try {
    open();
    const up = await until(appRunning, 40000);
    if (!check(!!up, "opened once by hand", up ? up.cmd : "not running")) return;
    check(await until(() => state() === "on", 60000), "its startup task is on, with nobody asked", state());
    await sleep(4000);
    look("opened-by-hand");
    tail(4);
    await kill();

    await computerStarts("store", log, startIt);
    check(/ store started with the computer/.test(fs.existsSync(log()) ? fs.readFileSync(log(), "utf8") : ""), "started so, it is still the Store's copy (Windows gives it the package's identity)");

    // Turned off, as Windows' own settings write it.
    reg("add", TASK, "/v", "State", "/t", "REG_DWORD", "/d", "1", "/f");
    await signIn();
    await sleep(12000);
    check(!appRunning(), "turned off in Windows' own list: Windows does not start it");
    const n = asked;
    open();
    await until(() => asked > n, 40000);
    await sleep(8000);
    await kill();
    check(state() === "off (by the person)", "opened by hand again, it is still off there", state());
    tail(5);
  } finally {
    await kill();
    remove();
  }
}

// ---- both on one computer ------------------------------------------------------------------------------------------------
async function both(port) {
  const a = await installSite(port);
  const b = a && await installStore(port);
  if (!b) return;
  const isStore = (p) => p.exe.toLowerCase().startsWith(b.dir.toLowerCase());
  const which1 = () => appsRunning().map((p) => (isStore(p) ? "the Store's" : "the site's") + (/--hidden/.test(p.cmd) ? " (hidden)" : "")).join(" and ") || "none";
  const said = (it) => { try { return fs.readFileSync(it.log(), "utf8").split("\n").filter(Boolean); } catch { return []; } };
  const logs = () => { for (const [n, it] of [["site", a], ["store", b]]) for (const l of said(it).slice(-6)) say(`      ${n} start.log: ${l}`); };
  /** One copy and no more, for as long as a second one would take to come up. */
  const settled = async (store) => { const one = () => { const r = appsRunning(); return r.length === 1 && isStore(r[0]) === store; }; return !!(await until(one, 45000)) && (await sleep(12000), one()); };
  try {
    // Each opened once by hand, the Store's last.
    a.open();
    check(await until(() => value(RUN, LOGIN_NAME) === a.wanted, 60000), "the site's copy opened by hand: in Windows' list");
    await sleep(3000); await kill();
    b.open();
    check(await until(() => b.state() === "on", 60000), "the Store's copy opened by hand: in Windows' list too", b.state());
    check(value(RUN, LOGIN_NAME) === a.wanted, "and the site's still in it");
    await sleep(4000); await kill();

    // The computer starts, and Windows starts both of them.
    const n = [said(a).length, said(b).length];
    await signIn();
    await until(() => said(a).length > n[0] && said(b).length > n[1], 45000);
    const came = [said(a).length > n[0], said(b).length > n[1]];
    check(true, came[0] && came[1] ? "Windows itself started both" : "(this Windows did not run its whole list again: what it would run is run from here)");
    if (!came[0]) spawn(a.exe, ["--hidden"], { detached: true, stdio: "ignore" }).unref();
    if (!came[1]) b.startIt();
    check(await settled(true), "ONE of the two stays, the one opened last (the Store's)", which1());
    const up = look("both-start");
    check(up.windows.filter((w) => w.top).length > 0, "and Blip's window is on the screen");
    logs();

    // The other one opened by hand: it takes over, and there is still one.
    a.open();
    check(await settled(false), "the site's opened by hand: the Store's makes way, and ONE runs", which1());
    look("both-opened");
    logs();
    await kill();
  } finally { await kill(); b.remove(); a.remove(); }
}

(async () => {
  if (process.platform !== "win32" || !["site", "store", "both"].includes(which)) { console.error("on Windows: node scripts/loginCheck.js site|store|both"); process.exit(2); }
  const port = await listen();
  try { await ({ site, store, both })[which](port); } catch (e) { check(false, "the check itself", (e && e.stack) || String(e)); }
  await kill();
  server.close();
  say(failed ? `${failed} failed` : "all as it should be");
  process.exit(failed ? 1 : 0);
})();
