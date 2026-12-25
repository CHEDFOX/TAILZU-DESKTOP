// IS WHAT ASK DRAWS SEEN? The board surface ("draw a circle", "write hello", a lesson), looked at on the real screen
// (`npx electron scripts/boardDraws.js`; CI's Windows job, and Linux under Xvfb).
//
// Asked to draw, people on Windows once saw a round × and nothing else: the window's shape was its × alone, so that every
// other click went to the app below, and a shape cuts away what is drawn as well as what is clicked. The page's own picture
// was right all along. So this puts a green window behind everything, sends the real page what the server sends, through the
// real surfaces.js, and reads the SCREEN; and then clicks: beside the drawing (the app below gets it) and on the × (it goes).
//
// Every case prints one line; the run fails if any case does. Pictures are kept in BOARD_DRAWS_DIR.

const { app, BrowserWindow, ipcMain, screen, nativeImage } = require("electron");
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.chdir(path.join(__dirname, ".."));
const knobs = require("../knobs.js");
const { webPrefs, hardenWindow, setBoundsExactly } = require("../src/main/windows.js");
const { createSurfaces } = require("../src/main/surfaces.js");

if (process.env.BOARD_DRAWS_SCALE) app.commandLine.appendSwitch("force-device-scale-factor", String(process.env.BOARD_DRAWS_SCALE));
if (process.platform === "win32") app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
const OUT = process.env.BOARD_DRAWS_DIR || path.join(os.tmpdir(), "board-draws");
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, "board-draws.log");
fs.writeFileSync(LOG, "");
const say = (line) => { console.log(line); try { fs.appendFileSync(LOG, line + "\n"); } catch { /* the console has it */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const px = (x, y) => { const p = screen.dipToScreenPoint ? screen.dipToScreenPoint({ x, y }) : { x, y }; return { x: Math.round(p.x), y: Math.round(p.y) }; };

const HAND = String.raw`
param([string]$do, [int]$x, [int]$y, [int]$w, [int]$h, [string]$out)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class TzHand {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [StructLayout(LayoutKind.Sequential)] public struct Pt { public int x; public int y; }
  [DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(Pt p);
  [DllImport("user32.dll")] public static extern int GetWindowLong(System.IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, System.UIntPtr e);
}
'@
[void][TzHand]::SetProcessDPIAware()
if ($do -eq "click") {
  # Moved as a hand moves a mouse, as input and in small steps: a window that lets clicks through is told of the pointer by a hook
  # on the mouse's input, which SetCursorPos is not.
  $sw = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width; $sh = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height
  foreach ($i in 12..0) {
    $ax = [uint32][Math]::Round((($x - 4 * $i) + 0.5) * 65536 / $sw); $ay = [uint32][Math]::Round((($y + 3 * $i) + 0.5) * 65536 / $sh)
    [TzHand]::mouse_event(0x8001, $ax, $ay, 0, [System.UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  }
  Start-Sleep -Milliseconds 250
  $pt = New-Object TzHand+Pt; $pt.x = $x; $pt.y = $y; $under = [TzHand]::WindowFromPoint($pt)
  $c = New-Object System.Text.StringBuilder 200; [void][TzHand]::GetClassName($under, $c, 200); $t = New-Object System.Text.StringBuilder 200; [void][TzHand]::GetWindowText($under, $t, 200)
  Write-Output ("under the pointer: " + $under + " " + $c + " '" + $t + "' ex 0x" + [TzHand]::GetWindowLong($under, -20).ToString("x"))
  [TzHand]::mouse_event(2, 0, 0, 0, [System.UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [TzHand]::mouse_event(4, 0, 0, 0, [System.UIntPtr]::Zero)
} else {
  $b = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size $w, $h))
  $b.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
}
`;
const handScript = path.join(OUT, "hand.ps1");
fs.writeFileSync(handScript, HAND);
const ps = (...a) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", handScript, ...a.map(String)], { stdio: ["ignore", "ignore", "pipe"] });

/** The screen's pixels in a DIP rect. */
function grab(r, name) {
  const file = path.join(OUT, name + ".png"), a = px(r.x, r.y), b = px(r.x + r.width, r.y + r.height);
  if (process.platform === "win32") ps("grab", a.x, a.y, b.x - a.x, b.y - a.y, file);
  else execFileSync("import", ["-window", "root", "-crop", `${b.x - a.x}x${b.y - a.y}+${a.x}+${a.y}`, "+repage", file]);
  return nativeImage.createFromPath(file);
}
/** A real click at a DIP place; false where this machine has nothing to click with. Never waited for by blocking: this process is the app's,
 *  and it hears where the mouse is only while it runs. */
const runs = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, (e, out) => { if (e) return no(e); const t = String(out || "").trim(); if (t) say("      " + t); ok(); }));
async function click(x, y) {
  const p = px(x, y);
  if (process.platform === "win32") { await runs("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", handScript, "click", String(p.x), String(p.y)]); return true; }
  try {
    await runs("xdotool", ["mousemove", String(p.x - 3), String(p.y), "sleep", "0.12", "mousemove", String(p.x), String(p.y), "sleep", "0.3", "click", "1"]);
    return true;
  } catch { return false; }
}
/** Of the pixels the page drew plainly, how many the screen shows as something other than the green behind. */
function compare(pageImg, scrImg) {
  const s = pageImg.getSize(), b = (scrImg.getSize().width === s.width && scrImg.getSize().height === s.height ? scrImg : scrImg.resize({ width: s.width, height: s.height, quality: "good" })).toBitmap(), a = pageImg.toBitmap();
  let drawn = 0, shown = 0, stray = 0;
  for (let i = 0; i < a.length && i < b.length; i += 4) {
    const green = b[i + 1] > 200 && b[i + 2] < 60 && b[i] < 60;
    if (a[i + 3] > 128) { drawn++; if (!green) shown++; } else if (a[i + 3] === 0 && !green) stray++;
  }
  return { drawn, shown, stray };
}

