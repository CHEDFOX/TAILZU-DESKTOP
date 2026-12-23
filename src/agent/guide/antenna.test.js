// node --test
// The whole Blip's antenna and the card that hangs from it (body.js, messages.js, shared/blip.js hold), as the card's own
// window draws them: the real page's scripts, in the page's order, on a clock the test turns. On Windows the window is cut
// to the parts the page sends (companionShape), so what is drawn outside them is not there to be seen.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const W = 380, H = 760, FRAME = 1000 / 60;

/** A canvas that draws nothing: numbers in, nothing out. */
function blankCanvas() {
  return new Proxy({}, {
    get: (t, k) => k in t ? t[k]
      : k === "getImageData" ? (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(0, w * h * 4)) })
      : /^create\w+Gradient$/.test(String(k)) ? () => ({ addColorStop() {} })
      : k === "measureText" ? () => ({ width: 40 }) : () => {},
    set: (t, k, v) => { t[k] = v; return true; },
  });
}
function el(id) {
  const on = new Set();
  return {
    id, style: { setProperty() {} }, dataset: {}, hidden: false, textContent: "", clientWidth: 312, clientHeight: 30, offsetWidth: 348, offsetHeight: 170, offsetTop: 0, scrollTop: 0, scrollHeight: 0, children: [],
    classList: { add: (c) => on.add(c), remove: (c) => on.delete(c), contains: (c) => on.has(c), toggle: (c, v) => ((v === undefined ? !on.has(c) : v) ? on.add(c) : on.delete(c)) },
    addEventListener() {}, appendChild(c) { this.children.push(c); return c; }, append() {}, remove() {}, replaceChildren() {}, insertBefore() {}, setAttribute() {}, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], contains: () => false, getContext: blankCanvas, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  };
}

/** The card's window as ask.js opens it, with `flags` over the app's own numbers. frames(n) draws n of them, 60 a second. */
function cardWindow(flags) {
  let clock = 1000, queue = [];
  const els = {}, sent = [], get = (id) => els[id] || (els[id] = el(id));
  let tell = () => {};
  const noop = () => {};
  const g = {
    console, Promise, JSON, Object, Array, String, Number, Math: Object.create(Math, Object.getOwnPropertyDescriptors(Math)), Date, RegExp, Error, Set, Map, Proxy, Float32Array, Float64Array, Uint8Array, Uint8ClampedArray, URLSearchParams,
    isFinite, parseFloat, parseInt, performance: { now: () => clock }, clearInterval: noop, clearTimeout: noop,
    // Its timers run on the same clock, between the frames.
    setTimeout: (f, ms) => { queue.push({ at: clock + (ms || 0), f }); return queue.length; },
    setInterval: (f, ms) => { queue.push({ at: clock + ms, f, every: ms }); return queue.length; },
    location: { search: "?layer=card" }, innerWidth: W, innerHeight: H, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop }), addEventListener: noop,
    requestAnimationFrame: (f) => { g.__frame = f; return 1; }, cancelAnimationFrame: noop,
    ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} }, localStorage: { getItem: () => null, setItem: noop },
    document: { documentElement: el("html"), body: el("body"), getElementById: get, createElement: () => el(""), createTextNode: (t) => ({ textContent: t }), addEventListener: noop, elementFromPoint: () => null },
    tailzuGuide: { onGuide: (f) => { tell = f; }, mouse: noop, companionShape: (r) => sent.push({ at: clock, r }), openCard: noop, voiceState: noop },
  };
  g.window = g; g.globalThis = g;
  // Chance, the same every run.
  let seed = 7; g.Math.random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const ctx = vm.createContext(g);
  const html = fs.readFileSync(path.join(__dirname, "guide.html"), "utf8");
  for (const m of html.matchAll(/<script src="([^"]+)"/g)) if (!/demo\.js$/.test(m[1])) vm.runInContext(fs.readFileSync(path.join(__dirname, m[1]), "utf8"), ctx, { filename: m[1] });
  const run = (code) => vm.runInContext(code, ctx);
  run(`K.setKnobs({ labels: {}, flags: ${JSON.stringify(Object.assign({ "bots.app": true }, flags))} })`);
  // Drawn in big dots, so it is quick: where everything is does not depend on them.
  run("{ const p = bodyPerformer(), cell = p.cell; cell(14); p.cell = () => {}; }");
  // The card's box on the page is where the page's own frame put it (its transform).
  get("card").getBoundingClientRect = () => { const v = run("({ v: visible(LIFE) })").v; return v ? { left: v.left, top: v.top, right: v.right, bottom: v.bottom, width: v.width, height: v.height } : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; };
  const step = (ms) => {
    const next = clock + (ms || FRAME);
    for (;;) {
      const due = queue.filter((x) => x.at <= next).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock = Math.max(clock, due.at);
      if (due.every) due.at += due.every; else queue = queue.filter((x) => x !== due);
      due.f();
    }
    clock = next;
    const f = g.__frame; g.__frame = null; if (f) f();
    return run("({ ball: BODY.ball, plug: BODY.plug, x: BODY.x, H: BODY.H, k: LIFE.tether, dir: BODY.lines.length ? 1 : 0, line: BODY.lines.length ? BODY.lines[BODY.lines.length - 1].p : null, move: bodyPerf ? bodyPerf.name : '', card: card.classList.contains('on') ? { l: VIS.left, r: VIS.right, t: VIS.top, b: VIS.bottom } : null })");
  };
  return { run, sent, step, tell: (m) => tell(m), frames: (n, each, ms) => { for (let i = 0; i < n; i++) { const s = step(ms); if (each) each(s, i); } }, shapeAt: (at) => { let r = null; for (const s of sent) if (s.at <= at) r = s.r; return r; }, now: () => clock };
}

