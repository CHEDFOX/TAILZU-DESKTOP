/**
 * "HEY BLIP", "X0, YOU THERE?", "EXCUSE ME, CAN YOU HELP ME": WHICH WORDS ARE SOMEBODY CALLING IT.
 *
 * Not one wake word. People call for help the way they would call a person in the next room: its name, a greeting and
 * its name, "hey buddy", "are you there", "I need you". The listener (listener.js) runs a speech recognizer on this
 * computer that is held to a list of phrases — the ones this file writes — and hears everything else as "[unk]". So it
 * cannot write down what people say to each other: there are no words for it to write.
 *
 *   const c = makeCalling({ names, sounds, greetings, addresses, summons, scores });
 *   c.grammar()            -> the phrases the recognizer may hear, "[unk]" last
 *   c.score(result)        -> { score, kind, phrase, rest, start, end }  for a final result ({ text, result: [{ word, conf, start, end }] })
 *   c.scorePartial(text)   -> the same for a partial: only a name said first counts there (no confidences yet)
 *
 * HOW SURE IT IS, which wake.js turns into start / wait for speech / nothing:
 *
 *   • its name, said first ("blip", "hey x zero", "okay blip, …")               sure: start at once
 *   • a greeting and a word for it, said first ("hey buddy", "hey bot")          likely: start if they go on talking
 *   • a summons, said first ("are you there", "can you help me", "wake up")     likely, a little less
 *   • any of these in the middle of a sentence ("… I told blip that …")         a mention, not a call: never on its own
 *
 * "Said first" is first in what the recognizer heard, or after a pause (`pauseS`, from its word timings): the engine
 * sometimes runs a call on from talk before it into one result, and "pass me the salt … hey blip" is still a call.
 *   • a greeting alone ("hey", "hello")                                         too weak to count: people say it to people
 *
 * Every word list and every score is the server's (desktop.wake.*): a new way of calling it is a knob, not a release.
 * Loaded by the listener's page, the main process and node --test.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.TailzuCalling = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DEFAULTS = {
    /** Its names, as a recognizer hears them: X0 is not a word, so it is the words it is said as. */
    sounds: ["x zero", "ex zero", "x oh", "ex oh", "x o", "x you", "x bot", "x zero bot", "blip", "blip bot", "tail zoo"],
    /** What people say before a name to get attention. */
    greetings: ["hey", "hi", "hello", "ok", "okay", "yo", "oi", "excuse me", "listen", "hey there", "hello there"],
    /** Words for it that are not its name: "hey buddy" is calling it too. */
    addresses: ["buddy", "bot", "robot", "assistant", "friend", "mate", "dude", "boss", "computer", "helper"],
    /** A call with no name in it at all. */
    summons: [
      "are you there", "you there", "are you listening", "wake up", "i need you", "i need your help", "need your help",
      "can you help me", "could you help me", "help me", "help me out", "come here", "i have a question", "quick question",
      "got a minute", "listen up", "where are you",
    ],
    /** How sure each kind is (0..1), before the recognizer's own confidence is taken into account. */
    scores: { name: 0.95, address: 0.8, summons: 0.7, greeting: 0.35, mention: 0.4 },
    /** A pause this long (seconds) before a phrase makes it "said first". */
    pauseS: 0.35,
  };

  const words = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
  const phrases = (v, def) => (Array.isArray(v) ? v : def).map((p) => words(p).join(" ")).filter(Boolean);

  function makeCalling(o) {
    const opts = o && typeof o === "object" ? o : {};
    // The names the app answers to (the server's and theirs for it), as words; with the ways they are heard.
    const names = Array.from(new Set(phrases(opts.names, []).concat(phrases(opts.sounds, DEFAULTS.sounds))));
    const greetings = phrases(opts.greetings, DEFAULTS.greetings);
    const addresses = phrases(opts.addresses, DEFAULTS.addresses);
    const summons = phrases(opts.summons, DEFAULTS.summons);
    const pauseS = typeof opts.pauseS === "number" && Number.isFinite(opts.pauseS) ? opts.pauseS : DEFAULTS.pauseS;
    const scores = Object.assign({}, DEFAULTS.scores);
    if (opts.scores && typeof opts.scores === "object") {
      for (const k of Object.keys(scores)) if (typeof opts.scores[k] === "number" && Number.isFinite(opts.scores[k])) scores[k] = opts.scores[k];
    }

    /** Every phrase, and what kind of call it is. Longest first, so "hey there" is not read as "hey". */
    const table = [];
    const add = (p, kind) => { if (p && !table.some((t) => t.p === p)) table.push({ p, w: p.split(" "), kind }); };
    for (const n of names) { add(n, "name"); for (const g of greetings) add(`${g} ${n}`, "name"); }
    for (const a of addresses) for (const g of greetings) add(`${g} ${a}`, "address");
    for (const s of summons) add(s, "summons");
    for (const g of greetings) add(g, "greeting");
    table.sort((a, b) => b.w.length - a.w.length);

    /** The phrases in what was heard, left to right, each with where it starts and what kind it is. */
    function find(ws) {
      const out = [];
      for (let i = 0; i < ws.length;) {
        const hit = table.find((t) => t.w.every((w, k) => ws[i + k] === w));
        if (hit) { out.push({ at: i, len: hit.w.length, kind: hit.kind, phrase: hit.p }); i += hit.w.length; } else i += 1;
      }
      return out;
    }

    /**
     * The best call in a run of words. `conf[i]` is the recognizer's confidence in word i (1 when it gave none), and
     * `gap[i]` the silence before it in seconds (0 when unknown). A phrase is "said first" when nothing was heard before
     * it, or a pause was: anything run into it makes it a mention. `rest` is how many words came after it.
     */
    function best(ws, conf, gap, span) {
      let top = { score: 0, kind: "none", phrase: "", rest: 0 };
      // A greeting said first hands that on to what follows it straight away: "excuse me, can you help me".
      let leadTo = -1;
      for (const h of find(ws)) {
        const first = h.at === 0 || (gap && gap[h.at] >= pauseS) || h.at === leadTo;
        leadTo = first && h.kind === "greeting" ? h.at + h.len : -1;
        let base = scores[h.kind];
        // A name or a call in the middle of a sentence is somebody talking about it, unless it is the name itself after a
        // greeting the recognizer split off (handled by the table). A greeting mid-sentence is nothing.
        if (!first) base = h.kind === "greeting" ? 0 : Math.min(base, scores.mention);
        const c = conf.slice(h.at, h.at + h.len);
        const sure = c.length ? c.reduce((a, b) => a + b, 0) / c.length : 1;
        const score = Math.round(base * sure * 1000) / 1000;
        if (score > top.score) top = { score, kind: first ? h.kind : "mention", phrase: h.phrase, rest: ws.length - (h.at + h.len),
          ...(span && span[h.at] && span[h.at + h.len - 1] ? { start: span[h.at][0], end: span[h.at + h.len - 1][1] } : {}) };
      }
      return top;
    }

    // The call as the question's own recogniser writes it ("Hey, Blip.", "X0,", "Hey bleep"): it is known to be there, so
    // words that only sound like the name count as it at the very start.
    const sloppy = Array.from(new Set(names.concat(["x0", "x 0", "xo", "blips", "bleep", "blib", "blimp", "bilip"])))
      .sort((a, b) => b.length - a.length);
    // …but the ones that are also what they may be asking for ("flip this picture", "clip the last minute") only where they are
    // plainly a name: after a greeting, or set off from the rest ("Clip, draw a circle").
    const alsoWords = "(?:blink|flip|clip|lip)";
    const alt = (l) => l.map((p) => p.split(" ").join("[\\s,.!?-]+")).join("|");
    const long = (l) => l.slice().sort((a, b) => b.length - a.length);
    const HI = `(?:${alt(long(greetings))})[\\s,.!?-]+`;
    const LEAD = new RegExp(`^[\\s,.!?-]*(?:(?:${HI})?(?:${alt(long(sloppy.concat(addresses, summons)))})|${HI}${alsoWords}|${alsoWords}(?=[,.!?]))(?![a-z0-9'])[\\s,.!?-]*`, "i");

    return {
      /** What was said with the call at its start gone: "Hey Blip, draw a circle" is "draw a circle"; "" when it was all a call. */
      dropCall(text) {
        const s = String(text || "").trim();
        const rest = s.replace(LEAD, "");
        // "Hey." on its own is still only the call.
        return greetings.some((g) => words(rest).join(" ") === g) ? "" : rest;
      },

      grammar() { return table.map((t) => t.p).sort().concat(["[unk]"]); },

      /** A final result from the recognizer: { text, result: [{ word, conf }] }. */
      score(result) {
        const r = result && typeof result === "object" ? result : {};
        const list = Array.isArray(r.result) && r.result.length ? r.result : words(r.text).map((w) => ({ word: w, conf: 1 }));
        const ws = []; const conf = []; const gap = []; const span = [];
        let lastEnd = null;
        for (const x of list) {
          const w = String(x && x.word || "").toLowerCase();
          if (!w) continue;
          // "[unk]" is speech that was not a phrase: kept as a placeholder, so what follows it is not "said first".
          ws.push(w === "[unk]" ? "[unk]" : w);
          conf.push(typeof x.conf === "number" && Number.isFinite(x.conf) ? Math.max(0, Math.min(1, x.conf)) : 1);
          const start = typeof x.start === "number" && Number.isFinite(x.start) ? x.start : null;
          gap.push(start !== null && lastEnd !== null ? Math.max(0, start - lastEnd) : 0);
          if (typeof x.end === "number" && Number.isFinite(x.end)) lastEnd = x.end;
          span.push(start !== null && Number.isFinite(x.end) ? [start, x.end] : null);
        }
        return best(ws, conf, gap, span);
      },

      /**
       * A partial result, while they are still talking: only its name said first counts, so "hey blip, what's the time"
       * starts it before the sentence ends. Anything weaker waits for the final result and its confidences.
       */
      scorePartial(text) {
        const ws = String(text || "").toLowerCase().split(/\s+/).filter(Boolean);
        const top = best(ws, ws.map(() => 1), null);
        return top.kind === "name" ? top : { score: 0, kind: "none", phrase: "", rest: 0 };
      },
    };
  }

  return { makeCalling, DEFAULTS };
});
