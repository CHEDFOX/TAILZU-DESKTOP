// What is on a message, drawn inside the type box (capability BoxFiles; TAILZU-BACKEND docs/talk-door.md 3a): the row
// that runs sideways (sdui/scrollX.js), each picture bound to the window's own copy of it, the cross on each corner, the
// file on its way, and the lists the row reads kept in step. The trees are the server's own (fixtures/box-files.json),
// drawn by sdui/ as the page runs it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pageFiles } = require("./testkit.js");
const { scrollXWheelPx, scrollXCanMove, scrollXHold, scrollXFollow, SCROLL_X_DRAG_PX } = require("./sdui/scrollX.js");

const BOXES = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "box-files.json"), "utf8"));

/** sdui/ and media.js in one context, as app.html loads them, on a Bots page (look "bots"). */
function page() {
  const noop = () => {};
  const g = {
    console: { warn: noop, log: noop, error: noop },
    setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Object, Array, String, Number, Math, Date, RegExp, Error, Map, Set,
    navigator: { language: "en-US" }, innerWidth: 1120, innerHeight: 780, devicePixelRatio: 2,
    addEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    document: { addEventListener: noop, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], activeElement: null },
    tailzuApp: { env: () => new Promise(() => {}), onKnobs: noop, onNavigate: noop, onDictated: noop, onNotes: noop },
  };
  g.window = g;
  const ctx = vm.createContext(g);
  for (const f of [...pageFiles(["knobs.js", "sdui.js"]), path.join(__dirname, "media.js")]) {
    vm.runInContext(fs.readFileSync(f, "utf8"), ctx, { filename: f });
  }
  vm.runInContext("ENV = {}", ctx);
  const run = (code) => vm.runInContext(code, ctx);
  /** The node drawn on a Bots page with this state. */
  const draw = (n, state) => {
    ctx.__n = n;
    ctx.__s = state;
    return run("STATE = Object.assign({}, __s); IN_KIT = true; try { node(__n) } finally { IN_KIT = false; }");
  };
  return { ctx, run, draw };
}

const img = (name) => ({ id: "f-" + name, kind: "image", mime: "image/png", bytes: 2048, sha256: "x", name });
const PDF = { id: "f-pdf", kind: "pdf", mime: "application/pdf", bytes: 1240000, sha256: "x", name: "Goa itinerary, December.pdf" };
const ONE = { attach: [img("Boarding pass.png")], shots: [{ url: "blob:https://desk.local/1" }], attachSizes: ["207 KB"], draft: { text: "" } };
const count = (html, re) => (html.match(re) || []).length;

test("the window says BoxFiles, and not ScrollX, which would turn on sideways rows nobody has looked at here", () => {
  const p = page();
  const said = p.run("capabilities().components");
  assert.ok(said.includes("BoxFiles"));
  assert.ok(!said.includes("ScrollX"));
  // The "/" field's own send key is the airplane and flies: said, so the server draws nothing over it.
  assert.ok(said.includes("SendPlane"));
  // What the promise stands on, also said: a Scroll, a picked file, a pasted one.
  for (const n of ["Scroll", "FileUpload", "PasteFiles"]) assert.ok(said.includes(n), n);
});

test("a Scroll that runs sideways is a row that scrolls across, with no bar; any other Scroll is the column it always was", () => {
  const p = page();
  const row = p.draw({ type: "Scroll", props: { horizontal: true }, style: { flexDirection: "row", gap: 8, paddingLeft: 10 }, children: [{ type: "Stack" }, { type: "Stack" }] }, {});
  assert.match(row, /^<div class="tz-sx" data-sx style="[^"]*overflow-x:auto;overflow-y:hidden;/);
  assert.match(row, /gap:8px/);
  assert.match(row, /padding-left:10px/);
  const col = p.draw({ type: "Scroll", style: { maxHeight: 200 }, children: [] }, {});
  assert.match(col, /flex-direction:column;overflow-y:auto/);
  assert.ok(!/data-sx/.test(col));
});

test("nothing on the message: no row, and the field and its keys as they were", () => {
  const p = page();
  const html = p.draw(BOXES.talk, { attach: [], shots: [], attachSizes: [], draft: { text: "" } });
  assert.ok(!/data-sx/.test(html));
  assert.equal(count(html, /Remove this file/g), 0);
  assert.equal(count(html, /data-mf=/g), 1, "the / field");
});

