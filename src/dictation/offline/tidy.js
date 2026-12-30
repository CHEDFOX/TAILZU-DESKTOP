/**
 * WORDS WRITTEN ON THIS COMPUTER, MADE FIT TO PASTE.
 *
 * The engine hands back bare lower-case words, a stretch at a time, a stretch ending where the person paused. There is no model here to
 * punctuate with, so only what is certain is done: a stretch is a sentence, a sentence starts with a capital and ends with a stop, "i" is
 * "I", and a sound that is not a word goes. Nothing is added, changed or guessed.
 *
 *   tidy([{ text: "i am late", lang: "en" }])   -> "I am late."
 *   best([{ lang, parts }, ...])                -> the parts to write, each from the language it was said in
 *
 * Loaded by the main process and node --test.
 */

/** Sounds the engine writes for a breath or a hesitation, and its own marks. */
const NOT_WORDS = /^(?:\[unk\]|<unk>|huh|hmm+|mm+|uh+|um+|er+|ah+)$/i;

/** The stop a language ends its sentences with. */
const STOP = { hi: "।", ja: "。", zh: "。" };

/** A stretch's words, without the ones that are not. */
const wordsOf = (text) => String(text || "").split(/\s+/).filter((w) => w && !NOT_WORDS.test(w));

function tidy(parts) {
  let out = "";
  for (const p of parts || []) {
    const code = String((p && p.lang) || "en");
    const close = code === "ja" || code === "zh";       // written without spaces
    let words = wordsOf(p && p.text);
    // One small word on its own between two pauses is nearly always a noise ("the" for a chair, a door).
    if (code === "en" && words.length === 1 && /^(?:the|a|an|of|and)$/i.test(words[0])) continue;
    if (!words.length) continue;
    if (code === "en") words = words.map((w) => (/^i(?:'(?:m|ve|ll|d))?$/.test(w) ? `I${w.slice(1)}` : w));
    const s = words.join(close ? "" : " ");
    const first = [...s][0];
    out += (out && !close ? " " : "") + first.toLocaleUpperCase() + s.slice(first.length) + (STOP[code] || ".");
  }
  return out;
}

/** How sure the engine was of a reading, word by word, 0 to 1. */
function sureness(parts) {
  let sum = 0, n = 0;
  for (const p of parts || []) {
    const k = wordsOf(p && p.text).length;
    if (!k) continue;
    sum += k * Math.max(0, Math.min(1, Number(p.conf) || 0));
    n += k;
  }
  return n ? sum / n : 0;
}

/** Below this, a word only one of the models heard is taken for a noise. */
const SURE_ALONE = 0.7;

/**
 * The same sound read by more than one model (English and Hindi, for a person who speaks either), taken a stretch at a time: people change
 * language between sentences. A model given a language that is not its own writes words that sound a little like it, and is unsure of nearly
 * all of them, so each stretch is the model's that was surer of it. A stretch is what was said between two pauses that every model heard:
 * their parts (`start` and `end`, in seconds) that overlap in time.
 */
function best(readings) {
  const heard = (readings || []).filter((r) => r && Array.isArray(r.parts));
  const all = heard.flatMap((r) => r.parts.filter((p) => wordsOf(p && p.text).length).map((p) => ({ ...p, lang: r.lang })))
    .sort((a, b) => (a.start || 0) - (b.start || 0));
  const stretches = [];
  for (const p of all) {
    const last = stretches[stretches.length - 1];
    if (last && (p.start || 0) < last.end) { last.parts.push(p); last.end = Math.max(last.end, p.end || 0); }
    else stretches.push({ parts: [p], end: p.end || 0 });
  }
  const out = [];
  for (const s of stretches) {
    let top = null;
    for (const { lang } of heard) {
      const parts = s.parts.filter((p) => p.lang === lang), sure = sureness(parts);
      if (sure > 0 && (!top || sure > top.sure)) top = { parts, sure };
    }
    if (!top) continue;
    // One word that the other model did not hear at all, and this one is not sure of.
    const alone = heard.length > 1 && s.parts.length === top.parts.length;
    if (alone && top.sure < SURE_ALONE && top.parts.reduce((n, p) => n + wordsOf(p.text).length, 0) === 1) continue;
    out.push(...top.parts);
  }
  return out;
}

module.exports = { tidy, best };
