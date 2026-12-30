// One X0 Bot at a time on a Windows computer with both copies (oneCopy.js): the site's and the Store's, on real sockets, and then
// main.js run whole twice at once (testkit.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { createOneCopy } = require("./oneCopy.js");
const { mainProcess } = require("./testkit.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end && !f();) await sleep(5); return f(); };

/** A computer: its pipes, and the copies on it. */
function computer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tz-one-")), up = [];
  t.after(() => { for (const c of up) c.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const address = (kind) => path.join(dir, kind);
  /** A copy: `o` what is true of it. It runs until it leaves (its pipe goes with it). */
  const copy = (kind, o = {}) => {
    const c = Object.assign({ kind, hand: false, signedIn: true, openedAt: 0, busy: "", left: false, logs: [] }, o);
    const one = createOneCopy({
      kind, address, byHand: () => c.hand, card: () => ({ signedIn: c.signedIn, openedAt: c.openedAt }), inUse: async () => c.busy,
      leave: () => { c.left = true; setTimeout(() => c.stop(), c.takes || 5); }, log: (l) => c.logs.push(l), answerMs: 300, goneMs: 400,
    });
    up.push(c);
    c.stop = () => one.stop();
    c.start = async (look) => { if (await one.start(look)) { c.left = true; c.stop(); } return c; };
    return c;
  };
  return { copy, address, dir };
}
const PAIRS = [["site", "store"], ["store", "site"]];

test("alone on the computer, a copy starts at once, and hears nobody", async (t) => {
  for (const hand of [true, false]) {
    const c = computer(t).copy("site", { hand });
    const at = Date.now();
    await c.start();
    assert.ok(Date.now() - at < 150);
    assert.strictEqual(c.left, false);
    assert.deepStrictEqual(c.logs, []);
  }
});

test("both started with the computer: one stays, the one they use, whichever was first or both at once", async (t) => {
  // What is true of the site's copy and of the Store's, and which stays.
  for (const [site, store, stays] of [
    [{ signedIn: true }, { signedIn: false, openedAt: 9 }, "site"], [{ signedIn: false, openedAt: 9 }, { signedIn: true }, "store"],
    [{ openedAt: 9 }, { openedAt: 5 }, "site"], [{ openedAt: 5 }, { openedAt: 9 }, "store"], [{}, {}, "store"], [{ openedAt: undefined }, { openedAt: "x" }, "store"],
  ]) {
    for (const order of ["site first", "store first", "at once"]) {
      const pc = computer(t), a = pc.copy("site", site), b = pc.copy("store", store);
      if (order === "at once") await Promise.all([a.start(), b.start()]);
      else for (const c of order === "site first" ? [a, b] : [b, a]) await c.start();
      await until(() => a.left || b.left);
      await sleep(20);
      assert.deepStrictEqual([a.left, b.left], [stays !== "site", stays !== "store"], `${JSON.stringify([site, store])} ${order}`);
    }
  }
});

test("the one they opened, or are using, is never sent away by one the computer started", async (t) => {
  for (const [here, comes] of PAIRS) {
    for (const o of [{ hand: true }, { busy: "dictation" }, { busy: "window" }]) {
      const pc = computer(t), a = pc.copy(here, Object.assign({ signedIn: false }, o)), b = pc.copy(comes, { openedAt: 9 });
      await a.start(); await b.start();
      assert.deepStrictEqual([a.left, b.left], [false, true], JSON.stringify(o));
      assert.match(b.logs.join(), /one Blip is enough/);
    }
  }
});

test("opened by hand, the other one makes way first, unless it is in use; two opened at once both stay", async (t) => {
  for (const [here, comes] of PAIRS) {
    // Started with the computer, or opened earlier and its window put away since.
    for (const hand of [false, true]) {
      const pc = computer(t), a = pc.copy(here, { hand, openedAt: 9, takes: 60 }), b = pc.copy(comes, { hand: true, signedIn: false });
      await a.start();
      const at = Date.now();
      await b.start();
      assert.deepStrictEqual([a.left, b.left], [true, false]);
      assert.ok(Date.now() - at >= 55, "once it is gone, not before");
      assert.match(a.logs.join(), /was opened: this one makes way/);
      assert.match(b.logs.join(), /made way/);
    }
    for (const busy of ["window", "notes", "typing"]) {
      const pc = computer(t), a = pc.copy(here, { busy }), b = pc.copy(comes, { hand: true });
      await a.start(); await b.start();
      assert.deepStrictEqual([a.left, b.left], [false, false], busy);
    }
  }
  const pc = computer(t), a = pc.copy("site", { hand: true }), b = pc.copy("store", { hand: true });
  await Promise.all([a.start(), b.start()]);
  await sleep(50);
  assert.deepStrictEqual([a.left, b.left], [false, false]);
});

test("one opened by hand while the computer is starting the other: the opened one stays, whatever the other is", async (t) => {
  for (const [one, two] of PAIRS) {
    for (let i = 0; i < 5; i++) {
      const pc = computer(t), a = pc.copy(one, { hand: true, signedIn: false }), b = pc.copy(two, { openedAt: 9 });
      await Promise.all(i % 2 ? [a.start(), b.start()] : [b.start(), a.start()]);
      await until(() => b.left);
      assert.deepStrictEqual([a.left, b.left], [false, true]);
    }
  }
});

test("no answer, half an answer, or something that is not X0 Bot at the other's pipe: this copy comes up all the same", async (t) => {
  for (const says of [null, "", "min", "{}\n", "yours\n", "x".repeat(9000)]) {
    for (const hand of [true, false]) {
      const pc = computer(t), a = pc.copy("site", { hand });
      const ends = [], s = net.createServer((c) => { ends.push(c); c.on("error", () => {}); if (says) c.write(says); });
      await new Promise((r) => s.listen(pc.address("store"), r));
      t.after(() => { for (const c of ends) c.destroy(); s.close(); });
      const at = Date.now();
      await a.start();
      assert.strictEqual(a.left, false, String(says).slice(0, 9));
      assert.ok(Date.now() - at < 900, "and not long after");
    }
  }
  // Garbage at this copy's own pipe moves nothing either.
  const pc = computer(t), a = pc.copy("store");
  await a.start();
  for (const said of ["x".repeat(9000), "{\n", "null\n", "{\"kind\":\"store\",\"byHand\":true}\n", "{\"kind\":\"other\"}\n", "{\"byHand\":true}\n"]) {
    const s = net.connect(pc.address("store"));
    let back = "";
    s.on("error", () => {}); s.on("data", (d) => { back += d; });
    s.write(said);
    await new Promise((r) => s.on("close", r));
    assert.strictEqual(back, "");
  }
  assert.strictEqual(a.left, false);
});

test("after an update's own restart a copy leaves things as they are, and can still be asked", async (t) => {
  const pc = computer(t), a = pc.copy("store", { hand: true }), b = pc.copy("site", { hand: true });
  await a.start(); await b.start(false);
  assert.deepStrictEqual([a.left, b.left], [false, false]);
  a.stop();
  const again = pc.copy("store", { hand: true });
  await again.start();
  assert.deepStrictEqual([again.left, b.left], [false, true]);
});

// ---- main.js whole, both copies on one computer ----------------------------------------------------------------------------
const PILL = "src/dictation/pill/pill.html", APP = "src/app/app.html";
function pcWithBoth(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tz-both-")), up = [];
  t.after(() => { for (const p of up) p.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const pipes = path.join(dir, "p"); fs.mkdirSync(pipes);
  /** A copy started: `args` as Windows gives them. */
  return (kind, args = [], o = {}) => {
    const p = mainProcess(Object.assign({ hook: true, pipes }, o, {
      process: { platform: "win32", execPath: process.execPath, argv: [process.execPath].concat(args), windowsStore: kind === "store" ? true : undefined, resourcesPath: dir },
      // (Closed when it quits, as a process is.)
      app: { quit: () => { p.quit = true; setTimeout(() => { p.app.emit("before-quit", { preventDefault() {} }); p.app.emit("will-quit"); for (const w of p.windows) { w.destroyed = true; } }, 5); } },
    }));
    up.push(p);
    p.blip = () => !p.quit && !!p.win(PILL) && p.win(PILL).isVisible();
    p.log = () => { try { return fs.readFileSync(path.join(p.dir, "start.log"), "utf8"); } catch { return ""; } };
    return p;
  };
}

test("Windows starts both copies: one Blip on the screen, and one press of the key is one dictation", async (t) => {
  for (const order of [["site", "store"], ["store", "site"]]) {
    const start = pcWithBoth(t);
    const [a, b] = order.map((k) => start(k, ["--hidden"]));
    await Promise.all([a.ready(), b.ready()]);
    await until(() => a.quit || b.quit);
    assert.ok(await until(() => a.blip() !== b.blip()), "one Blip");
    const here = a.blip() ? a : b, gone = a.blip() ? b : a;
    assert.strictEqual(here, order[0] === "store" ? a : b, "the Store's, with nothing to choose between them");
    assert.ok(gone.quit && !here.quit);
    assert.strictEqual(gone.win(APP), undefined);
    for (const p of [a, b]) if (!p.quit) p.key("CtrlRight", "down");
    assert.ok(await until(() => here.sessions().length === 1));
    assert.strictEqual(gone.sessions().length, 0);
  }
});

test("the copy the person opens is the one they get, and the one the computer had started is gone first", async (t) => {
  for (const [first, opened] of PAIRS) {
    const start = pcWithBoth(t);
    const a = start(first, ["--hidden"]);
    await a.ready();
    assert.ok(await until(a.blip));
    const b = start(opened);
    await until(() => b.win(APP));
    assert.ok(a.quit, "before its window came");
    assert.ok(b.win(APP) && !b.quit);
    assert.match(a.log(), /was opened: this one makes way/);
    // The person has its window on the screen: the other one, opened too, is a second X0 Bot, as it always was.
    const c = start(first);
    await until(() => c.win(APP));
    assert.ok(!b.quit && !c.quit);
    assert.match(c.log(), /is open too/);
  }
});
