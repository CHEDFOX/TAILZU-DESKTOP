// Started with the computer (loginStart.js): once, unless the person said no, wherever they said it. Each computer's list is
// played here as it was measured: Windows' registry through reg.exe and Electron 31.7.7's own calls, the Store's startup task
// through TzStart.exe's answers, a Mac's login item. Linux's is a real folder of the test's own.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createLoginStart, LOGIN_NAME } = require("./loginStart.js");

const EXE = "C:\\Users\\Ann Lee\\AppData\\Local\\Programs\\tailzu-desktop\\X0 Bot.exe";
const OLD = EXE.replace("X0 Bot.exe", "Tailzu.exe");
const RUN = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
const CV = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion";
const OFF = "03000000112233445566D801";

/** One computer: what its list holds, what the app remembers, and every write that was made. */
function computer(o = {}) {
  const c = Object.assign({ said: undefined, byDefault: true, hidden: false, kept: null, version: "0.4.10", logs: [], changes: 0, refusals: 0, writes: [], asked: [] }, o);
  // Windows' registry: another program's values are always there too.
  c.run = Object.assign({ OneDrive: "\"C:\\Users\\Ann Lee\\OneDrive.exe\" /background" }, o.run);
  c.approved = Object.assign({ OneDrive: "020000000000000000000000" }, o.approved);
  c.mac = Object.assign({ status: "not-registered", inApps: true, before13: false, looks: 0 }, o.mac);
  const store = o.platform === "win32" && !!o.store;
  const app = {
    // Electron 31.7.7 (browser_win.cc, and seen in the real build): the text as given, no quotes added; "off" deleted unless enabled is false.
    setLoginItemSettings(s) {
      assert.ok(!store, "a packaged app's Run key is its own copy: never written");
      c.writes.push(s);
      if (c.blocked) return;
      if (o.platform === "darwin") { c.mac.status = s.openAtLogin ? (c.mac.status === "requires-approval" ? "requires-approval" : "enabled") : "not-registered"; return; }
      assert.ok(!("enabled" in s), "`enabled: undefined` counts as false");
      if (s.openAtLogin) c.run[LOGIN_NAME] = [s.path || EXE].concat(s.args || []).join(" "); else delete c.run[LOGIN_NAME];
      delete c.approved[LOGIN_NAME];
    },
    getLoginItemSettings(s = {}) {
      assert.ok(!store, "and says nothing of the start");
      if (o.platform === "darwin") { c.mac.looks++; return Object.assign({ openAtLogin: c.mac.status === "enabled" }, c.mac.before13 ? {} : { status: c.mac.status }); }
      return { openAtLogin: c.run[LOGIN_NAME] === [s.path || EXE].concat(s.args || []).join(" ") };
    },
    isInApplicationsFolder: () => c.mac.inApps,
  };
  // (c.slow: what the programs asked take, in ms.)
  const execFile = (exe, args, opts, cb) => (c.slow ? (f) => setTimeout(f, c.slow) : setImmediate)(() => {
    if (/TzStart\.exe$/.test(exe)) {
      const step = args[0];
      c.asked.push(step);
      if (c.task === undefined) return cb(null, "{\"ok\":false,\"action\":\"state\",\"state\":\"\",\"error\":\"no package identity\"}");
      if (step === "on" && c.task === "Disabled") c.task = "Enabled";
      if (step === "off" && c.task === "Enabled") c.task = "Disabled";
      return cb(null, JSON.stringify({ ok: true, action: step, state: c.task, error: "" }) + "\r\n");
    }
    assert.match(exe, /^C:\\WINDOWS\\System32\\reg\.exe$/, "Windows' own, by its whole path");
    assert.strictEqual(args[0], "query");
    if (c.regDead) return cb(Object.assign(new Error("spawn EPERM"), { code: "EPERM" }), "");
    const has = { [RUN]: c.run, [APPROVED]: c.approved, [CV]: { SM_GamesName: "Games" } }[args[1]];
    if (c.regRefused || !has || (c.noKeys && args[1] !== CV)) return cb(Object.assign(new Error("ERROR"), { code: 1 }), "", "ERROR: The system was unable to find the specified registry key or value.");
    const kind = has === c.approved ? "REG_BINARY" : "REG_SZ";
    cb(null, `\r\n${args[1].replace("HKCU", "HKEY_CURRENT_USER")}\r\n${Object.entries(has).map(([k, v]) => `    ${k}    ${kind}    ${v}`).join("\r\n")}\r\n\r\n`);
  });
  /** A run of the app: a new start, on what the last one left. (`front`: its window came to the front before the server answered.) */
  c.start = (more = {}) => {
    Object.assign(c, { front: false }, more);
    c.writes = []; c.asked = []; c.logs = [];
    c.s = createLoginStart({
      platform: o.platform, packaged: o.packaged !== false, store, exe: c.exe || EXE, version: c.version, systemRoot: "C:\\WINDOWS", app, execFile,
      autostart: c.autostart, argv: ["/tmp/.mount_TailzuXyZ/tailzu-desktop"].concat(c.argv || []),
      helper: store && o.helper !== "" ? "C:\\Program Files\\WindowsApps\\x\\app\\resources\\TzStart.exe" : "",
      choice: () => c.said, byDefault: () => c.byDefault, hidden: () => c.hidden, load: () => c.kept, save: (v) => { c.kept = v; },
      changed: () => { c.changes++; if (c.told) c.told(); }, refused: () => { c.refusals++; }, log: (l) => c.logs.push(l),
    });
    if (c.front) void c.s.refresh();
    return c.s.atStart();
  };
  /** The switch, as main.js does it: saved first. */
  c.flip = (on) => { c.said = on; return c.s.set(on); };
  return c;
}
const win = (o) => computer(Object.assign({ platform: "win32" }, o));
const storeCopy = (o) => computer(Object.assign({ platform: "win32", store: true, task: "Disabled" }, o));
const mac = (o) => computer(Object.assign({ platform: "darwin" }, o));
const QUOTED = `"${EXE}" --hidden`;
const linux = (t, o) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tz-autostart-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const c = computer(Object.assign({ platform: "linux", exe: "/home/ann/My Apps/Tailzu.AppImage", autostart: path.join(home, ".config", "autostart") }, o));
  c.file = path.join(c.autostart, LOGIN_NAME + ".desktop");
  c.text = () => (fs.existsSync(c.file) ? fs.readFileSync(c.file, "utf8") : null);
  return c;
};

