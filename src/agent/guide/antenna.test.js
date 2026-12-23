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

/** The card's window as ask.js opens it, with `flags` over the app's own numbers. frames(n) draws n of them, 60 a second. `o.layer` "marks": the
 *  see-through window over the display instead; `o.at`: where on the screen the window is; its notes to other pages in `notes`. */
function cardWindow(flags, o) {
  let clock = 1000, queue = [];
  const els = {}, sent = [], notes = [], get = (id) => els[id] || (els[id] = el(id));
  let tell = () => {};
  const noop = () => {};
  const g = {
    console, Promise, JSON, Object, Array, String, Number, Math: Object.create(Math, Object.getOwnPropertyDescriptors(Math)), Date, RegExp, Error, Set, Map, Proxy, Float32Array, Float64Array, Uint8Array, Uint8ClampedArray, URLSearchParams, Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    isFinite, parseFloat, parseInt, performance: { now: () => clock }, clearInterval: noop, clearTimeout: noop,
    // Its timers run on the same clock, between the frames.
    setTimeout: (f, ms) => { queue.push({ at: clock + (ms || 0), f }); return queue.length; },
    setInterval: (f, ms) => { queue.push({ at: clock + ms, f, every: ms }); return queue.length; },
    location: { search: "?layer=" + (o && o.layer || "card") }, screenX: o && o.at ? o.at[0] : 0, screenY: o && o.at ? o.at[1] : 0, innerWidth: W, innerHeight: H, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop }), addEventListener: noop,
    requestAnimationFrame: (f) => { g.__frame = f; return 1; }, cancelAnimationFrame: noop,
    ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} }, localStorage: { getItem: () => null, setItem: noop },
    document: { documentElement: el("html"), body: el("body"), getElementById: get, createElement: () => el(""), createTextNode: (t) => ({ textContent: t }), addEventListener: noop, elementFromPoint: () => null },
    tailzuGuide: { onGuide: (f) => { tell = f; }, mouse: noop, companionShape: (r) => sent.push({ at: clock, r }), openCard: noop, voiceState: noop, note: (to, data) => notes.push({ to, data, at: clock }) },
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
  return { g, run, sent, notes, step, tell: (m) => tell(m), frames: (n, each, ms) => { for (let i = 0; i < n; i++) { const s = step(ms); if (each) each(s, i); } }, shapeAt: (at) => { let r = null; for (const s of sent) if (s.at <= at) r = s.r; return r; }, now: () => clock };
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

// ---- showing them what is marked on the screen (body.js SHOWING THEM) ----

/** What is marked, from the middle of his window's floor (px on the screen), and which way that is. */
const PLACES = { right: [700, -90], left: [-700, -120], upRight: [600, -560], above: [60, -900], below: [800, 160], near: [130, -90] };
const marked = (page, [dx, dy], from) => page.tell({ type: "note", from: from || "guide", data: { shows: { x: page.g.screenX + W / 2 + dx - 40, y: page.g.screenY + H + dy - 12, w: 80, h: 24 } } });
const STILL = { "desktop.guide.bodyWaiting": "rest", "desktop.guide.bodyQuirkFirstS": 999, "desktop.guide.bodyNeckFirstS": 999, "desktop.guide.bodyHoldS": 99 };
/** His arm and head as the last frame drew them, on the page. */
const drawn = (page) => page.run("({ kind: BODY.kind, way: SHOW.way, face: BODY.face, boxes: BODY.arms.length ? BODY.arms[BODY.arms.length - 1].boxes.filter(Boolean) : [], line: (() => { const r = window.__drew; if (!r) return null; const x = companionSpot().x + BODY.x, on = (q) => [x + (q[0] - x) * r.fk, q[1]]; return { arm: r.arm && r.arm.map(on), head: r.head && on(r.head) }; })() })");
/** Keeps what his performer returned, unmirrored as body.js has it. */
function watch(page) {
  page.run("{ const p = bodyPerformer(), draw = p.draw; p.draw = (...a) => { const r = draw(...a); window.__drew = { arm: r.arm, head: r.head, fk: BODY.faceK }; return r; }; }");
}

