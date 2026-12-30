// An action in words: its line in the history, the sentence it is confirmed
// with, and what the guide shows while it runs.

const { str, squash, clip } = require("./helpers.js");
const { appWords } = require("./risk.js");

/** The action line for the history, in the server's own line protocol. */
/** A place in the picture as the planner writes it: "(x,y)". */
const spot = (p) => (Array.isArray(p) && p.length === 2 ? `(${Math.round(Number(p[0]) || 0)},${Math.round(Number(p[1]) || 0)})` : "(?)");

function actionLine(a) {
  const id = str(a.id);
  switch (a.kind) {
    case "press": return `PRESS ${id}`;
    case "set": return `SET ${id} | ${clip(squash(a.text), 80)}`;
    case "type": return `TYPE ${clip(squash(a.text), 80)}`;
    case "key": return `KEY ${squash(a.keys || a.text)}`;
    case "scroll": return `SCROLL ${squash(a.dir) || "down"}${id ? " " + id : ""}`;
    case "focus": return `FOCUS ${id}`;
    case "system": return `SYSTEM ${clip(str(a.act), 20)}${a.value != null ? " " + Number(a.value) : ""}${a.inS ? " in " + Number(a.inS) + " s" : ""}`;
    case "tv": return `TV ${clip(str(a.act), 20)}${a.value != null ? " " + Number(a.value) : ""}${a.text ? " " + clip(squash(a.text), 80) : ""}`;
    case "open": return `OPEN ${clip(squash(a.app || a.text), 60)}`;
    // A place in the picture, by the hands that see: where (0–1000 of the picture), and what it is.
    case "click": return `${a.button === "right" ? "RIGHTCLICK" : a.count === 2 ? "DOUBLECLICK" : "CLICK"} ${a.id != null ? id : spot(a.at)}${a.label ? " | " + clip(squash(a.label), 60) : ""}`;
    case "drag": return `DRAG ${spot(a.at)} -> ${spot(a.to)}${a.label ? " | " + clip(squash(a.label), 60) : ""}`;
    default: return clip(str(a.kind).toUpperCase(), 20);
  }
}

const prettyKeys = (k) => squash(k).split("+").map((p) => (p ? p[0].toUpperCase() + p.slice(1) : p)).join("+");
const quoted = (el) => (el && el.role !== "window" && squash(el.label) ? `“${clip(squash(el.label), 60)}”` : "");

/** What an action is, for spotting the run doing it again: its kind and the
 *  role and label of what it acts on (ids are renumbered every walk), plus
 *  the keys, text, direction or app that make it this action and not
 *  another. */
function fingerprint(a, target) {
  const who = target ? `${str(target.role)}:${squash(target.label).toLowerCase()}` : "";
  switch (a.kind) {
    case "key": return `key|${who}|${squash(a.keys || a.text).toLowerCase()}`;
    case "system": return `system|${str(a.act)}|${str(a.value)}`;
    case "tv": return `tv|${str(a.act)}|${str(a.value)}|${squash(a.text).toLowerCase()}`;
    case "type": return `type|${who}|${squash(a.text)}`;
    case "scroll": return `scroll|${who}|${squash(a.dir).toLowerCase() || "down"}`;
    case "open": return `open|${appWords(a.app || a.text).join(" ")}`;
    // Where it clicks is what it clicks: the same place three times is the loop, not every click.
    case "click": return `click|${a.id != null ? who || str(a.id) : spot(a.at)}|${a.button === "right" ? "right" : "left"}|${a.count === 2 ? 2 : 1}`;
    case "drag": return `drag|${spot(a.at)}|${spot(a.to)}`;
    default: return `${a.kind}|${who}`;
  }
}

/** The sentence a risky action is confirmed with: the server's, which knows
 *  what is being sent where, or one made here when only this side thought it
 *  needed asking. */
function confirmText(a, target) {
  const given = squash(a.confirm);
  if (given) return clip(given, 240);
  const name = quoted(target);
  const text = clip(squash(a.text), 80);
  switch (a.kind) {
    case "press": return name ? `Press ${name}?` : "Press it?";
    case "set": return `Put “${text}” in ${name || "the field"}?`;
    case "type": return `Type “${text}”?`;
    case "key": return `Press ${prettyKeys(a.keys || a.text)}${name ? ` in ${name}` : ""}?`;
    case "open": return `Open ${clip(squash(a.app || a.text), 60)}?`;
    case "scroll": return `Scroll ${squash(a.dir) || "down"}?`;
    case "focus": return name ? `Go to ${name}?` : "Go there?";
    case "click": return a.label ? `Click “${clip(squash(a.label), 60)}”?` : "Click there?";
    case "drag": return a.label ? `Drag “${clip(squash(a.label), 60)}”?` : "Drag it?";
    case "tv": return "Do this on the TV?";
    default: return "Go ahead?";
  }
}

/** What the guide shows while the action runs. */
function acting(a, target) {
  const name = quoted(target);
  switch (a.kind) {
    case "press": return name ? `Pressing ${name}` : "Pressing";
    case "set": return name ? `Filling in ${name}` : "Filling it in";
    case "type": return "Typing";
    case "key": return `Pressing ${prettyKeys(a.keys || a.text)}`;
    case "scroll": return `Scrolling ${squash(a.dir) || "down"}`;
    case "focus": return name ? `Going to ${name}` : "Going there";
    case "system": return { shutdown: "Shutting down", restart: "Restarting", sleep: "Going to sleep", hibernate: "Hibernating", signout: "Signing out", lock: "Locking", screenshot: "Taking a screenshot", emptytrash: "Emptying the trash" }[str(a.act)] || "On it";
    case "tv": return str(a.act) === "open" && a.text ? `Opening ${clip(squash(a.text), 60)} on the TV` : "On the TV";
    case "open": return `Opening ${clip(squash(a.app || a.text), 60)}`;
    case "click": return a.label ? `Clicking “${clip(squash(a.label), 60)}”` : "Clicking";
    case "drag": return a.label ? `Moving “${clip(squash(a.label), 60)}”` : "Dragging";
    default: return "Working";
  }
}

module.exports = { actionLine, fingerprint, confirmText, acting };