// ---- Windows, the site's copy ---------------------------------------------------------------------------------------
test("Windows: someone who never said starts with the computer from the first run on, written once and in quotes", async () => {
  const c = win();
  await c.start();
  assert.strictEqual(c.run[LOGIN_NAME], QUOTED);
  assert.strictEqual(c.s.shown(), true);
  for (let i = 0; i < 3; i++) { await c.start({ hidden: i > 0 }); assert.deepStrictEqual(c.writes, [], "not written again"); }
  assert.strictEqual(c.s.shown(), true);
  // Before Windows has made either key, too.
  const d = win({ noKeys: true });
  await d.start();
  assert.strictEqual(d.run[LOGIN_NAME], QUOTED);
});

test("Windows: turned off in Windows' own list, it is never written again, whatever the value holds", async () => {
  for (const [what, value, mark] of [
    ["ours", QUOTED, OFF], ["an older build's, no quotes", `${EXE} --hidden`, OFF], ["an older program name", `${OLD} --hidden`, OFF],
    ["another folder", "\"D:\\Apps\\X0 Bot.exe\" --hidden", OFF], ["only the off is left", undefined, OFF], ["the other odd byte", QUOTED, "07000000112233445566D801"],
  ]) {
    for (const said of [undefined, true]) {
      const c = win({ said, run: value ? { [LOGIN_NAME]: value } : {}, approved: { [LOGIN_NAME]: mark } });
      await c.start(); await c.start(); await c.start({ version: "0.4.11" });
      assert.deepStrictEqual(c.writes, [], what);
      assert.strictEqual(c.approved[LOGIN_NAME], mark, what + ": still off");
      assert.strictEqual(c.s.shown(), false, what + ": the switch shows off");
      // And wiped out of the registry later: it said no once.
      delete c.approved[LOGIN_NAME]; delete c.run[LOGIN_NAME];
      await c.start();
      assert.strictEqual(c.run[LOGIN_NAME], undefined, what + ": left out");
    }
  }
});

