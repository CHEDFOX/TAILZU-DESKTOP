// ASK'S CARD, CLICKED FOR REAL, on a Windows machine (CI's windows job: `npx electron scripts/guideClicks.js`).
//
// The card's window lets every click through to the app below it except over the card (src/agent/ask.js, TAKING
// CLICKS; guide/messages.js), and whether a click on Do it lands is down to window styles, a pointer hook and timing
// that only a real Windows desktop has. So this opens the real card in a real Electron window, with the real ask.js
// deciding when it takes clicks, puts a transparent click-through window over its foot where the pill's window lies,
// and a plain window behind it all where the app being asked about would be. Then it moves the real pointer and
// clicks with SendInput, the way a hand does: a move and a pause, a quick move and an instant click, a card that comes
// up under a pointer that never moves, the ✕, a second card right after the first, and a click beside the card, which
// must go through to the app behind and answer nothing.
//
// Every case prints one line; the run fails if any case does.

const { app, BrowserWindow, ipcMain, screen } = require("electron");
const { spawn } = require("child_process");
const path = require("path");

process.chdir(path.join(__dirname, ".."));
const knobs = require("../knobs.js");
const { webPrefs, hardenWindow, setBoundsExactly } = require("../src/main/windows.js");
const { createAsk } = require("../src/agent/ask.js");

// Nothing said aloud, no microphone opened for a spoken yes, and the confirm card waits as long as a case needs.
knobs.setKnobs({ labels: {}, flags: { "desktop.agent.voiceConfirm": false, "desktop.agent.speak": false, "desktop.agent.serverVoice": false, "desktop.agent.confirmMs": 120000, "desktop.guide.spotPointer": 0 } });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Each line to the console and to guide-clicks.log (Electron's console is not always the CI step's on Windows).
const LOG = process.env.GUIDE_CLICKS_LOG || path.join(require("os").tmpdir(), "guide-clicks.log");
require("fs").writeFileSync(LOG, "");
const say = (line) => { console.log(line); try { require("fs").appendFileSync(LOG, line + "\n"); } catch { /* the console has it */ } };

