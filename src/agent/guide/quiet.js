// A TASK FROM THE PHONE, DONE WITH NOTHING OF ASK'S ON THIS SCREEN ("open Spotify on my laptop": surfaces/tasks,
// TAILZU-BACKEND src/computer). The app runs it as it runs any question; this page keeps the question to itself: no Blip, no
// card, no voice, no ring. The answer is a message in the chat it was asked in.
//
//   the tasks page says    { quiet: true }            the next question is a task: hold it
//                          { quiet: true, up: true }  the one that is up is (this window was made for it, and missed the first)
//                          { quiet: false }           it did not start
//                          { stop: true }             its Stop was pressed
//   and is told            { kept: true }             it is kept off the screen
//                          { needs: true }            a card came up that wants an answer
//                          { ended: { how, text } }   over: "done", "error" or "stopped", with what was said here of it
//
// A CARD THAT NEEDS THEM IS SHOWN (a yes, a sign-in): Blip comes out with it, as for any question of theirs, and goes when the task is over.
"use strict";

const QUIET_ARM_MS = 20000;     // a question this long after being told of one is somebody else's
const QUIET_WORDS_MS = 400;     // its last words come right behind its end
// The question that is up, quiet or not: its show and heard as they came, its state, what was said. `on`: it is a task. `out`: Blip is out for it.
const Q = { armedAt: -1e9, on: false, out: false, told: false, words: "", state: "", show: null, showAt: -1e9, heard: null, timer: 0 };

const tellTasks = (data) => { try { bridge.note("surface:tasks", data); } catch { /* nobody to tell */ } };
/** The marks are the other window's: it reads here whether they are wanted. */
const quietMarks = (on) => { try { if (on) localStorage.setItem("ask.quiet", "1"); else localStorage.removeItem("ask.quiet"); } catch { /* no store: they are drawn */ } };
const marksHeld = () => { try { return localStorage.getItem("ask.quiet") === "1"; } catch { return false; } };

function quietBegin() {
  Object.assign(Q, { armedAt: -1e9, on: true, out: false, told: false });
  quietMarks(true);
  tellTasks({ kept: true });
  quietOverSoon();
}
function quietEnd() {
  clearTimeout(Q.timer);
  Q.on = Q.out = false;
  quietMarks(false);
}
/** Done, or gone wrong: over in a moment, with the words that come behind it. */
function quietOverSoon() {
  clearTimeout(Q.timer);
  if (Q.on && (Q.state === "done" || Q.state === "error")) Q.timer = setTimeout(() => quietOver(Q.state), QUIET_WORDS_MS);
}
/** Over: said once, and the question put away, so the next one need not wait for a card nobody sees. */
function quietOver(how) {
  if (Q.told) return;
  Q.told = true;
  tellTasks({ ended: { how, text: Q.words.trim().slice(0, 1500) } });
  bridge.dismiss();
}
/** A card needs them: the question comes up after all, as it would have, with what was asked. */
function quietOut() {
  Q.out = true;
  quietMarks(false);
  tellTasks({ needs: true });
  handlers.show(Object.assign({}, Q.show || { type: "show" }, { state: "thinking", bare: true }));
  handlers.card();
  if (Q.heard) handlers.heard(Q.heard);
}

/** What the tasks page says of the next question, or of this one. */
function quietNote(d) {
  if (d.stop === true) { if (Q.on) quietOver("stopped"); return; }
  if (d.quiet === false) { Q.armedAt = -1e9; return; }
  if (d.quiet !== true || Q.on) return;
  if (d.up !== true) { Q.armedAt = now(); return; }
  if (!S.shown || now() - Q.showAt > 5000) return;
  // It is up already, a moment ago: taken back before anything of it was drawn.
  quietBegin();
  hide();
  handlers.home();
}

const KEPT_BACK = new Set(["state", "badge", "card", "turn", "mute", "offer", "steps", "point", "unpoint", "draw", "clear", "level"]);
/** Whether a message from the app is taken here, and goes no further (messages.js). */
function quietTakes(m) {
  if (MARKS_LAYER) return (m.type === "point" || m.type === "draw") && marksHeld();
  if (m.type === "note") {
    if (m.from !== "surface:tasks" || !m.data || typeof m.data !== "object") return false;
    quietNote(m.data);
    return true;
  }
  if (m.type === "show") {
    const mine = now() - Q.armedAt < QUIET_ARM_MS;
    // (Asked while the last one was still going, with no "hide" between them.)
    if (Q.on) quietEnd();
    Object.assign(Q, { show: m, showAt: now(), heard: null, words: "", state: m.state });
    if (mine) quietBegin(); else quietMarks(false);
    return mine;
  }
  if (m.type === "heard") Q.heard = m;
  if (m.type === "say") Q.words = (m.append === true ? Q.words + " " : "") + String(m.text || "");
  if (m.type === "state") { Q.state = m.state; quietOverSoon(); }
  if (!Q.on) return false;
  if (m.type === "hide") {
    const out = Q.out;
    if (!Q.told) { Q.told = true; tellTasks({ ended: { how: "stopped", text: Q.words.trim().slice(0, 1500) } }); }
    quietEnd();
    return !out;
  }
  if (m.type === "voice") { bridge.spoken(); return true; }
  if (Q.out) return false;
  if (m.type === "confirm" || m.type === "permission") { quietOut(); return false; }
  return m.type === "say" || m.type === "heard" || KEPT_BACK.has(m.type);
}
// (A run cut off with the app is nobody's by now.)
if (!MARKS_LAYER) quietMarks(false);
