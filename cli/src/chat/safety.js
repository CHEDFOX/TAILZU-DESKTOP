// /safety: Xode reads the whole project for weak spots, and fixes the ones the person picks. Every word on the page is the
// server's (tulmi/src/code/safety); the terminal prints its lines, offers its choices, and sends back what was picked.
//
//   /safety              the page: what a check would read, or the latest check. Opening it spends nothing
//   /safety 3            one finding: how someone gets in, and what to change
//   /safety cover [2]    what was read and what was not, a page of files at a time
//   /safety fix 1 2 5-7  fixes these (also: now, soon, all)
//   /safety stop         stops the check that is going
//
// While a check reads, its progress shows; Esc or Ctrl+C leaves the page and the check goes on. A fix is followed like any
// job. In a pipe the page is printed and nothing is started: a check spends from the month, so it takes a person's yes.
//
// The choices the server may offer, by id: start, again (a new check), carry-on (read the rest), fix:<picks> (fixes those, as
// they stand after the colon), choose (asks which), look (asks for one to read), cover, stop, later. One that this version
// doesn't know is left out.

"use strict";

const { sleep } = require("../util/sleep");

const OFF = "This isn't switched on for your account yet.";
const USAGE = "/safety, then a number to read one, or cover, stop, or fix 1 2 5-7";
const GOES_ON = "The check goes on. /safety shows it.";
const READING = new Set(["starting", "auditing"]);
const KNOWN = /^(?:start|again|carry-on|choose|look|cover|stop|later|fix:.+)$/;
/** Refusals that are about what was typed or about a page that has moved on: said, and the page stays. */
const SAID = new Set(["safety_changed", "safety_running", "no_picks", "nothing_for_xode", "too_many", "nothing_left", "safety_state"]);
/** Of those, the ones after which the page is not what is on the screen any more. */
const MOVED = new Set(["safety_changed", "safety_running", "nothing_left", "safety_state"]);
const MISSES_MAX = 8;

/** A line safe to print: names and code from a repository may hold codes that move the cursor or turn the text around. */
// eslint-disable-next-line no-control-regex
const plain = (l) => String(l).replace(/\t/g, "  ").replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "");

/**
 * Runs one /safety command to its end. o: { api (safetyApi.js), input, out, rest (the words after the command), startFollow(jobId),
 * signal (aborted: the person leaves the page), bar, pollMs, seen (kept by the session: { run }, the list last shown, so that the
 * numbers of "/safety 3" and "/safety fix 1 2" are always that list's, whatever another screen did since) }
 */
