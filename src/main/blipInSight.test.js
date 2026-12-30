// Blip on the screen once the computer has started, and kept there (main.js: the login start, keepBlipInSight, replaceRest;
// loginStart.js has its own tests). main.js run whole, on a Windows computer (testkit.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { mainProcess } = require("./testkit.js");
const { LOGIN_NAME } = require("./loginStart.js");

const PILL = "src/dictation/pill/pill.html", REST = "src/dictation/rest/rest.html", APP = "src/app/app.html";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Until it is so, or 2 s. */
const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await sleep(5); return f(); };
const crash = (w) => w.webContents.emit("render-process-gone", {}, { reason: "crashed" });

/** A Windows computer: `reg`, what its registry says of the app ({ run, approved }), and main started on it. */
function onWindows(o = {}) {
  const reg = Object.assign({ run: "", approved: "" }, o.reg);
  const exe = process.execPath;     // (a file that is there: an app whose own file is gone has been uninstalled, and quits)
  const p = mainProcess(Object.assign({}, o, {
    process: { platform: "win32", execPath: exe, argv: [exe].concat(o.args || []) },
    app: Object.assign({
      setLoginItemSettings: (s) => { reg.writes = (reg.writes || 0) + 1; reg.run = s.openAtLogin ? [s.path || exe].concat(s.args || []).join(" ") : ""; reg.approved = ""; },
      getLoginItemSettings: (s = {}) => ({ openAtLogin: !!reg.run && reg.run === [s.path || exe].concat(s.args || []).join(" "), wasOpenedAtLogin: false }),
    }, o.app),
    execFile: (cmd, args, cb) => {
      if (!/reg\.exe$/.test(cmd)) return false;
      const v = /StartupApproved/.test(args[1]) ? reg.approved && "REG_BINARY    " + reg.approved : reg.run && "REG_SZ    " + reg.run;
      setImmediate(() => cb(null, `\r\n${args[1]}\r\n${v ? `    ${LOGIN_NAME}    ${v}\r\n` : ""}\r\n`));
      return true;
    },
  }));
  return Object.assign(p, { reg, log: () => { try { return fs.readFileSync(path.join(p.dir, "start.log"), "utf8"); } catch { return ""; } } });
}
const trayRow = (p) => p.tray().find((i) => i.label === "Start at login");
const startsWithIt = (p) => trayRow(p).checked;

test("started with the computer: Blip on the screen, no window, and placed again as Windows settles", async () => {
  const p = onWindows({ args: ["--hidden"], flags: { "desktop.pill.settleMs": "60,120", "desktop.pill.replaceMs": 1 } });
  try {
    await p.ready();
    await until(() => p.win(PILL) && p.win(PILL).isVisible());   // (a busy computer takes longer to start him)
    const pill = p.win(PILL);
    assert.ok(pill && pill.isVisible(), "he is there");
    assert.strictEqual(p.win(APP), undefined, "nobody asked for the window");
    // The taskbar and the screens come after he was placed: off the screen, or hidden, he is back a moment later.
    const at = pill.getBounds();
    pill.setBounds(Object.assign({}, at, { y: at.y + 900 })); pill.hide();
    await until(() => pill.isVisible() && pill.getBounds().y === at.y);
    assert.deepStrictEqual(pill.getBounds(), at);
    assert.ok(pill.isVisible());
    assert.match(p.log(), /started with the computer/);
    // Clicked now, the app opens its window, as always; the computer's own start of it, come late, does not.
    p.app.emit("second-instance", {}, ["X0 Bot.exe", "--hidden"]);
    assert.strictEqual(p.win(APP), undefined);
    p.app.emit("second-instance", {}, ["X0 Bot.exe"]);
    assert.ok(p.win(APP));
  } finally { p.close(); }
});