test("Windows: off in Settings, or a config.json that cannot be read, writes nothing", async () => {
  for (const said of [false, null]) {
    const c = win({ said });
    await c.start(); await c.start();
    assert.deepStrictEqual(c.writes, []);
    assert.strictEqual(c.run[LOGIN_NAME], undefined);
    assert.strictEqual(c.s.shown(), false);
  }
  // `"autoStart": false` written into config.json by hand while it was in the list: taken out, once Windows is not starting its list.
  const c = win({ said: false, run: { [LOGIN_NAME]: QUOTED }, hidden: true });
  await c.start();
  assert.deepStrictEqual(c.writes, []);
  await c.start({ hidden: false });
  assert.strictEqual(c.run[LOGIN_NAME], undefined);
});

test("Windows: taken out by hand after it was put in, it stays out", async () => {
  for (const said of [undefined, true]) {
    const c = win({ said });
    await c.start();
    delete c.run[LOGIN_NAME];
    await c.start(); await c.start({ version: "0.4.99" });
    assert.strictEqual(c.run[LOGIN_NAME], undefined);
    assert.strictEqual(c.s.shown(), false);
  }
});

test("Windows: an older build's value, on, is written again once in quotes and stays on", async () => {
  for (const was of [`${EXE} --hidden`, `${OLD} --hidden`]) {
    const c = win({ said: true, run: { [LOGIN_NAME]: was }, approved: { [LOGIN_NAME]: "060000000000000000000000" }, hidden: true });
    await c.start();
    assert.deepStrictEqual(c.writes, [], "not while Windows is starting its list");
    assert.strictEqual(c.s.shown(), true, "06 is on");
    await c.start({ hidden: false });
    assert.strictEqual(c.run[LOGIN_NAME], QUOTED);
    await c.start();
    assert.deepStrictEqual(c.writes, []);
  }
  // Said yes, and it is not in the list (it never took): put in.
  const c = win({ said: true, byDefault: false });
  await c.start();
  assert.strictEqual(c.run[LOGIN_NAME], QUOTED);
});

test("Windows: the server can say no for those who never said, and what cannot be read is left alone", async () => {
  const c = win({ byDefault: false });
  await c.start();
  assert.strictEqual(c.run[LOGIN_NAME], undefined);
  await c.start({ byDefault: true });
  assert.strictEqual(c.run[LOGIN_NAME], QUOTED, "and yes later");
  for (const o of [{ regDead: true }, { regRefused: true }]) {
    const d = win(o);
    await d.start();
    assert.deepStrictEqual(d.writes, []);
    assert.strictEqual(d.kept, null, "nothing is taken for done");
    await d.start({ regDead: false, regRefused: false });
    assert.strictEqual(d.run[LOGIN_NAME], QUOTED, "the next start that can");
  }
});