async function runSafety({ api, input, out, rest = "", startFollow, signal, bar = null, pollMs = 1500, seen = {} }) {
  let asking = null;
  const gone = () => !!(signal && signal.aborted) || input.closed;
  const onAbort = () => { if (asking && asking.cancel) asking.cancel(); };
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  const wait = async (q) => { asking = q; try { return await q; } finally { asking = null; } };

  const print = (r) => out.lines((r && Array.isArray(r.lines) ? r.lines : []).map(plain));

  /** The page now, printed: { page, choices }. The version is read before the words, so a yes is never to a newer list than the one shown. */
  async function show() {
    const page = await api.page({ signal });
    const r = await api.lines({ signal });
    print(r);
    seen.run = page.run || null;
    const choices = (Array.isArray(r.choices) ? r.choices : []).filter((c) => c && KNOWN.test(c.id) && c.words);
    return { page, choices };
  }

  const latest = async () => {
    const { run } = await api.page({ signal });
    if (!run) out.note("There is no safety check of this project yet. /safety starts one.");
    return run || null;
  };
  /** The run whose list the person saw, or the latest; null, said, when there is none. */
  const runSeen = async () => seen.run || latest();

  /** "/safety fix 1 2": at once when the list was on this screen, and otherwise only after it was. */
  async function fixTyped(picks) {
    if (!input.interactive) { await show(); out.note("Nothing is started from a pipe."); return; }
    if (!seen.run) {
      await show();
      if (!seen.run) return;
      const i = await wait(input.pick({ title: `Fix ${plain(picks)}?`, options: ["Yes", "Not now"] }));
      if (i !== 0 || gone()) return;
    }
    try {
      await fix(seen.run, picks);
    } catch (err) {
      if (!MOVED.has(err.code)) throw err;
      out.warn(plain(err.message));
      await open();
    }
  }

  /** What the check is doing, in a few words. */
  function doing(page) {
    const p = page.progress;
    if (p && p.of > 0 && p.read < p.of) return `Reading: ${p.read} of ${p.of} files`;
    const now = (page.steps || []).find((s) => s.state === "now");
    return now ? plain(now.words) : "Getting ready";
  }

  /** Until the check has ended, or the person leaves the page. */
  async function follow() {
    const since = Date.now();
    let said = "";
    let misses = 0;
    if (bar) bar.show({ word: "Getting ready", since, tail: "esc to leave, it goes on" });
    try {
      for (;;) {
        if (gone()) return false;
        try {
          const page = await api.page({ signal });
          misses = 0;
          if (!READING.has(page.state)) return true;
          const words = doing(page);
          if (bar) bar.update({ word: words });
          if (!(bar && input.screen) && words !== said) out.note(`  ${words}`);
          said = words;
        } catch (err) {
          if (gone()) return false;
          if (err.status > 0 && err.status < 500 && err.status !== 429) throw err;
          misses += 1;
          if (misses > MISSES_MAX) throw err;
        }
        await sleep(pollMs * 3, signal);
      }
    } finally {
      if (bar) bar.hide();
    }
  }

  async function fix(run, picks) {
    const r = await api.fix(run.id, run.v, picks);
    const n = Array.isArray(r.findings) ? r.findings.length : 0;
    out.note(n === 1 ? "Fixing 1." : n ? `Fixing ${n}.` : "Fixing them.");
    startFollow(r.jobId);
  }

  async function look(run) {
    const t = await wait(input.ask("Which one? ", { escCancels: true }));
    const m = /\d+/.exec(t || "");
    if (m) print(await api.one(run.id, m[0]));
  }

  /** Does one choice. "page": show the page again. "menu": only what can be done next. "end": done here. */
  async function act(id, run) {
    if (id === "start" || id === "again") { await api.start(); return "page"; }
    if (id === "carry-on") { await api.carryOn(run.id); return "page"; }
    if (id === "stop") { await api.stop(run.id); return "page"; }
    if (id === "cover") { print(await api.cover(run.id)); return "menu"; }
    if (id === "look") { await look(run); return "menu"; }
    if (id === "choose") {
      const picks = String((await wait(input.ask("Which ones? (like 1 2 5-7) ", { escCancels: true }))) || "").trim();
      if (!picks) return "menu";
      await fix(run, picks);
      return "end";
    }
    if (id.startsWith("fix:")) { await fix(run, id.slice(4).trim()); return "end"; }
    return "end";
  }

  async function open() {
    for (;;) {
      const { page, choices } = await show();
      if (!input.interactive) return;
      if (READING.has(page.state)) {
        if (!(await follow())) { if (!input.closed) out.note(GOES_ON); return; }
        out.line("");
        continue;
      }
      if (page.state === "fixing") { if (page.run && page.run.fixJobId) startFollow(page.run.fixJobId); return; }

      let next = "menu";
      while (next === "menu") {
        if (gone() || !choices.some((c) => c.id !== "later")) return;
        // Esc takes the last one: it is always the one that does nothing.
        const list = [...choices.filter((c) => c.id !== "later"), choices.find((c) => c.id === "later") || { id: "later", words: "Later" }];
        const i = await wait(input.pick({ title: list.some((c) => c.id === "start") ? "Start the check?" : "What next?", options: list.map((c) => plain(c.words)) }));
        if (i === null || gone()) return;
        try {
          next = await act(list[i].id, page.run || null);
        } catch (err) {
          if (!SAID.has(err.code)) throw err;
          out.warn(plain(err.message));
          next = MOVED.has(err.code) ? "page" : "menu";
        }
      }
      if (next === "end") return;
    }
  }

  async function command() {
    const [word = "", ...more] = String(rest).trim().split(/\s+/);
    const w = word.toLowerCase();
    if (!w) return open();
    if (/^\d+$/.test(w) && !more.length) {
      const run = await runSeen();
      if (run) print(await api.one(run.id, w));
      return undefined;
    }
    if (w === "cover" && /^(?:|[1-9]\d*)$/.test(more.join(" "))) {
      const run = await runSeen();
      if (run) print(await api.cover(run.id, more[0] || 1));
      return undefined;
    }
    if (w === "stop" && !more.length) {
      const run = await latest();
      if (run) { await api.stop(run.id); await show(); }
      return undefined;
    }
    if (w === "fix" && more.length) return fixTyped(more.join(" "));
    out.line(USAGE);
    return undefined;
  }

  try {
    await command();
  } catch (err) {
    if (err.code === "cancelled" || gone()) return;
    // A server that has the check switched off for this account, or does not have it at all.
    if (err.status === 404 && err.code !== "not_found") { out.line(OFF); return; }
    if (SAID.has(err.code)) { out.warn(plain(err.message)); return; }
    throw err;
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

module.exports = { runSafety, plain, OFF, USAGE, GOES_ON };