test("his page crashing again and again, he is made again; at the edge too, and never twice on the screen", async () => {
  const p = onWindows({ args: ["--hidden"], flags: { "bots.app": true, "desktop.pill.replaceMs": 1, "desktop.rest.afterMs": 0, "desktop.rest.walkMs": 0 } });
  try {
    await p.ready();
    const first = p.win(PILL);
    crash(first);
    assert.ok(p.win(PILL) && p.win(PILL) !== first, "at once");
    await p.ready();
    crash(p.win(PILL));
    assert.strictEqual(p.win(PILL), undefined, "not in a loop");
    p.screen.emit("display-metrics-changed");      // as the settle times and the look every 30 s do
    assert.ok(await until(() => p.win(PILL) && p.win(PILL).isVisible()), "and he is back");
    // Resting at the edge, in a window of his own.
    p.fromPill("pill:action", "start"); p.fromPill("pill:action", "cancel");
    assert.ok(await until(() => p.win(REST) && p.win(REST).isVisible()), "at the edge");
    const rest = p.win(REST);
    crash(rest);
    assert.strictEqual(p.win(REST), undefined, "no empty window left where he stood");
    p.pills.length = 0;
    crash(p.win(PILL)); crash(p.win(PILL) || { webContents: { emit() {} } });
    p.screen.emit("display-metrics-changed");
    assert.ok(await until(() => p.win(REST) && p.win(REST).isVisible()), "he is back at the edge");
    assert.ok(await until(() => p.pills.some(([ch, m]) => ch === "pill" && m.state === "rest")));
    assert.ok(p.pills.filter(([ch, m]) => ch === "pill" && m.state === "rest").every(([, m]) => m.restAway === true), "the strip made again stays without him");
  } finally { p.close(); }
});

test("the first start puts the app in Windows' list once, and the tray and the window show it", async () => {
  const p = onWindows();
  try {
    await p.ready();
    assert.ok(p.win(APP), "opened by hand");
    assert.ok(await until(() => startsWithIt(p)));
    assert.strictEqual(p.reg.run, `"${process.execPath}" --hidden`);
    assert.strictEqual(p.reg.writes, 1);
    assert.strictEqual((await p.invoke("app:config", p.win(APP).webContents)).autoStart, true);
    assert.strictEqual(p.appSent("app:config").pop().autoStart, true, "a window already open is told");
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(p.dir, "desktop-state.json"), "utf8")).loginStart.on, true);
    assert.match(p.log(), /opened\n.*starts with the computer from now on/);
    // Turned off in Windows' own list meanwhile: seen as they come back to the window.
    p.reg.approved = "03000000112233445566D801";
    p.win(APP).emit("focus");
    assert.ok(await until(() => !startsWithIt(p)));
    assert.strictEqual(p.appSent("app:config").pop().autoStart, false);
  } finally { p.close(); }
});

test("the switch, in the window and in the tray, is what Windows' list says; an off is never undone", async () => {
  const p = onWindows({ reg: { run: "C:\\Users\\Ann Lee\\Tailzu.exe --hidden", approved: "03000000112233445566D801" } });
  try {
    await p.ready();
    assert.ok(await until(() => /off in the computer's own settings/.test(p.log())));
    assert.strictEqual(startsWithIt(p), false);
    assert.strictEqual(p.reg.writes, undefined);
    const set = (v) => p.invoke("app:setConfig", p.win(APP).webContents, "autoStart", v);
    assert.strictEqual((await set(true)).autoStart, true);
    assert.strictEqual(p.reg.approved, "", "asked for: Windows' off is taken away");
    assert.strictEqual(startsWithIt(p), true);
    assert.strictEqual((await set(false)).autoStart, false);
    assert.strictEqual(p.reg.run, "");
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(p.dir, "config.json"), "utf8")).autoStart, false);
    await trayRow(p).click({ checked: true });
    assert.match(p.reg.run, /^"/);
    assert.strictEqual((await p.invoke("app:config", p.win(APP).webContents)).autoStart, true);
    // Not a yes or a no: nothing.
    const n = p.reg.writes;
    await set("yes");
    assert.strictEqual(p.reg.writes, n);
  } finally { p.close(); }
});