test("a computer that will not have it in its list is asked at three starts, not at every one", async () => {
  for (const c of [win({ blocked: true }), mac({ blocked: true })]) {
    let asked = 0;
    for (let i = 0; i < 6; i++) { await c.start({ version: "0.4." + (10 + i) }); asked += c.writes.length; }
    assert.strictEqual(asked, 3);
    assert.strictEqual(c.s.shown(), false);
    // The person's own switch still tries, and the next start keeps what came of it.
    c.blocked = false;
    await c.flip(true);
    assert.strictEqual(c.s.shown(), true);
    await c.start();
    assert.strictEqual(c.s.shown(), true);
  }
  // The second time is the charm.
  const d = win({ blocked: true });
  await d.start(); await d.start({ blocked: false });
  assert.strictEqual(d.run[LOGIN_NAME], QUOTED);
  delete d.run[LOGIN_NAME];
  await d.start();
  assert.strictEqual(d.run[LOGIN_NAME], undefined, "taken out after that, it stays out");
});

test("Windows: the switch writes, takes Windows' off away when turned on, and shows what the list then says", async () => {
  const c = win({ run: { [LOGIN_NAME]: QUOTED }, approved: { [LOGIN_NAME]: OFF } });
  await c.start();
  assert.strictEqual(c.s.shown(), false);
  const on = c.flip(true);
  assert.strictEqual(c.s.shown(), true, "at once");
  await on;
  assert.strictEqual(c.approved[LOGIN_NAME], undefined);
  assert.strictEqual(c.s.shown(), true);
  // Off, on, off, without waiting: in that order.
  c.flip(false); c.flip(true); await c.flip(false);
  assert.strictEqual(c.run[LOGIN_NAME], undefined);
  assert.strictEqual(c.s.shown(), false);
  await c.start(); await c.start({ version: "0.4.12" });
  assert.strictEqual(c.run[LOGIN_NAME], undefined, "and off it stays");
  await c.flip(true);
  assert.strictEqual(c.run[LOGIN_NAME], QUOTED);
  // Turned off in Windows while the app runs: seen the next time it looks, and the tray is told.
  const before = c.changes;
  c.approved[LOGIN_NAME] = OFF;
  await c.s.refresh();
  assert.strictEqual(c.s.shown(), false);
  assert.strictEqual(c.changes, before + 1);
  // The app's files gone: out of the list. A copy put back goes in again, unless it had been turned off.
  c.s.gone();
  assert.strictEqual(c.run[LOGIN_NAME], undefined);
  c.said = undefined;
  await c.start(); await c.start();
  assert.strictEqual(c.run[LOGIN_NAME], undefined, "it was off");
  await c.flip(true);
  c.s.gone(); c.said = undefined;
  assert.strictEqual(c.run[LOGIN_NAME], undefined);
  await c.start();
  assert.strictEqual(c.run[LOGIN_NAME], QUOTED);
});

test("the switch goes where it is put and stays there: what was read before the press, or by an earlier one, is not shown", async () => {
  for (const c of [win({ slow: 5 }), storeCopy({ slow: 5 }), win({ slow: 5, run: { [LOGIN_NAME]: QUOTED } })]) {
    await c.start();
    for (const on of [false, true, false]) {
      const seen = [];
      c.told = () => seen.push(c.s.shown());
      void c.s.refresh();             // the click brings the window to the front…
      await new Promise((r) => setTimeout(r, 1));
      await c.flip(on);               // …and is on the switch
      await c.s.refresh();
      assert.deepStrictEqual(seen, [on]);
    }
    // Pressed again and again while the first is still being written.
    const seen = [];
    c.told = () => seen.push(c.s.shown());
    void c.flip(true); void c.flip(false); await c.flip(true);
    assert.deepStrictEqual(seen, [true, false, true]);
    assert.strictEqual(c.s.shown(), true);
  }
});

// ---- Windows, the Microsoft Store's copy ------------------------------------------------------------------------------
test("the Store: the package's task is turned on once for someone who never said, or who had said yes in an older copy", async () => {
  for (const said of [undefined, true]) {
    const c = storeCopy({ said });
    await c.start();
    assert.strictEqual(c.task, "Enabled");
    assert.strictEqual(c.s.shown(), true);
    await c.start({ hidden: true });
    assert.deepStrictEqual(c.asked, ["state"], "only read from then on");
    c.task = "Disabled";
    await c.start({ hidden: false, version: "0.4.11" });
    assert.strictEqual(c.task, "Disabled", "and not a second time");
  }
});