/** Points along the drawn line. */
const along = ([a, b, c, d]) => Array.from({ length: 41 }, (_, i) => { const u = i / 40, v = 1 - u; return [0, 1].map((n) => v * v * v * a[n] + 3 * v * v * u * b[n] + 3 * v * u * u * c[n] + u * u * u * d[n]); });
const inside = (p, parts) => parts.some((r) => p[0] >= r.x && p[0] <= r.x + r.w && p[1] >= r.y && p[1] <= r.y + r.h);

/** Everything a question does with the card up, each for `secs`: `each(state, name)` on every frame of it. */
function question(page, secs, each, ms) {
  page.tell({ type: "show", state: "listening", app: "Notepad" });
  page.frames(90);
  if (ms) page.frames(3, null, ms);
  const parts = { listening: "", thinking: "setState('thinking')", speaking: "setState('showing'); blipSpeaking = true", waiting: "blipSpeaking = false" };
  for (const [name, code] of Object.entries(parts)) { if (code) page.run(code); page.frames(Math.round(secs * 1000 / (ms || FRAME)), (s) => each(s, name), ms); }
}

test("the antenna is one line from his ball to the card, and all of it is in the window's shape, wherever he walks", () => {
  const page = cardWindow();
  let furthest = 0, n = 0;
  question(page, 30, (s, name) => {
    assert.ok(s.line && s.card, `${name}: there is a line and a card`);
    n++; furthest = Math.max(furthest, Math.abs(s.x));
    assert.ok(Math.hypot(s.line[0][0] - s.ball[0], s.line[0][1] - s.ball[1]) < .01, `${name}: it starts at his antenna's ball`);
    const end = s.line[3];
    assert.ok(end[0] >= s.card.l + 39 && end[0] <= s.card.r - 39 && end[1] < s.card.b && end[1] > s.card.b - 30, `${name}: it ends in the card`);
    // As the screen has it: the window cut to the parts sent now, and to the parts sent up to two frames ago.
    for (const late of [0, 2]) {
      const shape = page.shapeAt(page.now() - late * FRAME);
      for (const p of along(s.line)) assert.ok(inside([p[0] - 3, p[1]], shape) && inside([p[0] + 3, p[1]], shape), `${name} (${s.move}): ${p.map(Math.round)} is cut off by ${JSON.stringify(shape)}, ${late} frames late`);
    }
  });
  assert.ok(n > 7000 && furthest > 60, `he walked (${Math.round(furthest)} px aside)`);
});

