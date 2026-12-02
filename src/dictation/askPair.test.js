// Ask's pair beside the one key (askPair.js), fed what a keyboard really sends.
const test = require("node:test");
const assert = require("node:assert");
const { createAskPair } = require("./askPair.js");

// uiohook's own codes.
const K = { Ctrl: 29, CtrlRight: 3613, Alt: 56, AltRight: 3640, Shift: 42, A: 30, Escape: 1 };

function rig(o = {}) {
  let t = 1000, asks = 0;
  const pair = createAskPair(Object.assign({
    UiohookKey: K, platform: "win32", key: "Alt", oneKeyCode: K.CtrlRight, onAsk: () => { asks++; }, now: () => t,
  }, o));
  const down = (code, ms = 0) => { t += ms; pair.keyDown(code); };
  const up = (code, ms = 0) => { t += ms; pair.keyUp(code); };
  /** One quick tap of a key: down, 60 ms, up. `gap`: how long after the last event it starts. */
  const tap = (code, gap = 150) => { down(code, gap); up(code, 60); };
  return { pair, down, up, tap, asks: () => asks, wait: (ms) => { t += ms; } };
}

test("Left Alt twice asks, with the one key on Right Ctrl", () => {
  const r = rig();
  assert.strictEqual(r.pair.active, true);
  r.tap(K.Alt); r.tap(K.Alt);
  assert.strictEqual(r.asks(), 1);
  // And again, as a pair of its own.
  r.wait(1000); r.tap(K.Alt); r.tap(K.Alt);
  assert.strictEqual(r.asks(), 2);
});

test("Right Alt twice asks on a Windows layout with AltGr: its left Ctrl is Windows', not a key", () => {
  const r = rig();
  const altGrTap = (gap = 150) => { r.down(K.Ctrl, gap); r.down(K.AltRight, 2); r.up(K.Ctrl, 60); r.up(K.AltRight, 1); };
  altGrTap(); altGrTap();
  assert.strictEqual(r.asks(), 1);
});

test("one tap, a slow second tap, a held key, or a chord is not a pair", () => {
  const one = rig(); one.tap(K.Alt);
  assert.strictEqual(one.asks(), 0);
  const slow = rig(); slow.tap(K.Alt); slow.tap(K.Alt, 900);
  assert.strictEqual(slow.asks(), 0);
  const held = rig(); held.down(K.Alt, 100); held.up(K.Alt, 600); held.tap(K.Alt);
  assert.strictEqual(held.asks(), 0);
  // Alt+A twice (a menu shortcut used twice) is two chords.
  const chord = rig();
  for (let i = 0; i < 2; i++) { chord.down(K.Alt, 150); chord.down(K.A, 30); chord.up(K.A, 30); chord.up(K.Alt, 30); }
  assert.strictEqual(chord.asks(), 0);
});

test("the one key between two Alt taps breaks the pair; so does a click", () => {
  const r = rig();
  r.tap(K.Alt); r.tap(K.CtrlRight, 80); r.tap(K.Alt, 80);
  assert.strictEqual(r.asks(), 0);
  const m = rig();
  m.tap(K.Alt); m.pair.other(); m.tap(K.Alt);
  assert.strictEqual(m.asks(), 0);
});

test("Ctrl twice is nobody's pair here: it is watched only for AltGr", () => {
  const r = rig();
  r.tap(K.Ctrl); r.tap(K.Ctrl);
  assert.strictEqual(r.asks(), 0);
  // And a Ctrl tap between two Alt taps is another key.
  r.wait(1000); r.tap(K.Alt); r.tap(K.Ctrl, 80); r.tap(K.Alt, 80);
  assert.strictEqual(r.asks(), 0);
});

test("with Right Alt as the one key, only Left Alt twice asks", () => {
  const r = rig({ oneKeyCode: K.AltRight });
  // Right Alt twice is the one key's (talk mode), AltGr's Ctrl and all.
  for (let i = 0; i < 2; i++) { r.down(K.Ctrl, 150); r.down(K.AltRight, 2); r.up(K.Ctrl, 60); r.up(K.AltRight, 1); }
  assert.strictEqual(r.asks(), 0);
  r.wait(1000); r.tap(K.Alt); r.tap(K.Alt);
  assert.strictEqual(r.asks(), 1);
});

test("a Mac: either Option twice asks beside Right ⌘; nothing is made of a key the hook does not know", () => {
  const mac = rig({ platform: "darwin", oneKeyCode: 3676 });
  mac.tap(K.AltRight); mac.tap(K.AltRight);
  assert.strictEqual(mac.asks(), 1);
  const none = createAskPair({ UiohookKey: K, platform: "win32", key: "Hyper", oneKeyCode: K.CtrlRight, onAsk: () => {} });
  assert.strictEqual(none.active, false);
  none.keyDown(K.Alt); none.keyUp(K.Alt); none.other();
});

test("a key repeating under a held finger is one press, not a pair (Windows repeats a held key)", () => {
  const r = rig();
  r.down(K.Alt, 150);
  for (let i = 0; i < 6; i++) { r.up(K.Alt, 30); r.down(K.Alt, 1); }
  r.up(K.Alt, 30);
  assert.strictEqual(r.asks(), 0);
});