test("each way he shows a mark: toward it, all of it in the window and its shape, never in the card, the antenna still joined", () => {
  for (const way of ["reach", "crane", "point"]) for (const [name, at] of Object.entries(PLACES)) for (const open of [false, true]) {
    const say = `${way}, ${name}${open ? ", under the card" : ""}`;
    const page = cardWindow(Object.assign({ "desktop.guide.showWays": way }, STILL), { at: [900, 200] });
    watch(page);
    page.tell({ type: "show", state: "showing", app: "Notepad", bare: !open });
    page.run("setState('waiting')");
    page.frames(70);
    marked(page, at);
    let ball = null, most = 0, far = 0;
    page.frames(200, (s) => {
      const d = drawn(page);
      if (ball) most = Math.max(most, Math.hypot(s.ball[0] - ball[0], s.ball[1] - ball[1]));
      ball = s.ball;
      const pts = (d.line.arm || []).concat(d.line.head ? [d.line.head] : []);
      for (const late of [0, 2]) {
        const shape = page.shapeAt(page.now() - late * FRAME);
        assert.ok(shape.length <= 8, `${say}: ${shape.length} parts, ask.js takes 8`);
        for (const p of pts) assert.ok(inside(p, shape), `${say}: ${p.map(Math.round)} is cut off, ${late} frames late: ${JSON.stringify(shape)}`);
        if (open && s.line) for (const p of along(s.line)) assert.ok(inside(p, shape), `${say}: his antenna is cut off`);
        if (!open) assert.ok(!(shape[1] && shape[1].h > 40), `${say}: ask.js would take ${JSON.stringify(shape[1])} for the card`);
      }
      for (const p of pts) {
        assert.ok(p[0] > 0 && p[0] < W && p[1] < H, `${say}: ${p.map(Math.round)} is out of the window`);
        if (open && s.card) assert.ok(p[1] > s.card.b, `${say}: ${p.map(Math.round)} is up in the card (its foot at ${Math.round(s.card.b)})`);
      }
      if (open) assert.ok(s.line && Math.hypot(s.line[0][0] - s.ball[0], s.line[0][1] - s.ball[1]) < .01, `${say}: the line starts at his ball`);
      if (d.line.arm) { const [a, , , b] = d.line.arm; far = Math.max(far, Math.hypot(b[0] - a[0], b[1] - a[1]) / s.H); }
    });
    const d = drawn(page), side = Math.sign(at[0]);
    assert.strictEqual(d.kind, "show", say);
    assert.strictEqual(d.face, side, `${say}: he faces it`);
    assert.ok(most < 9, `${say}: his antenna's ball jumped ${most.toFixed(1)} px in a frame`);
    // (Over him his arm would point beside it: his neck goes up instead, whichever way it was to be.)
    if (way === "crane" || name === "above") {
      assert.ok(!d.line.arm && (d.line.head[0] - W / 2) * side > (name === "above" ? 4 : 15), `${say}: his head is over to it`);
    } else {
      const [a, , , b] = d.line.arm, want = Math.atan2(H + at[1] - a[1], W / 2 + at[0] - a[0]), is = Math.atan2(b[1] - a[1], b[0] - a[0]);
      assert.ok(Math.abs(Math.atan2(Math.sin(is - want), Math.cos(is - want))) < .3, `${say}: his finger is at it (${is.toFixed(2)}, it is ${want.toFixed(2)})`);
      if (way === "reach" && name !== "near") assert.ok(far > (open && name !== "right" && name !== "left" && name !== "below" ? .5 : .75), `${say}: his arm stretches (${far.toFixed(2)} of his height)`);
      if (way === "point") assert.ok(far < .75, `${say}: standing normally, his arm is his own length (${far.toFixed(2)})`);
      if (name === "near") assert.ok((b[0] - (W / 2 + at[0])) * side < 0, `${say}: not past it`);
    }
  }
});

test("from one side to the other, and when he is done: he turns round with his head home, and the line to the card holds", () => {
  for (const way of ["crane", "reach", "point"]) for (const offset of [0, 3, 7, 11]) {
    const page = cardWindow(Object.assign({}, STILL, { "desktop.guide.showWays": way, "desktop.guide.showHoldS": 2 }));
    page.tell({ type: "show", state: "showing", app: "Notepad" });
    page.run("setState('waiting')");
    page.frames(70 + offset);
    let ball = null, facing = new Set();
    const watchIt = (s) => {
      if (ball) { const d = Math.hypot(s.ball[0] - ball[0], s.ball[1] - ball[1]); assert.ok(d < 9, `${way}: the ball jumped ${d.toFixed(1)} px`); }
      ball = s.ball; facing.add(page.run("Math.sign(BODY.faceK)"));
      for (const late of [0, 2]) { const shape = page.shapeAt(page.now() - late * FRAME); for (const p of along(s.line)) assert.ok(inside(p, shape), `${way}: the line is cut at ${p.map(Math.round)}, ${late} frames late`); }
    };
    marked(page, [-600, -150]); page.frames(80, watchIt);
    marked(page, [600, -150]); page.frames(100, watchIt);
    marked(page, [-600, -150]); page.frames(300, watchIt);
    assert.strictEqual(facing.size, 2, "he turned");
    assert.strictEqual(drawn(page).kind, "waiting");
  }
});

