"use strict";
/**
 * CHOOSING A KEY FOR NOTES OR FOR ASK, in the window (shared/keyChoice.js has the rules; the main process binds it).
 *
 * The server draws the row: the key as it is (`state.desktop.notesKey`, `askKey`, through the Keys node), Change and Remove.
 * Change runs the action `desktop.key` with the feature, and from then until a chord is taken the window listens:
 *
 *   state.desktop.keyFor   "notes" | "ask" while it listens for that one's chord, else ""
 *   state.desktop.keyWhy   why the last press was not taken: "modifier" (hold Ctrl, Alt or ⌘ with it), "key" (that key is not
 *                          offered), "same" (already the key for something else), "taken" (another app holds it), "failed"
 *
 * Esc, or Change again, leaves it as it was. Every press while it listens is the window's alone: nothing is typed, and no
 * shortcut of the page's own runs.
 */
let KEY_PICK = "";   // the feature it listens for
let KEY_WHY = "";

/** This computer's settings as the pages read them, with the choosing on top. Every place that sets state.desktop uses it. */
function desktopState() { return Object.assign({}, LOCAL, { keyFor: KEY_PICK, keyWhy: KEY_WHY }); }
function keyShow() { STATE.desktop = desktopState(); repaint(); }

function keyStop() {
  KEY_PICK = ""; KEY_WHY = "";
  window.removeEventListener("keydown", keyPressed, true);
}

async function keyTake(feature, accel) {
  try {
    const r = await window.tailzuApp.setKey(feature, accel);
    if (r && r.config && typeof r.config === "object") LOCAL = r.config;
    if (r && r.ok) { keyStop(); keyShow(); return; }
    KEY_WHY = (r && typeof r.why === "string" && r.why) || "failed";
  } catch { KEY_WHY = "failed"; }
  keyShow();
}

function keyPressed(e) {
  if (!KEY_PICK) return;
  e.preventDefault(); e.stopPropagation();
  if (e.repeat) return;
  const K2 = window.TailzuKeyChoice;
  const got = K2.fromEvent(e, (LOCAL && LOCAL.os) === "mac");
  if (got.wait) return;
  if (got.cancel) { keyStop(); keyShow(); return; }
  if (got.bad) { KEY_WHY = got.bad; keyShow(); return; }
  void keyTake(KEY_PICK, got.accel);
}

/** The action `desktop.key`. */
function keyChoose(feature, clear) {
  if (!window.TailzuKeyChoice || window.TailzuKeyChoice.FEATURES.indexOf(feature) < 0) return;
  if (!window.tailzuApp || typeof window.tailzuApp.setKey !== "function") return;
  if (clear) { keyStop(); return keyTake(feature, ""); }
  // Change, pressed again for the one it listens for: leave it as it was.
  if (KEY_PICK === feature) { keyStop(); keyShow(); return; }
  keyStop();
  KEY_PICK = feature;
  window.addEventListener("keydown", keyPressed, true);
  keyShow();
}
