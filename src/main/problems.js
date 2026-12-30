/**
 * WHEN THE APP BREAKS, WE HEAR OF IT. An error nobody caught, a page that went away and a helper process that died are told to the server
 * (POST /v1/app/problem, TAILZU-BACKEND docs/app-problems.md), so a bad release is seen the same hour and not when somebody writes in.
 *
 * What goes: which kind it was, the error's name, its words with everything a person could have put in them taken out, where in the app's own code
 * it was, and the version, system and chip. Never: who it is, what was typed, said or read, an address, a file's place on the computer.
 *
 * The same problem is told once a day and only a few a day (knob desktop.problems.perDay, 0 for none). One that cannot be sent, because
 * there is no network or because the app is going down with it, is kept in a file and sent at the next start.
 */
const path = require("path");

const DAY = 24 * 60 * 60 * 1000;
const KEEP = 10;
const FRAMES = 12;

/** An error's words without what a person could have put in them: quoted text, addresses, places on the disk, emails, long numbers and keys. */
function plainWords(s) {
  return String(s == null ? "" : s)
    .replace(/\bhttps?:\/\/[^\s"'`)]+/gi, "<address>")
    .replace(/[^\s@"'`<>]+@[^\s@"'`<>]+/g, "<email>")
    .replace(/(["'`“”‘’])(?:(?!\1)[^\n]){1,}\1|“[^”\n]*”|‘[^’\n]*’/g, "<words>")
    .replace(/(?:[A-Za-z]:\\|\\\\|~?\/)[^\s:"'`)]*(?:[\\/][^:"'`)\n]*)*/g, "<file>")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "<key>")
    .replace(/\d{5,}/g, "<number>")
    .split("\n")[0].trim().slice(0, 200);
}

/** Where it was, in the app's own files only: "src/main/main.js:247:3 name". A frame of Node's or Electron's own is kept as it is named. */
function plainStack(stack) {
  const out = [];
  for (const line of String(stack || "").split("\n")) {
    const m = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const file = m[2].replace(/\\/g, "/").replace(/^file:\/\//, "");
    const own = /(?:^|\/)((?:src|cli|assets|node_modules)\/[\w@./-]+|botLooks\.js|botTiles\.js|knobs\.js)$/.exec(file);
    const where = own ? own[1] : /^(?:node|electron)[:/][\w/.-]+$/.test(file) ? file : "<file>";
    const name = /^[\w$.<> \[\]#]{1,80}$/.test(m[1] || "") ? m[1].trim() : "";
    out.push(`${where}:${m[3]}:${m[4]}${name ? " " + name : ""}`);
    if (out.length >= FRAMES) break;
  }
  return out;
}

/** Which of our pages it was, by its file's name; any other address is only "a site". */
function pageName(url) {
  const u = String(url || "");
  if (/^file:/i.test(u)) return path.posix.basename(u.split(/[?#]/)[0]).replace(/[^\w.-]/g, "").slice(0, 40) || "page";
  return /^https?:/i.test(u) ? "a site" : "page";
}

/**
 * @param {object} o
 * @param {Function} o.fetch      fetch(url, init)
 * @param {Function} o.baseUrl    the server's address now
 * @param {string}   o.file       where what could not be sent is kept
 * @param {object}   o.fs
 * @param {object}   o.about      { version, platform, arch, os, electron, edition }
 * @param {Function} o.perDay     how many a day at most (a knob)
 * @param {Function} [o.now]
 */
function createProblems(o) {
  const now = o.now || Date.now;
  let kept = { told: {}, waiting: [] };
  try {
    const was = JSON.parse(o.fs.readFileSync(o.file, "utf8"));
    if (was && was.told && typeof was.told === "object" && Array.isArray(was.waiting)) kept = { told: was.told, waiting: was.waiting.slice(0, KEEP) };
  } catch { /* the first one, or a file cut short */ }
  const save = () => { try { o.fs.writeFileSync(o.file, JSON.stringify(kept), { mode: 0o600 }); } catch { /* told now or not at all */ } };
  let sending = null;

  async function sendAll() {
    while (kept.waiting.length) {
      const p = kept.waiting[0];
      let res;
      try { res = await o.fetch(o.baseUrl().replace(/\/+$/, "") + "/v1/app/problem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) }); }
      catch { return; }
      // Busy or down: later. Anything else it said is its answer, and asking again would not change it.
      if (res.status === 429 || res.status >= 500) return;
      kept.waiting = kept.waiting.filter((x) => x !== p);
      save();
    }
  }
  /** Send what waits. One at a time; never throws. */
  const flush = () => (sending = sending || sendAll().catch(() => {}).finally(() => { sending = null; }));

  /** Something broke. `what`: error | promise | page | helper. */
  function note(what, err, where) {
    try {
      const max = Math.max(0, Math.floor(o.perDay()));
      const at = now();
      for (const k of Object.keys(kept.told)) if (!(at - kept.told[k] < DAY)) delete kept.told[k];
      const p = { what, name: plainWords((err && err.name) || "Error").slice(0, 60) || "Error", said: plainWords((err && err.message) || (typeof err === "string" ? err : "")), stack: plainStack(err && err.stack), ...(where ? { where } : {}), at, ...o.about };
      const same = [what, p.name, p.said, p.stack[0] || "", where || ""].join("|");
      if (kept.told[same] || Object.keys(kept.told).length >= max) return false;
      kept.told[same] = at;
      kept.waiting = [...kept.waiting, p].slice(-KEEP);
      save();
      void flush();
      return true;
    } catch { return false; } // the reporter never adds a problem of its own
  }

  return { note, flush, waiting: () => kept.waiting.length };
}

/** Every process and page of the app, watched. `quitting`: a page that goes with the app is no problem. */
function watchApp(app, problems, quitting) {
  app.on("render-process-gone", (_e, wc, d) => {
    const why = (d && d.reason) || "gone";
    if (why === "clean-exit" || quitting()) return;
    let url = ""; try { url = wc.getURL(); } catch { /* gone */ }
    problems.note("page", { name: "PageGone", message: `${why} ${(d && d.exitCode) || 0}` }, pageName(url));
  });
  app.on("child-process-gone", (_e, d) => {
    const why = (d && d.reason) || "gone";
    if (why === "clean-exit" || quitting()) return;
    problems.note("helper", { name: "HelperGone", message: `${why} ${(d && d.exitCode) || 0}` }, String((d && (d.serviceName || d.type)) || "").replace(/[^\w. -]/g, "").slice(0, 40) || "helper");
  });
}

module.exports = { createProblems, watchApp, plainWords, plainStack, pageName };
