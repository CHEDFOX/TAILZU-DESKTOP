// IS BLIP SEEN? Ask's own windows, looked at on the real screen (CI's windows job: `npx electron scripts/guideDraws.js`).
//
// guideClicks.js proves the card takes its clicks; it never looks at what is drawn. On a Windows desktop the card's own
// window (desktop.guide.companion) and the dictation's peek once drew nothing at all: the pill let Blip go and he was
// simply gone (TAILZU-BACKEND desktopFlags.ts holds them off for it). So this puts a plain green window behind
// everything, brings up each of those windows with the real ask.js and the real guide page, and reads the SCREEN
// itself (not the page's own picture, which is drawn whether or not Windows shows it) where Blip and the card should
// be: a part that is still all green was not seen. The page's own picture is read too, to say which side lost it.
//
// Every case prints one line; the run fails if any case does. Each case's pictures are kept in GUIDE_DRAWS_DIR.

const { app, BrowserWindow, ipcMain, screen, nativeImage } = require("electron");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.chdir(path.join(__dirname, ".."));
const knobs = require("../knobs.js");
const { webPrefs, hardenWindow, setBoundsExactly } = require("../src/main/windows.js");
const { createAsk } = require("../src/agent/ask.js");

// A display scaled as most laptops are (GUIDE_DRAWS_SCALE=1.5): Chromium is told the display's scale, as Windows would.
if (process.env.GUIDE_DRAWS_SCALE) app.commandLine.appendSwitch("force-device-scale-factor", String(process.env.GUIDE_DRAWS_SCALE));
// As the app does it from 0.4.1464 (main.js startupOptions, desktop.win.noOcclusion): Windows may not judge our windows covered.
// GUIDE_DRAWS_OCCLUSION=1 leaves Chromium's own check on, as every build before it had.
if (process.platform === "win32" && process.env.GUIDE_DRAWS_OCCLUSION !== "1") app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
// With motion reduced, Blip stands where he is, as he should, and a Windows server has it reduced: here he has to walk.
// GUIDE_DRAWS_REDUCED=1 looks at him as somebody who asked for less motion sees him.
app.commandLine.appendSwitch(process.env.GUIDE_DRAWS_REDUCED === "1" ? "force-prefers-reduced-motion" : "force-prefers-no-reduced-motion");
const OUT = process.env.GUIDE_DRAWS_DIR || path.join(os.tmpdir(), "guide-draws");
fs.mkdirSync(OUT, { recursive: true });
const LOG = path.join(OUT, "guide-draws.log");
fs.writeFileSync(LOG, "");
const say = (line) => { console.log(line); try { fs.appendFileSync(LOG, line + "\n"); } catch { /* the console has it */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each case's own flags over these (a case may turn one thing off to see whether it is the one that hides him).
const BASE = {
  "desktop.agent.voiceConfirm": false, "desktop.agent.speak": true, "desktop.agent.serverVoice": false,
  "desktop.agent.confirmMs": 120000, "desktop.guide.spotPointer": 0,
  "desktop.guide.companion": true, "desktop.agent.cardOnDemand": true, "desktop.dictation.peek": true,
};
let flagsNow = {};           // what the last setFlags added: a page opened after it asks for them (app:knobs)
const setFlags = (extra) => { flagsNow = extra || {}; knobs.setKnobs({ labels: {}, flags: Object.assign({}, BASE, flagsNow) }); };

// ---- the eye: the screen's own pixels, in physical pixels ---------------------------------------------------------
const GRAB = String.raw`
param([int]$x, [int]$y, [int]$w, [int]$h, [string]$out)
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class TzEye { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }
'@
[void][TzEye]::SetProcessDPIAware()
$b = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($b)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size $w, $h))
$b.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $b.Dispose()
`;
const grabScript = path.join(OUT, "grab.ps1");
fs.writeFileSync(grabScript, GRAB);
/** The screen's pixels in a DIP rect, as a nativeImage (null where this machine cannot read its screen). */
function grabScreen(r, name) {
  const file = path.join(OUT, name + ".png");
  const a = screen.dipToScreenPoint ? screen.dipToScreenPoint({ x: r.x, y: r.y }) : { x: r.x, y: r.y };
  const b = screen.dipToScreenPoint ? screen.dipToScreenPoint({ x: r.x + r.width, y: r.y + r.height }) : { x: r.x + r.width, y: r.y + r.height };
  const p = { x: Math.round(a.x), y: Math.round(a.y), w: Math.max(1, Math.round(b.x - a.x)), h: Math.max(1, Math.round(b.y - a.y)) };
  try {
    if (process.platform === "win32") {
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", grabScript,
        String(p.x), String(p.y), String(p.w), String(p.h), file], { stdio: ["ignore", "ignore", "pipe"] });
    } else {
      // Linux (a dry run under Xvfb): ImageMagick reads the root window.
      execFileSync("import", ["-window", "root", "-crop", `${p.w}x${p.h}+${p.x}+${p.y}`, "+repage", file]);
    }
    const img = nativeImage.createFromPath(file);
    return img.isEmpty() ? null : img;
  } catch (e) { say(`      (the screen could not be read: ${String((e && e.stderr) || (e && e.message) || e).trim().slice(0, 300)})`); return null; }
}
/**
 * Of the pixels the page drew (its own picture, alpha over 24), how many the screen shows as not the backdrop's green;
 * and of those it left clear, how many the screen covers anyway. Both pictures are of the window's rect; the screen's is
 * scaled to the page's when the two differ by a rounding.
 */