test("just up and to his left, he turns to it; and done showing while he talks, he does not walk off backwards", () => {
  for (const at of [[-200, -760], [-60, -300]]) {
    const page = cardWindow(STILL); watch(page);
    page.tell({ type: "show", state: "showing", app: "Notepad", bare: true }); page.run("setState('waiting')"); page.frames(70);
    marked(page, at); page.frames(120);
    assert.ok(drawn(page).face === -1 && drawn(page).line.head[0] < W / 2, `${at}: his head is to the left`);
  }
  for (let skip = 0; skip < 8; skip++) {
    const page = cardWindow(Object.assign({}, STILL, { "desktop.guide.showWays": "crane", "desktop.guide.showHoldS": 1.5, "desktop.guide.bodySpeaking": "walkTalk" }));
    page.tell({ type: "show", state: "showing", app: "Notepad" }); page.run("setState('showing'); blipSpeaking = true"); page.frames(60 + skip * 11);
    marked(page, [skip % 2 ? 600 : -600, -150]);
    let was = null, back = 0, worst = 0;
    page.frames(60 * 6, () => {
      const s = page.run("({ x: BODY.x, fk: BODY.faceK, kind: BODY.kind })");
      back = was && was.kind === "speaking" && (s.x - was.x) * s.fk < 0 ? back + Math.abs(s.x - was.x) : 0;
      worst = Math.max(worst, back); was = s;
    });
    assert.ok(worst < 16, `${Math.round(worst)} px backwards`);
  }
});

test("put away in the middle of it, he comes back as he stands in the pill", () => {
  const page = cardWindow(Object.assign({}, STILL, { "desktop.guide.showWays": "reach" }));
  page.tell({ type: "show", state: "showing", app: "Notepad", bare: true }); page.frames(70);
  marked(page, PLACES.left); page.frames(60);
  assert.ok(drawn(page).boxes.length > 0);
  page.tell({ type: "hide" }); page.tell({ type: "home" }); page.frames(3);
  page.tell({ type: "show", state: "listening", app: "Notepad", bare: true }); page.frames(1);
  page.frames(20, () => assert.strictEqual(drawn(page).boxes.length, 0, "no arm out"));
});

test("while they answer him he does not go back to the old mark, nor the moment they are done", () => {
  const page = cardWindow(STILL);
  page.tell({ type: "show", state: "showing", app: "Notepad", bare: true }); page.frames(70);
  marked(page, PLACES.left); page.frames(180);
  page.run("setState('listening')"); page.frames(60 * 14);
  page.run("setState('thinking')");
  page.frames(60 * 6, () => assert.notStrictEqual(drawn(page).kind, "show"));
});

test("the three ways take turns, one go of the pen is one way, and he goes back to what he was doing", () => {
  const page = cardWindow(STILL);
  page.tell({ type: "show", state: "showing", app: "Notepad", bare: true });
  page.run("setState('waiting')");
  page.frames(70);
  const ways = [];
  for (let i = 0; i < 9; i++) {
    const x = i % 2 ? -700 : 700;
    marked(page, [x - i * 10, -200]); page.frames(40);
    const way = drawn(page).way;
    marked(page, [x * .8, -300]); page.frames(40);
    assert.strictEqual(drawn(page).way, way, "the next stroke of the same go");
    if (ways.length) assert.notStrictEqual(way, ways[ways.length - 1], "not the same way twice running");
    ways.push(way);
    page.frames(Math.round(5.5 * 60));
    assert.strictEqual(drawn(page).kind, "waiting", "done showing it");
    assert.strictEqual(drawn(page).boxes.length, 0, "his arm is down and his head is home");
  }
  assert.deepStrictEqual([...new Set(ways)].sort(), ["crane", "point", "reach"]);
  // Left there, he shows it now and then.
  let again = 0;
  page.frames(60 * 30, () => { if (drawn(page).kind === "show") again++; });
  assert.ok(again > 60 && again < 60 * 20, `${again} frames of 1800`);
});