test("off in Settings, or the server's no, is a no at the start", async () => {
  for (const o of [{ config: { autoStart: false } }, { flags: { "desktop.autoStart.on": false } }]) {
    const p = onWindows(o);
    try {
      await p.ready();
      assert.ok(await until(() => /off in Settings|the server's word/.test(p.log())));
      assert.strictEqual(p.reg.writes, undefined);
      assert.strictEqual(startsWithIt(p), false);
    } finally { p.close(); }
  }
});

test("on Linux the AppImage itself goes in the autostart folder, and the switch takes it out", async () => {
  const file = "/home/ann/Tailzu.AppImage";
  const p = mainProcess({ process: { platform: "linux", execPath: process.execPath, argv: [process.execPath, "--no-sandbox"], env: Object.assign({}, process.env, { APPIMAGE: file }) } });
  const entry = path.join(p.dir, "autostart", LOGIN_NAME + ".desktop"), read = () => { try { return fs.readFileSync(entry, "utf8"); } catch { return ""; } };
  try {
    await p.ready();
    assert.ok(await until(() => startsWithIt(p)));
    assert.match(read(), /^Exec="\/home\/ann\/Tailzu\.AppImage" --no-sandbox --hidden$/m);
    trayRow(p).click({ checked: false });
    assert.ok(await until(() => !read()));
    assert.strictEqual(startsWithIt(p), false);
  } finally { p.close(); }
});

test("a Mac is asked whether it started the app, but never from a copy outside Applications", async () => {
  const start = async (inApps, config) => {
    let asked = 0;
    const p = mainProcess({ config, process: { platform: "darwin", argv: ["X0 Bot"] }, app: {
      isInApplicationsFolder: () => inApps, getLoginItemSettings: () => { asked++; return { wasOpenedAtLogin: true, openAtLogin: true, status: "enabled" }; }, setLoginItemSettings() {},
    } });
    try { await p.ready(); return { asked, window: !!p.win(APP) }; } finally { p.close(); }
  };
  const a = await start(true);
  assert.ok(a.asked > 0); assert.strictEqual(a.window, false);
  assert.deepStrictEqual(await start(false), { asked: 0, window: true });
  assert.strictEqual((await start(false, { autoStart: true })).window, false, "unless they turned it on themselves");
});

/** Resting at the screen's edge, in his own window there. */
async function atTheEdge(p) {
  p.fromPill("pill:action", "start"); p.fromPill("pill:action", "cancel");
  assert.ok(await until(() => p.win(REST) && p.win(REST).isVisible()), "at the edge");
}
const EDGE = { "bots.app": true, "desktop.pill.replaceMs": 1, "desktop.rest.afterMs": 0, "desktop.rest.walkMs": 0 };

test("quit, and held while an update goes in: neither he nor his strip comes back on the screen", async () => {
  const main = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  // An update staged, which takes its time.
  const p = onWindows({ args: ["--hidden"], flags: EDGE, source: main + "\nglobalThis.stageUpdate = () => { silentUpdater = { atQuit: () => new Promise(() => {}) }; };" });
  try {
    await p.ready();
    await atTheEdge(p);
    globalThis.stageUpdate();
    p.tray().find((i) => /^Quit/.test(i.label || "")).click();
    let held = false;
    p.app.emit("before-quit", { preventDefault: () => { held = true; } });
    assert.ok(held, "the quit waits for it");
    const seen = () => [PILL, REST].filter((f) => p.win(f) && p.win(f).isVisible());
    assert.deepStrictEqual(seen(), []);
    p.screen.emit("display-metrics-changed");
    await sleep(60);
    assert.deepStrictEqual(seen(), []);
  } finally { delete globalThis.stageUpdate; p.close(); }
});

test("\"Show the pill\" off takes him away from the edge too, and on brings him back", async () => {
  const p = onWindows({ args: ["--hidden"], flags: EDGE });
  try {
    await p.ready();
    await atTheEdge(p);
    const row = () => p.tray().find((i) => i.label === "Show the pill");
    row().click({ checked: false });
    assert.ok(await until(() => !p.win(REST).isVisible() && !p.win(PILL).isVisible()));
    row().click({ checked: true });
    assert.ok(await until(() => p.win(REST).isVisible() || p.win(PILL).isVisible()));
  } finally { p.close(); }
});

test("a Mac: a click on the app while it runs unseen opens its window", async () => {
  const p = mainProcess({ process: { platform: "darwin", argv: ["X0 Bot"] }, app: {
    isInApplicationsFolder: () => true, getLoginItemSettings: () => ({ wasOpenedAtLogin: true, openAtLogin: true, status: "enabled" }), setLoginItemSettings() {},
  } });
  try {
    await p.ready();
    assert.strictEqual(p.win(APP), undefined, "started with the computer");
    p.app.emit("activate", {}, false);
    assert.ok(p.win(APP));
  } finally { p.close(); }
});
