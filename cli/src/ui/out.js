// Printing: lines, Xode's boxes, plans, progress, and errors (always with secrets taken out). Once the input layer is attached,
// everything goes above the prompt and the status line (input.js), so what is being typed is never broken.

"use strict";

const { painter } = require("./paint");
const { termOf } = require("./term");
const { boxLines } = require("./box");
const { planLines } = require("./plan");
const { stageLine, activityLine } = require("./progress");
const { redact } = require("../api/redact");

// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b\[[0-9;:]*m|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[P^_X][^\u001b]*(?:\u001b\\)?|\u001b\[[0-?]*[ -/]*[@-~]?|\u001b[ -~]?|[\u0000-\u0008\u000b-\u001a\u001c-\u001f\u007f-\u009f]/g;
/** `text` with every terminal control taken out but colours, tabs and new lines. */
const plainEscapes = (text) => String(text).replace(ESCAPES, (m) => (/^\u001b\[[0-9;:]*m$/.test(m) ? m : ""));

function createOut({ stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  const term = termOf(stdout, env);
  const paint = painter(term.color);
  let input = null;
  // Text here comes from a model and from repositories: only colours are let through to the terminal. An escape can otherwise
  // rename the window, write to the clipboard or hide what a line says.
  const write = (raw, stream = stdout) => { const text = plainEscapes(raw); return input ? input.print(text, stream) : stream.write(text + "\n"); };
  const view = { term, paint };

  return {
    term,
    paint,
    /** Prints through the input layer from now on. */
    attach(i) { input = i; },
    line(text = "") { write(text); },
    lines(list) { for (const l of list) write(l); },
    box(text, title) { for (const l of boxLines(text, { title, ...view })) write(l); },
    plan(plan, o = {}) { for (const l of planLines(plan, { ...view, ...o })) write(l); },
    stage(i) { write(stageLine(i, view)); },
    activity(text) { write(activityLine(text, view)); },
    note(text) { write(paint.dim(text)); },
    good(text) { write(paint.green(text)); },
    warn(text) { write(paint.yellow(text)); },
    /** An error, on stderr, with any secret taken out. */
    error(text) { write(paint.red(redact(text)), stderr); },
  };
}

module.exports = { createOut, plainEscapes };
