// WHAT A SERVER PRINTED, BEFORE ANYBODY READS IT.
//
//   collector({ onText }) -> { write(chunk), end(), text(), omitted }
//
// Line by line: colours and other terminal codes out, characters that hide or reorder text out, a progress bar kept as its last
// state, keys and passwords replaced by [hidden] and a private key's lines held back whole. Then the size: the first part and the
// last part are kept, and what is between is counted. On a server with xode this happens THERE, so what is hidden never leaves it;
// over SSH it happens as the output arrives (TAILZU-BACKEND's copy, shared/servers/output.cjs, by scripts/copy-ops.js).

"use strict";

const HEAD = 24 * 1024;
const TAIL = 40 * 1024;

const PATTERNS = [
  [/\bgh[pousr]_[A-Za-z0-9]{20,255}\b/g, "[hidden]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,255}/g, "[hidden]"],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, "[hidden]"],
  [/\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/g, "[hidden]"],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, "[hidden]"],
  [/\bx(?:dt|dk|sv)_[A-Za-z0-9._~+/=-]{8,}/g, "[hidden]"],
  [/\b[sr]k[-_](?:live|test|proj|ant)[-_][A-Za-z0-9_-]{12,}/g, "[hidden]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, "[hidden]"],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^:/@\s]*):[^/@\s]+@/gi, "$1:[hidden]@"],
  [/(authorization\s*[:=]\s*["']?(?:bearer|basic|token)\s+)[^\s"']+/gi, "$1[hidden]"],
  [/((?:api[_-]?key|apikey|secret(?:[_-]?(?:key|access[_-]?key))?|client[_-]?secret|auth[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|password|passwd|passphrase|token)["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, "$1[hidden]"],
];

function hide(line) {
  let s = line;
  for (const [re, to] of PATTERNS) s = s.replace(re, to);
  return s;
}

/* eslint-disable no-control-regex */
const CODES = /\u001b(?:\[[0-9;?<=>]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-_])/g;
/** Characters that draw nothing or turn text around: with them a line can read as something it isn't. */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/* eslint-enable no-control-regex */

function plain(line) {
  const s = line.replace(CODES, "").replace(/\r+$/, "");
  return s.slice(s.lastIndexOf("\r") + 1).replace(UNSEEN, "");
}

function collector({ onText = null, head = HEAD, tail = TAIL } = {}) {
  let pending = "";
  let inKey = false;
  let first = "";
  let last = "";
  let omitted = 0;

  const keep = (s) => {
    if (onText) onText(s);
    if (!last && first.length + s.length <= head) { first += s; return; }
    last += s;
    // Cut on a line, and only now and then: this runs for every line of a command that may print millions.
    if (last.length > tail * 2) {
      const at = last.indexOf("\n", last.length - tail) + 1 || last.length - tail;
      omitted += at;
      last = last.slice(at);
    }
  };
  const line = (raw) => {
    const s = plain(raw);
    if (inKey) { if (/-----END [A-Z0-9 ]*PRIVATE KEY/.test(s)) inKey = false; return ""; }
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY/.test(s)) { inKey = !/-----END [A-Z0-9 ]*PRIVATE KEY/.test(s); return "[hidden]"; }
    return hide(s);
  };
  return {
    write(chunk) {
      pending += chunk;
      let out = "";
      let at;
      let from = 0;
      while ((at = pending.indexOf("\n", from)) >= 0) {
        const wasKey = inKey;
        const s = line(pending.slice(from, at));
        if (!wasKey) out += s + "\n";
        from = at + 1;
      }
      pending = pending.slice(from);
      if (pending.length > 64 * 1024) { const wasKey = inKey; const s = line(pending); if (!wasKey) out += s + "\n"; pending = ""; }
      if (out) keep(out);
    },
    end() {
      if (pending) { const wasKey = inKey; const s = line(pending); pending = ""; if (!wasKey && s) keep(s); }
    },
    text() {
      if (!omitted) return first + last;
      return `${first}[${omitted} characters left out here]\n${last}`;
    },
    get omitted() { return omitted; },
  };
}

/** One finished text, cleaned the same way. */
function clean(text) {
  const c = collector({ head: Infinity });
  c.write(String(text));
  c.end();
  return c.text();
}

module.exports = { collector, clean };