test("one picture: drawn from the window's own copy (a blob: address), rounded and cropped to fill, with its cross", () => {
  const p = page();
  const html = p.draw(BOXES.talk, ONE);
  assert.equal(count(html, /data-sx/g), 1);
  const pic = html.match(/<img src="([^"]+)" alt="" style="([^"]+)"/);
  assert.ok(pic, "the picture is drawn");
  assert.equal(pic[1], "blob:https://desk.local/1");
  assert.match(pic[2], /object-fit:cover/);
  assert.match(pic[2], /position:absolute;top:0px;left:0px;right:0px;bottom:0px;/);
  // Its square is 64 with corners of 14 and clips the picture to them.
  assert.match(html, /width:64px;height:64px;border-radius:14px;[^"]*overflow:hidden/);
  // The cross: over the corner, a round 22 key that says what it does.
  assert.equal(count(html, /aria-label="Remove this file"/g), 1);
  assert.match(html, /position:absolute;top:0px;right:0px/);
  assert.match(html, /role="button" tabindex="0" aria-label="Remove this file"[^>]*width:22px;height:22px;border-radius:11px/);
});

test("a picture whose address the page may not load draws nothing, and the glyph under it shows", () => {
  const p = page();
  for (const url of ["file:///Users/a/Desktop/x.png", "http://example.com/x.png", "javascript:alert(1)"]) {
    const html = p.draw(BOXES.talk, { ...ONE, shots: [{ url }] });
    assert.ok(!/<img /.test(html), url);
  }
  const signed = p.draw(BOXES.talk, { ...ONE, shots: [{ url: "https://api.x0bot.com/v1/files/u/f/picture?exp=1&sig=s" }] });
  assert.match(signed, /<img src="https:\/\/api\.x0bot\.com\/v1\/files\/u\/f\/picture\?exp=1&amp;sig=s"/);
});

test("a file that is not a picture is a tile with its name on two lines at most and its size under it", () => {
  const p = page();
  const html = p.draw(BOXES.talk, { attach: [PDF], shots: [undefined], attachSizes: ["1.2 MB"], draft: { text: "" } });
  assert.ok(!/<img /.test(html));
  assert.match(html, /-webkit-line-clamp:2;overflow:hidden;">Goa itinerary, December\.pdf</);
  assert.match(html, />1\.2 MB</);
  assert.match(html, /width:172px;height:64px/);
});

test("five on the message: five tiles in the one row, each with its cross, in the order they came", () => {
  const p = page();
  const st = {
    attach: [img("a.png"), img("b.png"), img("c.png"), PDF, img("e.png")],
    shots: [{ url: "blob:x/a" }, { url: "blob:x/b" }, { url: "blob:x/c" }, undefined, { url: "blob:x/e" }],
    attachSizes: ["1 KB", "2 KB", "3 KB", "1.2 MB", "5 KB"], draft: { text: "" },
  };
  const html = p.draw(BOXES.talk, st);
  assert.equal(count(html, /data-sx/g), 1);
  assert.equal(count(html, /aria-label="Remove this file"/g), 5);
  assert.deepEqual((html.match(/<img src="([^"]+)"/g) || []).map((m) => m.slice(10, -1)), ["blob:x/a", "blob:x/b", "blob:x/c", "blob:x/e"]);
});

test("a cross takes off that one file from all three lists, and the others keep their places", async () => {
  const p = page();
  p.ctx.__st = { attach: [img("a.png"), img("b.png"), img("c.png")], shots: [{ url: "blob:x/a" }, { url: "blob:x/b" }, { url: "blob:x/c" }], attachSizes: ["1", "2", "3"], draft: { text: "" } };
  p.run("STATE = __st");
  // The second cross's action, as the server wrote it.
  const crosses = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (n.props && n.props.accessibilityLabel === "Remove this file") crosses.push(n.on.onPress);
    (n.children || []).forEach(walk);
  })(BOXES.talk);
  p.ctx.__a = crosses[1];
  await p.run("run(__a)");
  const st = JSON.parse(p.run("JSON.stringify({ attach: STATE.attach, shots: STATE.shots, sizes: STATE.attachSizes })"));
  assert.deepEqual(st.attach.map((a) => a && a.name), ["a.png", null, "c.png"]);
  assert.deepEqual(st.shots.map((s) => s && s.url), ["blob:x/a", null, "blob:x/c"]);
  assert.deepEqual(st.sizes, ["1", null, "3"]);
  const html = p.draw(BOXES.talk, JSON.parse(p.run("JSON.stringify(STATE)")));
  assert.equal(count(html, /aria-label="Remove this file"/g), 2);
  assert.deepEqual((html.match(/<img src="([^"]+)"/g) || []).map((m) => m.slice(10, -1)), ["blob:x/a", "blob:x/c"]);
});

test("a file on its way is last in the row, dimmed, its bar filling as it goes, with no cross", () => {
  const p = page();
  const at = (pct, kind, name) => p.draw(BOXES.talk, { ...ONE, up: JSON.parse(p.run(`JSON.stringify(mediaProgress(${JSON.stringify(name)}, ${JSON.stringify(kind)}, ${pct}, 100))`)) });
  const pic = at(50, "clipboard", "Pasted picture.png");
  assert.match(pic, /opacity:0\.6/);
  assert.equal(count(pic, /aria-label="Remove this file"/g), 1, "only the one already on the message");
  // 16 steps: half of them ink at 50%.
  const inked = (html) => count(html, /height:3px;background-color:#0a0a0a/g);
  assert.equal(inked(pic), 8);
  assert.equal(inked(at(100, "clipboard", "Pasted picture.png")), 16);
  // Anything but a picture is a tile with its name and how far it is.
  const pdf = at(62, "file", "Goa itinerary, December.pdf");
  assert.match(pdf, />Goa itinerary, December\.pdf</);
  assert.match(pdf, />62%</);
});

test("with files and no words the box has a send of its own; once a word is typed it goes, and the field's own sends", () => {
  const p = page();
  const sends = (html) => count(html, /role="button" tabindex="0" aria-label="Send"/g);
  assert.equal(sends(p.draw(BOXES.talk, ONE)), 1);
  assert.equal(sends(p.draw(BOXES.talk, { ...ONE, draft: { text: "Is this the right gate?" } })), 0);
  assert.equal(sends(p.draw(BOXES.talk, { attach: [], shots: [], attachSizes: [], draft: { text: "" } })), 0);
});

test("the plain box: the row inside it, the field under it, and the one send key", () => {
  const p = page();
  const html = p.draw(BOXES.plain, { ...ONE, talk: "" });
  assert.equal(count(html, /data-sx/g), 1);
  assert.ok(html.indexOf("data-sx") < html.indexOf("data-bind=\"talk\""), "the row is above the field");
  assert.match(html, /data-pf="\d+"/);
});

test("a box that clips to its corners is never shorter than what is in it, in a page squeezed into its scroller", () => {
  const p = page();
  const html = p.draw(BOXES.talk, ONE);
  assert.match(html, /^<div style="position:relative;min-height:min-content;display:flex;flex-direction:column;/);
  // A box given a height of its own (a picture's square) is left as it is.
  const sq = p.draw({ type: "Stack", style: { width: 64, height: 64, overflow: "hidden" }, children: [] }, {});
  assert.ok(!/min-height:min-content/.test(sq));
  // And away from the kit's pages nothing changes.
  p.ctx.__n = { type: "Stack", style: { overflow: "hidden" }, children: [] };
  assert.ok(!/min-height:min-content/.test(p.run("node(__n)")));
});

test("lists added to side by side stay in step past their most: the oldest go from each", async () => {
  const p = page();
  p.run("STATE = { a: [1, 2, 3], b: ['x', 'y', 'z'] }");
  await p.run("run({ kind: 'appendState', path: 'a', value: 4, max: 3 })");
  await p.run("run({ kind: 'appendState', path: 'b', value: 'w', max: 3 })");
  assert.equal(p.run("JSON.stringify([STATE.a, STATE.b])"), JSON.stringify([[2, 3, 4], ["y", "z", "w"]]));
  await p.run("run({ kind: 'appendState', path: 'c', value: 1 })");
  assert.equal(p.run("JSON.stringify(STATE.c)"), "[1]", "no most: it only grows");
});

// ------------------------------------------------------------------ the row's own handling (scrollX.js)

test("a mouse wheel turns the row sideways; a trackpad's sideways swipe is left to the browser", () => {
  assert.equal(scrollXWheelPx({ deltaMode: 0, deltaX: 0, deltaY: 100 }, 400), 100);
  assert.equal(scrollXWheelPx({ deltaMode: 1, deltaX: 0, deltaY: 3 }, 400), 48);
  assert.equal(scrollXWheelPx({ deltaMode: 2, deltaX: 0, deltaY: 1 }, 400), 400);
  assert.equal(scrollXWheelPx({ deltaMode: 0, deltaX: 40, deltaY: 5 }, 400), 0);
});

test("at an end, or with nothing to move, the wheel is the page's", () => {
  const el = (left, sw = 600, cw = 400) => ({ scrollLeft: left, scrollWidth: sw, clientWidth: cw });
  assert.equal(scrollXCanMove(el(0), 50), true);
  assert.equal(scrollXCanMove(el(0), -50), false);
  assert.equal(scrollXCanMove(el(200), 50), false);
  assert.equal(scrollXCanMove(el(200), -50), true);
  assert.equal(scrollXCanMove(el(0, 400, 400), 50), false);
});

/** A stand-in for a row in the page: its listeners, its scroll, its pointer capture. */
function rowEl(o = {}) {
  const on = {};
  const e = {
    scrollLeft: 0, scrollWidth: o.sw ?? 600, clientWidth: o.cw ?? 400, children: { length: o.items ?? 3 },
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); } },
    addEventListener: (k, f, opt) => { (on[k] = on[k] || []).push({ f, once: opt && opt.once }); },
    removeEventListener: (k, f) => { on[k] = (on[k] || []).filter((x) => x.f !== f); },
    setPointerCapture() {}, releasePointerCapture() {},
    scrollTo({ left }) { e.scrollLeft = Math.min(left, e.scrollWidth - e.clientWidth); },
    fire(k, ev) {
      const list = (on[k] || []).slice();
      on[k] = (on[k] || []).filter((x) => !x.once);
      for (const x of list) x.f(ev);
    },
  };
  return e;
}
const scrollXPage = () => {
  const g = { console, setTimeout, clearTimeout, Math, Number, Array, Object };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "sdui", "scrollX.js"), "utf8"), g);
  return g;
};