test("the Store: a no is left alone, and the switch says where only the person can turn it on", async () => {
  for (const [task, said, shows] of [["DisabledByUser", undefined, false], ["DisabledByPolicy", true, false], ["EnabledByPolicy", undefined, true], ["Disabled", false, false], ["Enabled", false, true]]) {
    const c = storeCopy({ task, said });
    await c.start(); await c.start();
    assert.deepStrictEqual(c.asked, ["state"], task);
    assert.strictEqual(c.task, task);
    assert.strictEqual(c.s.shown(), shows, task + ": as Windows has it");
  }
  const c = storeCopy({ task: "DisabledByUser" });
  await c.start();
  await c.flip(true);
  assert.strictEqual(c.task, "DisabledByUser");
  assert.strictEqual(c.s.shown(), false, "not shown as on");
  assert.strictEqual(c.refusals, 1);
  const d = storeCopy();
  await d.start(); await d.flip(false);
  assert.strictEqual(d.task, "Disabled");
  await d.start();
  assert.strictEqual(d.task, "Disabled");
  assert.strictEqual(d.refusals, 0);
});

test("the Store: beside the site's copy it has its own place; a no said to that one in Windows' list comes over with its files", async () => {
  // The first launch brings over the site's copy's config.json and desktop-state.json, what it remembers of the Run key with it.
  for (const said of [undefined, true]) {
    const c = storeCopy({ said, run: { [LOGIN_NAME]: QUOTED }, kept: { where: "run", on: true, version: "0.4.9" } });
    await c.start();
    assert.strictEqual(c.task, "Enabled");
    const d = storeCopy({ said, kept: { where: "run", on: false, version: "0.4.9" } });
    await d.start(); await d.start(); await d.start({ version: "0.4.11" });
    assert.strictEqual(d.task, "Disabled", "turned off there, it is not turned on here");
    assert.strictEqual(d.s.shown(), false);
    await d.flip(true);
    assert.strictEqual(d.task, "Enabled", "until the switch says so");
    // Not a no: the site's copy could not get into the list.
    const e = storeCopy({ said, kept: { where: "run", on: false, version: "0.4.9", tried: 2 } });
    await e.start();
    assert.strictEqual(e.task, "Enabled");
  }
});

test("the Store: no answer from the helper changes nothing and is not taken for off", async () => {
  const c = storeCopy({ task: undefined, said: true });
  await c.start();
  assert.strictEqual(c.s.shown(), true, "what was asked");
  assert.strictEqual(c.kept, null);
  await c.start({ task: "Disabled" });
  assert.strictEqual(c.task, "Enabled", "the next start that can");
  const d = storeCopy({ helper: "", said: true });
  await d.start();
  await d.flip(false);
  assert.strictEqual(d.s.shown(), false);
  assert.deepStrictEqual(d.asked, []);
});

// ---- a Mac ------------------------------------------------------------------------------------------------------------
test("a Mac: a login item made once; switched off or taken out in System Settings, it is left so", async () => {
  for (const before13 of [false, true]) {
    const c = mac({ mac: { before13 } });
    await c.start();
    assert.strictEqual(c.mac.status, "enabled");
    assert.strictEqual(c.s.shown(), true);
    await c.start({ hidden: true });
    assert.deepStrictEqual(c.writes, []);
    c.mac.status = "not-found";      // the minus button
    await c.start({ hidden: false }); await c.start({ version: "0.4.11" }); await c.start({ version: "0.4.12" });
    assert.strictEqual(c.mac.status, "not-found");
    assert.strictEqual(c.s.shown(), false);
  }
  const c = mac({ mac: { status: "requires-approval" }, said: true });
  await c.start();
  assert.deepStrictEqual(c.writes, []);
  assert.strictEqual(c.s.shown(), false);
  await c.flip(true);
  assert.strictEqual(c.refusals, 1, "only System Settings can");
});

