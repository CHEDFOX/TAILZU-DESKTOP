// What is put at Xode's prompt: the file and its lines, the way xode names files (@src/cart/total.ts:12-20), and a problem's words.

"use strict";

const path = require("path");

/** The file as Xode names it, from the project's folder; "" when it is outside it. */
function nameOf(folder, file) {
  const rel = path.relative(folder, file);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "";
  return rel.split(path.sep).join("/");
}

/** "@src/a.ts", "@src/a.ts:12" or "@src/a.ts:12-20". Lines are counted from 1; a selection that ends before a line's first letter doesn't take that line. */
function refOf(name, sel) {
  if (!name) return "";
  if (!sel || sel.isEmpty) return `@${name}`;
  const from = sel.start.line + 1;
  const to = sel.end.line + (sel.end.character === 0 && sel.end.line > sel.start.line ? 0 : 1);
  return `@${name}:${from}${to > from ? `-${to}` : ""}`;
}

/** One line, with nothing a terminal would act on. */
const flat = (text, max = 600) => {
  // eslint-disable-next-line no-control-regex
  const t = String(text).replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").replace(/ {2,}/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** "Fix this in @src/a.ts:12: Cannot find name 'x' (ts 2304)" */
function fixWords(name, d) {
  const code = d.code && typeof d.code === "object" ? d.code.value : d.code;
  const who = [d.source, code].filter((x) => x !== undefined && x !== null && x !== "").join(" ");
  return `Fix this in @${name}:${d.range.start.line + 1}: ${flat(d.message)}${who ? ` (${flat(who, 60)})` : ""}`;
}

module.exports = { nameOf, refOf, fixWords, flat };
