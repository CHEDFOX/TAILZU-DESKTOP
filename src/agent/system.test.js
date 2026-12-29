"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { createSystem, commandsFor, ACTS } = require("./system.js");

const line = (w) => `${w.cmd} ${w.args.join(" ")}`;

test("every act has a way on every system, but the two done by the app itself", () => {
  for (const p of ["win32", "darwin", "linux"]) for (const act of ACTS) {
    if (act === "cancel" || act === "screenshot") continue;
    const ways = commandsFor(act, 40, p, { SystemRoot: "C:\\Windows" });
    assert.ok(ways.length, `${p} ${act}`);
    for (const w of ways) assert.ok(w.cmd && w.args.every((a) => typeof a === "string"), `${p} ${act}`);
  }
});

test("Windows is shut down by its own program, by its whole path, at once and never by force", () => {
  for (const [act, sw] of [["shutdown", "/s"], ["restart", "/r"], ["signout", "/l"], ["hibernate", "/h"]]) {
    const [w] = commandsFor(act, null, "win32", { SystemRoot: "D:\\Win" });
    assert.strictEqual(w.cmd, "D:\\Win\\System32\\shutdown.exe");
    assert.strictEqual(w.args[0], sw);
    assert.ok(!w.args.includes("/f"));
    if (w.args.includes("/t")) assert.strictEqual(w.args[w.args.indexOf("/t") + 1], "0");
  }
});

test("a level is a whole number from 0 to 100, whatever came", () => {
  for (const [v, want] of [[40, "40%"], [400, "100%"], [-3, "0%"], ["55; rm -rf /", "50%"], [null, "50%"]]) assert.strictEqual(commandsFor("volume", v, "linux")[0].args.at(-1), want, String(v));
  assert.match(line(commandsFor("volume", 0, "win32")[0]), /Set\(0\)[\s\S]*Mute\(\$true\)/);
});

function rig(o = {}) {
  const ran = [], set = [];
  const sys = createSystem({
    platform: o.platform || "linux",
    execFile: (cmd, args, _opts, cb) => { ran.push(cmd); cb((o.fails || []).includes(cmd) ? Object.assign(new Error("x"), { code: "ENOENT" }) : null); },
    timers: { set: (fn, ms) => { const t = { fn, ms }; set.push(t); return t; }, clear: (t) => { t.cleared = true; } },
    screenshot: o.screenshot,
  });
  return { sys, ran, set };
}

test("the next way is tried when one is not there; with none left it says so", async () => {
  const r = rig({ fails: ["wpctl"] });
  assert.deepStrictEqual(await r.sys.run("volume", 30), { ok: true, note: "done" });
  assert.deepStrictEqual(r.ran, ["wpctl", "pactl"]);
  const none = rig({ fails: ["brightnessctl"] });
  assert.deepStrictEqual(await none.sys.run("brightness", 30), { ok: false, error: "not on this computer" });
});

test("one that waited is announced first and can be stopped; one long overdue is left", async () => {
  const set = [], ran = [], warned = [];
  let t = 0;
  const sys = createSystem({ platform: "win32", env: { SystemRoot: "C:\\W" }, now: () => t, execFile: (cmd, a, _o, cb) => { ran.push(a.join(" ")); cb(null); },
    timers: { set: (fn, ms) => { set.push({ fn, ms }); return set.length - 1; }, clear: (i) => { set[i].cleared = true; } }, warn: (act, ms, stop) => warned.push({ act, ms, stop }) });
  await sys.run("shutdown", null, 600);
  assert.strictEqual(set[0].ms, 590000);
  t = 590000; set[0].fn();
  assert.deepStrictEqual([warned[0].act, warned[0].ms, ran.length], ["shutdown", 10000, 0]);
  t = 600000; set[1].fn();
  await new Promise((d) => setImmediate(d));
  assert.deepStrictEqual(ran, ["/s /t 0"]);
  await sys.run("restart", null, 600);
  t += 590000; set[2].fn(); warned[1].stop();
  assert.strictEqual(set[3].cleared, true);
  assert.deepStrictEqual(sys.waiting(), []);
  await sys.run("restart", null, 600);
  t += 3 * 3600 * 1000; set[4].fn();
  await new Promise((d) => setImmediate(d));
  assert.strictEqual(ran.length, 1, "the computer slept through it");
  assert.strictEqual(warned.length, 2);
});

test("in ten minutes waits ten minutes, one of a kind, and cancel calls it off", async () => {
  const r = rig();
  await r.sys.run("shutdown", null, 3600);
  assert.match((await r.sys.run("shutdown", null, 600)).note, /in 600 seconds/);
  assert.deepStrictEqual(r.ran, []);
  assert.strictEqual(r.set[0].cleared, true, "the hour is replaced");
  assert.strictEqual(r.set[1].ms, 600000);
  assert.strictEqual((await r.sys.run("cancel")).note, "called off");
  assert.strictEqual(r.set[1].cleared, true);
  assert.strictEqual((await r.sys.run("cancel")).note, "nothing was waiting");
  await r.sys.run("lock", null, 5);
  r.set[2].fn();
  await new Promise((d) => setImmediate(d));
  assert.deepStrictEqual(r.ran, ["loginctl"]);
});

test("a screenshot is the app's own; what is not an act is refused", async () => {
  assert.deepStrictEqual(await rig({ screenshot: async () => "Shot.png" }).sys.run("screenshot"), { ok: true, note: "saved as Shot.png" });
  assert.strictEqual((await rig({ screenshot: async () => { throw new Error("no"); } }).sys.run("screenshot")).ok, false);
  const r = rig();
  for (const a of ["format", "", undefined, "constructor"]) assert.strictEqual((await r.sys.run(a)).ok, false);
  assert.deepStrictEqual(r.ran, []);
  assert.strictEqual(r.sys.ends("shutdown"), true);
  assert.strictEqual(r.sys.ends("shutdown", 60), false);
  assert.strictEqual(r.sys.ends("volume"), false);
});