test("a Mac: a copy outside Applications does not even look, and goes in once it is moved there", async () => {
  const c = mac({ mac: { inApps: false } });
  await c.start();
  assert.strictEqual(c.mac.looks, 0);
  assert.deepStrictEqual(c.writes, []);
  assert.strictEqual(c.kept, null);
  c.mac.inApps = true;
  await c.start();
  assert.strictEqual(c.mac.status, "enabled");
  // Turned on by the person, it may be anywhere.
  const d = mac({ mac: { inApps: false } });
  await d.start(); await d.flip(true);
  assert.strictEqual(d.mac.status, "enabled");
  assert.strictEqual(d.s.shown(), true);
});

test("a Mac: an item lost with an update is put back, one the person took out before it is not", async () => {
  const c = mac();
  await c.start();
  c.mac.status = "not-found";
  await c.start({ version: "0.4.11", front: true });
  assert.strictEqual(c.mac.status, "enabled");
  c.mac.status = "not-found";
  await c.start();                    // seen gone by the version that made it
  await c.start({ version: "0.4.12" });
  assert.strictEqual(c.mac.status, "not-found");
});

// ---- Linux --------------------------------------------------------------------------------------------------------------
test("Linux: a file in the autostart folder, made once; switched off or deleted there, it is left so", async (t) => {
  const c = linux(t);
  await c.start();
  assert.strictEqual(c.text(), "[Desktop Entry]\nType=Application\nName=X0 Bot\nExec=\"/home/ann/My Apps/Tailzu.AppImage\" --hidden\nTryExec=/home/ann/My Apps/Tailzu.AppImage\nTerminal=false\n");
  assert.strictEqual(c.s.shown(), true);
  // KDE's settings and Xfce's write the first, GNOME's the second; each writes the file again its own way.
  for (const off of ["Hidden=true", "X-GNOME-Autostart-enabled=false", " \n[Desktop Action x]\nHidden=false\n"].map((l, i) => (i < 2 ? c.text() + l + "\n" : c.text().replace("Type=", "Hidden = true\r\nType=") + l))) {
    for (const said of [undefined, true]) {
      fs.writeFileSync(c.file, off);
      await c.start({ said }); await c.start({ said, version: "0.4.11", exe: "/opt/other/Tailzu.AppImage" });
      assert.strictEqual(c.text(), off, "still off");
      assert.strictEqual(c.s.shown(), false);
    }
  }
  fs.rmSync(c.file);
  await c.start(); await c.start();
  assert.strictEqual(c.text(), null, "and deleted later, still out");
  await c.flip(true);
  assert.match(c.text(), /^Exec=/m);
  await c.flip(false);
  assert.strictEqual(c.text(), null);
  await c.start();
  assert.strictEqual(c.text(), null);
  assert.strictEqual(c.refusals, 0);
  // A folder that cannot be written is no reason to stop.
  const d = linux(t);
  fs.mkdirSync(path.dirname(d.autostart), { recursive: true });
  fs.writeFileSync(d.autostart, "");
  await d.start();
  assert.strictEqual(d.s.shown(), false);
});

test("Linux: an AppImage that was moved is found again, with what it needs to start; the person's own additions stay", async (t) => {
  const c = linux(t);
  await c.start();
  await c.start({ exe: "/home/ann/Apps/Tailzu.AppImage", hidden: true });
  assert.match(c.text(), /My Apps/, "not while the desktop is starting its list");
  await c.start({ hidden: false, argv: ["--no-sandbox", "--hidden", "--ozone-platform=x11", "--inspect=9229", "tulmi://home"] });
  assert.match(c.text(), /^Exec="\/home\/ann\/Apps\/Tailzu\.AppImage" --no-sandbox --ozone-platform=x11 --hidden$/m, "as this run was started, and nothing else of it");
  assert.match(c.text(), /^TryExec=\/home\/ann\/Apps\/Tailzu\.AppImage$/m);
  const mine = c.text().replace("Exec=\"", "Exec=env GDK_SCALE=2 \"") + "X-GNOME-Autostart-Delay=10\n";
  fs.writeFileSync(c.file, mine);
  await c.start({ argv: ["--no-sandbox"] }); await c.start({ argv: [] });
  assert.strictEqual(c.text(), mine);
  // Its program out of reach for a moment (an AppImage unpacked to run, and cleaned away) takes nothing out.
  c.s.gone();
  assert.strictEqual(c.text(), mine);
});