test("on a computer slow with its frames it is not cut out between them", () => {
  // The shape is sent by a timer too (messages.js), with nothing new drawn: what is on the screen then is still the last frame.
  const page = cardWindow(), slow = 400;
  let was = null, n = 0;
  question(page, 12, (s, name) => {
    if (was) for (const sent of page.sent.filter((x) => x.at > page.now() - slow && x.at < page.now())) {
      for (const p of along(was.line)) assert.ok(inside(p, sent.r), `${name}: ${p.map(Math.round)}, still on the screen, is cut out by ${JSON.stringify(sent.r)}`);
      n++;
    }
    was = s;
  }, slow);
  assert.ok(n > 5, `the shape was sent between frames (${n} times)`);
});

test("it moves with him in one flow: no jump of its end from one frame to the next, and it stands over him", () => {
  const page = cardWindow();
  let prev = null, worst = 0, where = "", aside = 0;
  question(page, 40, (s, name) => {
    if (prev) for (const i of [0, 3]) {
      const d = Math.hypot(s.line[i][0] - prev.line[i][0], s.line[i][1] - prev.line[i][1]);
      if (d > worst) { worst = d; where = `${name}, ${s.move}`; }
    }
    prev = s;
    aside = Math.max(aside, Math.abs(s.line[3][0] - s.line[0][0]));
  });
  assert.ok(worst < 7, `its biggest step is ${worst.toFixed(1)} px (${where})`);
  assert.ok(aside < 45, `the card's end is never far aside of his ball (${Math.round(aside)} px)`);
});

test("it leaves the ball the way his antenna runs into it, and goes into the card from straight below", () => {
  const page = cardWindow();
  question(page, 8, (s, name) => {
    const [a, b, c, d] = s.line;
    assert.ok(b[1] < a[1], `${name}: up out of the ball`);
    assert.ok(Math.abs(b[0] - a[0]) < Math.abs(b[1] - a[1]), `${name}: more up than aside`);
    assert.ok(Math.abs(c[0] - d[0]) < .01 && c[1] > d[1], `${name}: straight up into the card`);
  });
});

test("the card folding away is still there to be seen, and his antenna with it", () => {
  const page = cardWindow();
  question(page, 4, () => {});
  page.tell({ type: "hide" });
  let seen = 0;
  page.frames(24, (s) => {
    if (!s.line || !s.card || s.k < .05) return;
    const shape = page.shapeAt(page.now());
    // (Up to where it goes in under the card, and the ball at its end while it is pulled home.)
    for (const p of along(s.line)) assert.ok(inside(p, shape), `${p.map(Math.round)} is cut off while the card folds`);
    if (s.card.r - s.card.l > 20) { assert.ok(inside([s.card.l + 1, s.card.b - 1], shape) && inside([s.card.r - 1, s.card.b - 1], shape), "the folding card is cut off"); seen++; }
    // ask.js reads the second part's height as the card's: not a card on its way out.
    assert.ok(!(shape[1] && shape[1].h > 40), `the second part is ${JSON.stringify(shape[1])}`);
  });
  assert.ok(seen > 5, "it was seen folding");
});

test("the bot told not to show: no antenna is cut out over nothing", () => {
  const page = cardWindow();
  question(page, 1, () => {});
  page.run("LOOK.blip.hidden = true");
  page.frames(30);
  assert.strictEqual(page.shapeAt(page.now()).length, 1, "the card alone");
});

test("the card opened while he is turning himself over: his ball does not jump, and the line goes up out of it", () => {
  for (const move of ["ponder", "pace", "think", "propeller", "dizzy"]) for (const secs of [.5, 1.2, 2, 4]) {
    const page = cardWindow({ "desktop.guide.bodyThinking": move, "desktop.guide.bodyHoldS": 60, "desktop.guide.bodyNeckFirstS": 999 });
    page.tell({ type: "show", state: "thinking", app: "Notepad", bare: true });
    page.frames(Math.round(secs * 60));
    let prev = page.step(), lines = 0;
    page.run("openCard()");
    page.frames(40, (s) => {
      const d = Math.hypot(s.ball[0] - prev.ball[0], s.ball[1] - prev.ball[1]);
      assert.ok(d < 6, `${move}, ${secs} s in: the ball jumped ${d.toFixed(1)} px`);
      if (s.line) { lines++; assert.ok(s.line[1][1] < s.line[0][1], `${move}, ${secs} s in: the line goes down out of the ball`); }
      prev = s;
    });
    assert.ok(lines > 10, `${move}: the line was there`);
  }
});
