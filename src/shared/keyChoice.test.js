// The keys a person chooses for notes and for Ask (keyChoice.js): a press in the window becomes a chord, the main process
// takes only a chord it would have made itself, and two spellings of one chord are told to be the same.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const K = require("./keyChoice.js");

const press = (code, mods = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test("a press becomes a chord: one key, with Ctrl, Alt or ⌘ held", () => {
  assert.deepEqual(K.fromEvent(press("KeyN", { ctrlKey: true, altKey: true }), false), { accel: "Control+Alt+N" });
  assert.deepEqual(K.fromEvent(press("KeyN", { metaKey: true, shiftKey: true }), true), { accel: "Command+Shift+N" });
  assert.deepEqual(K.fromEvent(press("Digit1", { altKey: true }), false), { accel: "Alt+1" });
  assert.deepEqual(K.fromEvent(press("Space", { ctrlKey: true, shiftKey: true }), false), { accel: "Control+Shift+Space" });
  // The Windows key is Super off a Mac.
  assert.deepEqual(K.fromEvent(press("KeyA", { metaKey: true }), false), { accel: "Super+A" });
});

test("a function key may stand alone; a letter may not, and Shift is not enough", () => {
  assert.deepEqual(K.fromEvent(press("F8"), false), { accel: "F8" });
  assert.deepEqual(K.fromEvent(press("KeyN"), false), { bad: "modifier" });
  assert.deepEqual(K.fromEvent(press("KeyN", { shiftKey: true }), false), { bad: "modifier" });
});

test("modifiers alone keep it listening, Esc leaves, and a key that is not offered is said to be", () => {
  assert.deepEqual(K.fromEvent(press("ControlLeft", { ctrlKey: true }), false), { wait: true });
  assert.deepEqual(K.fromEvent(press("MetaRight", { metaKey: true }), true), { wait: true });
  assert.deepEqual(K.fromEvent(press("Escape"), false), { cancel: true });
  assert.deepEqual(K.fromEvent(press("Enter", { ctrlKey: true }), false), { bad: "key" });
  assert.deepEqual(K.fromEvent(press("Tab", { altKey: true }), false), { bad: "key" });
});

test("the main process takes only a chord it would have made: one spelling, or nothing", () => {
  assert.equal(K.clean("Control+Alt+N"), "Control+Alt+N");
  assert.equal(K.clean("alt+Control+n".replace("alt", "Alt")), "Control+Alt+N");
  assert.equal(K.clean("CommandOrControl+Alt+N"), "CommandOrControl+Alt+N");
  assert.equal(K.clean("Ctrl+Shift+F12"), "Control+Shift+F12");
  assert.equal(K.clean("F8"), "F8");
  assert.equal(K.clean(""), "");
  for (const bad of ["N", "Shift+N", "Control+", "Control+Alt", "Control+Enter", "Hyper+N", "Control+Alt+N+M", 12, {}, "x".repeat(80)]) assert.equal(K.clean(bad), null, String(bad));
});

test("two spellings of one chord are the same chord on this system", () => {
  assert.equal(K.same("CommandOrControl+Alt+N", "Control+Alt+N", false), true);
  assert.equal(K.same("CommandOrControl+Alt+N", "Command+Alt+N", true), true);
  assert.equal(K.same("CommandOrControl+Alt+N", "Control+Alt+N", true), false);
  assert.equal(K.same("", "", false), false);
});

test("shown as keycaps, in the system's own words", () => {
  assert.deepEqual(K.caps("Control+Alt+N", false), ["Ctrl", "Alt", "N"]);
  assert.deepEqual(K.caps("Command+Shift+N", true), ["⌘", "⇧", "N"]);
  assert.deepEqual(K.caps("CommandOrControl+Alt+N", true), ["⌘", "⌥", "N"]);
  assert.deepEqual(K.caps("", false), []);
  assert.equal(K.pretty("Super+A", false), "Win+A");
});