test("Linux: any path is written as the specification has it", async (t) => {
  const c = linux(t, { exe: "/home/ann/100% \"$HOME\" `x`\\y/Tailzu.AppImage" });
  await c.start();
  const line = (k) => new RegExp(`^${k}=(.*)$`, "m").exec(c.text())[1];
  // Read as a desktop reads it: the escapes of every value first, then Exec's quotes, then its percent signs.
  const value = (k) => line(k).replace(/\\\\/g, "\\");
  assert.strictEqual(value("TryExec"), c.exe);
  assert.strictEqual(/^"((?:\\.|[^"\\])*)" --hidden$/.exec(value("Exec"))[1].replace(/\\(.)/g, "$1").replace(/%%/g, "%"), c.exe);
  await c.start();
  assert.strictEqual(c.s.shown(), true);
});

// ---- the rest ---------------------------------------------------------------------------------------------------------
test("a run from source has no list: the switch keeps what was asked, and nothing is written", async () => {
  for (const o of [{ platform: "linux", packaged: false }, { platform: "win32", packaged: false }, { platform: "darwin", packaged: false }]) {
    const c = computer(o);
    await c.start();
    assert.strictEqual(c.s.shown(), false);
    await c.flip(true);
    assert.strictEqual(c.s.shown(), true);
    assert.deepStrictEqual(c.writes, []);
    assert.strictEqual(c.kept, null);
    assert.strictEqual(c.refusals, 0);
  }
});

test("a list that throws is no reason to stop, and the switch still answers", async () => {
  const c = win();
  await c.start();
  c.s = createLoginStart({
    platform: "win32", packaged: true, store: false, exe: EXE, version: "1", app: { setLoginItemSettings() { throw new Error("locked down"); }, getLoginItemSettings() { throw new Error("locked down"); } },
    execFile: () => { throw new Error("no processes here"); }, choice: () => c.said, byDefault: () => true, hidden: () => false, load: () => null, save() { throw new Error("read-only"); },
  });
  await c.s.atStart(); await c.flip(true); await c.s.refresh();
  assert.strictEqual(c.s.shown(), true);
});

test("the names agree: the app, its installer, the package's task and the program it starts", () => {
  const root = path.join(__dirname, "..", "..");
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const build = JSON.parse(read("package.json")).build;
  assert.strictEqual(LOGIN_NAME, build.appId);
  assert.match(read("build/installer.nsh"), /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "\$\{APP_ID\}"/);
  const task = read(build.appx.customExtensionsPath), cs = read("native/TzStart.cs");
  assert.strictEqual(build.appx.addAutoLaunchExtension, false, "electron-builder's own task would be a second one");
  assert.match(task, /Category="windows\.startupTask" Executable="app\\resources\\TzStart\.exe" EntryPoint="Windows\.FullTrustApplication"/);
  assert.ok(build.win.extraResources.some((r) => r.to === "TzStart.exe" && r.from === "build/TzStart.exe"));
  assert.match(task, /Enabled="false"/, "turned on by the app, so a no said in an older copy holds");
  assert.strictEqual(/TaskId = "([^"]+)"/.exec(cs)[1], /TaskId="([^"]+)"/.exec(task)[1]);
  assert.strictEqual(/App = "([^"]+)"/.exec(cs)[1], build.productName + ".exe");
  assert.match(cs, /ProcessStartInfo\(app, "--hidden"\)/);
});
