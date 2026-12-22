/**
 * THE KEYS A PERSON CHOOSES FOR THEMSELVES: taking notes, and Ask.
 *
 * Dictation has the one key (dictation/oneKey.js). Notes and Ask are said with it ("take notes", a question), which is no use in
 * the middle of a call or a quiet room, so each may also have a chord of the person's own: pressed in the window's settings
 * (fromEvent, here, turns the press into Electron's accelerator), checked again by the main process (clean), bound there
 * (main.js bindChosenKeys), and shown back as keycaps (pretty).
 *
 * A chord is one key with Ctrl, Alt or ⌘ held (Shift may join them, never stand alone: Shift+N is a capital N), or a function
 * key by itself. Nothing else is taken: a bare letter would be typed into every app, and Esc is how the choosing is left.
 *
 * Loaded by the window (as TailzuKeyChoice) and by the main process and the tests (as a module).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.TailzuKeyChoice = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** What may be chosen a key for. */
  const FEATURES = ["notes", "ask"];

  const MODIFIERS = ["Command", "Control", "Alt", "Shift", "Super"];
  /** A press's physical key (KeyboardEvent.code) as Electron names it. */
  const NAMED = {
    Space: "Space", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".",
    Slash: "/", Backslash: "\\", Backquote: "`", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
    Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert",
  };
  function keyOf(code) {
    const c = String(code || "");
    let m = /^Key([A-Z])$/.exec(c);
    if (m) return m[1];
    m = /^Digit([0-9])$/.exec(c);
    if (m) return m[1];
    m = /^F([1-9]|1[0-9]|2[0-4])$/.exec(c);
    if (m) return "F" + m[1];
    return Object.prototype.hasOwnProperty.call(NAMED, c) ? NAMED[c] : "";
  }
  const isFunctionKey = (k) => /^F([1-9]|1[0-9]|2[0-4])$/.test(k);
  const KEYS = new Set(Object.values(NAMED).concat(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split(""), Array.from({ length: 24 }, (_, i) => "F" + (i + 1))));

  /**
   * A key press in the window, as a chord.
   *   { accel }   a chord that may be chosen
   *   { wait }    only modifiers are down so far: keep listening
   *   { cancel }  Esc: leave the choosing
   *   { bad }     "modifier": a key with nothing held (or Shift alone); "key": a key that is not offered
   * `mac`: ⌘ is Command and Ctrl is Control there; elsewhere Ctrl is Control and the Windows key is Super.
   */
  function fromEvent(e, mac) {
    const code = String((e && e.code) || "");
    if (code === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) return { cancel: true };
    if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(code)) return { wait: true };
    const key = keyOf(code);
    if (!key) return { bad: "key" };
    const mods = [];
    if (e.metaKey) mods.push(mac ? "Command" : "Super");
    if (e.ctrlKey) mods.push("Control");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey) mods.push("Shift");
    const strong = mods.some((m) => m !== "Shift");
    if (!strong && !isFunctionKey(key)) return { bad: "modifier" };
    return { accel: mods.concat(key).join("+") };
  }

  /**
   * A chord from anywhere (the window, a config file), as the main process takes it: the same rules again, in one spelling
   * (Command, Control, Alt, Shift, Super, in that order, then the key). "" stays "": no key. Anything else: null.
   */
  function clean(v) {
    if (v === "" || v == null) return "";
    if (typeof v !== "string" || v.length > 60) return null;
    const parts = v.split("+").map((p) => p.trim());
    // "+" itself is not offered, so an empty part is always a mistake.
    if (parts.some((p) => !p)) return null;
    const raw = parts.pop();
    const key = raw.length === 1 ? raw.toUpperCase() : raw;
    if (!KEYS.has(key)) return null;
    const alias = { Cmd: "Command", Ctrl: "Control", Option: "Alt", Meta: "Super", CommandOrControl: "CommandOrControl", CmdOrCtrl: "CommandOrControl" };
    const mods = new Set();
    for (const p of parts) {
      const m = Object.prototype.hasOwnProperty.call(alias, p) ? alias[p] : p;
      if (m !== "CommandOrControl" && MODIFIERS.indexOf(m) < 0) return null;
      mods.add(m);
    }
    const strong = [...mods].some((m) => m !== "Shift");
    if (!strong && !isFunctionKey(key)) return null;
    const order = ["CommandOrControl"].concat(MODIFIERS);
    return order.filter((m) => mods.has(m)).concat(key).join("+");
  }

  /** The same chord whatever it was written as on this system ("CommandOrControl+Alt+N" is "Control+Alt+N" on a PC). */
  function same(a, b, mac) {
    const norm = (x) => String(clean(x) || "").replace("CommandOrControl", mac ? "Command" : "Control");
    return !!a && !!b && norm(a) === norm(b);
  }

  /** As keycaps: ["Ctrl", "Alt", "N"], or ["⌘", "⌥", "N"] on a Mac. */
  function caps(accel, mac) {
    const a = clean(accel);
    if (!a) return [];
    const names = mac ? { CommandOrControl: "⌘", Command: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧", Super: "Super" }
      : { CommandOrControl: "Ctrl", Command: "Cmd", Control: "Ctrl", Alt: "Alt", Shift: "Shift", Super: "Win" };
    return a.split("+").map((p) => (Object.prototype.hasOwnProperty.call(names, p) ? names[p] : p));
  }
  const pretty = (accel, mac) => caps(accel, mac).join("+");

  return { FEATURES, fromEvent, clean, same, caps, pretty };
});
