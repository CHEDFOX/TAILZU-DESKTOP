// ASK'S OWN PAIR, BESIDE THE ONE KEY: Alt twice still asks.
//
// With the one key on (the default on a Mac and on Windows) the key hook used
// to watch that key and nothing else: no double-taps at all, so "tap Alt
// twice", which the site, the README and Ask's own cards all say, did
// nothing on every default install. The one key still does everything it did
// (hold to talk, and the words go to Ask when they are a question); this puts
// Ask's pair back next to it, and only Ask's: no pair dictates here.
//
// What keeps the two keys apart:
//   - the one key's own keycode is never half of Ask's pair. With Right Alt
//     as the one key, only LEFT Alt twice asks; the right one is the one
//     key's, tapped twice for talk mode;
//   - every other key, the one key among them, is "another key" to the
//     detector (tapDetector.js): Alt, Right Ctrl, Alt is not a pair;
//   - on Windows, Right Alt on a layout with AltGr comes as a left Ctrl and
//     then Right Alt. Left Ctrl is watched here only so that the detector can
//     forget that Ctrl (its altGr guard); a real Ctrl pair does nothing.
//
// No Electron and no hook in here: main.js feeds it the hook's events, and
// the tests feed it the sequences a keyboard really sends.

const { createTapDetector } = require("./tapDetector.js");

/** The hook's codes for a key by its name ("Alt": left and right), as main.js's tapCodes has them. */
function codesFor(name, UiohookKey) {
  return [UiohookKey[name], UiohookKey[`${name}Right`]].filter((c) => typeof c === "number");
}

/**
 * @param {object} o
 * @param {object} o.UiohookKey          the hook's key table (Ctrl, CtrlRight, Alt, AltRight, ...)
 * @param {string} o.platform            process.platform
 * @param {string} o.key                 Ask's key by name (desktop.agent.tapKey, "Alt")
 * @param {number|null} [o.oneKeyCode]   the one key's own keycode, which is never Ask's
 * @param {() => void} o.onAsk           the pair was made
 * @param {object} [o.timings]           maxHoldMs, gapMs, minGapMs, otherKeyTtlMs, altGrMs: numbers or functions (tapDetector.js)
 * @param {() => number} [o.now]         for the tests
 * @returns {{ active: boolean, keyDown(keycode: number): void, keyUp(keycode: number): void, other(): void }}
 */
function createAskPair(o) {
  const K = o.UiohookKey || {};
  const key = String(o.key || "");
  const codes = codesFor(key, K).filter((c) => c !== o.oneKeyCode);
  const none = { active: false, keyDown() {}, keyUp() {}, other() {} };
  if (!key || !codes.length || typeof o.onAsk !== "function") return none;

  // Windows' AltGr: only where Right Alt is one of Ask's codes and Ask's key is not Ctrl itself.
  const altGr = o.platform === "win32" && key !== "Ctrl" && typeof K.Ctrl === "number" && typeof K.AltRight === "number"
    && codes.includes(K.AltRight);
  const groups = [{ name: key, codes }, ...(altGr ? [{ name: "Ctrl", codes: [K.Ctrl] }] : [])];
  const nameFor = (keycode) => { const g = groups.find((x) => x.codes.includes(keycode)); return g ? g.name : null; };

  const t = o.timings || {};
  const taps = createTapDetector({
    names: groups.map((g) => g.name),
    onPair: (name) => { if (name === key) o.onAsk(); },
    ...(altGr ? { altGr: { ctrl: "Ctrl", ctrlCode: K.Ctrl, alt: key, altRightCode: K.AltRight } } : {}),
    altGrMs: t.altGrMs, maxHoldMs: t.maxHoldMs, minHoldMs: t.minHoldMs, gapMs: t.gapMs, minGapMs: t.minGapMs, otherKeyTtlMs: t.otherKeyTtlMs,
    ...(o.now ? { now: o.now } : {}),
  });
  return {
    active: true,
    keyDown: (keycode, at) => taps.keyDown(nameFor(keycode), keycode, at),
    keyUp: (keycode, at) => taps.keyUp(nameFor(keycode), keycode, at),
    other: () => taps.other(),
  };
}

module.exports = { createAskPair, codesFor };