test("the wheel moves the row and keeps the page still; past the end it lets the page scroll", () => {
  const g = scrollXPage();
  const el = rowEl();
  g.bindScrollX({ querySelectorAll: () => [el] });
  let stopped = false;
  el.fire("wheel", { deltaMode: 0, deltaX: 0, deltaY: 120, preventDefault: () => { stopped = true; } });
  assert.equal(el.scrollLeft, 120);
  assert.ok(stopped);
  el.scrollLeft = 200;
  stopped = false;
  el.fire("wheel", { deltaMode: 0, deltaX: 0, deltaY: 120, preventDefault: () => { stopped = true; } });
  assert.equal(el.scrollLeft, 200);
  assert.ok(!stopped);
});

test("a drag with the mouse moves the row, and the click it ends with presses nothing", () => {
  const g = scrollXPage();
  const el = rowEl();
  g.bindScrollX({ querySelectorAll: () => [el] });
  const target = { closest: () => null };
  el.fire("pointerdown", { pointerType: "mouse", button: 0, clientX: 300, pointerId: 1, target });
  el.fire("pointermove", { pointerId: 1, clientX: 300 - SCROLL_X_DRAG_PX + 1 });
  assert.equal(el.scrollLeft, 0, "a small wobble is still a click");
  el.fire("pointermove", { pointerId: 1, clientX: 180 });
  assert.equal(el.scrollLeft, 120);
  el.fire("pointerup", { pointerId: 1 });
  let eaten = false;
  el.fire("click", { stopPropagation: () => { eaten = true; }, preventDefault() {} });
  assert.ok(eaten);
  // A plain click after that is a click.
  el.fire("pointerdown", { pointerType: "mouse", button: 0, clientX: 100, pointerId: 2, target });
  el.fire("pointerup", { pointerId: 2 });
  eaten = false;
  el.fire("click", { stopPropagation: () => { eaten = true; }, preventDefault() {} });
  assert.ok(!eaten);
});

test("a row that gains an item on the same screen slides to its end; one that loses one, or a new row, stays put", () => {
  const a = rowEl({ items: 4 }), b = rowEl({ items: 2 });
  const view = { querySelectorAll: () => [a, b] };
  const held = [3, 3];
  scrollXFollow(view, held);
  assert.equal(a.scrollLeft, 200);
  assert.equal(b.scrollLeft, 0);
  const c = rowEl({ items: 5 });
  scrollXFollow({ querySelectorAll: () => [c] }, []);
  assert.equal(c.scrollLeft, 0);
  assert.deepEqual(scrollXHold(view), [4, 2]);
});