// What the server sends (TAILZU-BACKEND agent/sketch.ts, agent/lesson.ts).
const CASES = [
  { name: "a circle, on the bare screen", glass: true, items: [{ kind: "circle", frame: [300, 300, 400, 400], color: "#e5484d" }] },
  { name: "hello, written on the screen", glass: true, items: [{ kind: "label", at: [500, 500], text: "hello", size: 180 }] },
  { name: "a filled star", glass: true, items: [{ kind: "path", fill: true, color: "#ffc53d", points: [[500, 200], [570, 400], [780, 405], [615, 535], [675, 740], [500, 620], [325, 740], [385, 535], [220, 405], [430, 400], [500, 200]] }] },
  { name: "a lesson on its board", glass: false, title: "Photosynthesis", items: [{ kind: "box", frame: [200, 200, 300, 200], text: "Leaf" }] },
];

app.whenReady().then(async () => {
  knobs.setKnobs({ labels: {}, flags: Object.assign({ "bots.app": true, "desktop.surfaces": ["board"] }, JSON.parse(process.env.BOARD_DRAWS_KNOBS || "{}")) });
  const work = screen.getPrimaryDisplay().workArea;
  say(`display: work area ${work.width}x${work.height}, scale ${screen.getPrimaryDisplay().scaleFactor}, ${process.platform} ${os.release()}`);
  let below = 0;
  const behind = new BrowserWindow({ x: work.x, y: work.y, width: work.width, height: work.height, show: false, frame: false, webPreferences: { contextIsolation: true, sandbox: true } });
  behind.webContents.on("page-title-updated", () => { below++; });
  await behind.loadURL("data:text/html," + encodeURIComponent("<title>0</title><body style='margin:0;background:#00ff00;height:100vh' onmousedown='document.title=Number(document.title)+1'>"));
  behind.show();
  await sleep(500);
  below = 0;
  ipcMain.handle("app:knobs", () => knobs.current ? knobs.current() : { labels: {}, flags: { "bots.app": true } });

  let win = null, xAt = null;
  ipcMain.on("surface:shape", (_e, rects) => { xAt = (Array.isArray(rects) && rects[0]) || null; });
  let mouse = { said: 0, on: 0 };
  ipcMain.on("surface:mouse", (_e, inside) => { mouse.said++; if (inside) mouse.on++; });
  const surfaces = createSurfaces({
    BrowserWindow, ipcMain, screen, knobs, webPrefs, hardenWindow, setBoundsExactly, act() { return true; }, request: async () => ({ ok: true, status: 200, data: {} }), note() {}, log: say,
    uiBundle: () => ({ hasSurface: (n) => n === "board", load: (w, page) => { win = w; w.loadFile(path.join(__dirname, "..", "src", "surfaces", page.split(":")[1], "index.html")); return "bundle"; } }),
  });
  let hides = [];
  // Put away: hidden, or (on Windows, where a hidden one stops hearing presses) down to its one pixel.
  const away = () => !win.isVisible() || win.getBounds().width < 40;
  ipcMain.on("surface:show", (_e, on) => { if (!on) hides.push(Date.now()); });
  ipcMain.on("surface:bounds", (_e, r) => { if (r && r.width < 40) hides.push(Date.now()); });
  surfaces.sync();
  await sleep(2500);
  let failed = 0, n = 0;
  for (const c of CASES) {
    n++;
    surfaces.deliver("board", "relay", { open: true, glass: c.glass, title: c.title || "" });
    surfaces.deliver("board", "relay", { items: c.items });
    await sleep(3200);
    const b = win.getBounds();
    const scr = grab(b, `${n}-screen`), page = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, `${n}-page.png`), page.toPNG());
    const r = compare(page, scr);
    const seen = r.drawn > 200 && r.shown > r.drawn * .97 && r.stray < r.drawn * .1 + 2400;   // a window's edge or the clock behind it, about 2110 on the runner
    let clicks = "";
    let took = true;
    if (c.glass) {
      // Beside the drawing, where nothing is drawn: the app below has the click.
      const had = below;
      if (await click(b.x + 24, b.y + b.height - 40)) {
        await sleep(500);
        const through = below > had;
        // Its ×, where the page last said it takes clicks; pressed, the drawing goes.
        const at = xAt;
        mouse = { said: 0, on: 0 }; hides = [];
        await win.webContents.executeJavaScript("window.__d=[];window.__h||(window.__h=window.addEventListener('mousedown',(e)=>window.__d.push([Date.now(),e.clientX,e.clientY]))||1);0");
        const t0 = Date.now();
        if (at) { await click(b.x + at.x + at.w / 2, b.y + at.y + at.h / 2); for (let i = 0; i < 12 && !away(); i++) await sleep(100); }
        if (at && !away()) { say("      still there after 1.2 s: pressed once more"); await click(b.x + at.x + at.w / 2, b.y + at.y + at.h / 2); await sleep(900); }
        const gone = away();
        const downs = await win.webContents.executeJavaScript("window.__d");
        if (process.platform === "win32") say(`      the board is ${win.getNativeWindowHandle().readUInt32LE(0)}, behind ${behind.getNativeWindowHandle().readUInt32LE(0)}`);
        say(`      pressed ${JSON.stringify(downs.map((d) => [d[0] - t0, d[1], d[2]]))}, told to hide at ${JSON.stringify(hides.map((h) => h - t0))}, looked until ${Date.now() - t0}`);
        took = through && !!at && gone && downs.length > 0;
        clicks = `; a click beside it ${through ? "reaches the app below" : "is LOST"}; its × ${gone ? "puts it away" : "does NOTHING"} (at ${at ? `${Math.round(at.x)},${Math.round(at.y)} ${Math.round(at.w)}x${Math.round(at.h)}` : "?"}; the page heard ${mouse.said} moves, ${mouse.on} on it)`;
      }
    }
    if (!seen || !took) failed++;
    say(`${seen && took ? "ok  " : "FAIL"} ${c.name}: the page drew ${r.drawn} px, the screen shows ${r.shown} (${r.drawn ? Math.round(100 * r.shown / r.drawn) : 0}%), ${r.stray} where nothing was drawn${clicks}`);
    surfaces.deliver("board", "relay", { close: true });
    await sleep(700);
  }
  say(failed ? `${failed} of ${CASES.length} FAILED` : "all seen");
  app.exit(failed ? 1 : 0);
}).catch((e) => { say("FAIL " + ((e && e.stack) || e)); app.exit(1); });