test("nothing marked any more, asked something, or told not to: he does not go on showing it", () => {
  const page = cardWindow(STILL);
  page.tell({ type: "show", state: "showing", app: "Notepad", bare: true }); page.frames(70);
  marked(page, PLACES.right); page.frames(30);
  assert.strictEqual(drawn(page).kind, "show");
  page.tell({ type: "note", from: "surface:board", data: { shows: null } }); page.frames(2);
  assert.strictEqual(drawn(page).kind, "show", "the board's is gone, the ring is not");
  page.tell({ type: "note", from: "guide", data: { shows: null } }); page.frames(2);
  assert.notStrictEqual(drawn(page).kind, "show");
  marked(page, PLACES.left); page.frames(30);
  page.run("setState('confirm')"); page.frames(2);
  assert.strictEqual(drawn(page).kind, "asking", "asking comes before it");
  page.tell({ type: "show", state: "listening", app: "Notepad", bare: true }); page.frames(2);
  assert.strictEqual(drawn(page).kind, "listening", "a new question");
  for (const bad of [{ shows: {} }, { shows: "x" }, { shows: { x: NaN, y: 0, w: 1, h: 1 } }, { shows: { x: 0, y: 0, w: 1 } }]) page.tell({ type: "note", from: "x", data: bad });
  page.frames(2);
  assert.strictEqual(drawn(page).kind, "listening");
  const off = cardWindow(Object.assign({ "desktop.guide.show": false }, STILL));
  off.tell({ type: "show", state: "showing", app: "Notepad", bare: true }); off.frames(70);
  marked(off, PLACES.right); off.frames(30);
  assert.notStrictEqual(drawn(off).kind, "show");
});

test("the marks' window says where each mark is as the pen gets to it, and when none is left", () => {
  const page = cardWindow({}, { layer: "marks", at: [50, 20] }), told = () => page.notes.filter((n) => n.data.shows !== undefined);
  page.tell({ type: "show", state: "showing", app: "Notepad" });
  page.tell({ type: "point", frame: [200, 100, 80, 30], caption: "Perhaps", tentative: true });
  page.frames(5);
  assert.strictEqual(told().length, 0, "not sure yet: nothing to show");
  page.tell({ type: "point", frame: [200, 100, 80, 30], caption: "Export" });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(told()[0])).data, { shows: { x: 250, y: 120, w: 80, h: 30 } });
  assert.strictEqual(told()[0].to, "guide");
  page.tell({ type: "draw", kind: "circle", id: "d1", frame: [40, 300, 60, 40] });
  page.tell({ type: "draw", kind: "arrow", id: "d2", from: [40, 500], to: [300, 600] });
  page.frames(240);
  const at = told().slice(1).map((n) => n.data.shows);
  assert.strictEqual(at.length, 2, JSON.stringify(told()));
  assert.ok(Math.abs(at[0].x + at[0].w / 2 - 120) < 8 && Math.abs(at[0].y + at[0].h / 2 - 340) < 8, "the circle's");
  assert.ok(Math.abs(at[1].x - 350) < 8 && Math.abs(at[1].y - 620) < 8, "the arrow's far end");
  assert.ok(told()[2].at > told()[1].at + 100, "one after the other, as they are drawn");
  page.tell({ type: "unpoint" });
  assert.strictEqual(told().length, 3, "it was the arrow he was told of, and that is still up");
  page.tell({ type: "point", frame: [200, 100, 80, 30], caption: "Export" });
  page.tell({ type: "clear" });
  assert.strictEqual(told().length, 4, "the ring is still up");
  page.tell({ type: "unpoint" });
  assert.strictEqual(told().length, 5);
  assert.strictEqual(told()[4].data.shows, null, "the ring he was showing is gone");
  page.tell({ type: "draw", kind: "circle", id: "d3", frame: [40, 300, 60, 40] }); page.frames(120);
  page.tell({ type: "point", frame: [200, 100, 80, 30], caption: "Export", tentative: true });
  page.tell({ type: "clear" });
  assert.strictEqual(told()[told().length - 1].data.shows, null, "the circle has gone, whatever else is up");
  page.tell({ type: "point", frame: [200, 100, 80, 30], caption: "Export" });
  page.tell({ type: "point", frame: [0, 0, 900, 600], tentative: true });
  assert.strictEqual(told()[told().length - 1].data.shows, null, "a guess took the ring's place");
});
