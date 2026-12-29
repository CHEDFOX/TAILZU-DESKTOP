// Choosing a key for notes or for Ask in the window (sdui/keyChoose.js, shared/keyChoice.js): the window says it can
// (KeyChoice) only with a main process that binds one; Change listens for the next chord and nothing else; a press that
// cannot be a key says why and keeps listening; a chord another app holds is said and the listening goes on; Esc leaves;
// Remove takes the key away; and the key is drawn as keycaps.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const vm = require("node:vm");
const { pageFiles } = require("./testkit.js");

function page(o = {}) {
  const noop = () => {};
  const listeners = [];
  const sent = [];
  const g = {
    console: { warn: noop, log: noop, error: noop },
    setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Object, Array, String, Number, Math, Date, RegExp, Error, Map, Set,
    navigator: { language: "en-US" }, innerWidth: 1120, innerHeight: 780, devicePixelRatio: 2,
    addEventListener: (type, fn, capture) => { listeners.push({ type, fn, capture }); },
    removeEventListener: (type, fn) => { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    document: { addEventListener: noop, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], activeElement: null },
    tailzuApp: Object.assign({ env: () => new Promise(() => {}), onKnobs: noop, onNavigate: noop, onDictated: noop, onNotes: noop },
      o.noKeys ? {} : { setKey: async (feature, accel) => { sent.push([feature, accel]); return (o.answer || (() => ({ ok: true, config: { os: "windows", notesKey: "Ctrl+Alt+M", askKey: "" } })))(feature, accel); } }),
  };
  g.window = g;
  const ctx = vm.createContext(g);
  for (const f of pageFiles(["knobs.js", "keyChoice.js", "sdui.js"])) vm.runInContext(fs.readFileSync(f, "utf8"), ctx, { filename: f });
  const run = (code) => vm.runInContext(code, ctx);
  run("ENV = {}; LOCAL = { os: 'windows', notesKey: '', askKey: '' }; var __painted = 0; repaint = function () { __painted++; };");
  const press = (code, mods = {}) => {
    let stopped = false;
    const e = { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, preventDefault: () => { stopped = true; }, stopPropagation: noop, ...mods };
    for (const l of listeners.filter((x) => x.type === "keydown" && x.capture === true)) l.fn(e);
    return stopped;
  };
  const state = () => JSON.parse(run("JSON.stringify(STATE.desktop || {})"));
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { run, press, state, sent, settle, listening: () => listeners.some((x) => x.type === "keydown" && x.capture === true) };
}

test("the window says KeyChoice, and takes the action, only with a main process that binds a key", () => {
  const p = page();
  assert.ok(p.run("capabilities().components").includes("KeyChoice"));
  assert.ok(p.run("capabilities().actions").includes("desktop.key"));
  assert.ok(!page({ noKeys: true }).run("capabilities().components").includes("KeyChoice"));
});

test("Change listens for the next chord: modifiers alone wait, a bare letter says why, a chord is sent and kept", async () => {
  const p = page();
  p.run('keyChoose("notes", false)');
  assert.equal(p.state().keyFor, "notes");
  assert.ok(p.listening());
  // Every press while it listens is the window's alone.
  assert.equal(p.press("ControlLeft", { ctrlKey: true }), true);
  assert.deepEqual(p.sent, []);
  p.press("KeyM");
  assert.equal(p.state().keyWhy, "modifier");
  assert.equal(p.state().keyFor, "notes");
  p.press("KeyM", { ctrlKey: true, altKey: true });
  await p.settle();
  assert.deepEqual(p.sent, [["notes", "Control+Alt+M"]]);
  assert.equal(p.state().keyFor, "");
  assert.equal(p.state().notesKey, "Ctrl+Alt+M");
  assert.equal(p.listening(), false);
});

test("a chord another app holds is said, and it goes on listening; Esc leaves it as it was", async () => {
  const p = page({ answer: () => ({ ok: false, why: "taken", config: { os: "windows", notesKey: "", askKey: "" } }) });
  p.run('keyChoose("ask", false)');
  p.press("Space", { ctrlKey: true, shiftKey: true });
  await p.settle();
  assert.deepEqual(p.sent, [["ask", "Control+Shift+Space"]]);
  assert.equal(p.state().keyWhy, "taken");
  assert.equal(p.state().keyFor, "ask");
  p.press("Escape");
  assert.equal(p.state().keyFor, "");
  assert.equal(p.state().keyWhy, "");
  assert.equal(p.listening(), false);
});

test("Change pressed again leaves it; Remove takes the key away without listening", async () => {
  const p = page({ answer: (f, a) => ({ ok: true, config: { os: "windows", notesKey: a ? "x" : "", askKey: "" } }) });
  p.run('keyChoose("notes", false)');
  p.run('keyChoose("notes", false)');
  assert.equal(p.state().keyFor, "");
  assert.equal(p.listening(), false);
  p.run('keyChoose("notes", true)');
  await p.settle();
  assert.deepEqual(p.sent, [["notes", ""]]);
  assert.equal(p.listening(), false);
  // Nothing but notes and Ask may be given a key.
  p.run('keyChoose("dictate", false)');
  assert.equal(p.listening(), false);
});

test("the key is drawn as keycaps, and none as a word", () => {
  const p = page();
  p.run("LOCAL = { os: 'windows', notesKey: 'Ctrl+Alt+M', askKey: '' }; IN_KIT = true;");
  const caps = p.run('node({ type: "Keys", props: { source: "notesKey" } })');
  assert.equal((caps.match(/d-keycap/g) || []).length, 3);
  assert.match(caps, />Ctrl<.*>Alt<.*>M</);
  const none = p.run('node({ type: "Keys", props: { source: "askKey" } })');
  assert.ok(!none.includes("d-keycap"));
  assert.match(none, /No key/);
});

test("with the one key, notes say how they are started until a key is chosen for them", () => {
  const p = page();
  p.run("LOCAL = { os: 'mac', oneKey: 'rightCommand', oneKeyLabel: 'Right ⌘', notesHotkey: '' }; IN_KIT = true;");
  assert.match(p.run('node({ type: "Keys", props: { source: "notes" } })'), /take notes/);
  p.run("LOCAL = { os: 'mac', oneKey: 'rightCommand', oneKeyLabel: 'Right ⌘', notesHotkey: '⌘+⌥+M' };");
  const chosen = p.run('node({ type: "Keys", props: { source: "notes" } })');
  assert.ok(!/take notes/.test(chosen));
  assert.equal((chosen.match(/d-keycap/g) || []).length, 3);
});