function compare(pageImg, scrImg) {
  if (!pageImg || pageImg.isEmpty()) return { drawn: 0, shown: 0, stray: 0 };
  const ps = pageImg.getSize();
  if (!scrImg) return { drawn: count(pageImg.toBitmap(), true), shown: -1, stray: 0 };
  const ss = scrImg.getSize();
  const s = ss.width === ps.width && ss.height === ps.height ? scrImg : scrImg.resize({ width: ps.width, height: ps.height, quality: "good" });
  const a = pageImg.toBitmap(), b = s.toBitmap();
  let drawn = 0, shown = 0, stray = 0;
  for (let i = 0; i < a.length && i < b.length; i += 4) {
    const green = b[i + 1] > 200 && b[i + 2] < 60 && b[i] < 60;
    if (a[i + 3] > 24) { drawn++; if (!green) shown++; } else if (a[i + 3] === 0 && !green) stray++;
  }
  return { drawn, shown, stray };
}
function count(bm, page) {
  let n = 0;
  for (let i = 0; i < bm.length; i += 4) if (page ? bm[i + 3] > 24 : !(bm[i + 1] > 200 && bm[i + 2] < 60 && bm[i] < 60)) n++;
  return n;
}

async function main() {
  await app.whenReady();
  const d = screen.getPrimaryDisplay();
  const work = d.workArea;
  say(`display: work area ${work.width}x${work.height} at ${work.x},${work.y}, scale ${d.scaleFactor}, ${process.platform} ${os.release()}`);
  setFlags();

  // The app being asked about: green, so anything of Blip's over it shows.
  const behind = new BrowserWindow({ x: work.x, y: work.y, width: work.width, height: work.height, show: false, frame: false, webPreferences: { contextIsolation: true, sandbox: true } });
  await behind.loadURL("data:text/html," + encodeURIComponent("<body style='margin:0;background:#00ff00;height:100vh'>"));
  behind.show();

  // The pill's window, as main.js has it: transparent, at the foot of the work area, letting clicks through.
  const pillH = 132;
  const pill = new BrowserWindow({ x: work.x, y: work.y + work.height - pillH - 4, width: work.width, height: pillH, show: false, frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true, focusable: false, resizable: false, hasShadow: false, webPreferences: { contextIsolation: true, sandbox: true } });
  await pill.loadURL("data:text/html," + encodeURIComponent("<body style='margin:0;background:transparent'>"));
  pill.setIgnoreMouseEvents(true, { forward: true });
  pill.showInactive();
  try { pill.setAlwaysOnTop(true, "screen-saver", 1); } catch { /* default level */ }
  const pillBlipAt = { x: work.x + work.width / 2, y: work.y + work.height - 40 };

  let deps = null;
  let active = false;
  let away = 0;
  const ask = createAsk({
    BrowserWindow, screen, ipcMain, knobs: { num: knobs.num, bool: knobs.bool, str: knobs.str, txt: knobs.txt, list: knobs.list },
    createAgent: (x) => { deps = x; return { active: () => active, begin() {}, heard() {}, preview() {}, cancel: () => { active = false; } }; },
    webPrefs, hardenWindow, setBoundsExactly,
    loadPage: (w, page, o) => w.loadFile(path.join(__dirname, "..", "src", "agent", "guide", "guide.html"), o && o.query ? { query: o.query } : undefined),
    raisePill: (w) => {
      try { w.setAlwaysOnTop(true, "screen-saver", 0); if (w.isVisible()) w.moveTop(); } catch { /* default level */ }
      try { pill.setAlwaysOnTop(true, "screen-saver", 1); pill.moveTop(); } catch { /* default level */ }
    },
    cardTakesClicks: (on) => { if (on) pill.setIgnoreMouseEvents(true, { forward: true }); },
    blipAway: (a) => { if (a) away++; },
    pillBlip: () => pillBlipAt,
    driver: { available: () => false },
    sendToRecorder() {}, createRecorderWindow() {}, recorderReady: () => false, nextSession: () => 1, recorderStart: () => null,
    frontInfo: async () => ({ label: "Notepad" }), dictating: () => false, requireAccount: () => true,
    baseUrl: () => "https://api.invalid", token: async () => "", authorizedFetch: async () => new Response("{}"),
    voiceOff: () => false, setVoiceOff() {},
    // As main.js routes them: the marks' window tells Blip's what is marked.
    note: (from, to, data) => { if (to === "guide") ask.note(from, data); },
  });
  if (!deps) throw new Error("ask.js made no agent");
  // The guide page asks for the knobs as main.js hands them.
  ipcMain.handle("app:knobs", () => ({ labels: {}, flags: Object.assign({}, BASE, flagsNow) }));

  const guideWins = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && /guide\.html/.test(w.webContents.getURL()));
  const cardWin = () => guideWins().find((w) => /layer=card/.test(w.webContents.getURL())) || guideWins().find((w) => !/layer=marks/.test(w.webContents.getURL()));
  const anchor = { x: work.x + work.width / 2, y: work.y + work.height - 160 };

  const results = [];
  let n = 0;
  /** Looks at a window: its own picture and the screen under it. Seen means the screen shows a good part of the page. */
  async function look(name, w, opts) {
    n++;
    const tag = `${String(n).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
    if (!w) { results.push(false); say(`FAIL  ${name} (no window to look at)`); return; }
    const b = w.getBounds();
    let pageImg = null;
    try { pageImg = await w.webContents.capturePage(); fs.writeFileSync(path.join(OUT, tag + "-page.png"), pageImg.toPNG()); } catch { /* none */ }
    // The page's picture is in the window's own pixels; the screen's is read over the window's rect, scaled the same.
    const scr = grabScreen(b, tag + "-screen");
    const { drawn, shown, stray } = compare(pageImg, scr);
    const visible = w.isVisible();
    let shape = "";
    try { shape = (w.__shape || []).map((r) => `${r.x},${r.y} ${r.width}x${r.height}`).join(" | "); } catch { /* none */ }
    const detail = `window ${b.width}x${b.height} at ${b.x},${b.y}, visible ${visible}; the page drew ${drawn} px, the screen shows ${shown} of them` +
      ` (${stray} px drawn where the page left it clear); shape [${shape || "none set"}]`;
    if (shown < 0) { say(`warn  ${name} (${detail}; the screen could not be read here)`); return; }
    const ok = drawn >= ((opts && opts.min) || 400) && shown >= drawn * ((opts && opts.part) || 0.6);
    results.push(ok);
    say(`${ok ? "ok  " : "FAIL"}  ${name} (${detail})`);
  }
  // Every shape set on a guide window, kept on it, for the lines above.
  const origShape = BrowserWindow.prototype.setShape;
  if (origShape) BrowserWindow.prototype.setShape = function (rects) { this.__shape = rects; return origShape.call(this, rects); };

  async function putAway() { try { deps.guide.hide(); } catch { /* gone */ } active = false; await sleep(1200); }

  async function cases(label, extra) {
    say(`-- ${label}`);
    // New windows for each set: a window's shape (or its lack) is chosen when it is made.
    for (const w of guideWins()) { try { w.destroy(); } catch { /* gone */ } }
    await sleep(300);
    setFlags(extra);
    ask.knobs({ labels: {}, flags: Object.assign({}, BASE, extra || {}) });
    // A: Alt twice, listening: Blip alone over the pill, the card closed (card on demand).
    active = true;
    deps.guide.show("listening", { app: "Notepad", anchor });
    await sleep(1500);
    await look(`${label}: Blip listening, card closed`, cardWin(), { min: 300 });
    await putAway();
    // B: the card open, asking before it acts (a card that is not spoken comes up at once).
    setFlags(Object.assign({}, extra, { "desktop.agent.speak": false }));
    active = true;
    deps.guide.show("thinking", { app: "Notepad", anchor });
    void deps.guide.confirm("Send to #design: “The mockups are ready!”");
    await sleep(1500);
    await look(`${label}: the card asking before it acts`, cardWin(), { min: 2000 });
    await putAway();
    setFlags(extra);
    // C: a second question on the same windows (the window was kept up, never hidden, between them).
    active = true;
    deps.guide.show("listening", { app: "Notepad", anchor });
    await sleep(1500);
    await look(`${label}: Blip listening again, second question`, cardWin(), { min: 300 });
    await putAway();
  }

  // THE WHOLE BLIP, AS IN REAL USE: his window made by a first question, then left idle with nothing drawn (its shape one
  // pixel) while the rest of the screen goes on, as it sits between questions all day; then a question. His page must take
  // him from the pill (guide:blip "out"), grow him to full size, and the screen must show him.
  const outs = [];
  ipcMain.on("guide:blip", (_e, what) => outs.push({ what, at: Date.now() }));
  async function wholeBlip(label, idleMs) {
    say(`-- ${label}`);
    for (const w of guideWins()) { try { w.destroy(); } catch { /* gone */ } }
    await sleep(300);
    setFlags({ "desktop.guide.body": true });
    ask.knobs({ labels: {}, flags: Object.assign({}, BASE, { "desktop.guide.body": true }) });
    active = true;
    deps.guide.show("listening", { app: "Notepad", anchor });
    await sleep(2500);
    await putAway();
    await sleep(3000);
    // Idle, as between questions: other windows come and go over it meanwhile.
    const busy = new BrowserWindow({ x: work.x + 40, y: work.y + 40, width: 600, height: 400, show: false, frame: true, webPreferences: { contextIsolation: true, sandbox: true } });
    await busy.loadURL("data:text/html," + encodeURIComponent("<body style='margin:0;background:#0000ff'>"));
    const until = Date.now() + idleMs;
    while (Date.now() < until) { busy.showInactive(); await sleep(1500); busy.hide(); await sleep(1500); }
    busy.destroy();
    const w = cardWin();
    let before = "";
    try { before = await w.webContents.executeJavaScript("document.visibilityState"); } catch { before = "?"; }
    outs.length = 0;
    const t0 = Date.now();
    active = true;
    deps.guide.show("listening", { app: "Notepad", anchor });
    await sleep(2500);
    const out = outs.find((o) => o.what === "out");
    let st = {};
    try { st = await w.webContents.executeJavaScript("({ vis: document.visibilityState, out: BODY.out, hidden: BODY.hidden, H: Math.round(BODY.H) })"); } catch (e) { st = { err: String(e && e.message) }; }
    const grown = st.H >= 100;
    say(`${out && grown ? "ok  " : "FAIL"}  ${label}: before the question the page was ${before}; ${out ? `the page took him from the pill ${out.at - t0} ms after` : "the page NEVER took him from the pill"}; ` +
      `in it now ${JSON.stringify(st)}`);
    results.push(!!out && grown);
    await look(`${label}: the whole Blip on the screen, grown`, w, { min: 2500 });
    await putAway();
    await sleep(2500);
  }
  // GUIDE_DRAWS_ONLY=antenna: that one case, for working on it.
  const wanted = (label) => !process.env.GUIDE_DRAWS_ONLY || label.includes(process.env.GUIDE_DRAWS_ONLY);
  if (wanted("whole Blip")) await wholeBlip("whole Blip, after a while idle", Number(process.env.GUIDE_DRAWS_IDLE_MS) || 60000);

  /**
   * HIS ANTENNA AND THE CARD WHILE HE WALKS. With the card open he walks up and down as he answers, and the antenna has to be
   * on the screen all the way from the card to his head wherever he is: the window is cut to a shape, and cut to a strip in
   * one place it sliced the antenna off as soon as he stepped aside. Read from the screen alone (he has moved on by the time
   * a second picture is taken): from the card's lower edge down, every line of pixels has to have some of it, and next to
   * where the line above had it. Looked at over and over as he goes; he must have been well aside in some of them.
   * `slow`: on a computer slow with its frames, one every so many milliseconds; the shape is sent between them too.
   */
  async function antenna(label, looks, slow) {
    say(`-- ${label}`);
    for (const w of guideWins()) { try { w.destroy(); } catch { /* gone */ } }
    await sleep(300);
    const flags = { "desktop.guide.body": true, "desktop.agent.speak": false, "desktop.guide.bodySpeaking": "walkTalk" };
    setFlags(flags);
    ask.knobs({ labels: {}, flags: Object.assign({}, BASE, flags) });
    active = true;
    deps.guide.show("thinking", { app: "Notepad", anchor });
    void deps.guide.confirm("Send to #design: “The mockups are ready!”");
    await sleep(3500);
    const w = cardWin();
    if (!w) { results.push(false); say(`FAIL  ${label} (no window to look at)`); return; }
    const page = (code) => w.webContents.executeJavaScript(code);
    // Answering out loud, as speech.js has it while a voice plays: he walks up and down.
    if (slow) await page(`{ const at = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => setTimeout(() => at(f), ${slow}); } true`);
    await page("setState('showing'); blipSpeaking = true; wake(); true");
    await sleep(1200);
    // Standing where he is (motion reduced), he is not looked for aside.
    const still = await page("reduced");
    let broken = 0, aside = 0, unread = 0;
    // (More looks when he happens not to have gone far in the first ones: they would prove nothing.)
    let seen = 0;
    for (let i = 0; i < looks * 2 && (i < looks || (aside <= 25 && !still)); i++) {
      seen++;
      await sleep(600);
      const at = await page("({ x: BODY.x, ball: BODY.ball, bottom: card.getBoundingClientRect().bottom })");
      const wb = w.getBounds();
      // From just under the card to just over his antenna's ball (as high as it is all the while he walks), across all the
      // floor he walks.
      const top = Math.round(at.bottom) + 3, strip = { x: wb.x, y: wb.y + top, width: wb.width, height: Math.max(12, Math.round(at.ball[1]) - 12 - top) };
      const img = grabScreen(strip, `antenna-${String(i + 1).padStart(2, "0")}-screen`);
      if (!img) { unread++; continue; }
      const { width, height } = img.getSize(), px = img.toBitmap(), k = width / strip.width;
      let last = null, missing = 0, apart = 0, covered = 0;
      for (let y = 0; y < height; y++) {
        let sum = 0, n = 0;
        for (let x = 0; x < width; x++) { const o = (y * width + x) * 4; if (!(px[o + 1] > 200 && px[o + 2] < 60 && px[o] < 60)) { sum += x; n++; } }
        if (!n) { missing++; continue; }
        // Far more than a line's width of it: what is clear in the window is not (no compositor here), so this says nothing.
        if (n > 24 * k) covered++;
        const mid = sum / n;
        if (last !== null && Math.abs(mid - last) > 6 * k) apart++;
        last = mid;
      }
      if (covered > height / 2) { unread++; continue; }
      // Where the line is on the screen, against the middle of his window: how far aside he had walked.
      if (last !== null) aside = Math.max(aside, Math.abs(last / k - wb.width / 2));
      if (missing > 1 || apart) { broken++; say(`      look ${i + 1}: ${missing} of ${height} lines have none of it, ${apart} step aside; he is at ${Math.round(at.x)}`); }
    }
    const ok = !broken && (aside > 25 || still);
    if (unread === seen) say(`warn  ${label} (the screen could not be read here, or shows no window's clear parts as clear)`);
    else { results.push(ok); say(`${ok ? "ok  " : "FAIL"}  ${label}: whole in ${seen - broken - unread} of ${seen - unread} looks, up to ${Math.round(aside)} px aside${still ? " (motion reduced: he stands still)" : ""}`); }
    await look(`${label}: him and the card`, w, { min: 2500 });
    await page("blipSpeaking = false; true");
    await putAway();
  }
  if (wanted("antenna")) {
    const looks = Number(process.env.GUIDE_DRAWS_LOOKS) || 10;
    await antenna("the antenna to the card as he walks", looks);
    await antenna("the antenna to the card, on a slow computer", looks, 300);
  }

  /**
   * HE SHOWS THEM WHAT IS MARKED: a ring put on the screen by the app as an answer puts it (guide.point), and he reaches, cranes
   * or points at it. The whole way it goes in the app: the marks' window draws it and says where, his own window is told, and
   * the shape it is cut to has to let all of him be seen, his arm to the fingertip.
   */
  async function shows(way) {
    say(`-- shows a mark: ${way}`);
    for (const w of guideWins()) { try { w.destroy(); } catch { /* gone */ } }
    await sleep(300);
    const flags = { "desktop.guide.body": true, "desktop.guide.showWays": way, "desktop.guide.showHoldS": 20 };
    setFlags(flags);
    ask.knobs({ labels: {}, flags: Object.assign({}, BASE, flags) });
    active = true;
    deps.guide.show("thinking", { app: "Notepad", anchor });
    await sleep(2000);
    const sf = process.platform === "win32" ? d.scaleFactor || 1 : 1;
    deps.guide.point([(work.x + work.width * .3) * sf, (work.y + work.height * .55) * sf, 120 * sf, 32 * sf], "Export");
    await sleep(4500);
    const w = cardWin();
    if (!w) { results.push(false); say(`FAIL  shows a mark: ${way} (no window)`); return; }
    let st = {};
    try { st = await w.webContents.executeJavaScript("({ kind: BODY.kind, way: SHOW.way, arms: bodyArmBoxes().length, still: !!reduced })"); } catch (e) { st = { err: String(e && e.message) }; }
    // (With motion reduced he only ever points.)
    const ok = st.kind === "show" && st.way === (st.still ? "point" : way) && st.arms > 0;
    results.push(ok);
    say(`${ok ? "ok  " : "FAIL"}  shows a mark, ${way}: his window was told, and he does it (${JSON.stringify(st)})`);
    await look(`shows a mark: ${way}`, w, { min: 2500, part: .9 });
    // The pen's own marks, on the screen as the ring is (they went to the card's window, which draws none).
    deps.guide.unpoint();
    await sleep(700);
    deps.guide.draw({ kind: "circle", frame: [(work.x + work.width * .2) * sf, (work.y + work.height * .35) * sf, 160 * sf, 60 * sf] });
    await sleep(1800);
    const marksWin = guideWins().find((x) => /layer=marks/.test(x.webContents.getURL()));
    await look(`a circle drawn on the screen (${way})`, marksWin, { min: 300 });
    try { st = await w.webContents.executeJavaScript("({ kind: BODY.kind, y: SHOW.at && Math.round(SHOW.at.y) })"); } catch (e) { st = { err: String(e && e.message) }; }
    const told = st.kind === "show" && Math.abs(st.y - (work.y + work.height * .35)) < 40;
    results.push(told);
    say(`${told ? "ok  " : "FAIL"}  he shows the circle too (${JSON.stringify(st)})`);
    await putAway();
  }
  if (wanted("shows")) for (const way of ["reach", "crane", "point"]) await shows(way);

  if (wanted("as shipped")) await cases("as shipped");
  // The same with the card's window not shaped (clicks then go by the pointer instead): is the shape what hides him?
  if (wanted("no window shape")) await cases("no window shape", { "desktop.guide.companionShape": false });

  // D: the dictation's peek, over a text box in the middle of the screen.
  async function dictationPeek() {
    say("-- the dictation's peek");
    for (const w of guideWins()) { try { w.destroy(); } catch { /* gone */ } }
    await sleep(300);
    setFlags();
    const sf = d.scaleFactor || 1;
    // The driver's frames: [x, y, w, h], in physical pixels on Windows.
    const fx = (work.x + work.width / 2 - 200) * sf, fy = (work.y + work.height / 2) * sf;
    const field = [fx, fy, 400 * sf, 40 * sf];
    const caret = [fx + 120 * sf, fy + 8 * sf, 2 * sf, 24 * sf];
    const peeked = ask.peek ? ask.peek(caret, field, "listening") : false;
    await sleep(1500);
    const overlay = guideWins().find((w) => !/layer=card/.test(w.webContents.getURL()));
    if (peeked) await look("the dictation's peek", overlay, { min: 300 });
    else say("warn  the dictation's peek (ask.peek is not offered or said no)");
  }
  if (wanted("peek")) await dictationPeek();

  say(`the pill gave Blip away ${away} time(s)`);
  const failed = results.filter((ok) => !ok).length;
  say(failed ? `${failed} of ${results.length} cases failed` : `all ${results.length} cases passed`);
  app.exit(failed ? 1 : 0);
}

main().catch((e) => { say(String((e && e.stack) || e)); app.exit(1); });