// ---- the hand: a PowerShell that moves the pointer and clicks with SendInput, in physical pixels ------------------
const HAND = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TzHand {
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  // 40 bytes on 64-bit Windows, as SendInput checks: MOUSEINPUT is the union's largest member, so nothing after it.
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public MOUSEINPUT mi; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  public static string Where() { POINT p; GetCursorPos(out p); return p.x + "," + p.y; }
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static uint Button(uint flags) {
    var i = new INPUT[1]; i[0].type = 0; i[0].mi.dwFlags = flags;
    return SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
  }
}
'@
[void][TzHand]::SetProcessDPIAware()
# Where this runs: a service's session 0 has a desktop but no input, and a click made there lands nowhere.
[Console]::Error.WriteLine('hand: session ' + [System.Diagnostics.Process]::GetCurrentProcess().SessionId + ', interactive ' + [Environment]::UserInteractive)
[Console]::Out.WriteLine('ready')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $p = $line.Split(' ')
  switch ($p[0]) {
    'move' { if (-not [TzHand]::SetCursorPos([int]$p[1], [int]$p[2])) { [Console]::Error.WriteLine('SetCursorPos refused') } }
    'where' { [Console]::Error.WriteLine('hand: the pointer is at ' + [TzHand]::Where()) }
    'down' { if ([TzHand]::Button(0x0002) -ne 1) { [Console]::Error.WriteLine('SendInput refused the press') } }
    'up'   { if ([TzHand]::Button(0x0004) -ne 1) { [Console]::Error.WriteLine('SendInput refused the release') } }
  }
  [Console]::Out.WriteLine('ok')
}
`;
function startHand() {
  // Linux (a dry run of this script under Xvfb): xdotool does what SendInput does.
  if (process.platform === "linux") {
    const { execFileSync } = require("child_process");
    const run = (args) => { execFileSync("xdotool", args); return Promise.resolve(); };
    const say = (line) => {
      const p = line.split(" ");
      if (p[0] === "move") return run(["mousemove", p[1], p[2]]);
      if (p[0] === "down") return run(["mousedown", "1"]);
      return run(["mouseup", "1"]);
    };
    return { ready: Promise.resolve(), say, end() {} };
  }
  const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"], { stdio: ["pipe", "pipe", "pipe"] });
  // What it says about itself goes into the results.
  ps.stderr.on("data", (d) => { for (const l of d.toString().split(/\r?\n/)) if (l.trim()) say("      " + l.trim()); });
  let buf = "";
  const waiting = [];
  ps.stdout.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { buf = buf.slice(i + 1); const w = waiting.shift(); if (w) w(); }
  });
  ps.stdin.write(HAND + "\n");
  // The script is read whole before it runs: an empty line ends a -Command - block in some hosts, so the loop starts
  // only once PowerShell says "ready".
  const say = (line) => new Promise((r) => { waiting.push(r); ps.stdin.write(line + "\n"); });
  const ready = new Promise((r) => waiting.push(r));
  return { ready, say, end: () => { try { ps.stdin.end(); ps.kill(); } catch { /* gone */ } } };
}

// ---- the stage ----------------------------------------------------------------------------------------------------
async function main() {
  await app.whenReady();
  const work = screen.getPrimaryDisplay().workArea;
  say(`display: work area ${work.width}x${work.height} at ${work.x},${work.y}, scale ${screen.getPrimaryDisplay().scaleFactor}`);

  // The app being asked about: a plain window behind everything, counting the clicks that reach it.
  const behind = new BrowserWindow({ x: work.x, y: work.y, width: work.width, height: work.height, show: false, frame: false, webPreferences: { contextIsolation: true, sandbox: true } });
  await behind.loadURL("data:text/html," + encodeURIComponent("<body style='margin:0;background:#eee;height:100vh'><script>window.__clicks=0;addEventListener('mousedown',()=>window.__clicks++)</script>"));
  behind.show();
  const behindClicks = () => behind.webContents.executeJavaScript("window.__clicks");

  // The pill's window: transparent, as wide as the work area, over the foot of the card, letting every click through.
  const pillH = 132;
  const pill = new BrowserWindow({ x: work.x, y: work.y + work.height - pillH - 4, width: work.width, height: pillH, show: false, frame: false, transparent: true,
    alwaysOnTop: true, skipTaskbar: true, focusable: false, resizable: false, hasShadow: false, webPreferences: { contextIsolation: true, sandbox: true } });
  await pill.loadURL("data:text/html," + encodeURIComponent("<body style='margin:0;background:transparent'>"));
  pill.setIgnoreMouseEvents(true, { forward: true });
  pill.showInactive();
  try { pill.setAlwaysOnTop(true, "screen-saver", 1); } catch { /* default level */ }

  // Every switch of a window between letting clicks through and taking them, to say why a click went astray.
  const switches = [];
  const origIgnore = BrowserWindow.prototype.setIgnoreMouseEvents;
  BrowserWindow.prototype.setIgnoreMouseEvents = function (ignore, o) {
    let kind = "other";
    try { kind = this === pill ? "pill" : /guide\.html/.test(this.webContents.getURL()) ? "card" : "other"; } catch { /* gone */ }
    if (kind === "card") switches.push(`${Date.now() % 100000} ${ignore ? "through" : "TAKES"}${o && o.forward ? "+fwd" : ""}`);
    return origIgnore.call(this, ignore, o);
  };
  let deps = null;
  const cancels = [];
  // The card's speaker button, as main keeps it: its presses are counted; the voice stays off for the rest of the run.
  let voiceIsOff = true;
  const voiceToggles = [];
  let active = false;
  const ask = createAsk({
    BrowserWindow, screen, ipcMain, knobs: { num: knobs.num, bool: knobs.bool, str: knobs.str, txt: knobs.txt, list: knobs.list },
    createAgent: (d) => { deps = d; return { active: () => active, begin() {}, heard() {}, preview() {}, cancel: (why) => { cancels.push(String(why || "")); active = false; } }; },
    webPrefs, hardenWindow, setBoundsExactly,
    // The built-in page, by its full path: this script is the app here, so a relative path would be read from scripts/.
    // With the layer it is asked for (the card's own window, or the marks over the screen), as main.js loads it.
    loadPage: (w, page, o) => w.loadFile(path.join(__dirname, "..", "src", "agent", "guide", "guide.html"), o && o.query ? { query: o.query } : undefined),
    raisePill: (w) => {
      try { w.setAlwaysOnTop(true, "screen-saver", 0); if (w.isVisible()) w.moveTop(); } catch { /* default level */ }
      try { pill.setAlwaysOnTop(true, "screen-saver", 1); pill.moveTop(); } catch { /* default level */ }
    },
    cardTakesClicks: (on) => { if (on) pill.setIgnoreMouseEvents(true, { forward: true }); },
    driver: { available: () => false },
    sendToRecorder() {}, createRecorderWindow() {}, recorderReady: () => false, nextSession: () => 1, recorderStart: () => null,
    frontInfo: async () => ({ label: "Notepad" }), dictating: () => false, requireAccount: () => true,
    baseUrl: () => "https://api.invalid", token: async () => "", authorizedFetch: async () => new Response("{}"),
    voiceOff: () => voiceIsOff, setVoiceOff(v) { voiceToggles.push(!!v); },
  });
  if (!deps) throw new Error("ask.js made no agent");
  // The input hook, as main.js runs it: every pointer move it sees goes to the card (ask.pointerAt).
  let hooked = false;
  if (process.env.GUIDE_CLICKS_HOOK !== "off") {
    try {
      const { uIOhook } = require("uiohook-napi");
      uIOhook.on("mousemove", (e) => {
        if (!ask.cardUp()) return;
        const p = process.platform === "win32" && typeof screen.screenToDipPoint === "function" ? screen.screenToDipPoint({ x: e.x, y: e.y }) : { x: e.x, y: e.y };
        ask.pointerAt(p.x, p.y);
      });
      uIOhook.start();
      hooked = true;
    } catch (e) { say(`      (no input hook here: ${(e && e.message) || e})`); }
  }
  say(`      input hook: ${hooked ? "on, as in the app" : "off"}`);
  // The window the card is drawn in: its own (desktop.guide.companion), or, with it off, the one guide window.
  const guideWin = () => {
    const all = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && /guide\.html/.test(w.webContents.getURL()));
    return all.find((w) => /layer=card/.test(w.webContents.getURL())) || all.find((w) => !/layer=marks/.test(w.webContents.getURL()));
  };

  const hand = startHand();
  await hand.ready;
  const toPhysical = (p) => (typeof screen.dipToScreenPoint === "function" ? screen.dipToScreenPoint(p) : p);
  const moveTo = async (p) => { const q = toPhysical({ x: Math.round(p.x), y: Math.round(p.y) }); await hand.say(`move ${Math.round(q.x)} ${Math.round(q.y)}`); };
  /** A hand's move: from where it is to `p` in `steps` steps over `ms`. */
  let at = { x: work.x + 20, y: work.y + 20 };
  const glide = async (p, ms = 240, steps = 12) => {
    const from = at;
    for (let i = 1; i <= steps; i++) {
      const k = i / steps, e = 1 - Math.pow(1 - k, 3);
      await moveTo({ x: from.x + (p.x - from.x) * e, y: from.y + (p.y - from.y) * e });
      await sleep(ms / steps);
    }
    at = p;
  };
  const jump = async (p) => { await moveTo(p); at = p; };
  // At each press: whether ask.js said the card takes clicks, the window's last switches, and whether it is visible.
  let pressNote = "";
  const click = async (holdMs = 60) => {
    const w = guideWin();
    pressNote = `card takes clicks: ${ask.takingClicks() ? "yes" : "no"}; visible ${w ? w.isVisible() : "-"}; last switches: ${switches.slice(-4).join(", ") || "none"}`;
    await hand.say("down"); await sleep(holdMs); await hand.say("up");
  };

  /** Where an element of the card is on the screen (DIP), once the card has stopped growing. */
  async function spot(id) {
    let last = "";
    for (let i = 0; i < 60; i++) {
      const w = guideWin();
      if (w) {
        const r = await w.webContents.executeJavaScript(`(() => { const c = document.getElementById("card"), e = document.getElementById(${JSON.stringify(id)});
          if (!c || !c.classList.contains("on") || !e) return null; const b = e.getBoundingClientRect(); if (!b.width) return null;
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height }; })()`);
        if (r) {
          const key = JSON.stringify(r);
          if (key === last) { const wb = w.getBounds(); return { x: wb.x + r.x, y: wb.y + r.y, w: r.w, h: r.h }; }
          last = key;
        }
      }
      await sleep(80);
    }
    throw new Error(`the card's ${id} never settled on the screen`);
  }
  /** A promise's answer, or "none" after `ms`. */
  const within = (p, ms) => Promise.race([p.then((v) => ({ v })), sleep(ms).then(() => ({ v: "none" }))]);
  /** A confirm card, up. Its answer comes back in a box: an async function handed a promise would wait for it. */
  async function confirmCard(text) {
    active = true;
    deps.guide.show("thinking", { app: "Notepad", anchor: { x: work.x + work.width / 2, y: work.y + work.height - 160 } });
    const shownAt = Date.now();
    const answer = deps.guide.confirm(text || "Send to #design: “The mockups are ready!”");
    // An answer nobody gave (the card taken off its question) shows here, not as a click that "did not work".
    answer.then((v) => { if (Date.now() - shownAt < 300) say(`      (the card answered ${JSON.stringify(v)} by itself ${Date.now() - shownAt} ms after it came up)`); });
    await sleep(150);
    return { answer };
  }
  async function putAway() {
    try { deps.guide.hide(); } catch { /* gone */ }
    active = false;
    await sleep(900);
  }

  const results = [];
  const check = (name, ok, detail) => { results.push(ok); say(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? ` (${detail})` : ""}`); if (!ok && pressNote) say(`        at the press: ${pressNote}`); };

  // 0. The hand itself: with no card up, a click lands on the app behind. If it does not, nothing below means anything.
  {
    const before = await behindClicks();
    await glide({ x: work.x + work.width / 2, y: work.y + 140 });
    await sleep(100);
    await click();
    await sleep(300);
    if (process.platform === "win32") await hand.say("where");
    const got = (await behindClicks()) - before;
    check("the test's own click reaches a plain window", got > 0, `it got ${got}`);
    // Not the card's fault, and no reason to hold a release back: said on the run, and the step passes.
    if (!got) { say("::warning::the clicks this machine makes go nowhere: Ask's card could not be clicked for real here"); hand.end(); app.exit(0); return; }
  }

  // 1. A hand's move onto Do it, a moment's pause, a click.
  {
    await jump({ x: work.x + 30, y: work.y + 30 });
    const { answer } = await confirmCard();
    const yes = await spot("yes");
    say(`      Do it at ${Math.round(yes.x)},${Math.round(yes.y)} (${Math.round(yes.w)}x${Math.round(yes.h)}); the pill's window starts at y ${work.y + work.height - pillH - 4}`);
    await glide(yes);
    await sleep(120);
    const t0 = Date.now();
    await click();
    const r = await within(answer, 2000);
    check("move onto Do it, pause, click", r.v === true, `answered ${JSON.stringify(r.v)} in ${Date.now() - t0} ms`);
    await putAway();
  }
  // 2. A quick move and an instant click, as people do: Not now.
  {
    await jump({ x: work.x + 30, y: work.y + 30 });
    const { answer } = await confirmCard();
    const no = await spot("no");
    await glide(no, 90, 4);
    const t0 = Date.now();
    await click(40);
    const r = await within(answer, 2000);
    check("quick move onto Not now, instant click", r.v === false, `answered ${JSON.stringify(r.v)} in ${Date.now() - t0} ms`);
    await putAway();
  }
  // 3. The pointer jumps onto the button (a tablet pen, a trackpad tap) and clicks 25 ms later: faster than a person
  //    can, so nothing a person does is quicker than this.
  {
    await jump({ x: work.x + 30, y: work.y + 30 });
    const { answer } = await confirmCard();
    const yes = await spot("yes");
    await jump(yes);
    await sleep(25);
    const t0 = Date.now();
    await click(40);
    const r = await within(answer, 2000);
    check("pointer jumps onto Do it and clicks 25 ms later", r.v === true, `answered ${JSON.stringify(r.v)} in ${Date.now() - t0} ms`);
    await putAway();
  }
  // 4. The card comes up under a pointer that never moves; the click is the first thing the pointer does.
  {
    const { answer: answer0 } = await confirmCard();
    const yes = await spot("yes");
    await putAway();
    void answer0;
    await jump(yes);
    await sleep(300);
    const { answer } = await confirmCard();
    await spot("yes");
    await sleep(200);
    const t0 = Date.now();
    await click();
    const r = await within(answer, 2000);
    check("card comes up under a still pointer, click", r.v === true, `answered ${JSON.stringify(r.v)} in ${Date.now() - t0} ms`);
    await putAway();
  }
  // 5. A second card right after the first, in the same place: its button takes the click too.
  {
    await jump({ x: work.x + 30, y: work.y + 30 });
    const { answer: first } = await confirmCard();
    const yes = await spot("yes");
    await glide(yes);
    await sleep(100);
    await click();
    const r1 = await within(first, 2000);
    const second = deps.guide.confirm("Send to #design: “And round three.”");
    const yes2 = await spot("yes");
    await glide(yes2, 120, 4);
    await sleep(80);
    const t0 = Date.now();
    await click();
    const r2 = await within(second, 2000);
    check("a second card right after the first", r1.v === true && r2.v === true, `first ${JSON.stringify(r1.v)}, second ${JSON.stringify(r2.v)} in ${Date.now() - t0} ms`);
    await putAway();
  }
  // 6. The ✕ on a card that is showing an answer.
  {
    await jump({ x: work.x + 30, y: work.y + 30 });
    active = true;
    deps.guide.show("thinking", { app: "Notepad", anchor: { x: work.x + work.width / 2, y: work.y + work.height - 160 } });
    deps.guide.say("Export is at the top right, next to Share.");
    const x = await spot("close");
    const before = cancels.length;
    await glide(x);
    await sleep(120);
    await click();
    await sleep(600);
    check("the ✕ on a showing card", cancels.length > before, `cancels: ${JSON.stringify(cancels.slice(before))}`);
    await putAway();
  }
  // 6b. The speaker on a showing card.
  {
    await jump({ x: work.x + 30, y: work.y + 30 });
    active = true;
    deps.guide.show("thinking", { app: "Notepad", anchor: { x: work.x + work.width / 2, y: work.y + work.height - 160 } });
    deps.guide.say("Export is at the top right, next to Share.");
    const sp = await spot("speak");
    const before = voiceToggles.length;
    await glide(sp);
    await sleep(120);
    await click();
    await sleep(600);
    check("the speaker on a showing card", voiceToggles.length > before, `toggles: ${JSON.stringify(voiceToggles.slice(before))}`);
    await putAway();
  }
  // 6c. Blip over the pill, with the card closed (the voice on): a press on him opens it.
  {
    const cw = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && /layer=card/.test(w.webContents.getURL()));
    if (cw) {
      knobs.setKnobs({ labels: {}, flags: { "desktop.agent.voiceConfirm": false, "desktop.agent.speak": true, "desktop.agent.serverVoice": false, "desktop.agent.confirmMs": 120000, "desktop.guide.spotPointer": 0 } });
      voiceIsOff = false;
      await jump({ x: work.x + 30, y: work.y + 30 });
      active = true;
      deps.guide.show("listening", { app: "Notepad", anchor: { x: work.x + work.width / 2, y: work.y + work.height - 160 } });
      await sleep(900);
      const wb = cw.getBounds();
      const bh = knobs.num("desktop.guide.blipHeight", 84);
      // Where he is: the whole of him (guide/body.js) can have walked from the middle; the peeking one is at its foot.
      const whereHim = async (b) => {
        const box = await cw.webContents.executeJavaScript(`typeof bodyUp === "function" && bodyUp() ? JSON.stringify(bodyBox()) : ""`);
        if (box) { const r = JSON.parse(box); return { x: b.x + r.x + r.w / 2, y: b.y + r.y + r.h * 0.55 }; }
        return null;
      };
      const him = (await whereHim(wb)) || { x: wb.x + wb.width / 2, y: wb.y + wb.height - 2 - bh * 0.35 };
      await glide(him);
      await sleep(120);
      await click();
      await sleep(900);
      const open = await cw.webContents.executeJavaScript(`document.getElementById("card").classList.contains("on")`);
      check("a press on Blip opens the card", open === true, `card on: ${open}`);
      await putAway();
      // 6d. The same mid-answer: the card closed, Blip grown and talking. A press on his eye opens it, so the card can be
      // had at any point of a conversation.
      await jump({ x: work.x + 30, y: work.y + 30 });
      active = true;
      deps.guide.show("listening", { app: "Notepad", anchor: { x: work.x + work.width / 2, y: work.y + work.height - 160 } });
      await sleep(600);
      deps.guide.say("Export is at the top right, next to Share.");
      await sleep(900);
      const grown = await cw.webContents.executeJavaScript(`({ h: (typeof bodyUp === "function" && bodyUp() ? Math.round(BODY.H) : 0) || blip.__h || 0, on: document.getElementById("card").classList.contains("on") })`);
      check("...answering with the card closed, Blip is bigger than at rest", grown.h > knobs.num("desktop.guide.bodyRestH", 46) && !grown.on, `height ${grown.h}, card on: ${grown.on}`);
      const wb2 = cw.getBounds();
      const head = (await whereHim(wb2)) || { x: wb2.x + wb2.width / 2, y: wb2.y + wb2.height - 2 - grown.h * 0.28 };
      await glide(head);
      await sleep(120);
      await click();
      await sleep(900);
      const open2 = await cw.webContents.executeJavaScript(`document.getElementById("card").classList.contains("on")`);
      check("...and a press on him while he answers opens it", open2 === true, `card on: ${open2}`);
      voiceIsOff = true;
      knobs.setKnobs({ labels: {}, flags: { "desktop.agent.voiceConfirm": false, "desktop.agent.speak": false, "desktop.agent.serverVoice": false, "desktop.agent.confirmMs": 120000, "desktop.guide.spotPointer": 0 } });
      await putAway();
    }
  }
  // 7. A click beside the card goes through to the app behind, and answers nothing.
  {
    await jump({ x: work.x + 30, y: work.y + 30 });
    const { answer } = await confirmCard();
    const yes = await spot("yes");
    const card = await spot("card");
    const beside = { x: Math.max(work.x + 20, card.x - card.w / 2 - 120), y: work.y + 120 };
    const before = await behindClicks();
    await glide(beside);
    await sleep(150);
    await click();
    await sleep(400);
    const after = await behindClicks();
    const r = await within(answer, 300);
    check("a click beside the card reaches the app behind", after > before && r.v === "none", `app behind got ${after - before} click(s); card answered ${JSON.stringify(r.v)}`);
    // And then the card still takes its own.
    await glide(yes);
    await sleep(100);
    await click();
    const r2 = await within(answer, 2000);
    check("...and the card still takes its own click after", r2.v === true, `answered ${JSON.stringify(r2.v)}`);
    await putAway();
  }

  hand.end();
  if (hooked) { try { require("uiohook-napi").uIOhook.stop(); } catch { /* exiting anyway */ } }
  const failed = results.filter((ok) => !ok).length;
  say(failed ? `${failed} of ${results.length} cases failed` : `all ${results.length} cases passed`);
  app.exit(failed ? 1 : 0);
}

main().catch((e) => { say(String((e && e.stack) || e)); app.exit(1); });
