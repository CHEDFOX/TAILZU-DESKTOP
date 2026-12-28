// A CARD ANSWERED OUT LOUD: "yes", "do it", "haan", "not now", "change it".
//
// ONLY A WHOLE MESSAGE THAT IS PLAINLY A YES OR A NO IS READ HERE, on this
// computer, at once. "Yes, but change the subject", "send it to Dev instead"
// and "absolutely not" are neither: they never approve anything, and go to
// the server as the person's own words where the run can carry them (ask.js
// voiceCard). Nor is a word people say without answering ("right", "great",
// a laugh, "ha ha") a yes.

/** A yes that can mean nothing else: enough for a card that pays, deletes or sends to somebody (`plain`). */
const YES = [
  "yes", "yeah", "yep", "yup", "yes please", "do it", "do that", "please do", "go ahead", "go for it", "send", "send it", "confirm", "confirmed",
  "approve", "approved",
  // Hindi and Hinglish
  "haan", "han", "haanji", "haan ji", "ji haan", "kar do", "karo", "bhej do", "haan karo", "haan bhejo",
  "हाँ", "हां", "कर दो", "भेज दो",
];
/** …and one that is a yes to an ordinary step, but is also what people say while they are still reading. */
const OKAY = [
  "yea", "sure", "ok", "okay", "okey", "go", "allow", "proceed", "continue", "carry on", "that's fine", "sounds good", "looks good",
  "ji", "theek hai", "thik hai", "theek", "chalo", "जी", "ठीक है",
];
const NO = [
  "no", "nope", "nah", "no thanks", "no thank you", "don't", "dont", "do not", "don't do it", "stop", "cancel", "not now", "later", "wait", "hold on",
  "never mind", "nevermind", "forget it", "leave it", "skip", "skip it", "deny", "no way", "not yet",
  "nahi", "nahin", "na", "mat karo", "mat", "ruko", "rehne do", "chhodo", "abhi nahi",
  "नहीं", "मत करो", "रुको", "रहने दो",
];
const EDIT = ["change it", "edit", "edit it", "change", "change that", "let me change it", "fix it", "badlo", "badal do", "बदलो"];

/** Lower case, no punctuation, one space. The filler before and after an answer goes ("um, yes please, thanks"). */
function plain(s) {
  return String(s == null ? "" : s)
    .normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim()
    .replace(/^(?:(?:um+|uh+|hmm+|erm|so|well|oh|ah|hey|blip|x0|tailzu)\s+)+/u, "")
    .replace(/(?:\s+(?:thanks|thank you|please|now|then|ji|bhai|yaar|blip))+$/u, "")
    .trim();
}

const asSet = (list) => new Set(list.map(plain));
const SETS = [[asSet(EDIT), "edit"], [asSet(NO), "no"], [asSet(YES), "yes"], [asSet(OKAY), "okay"]];
const MAX_WORDS = 5;

/**
 * What a short spoken answer to a card says: "yes", "no", "edit", or null when it is not plainly one of them.
 * The whole of it must be an answer, or an answer said twice ("yes yes", "no no no"). `o.plain`: the card pays,
 * deletes or goes out to somebody: an "okay" by itself is no yes to that, and comes back as "okay" (the card waits on).
 */
function voiceAnswer(text, o) {
  const t = plain(text);
  if (!t || t.split(" ").length > MAX_WORDS) return null;
  const kinds = new Set();
  // The longest answer it starts with, then the next, to its end ("okay, do it", "no, not now").
  let rest = t;
  while (rest) {
    let hit = null;
    for (const [set, kind] of SETS) {
      for (const p of set) {
        if ((rest === p || rest.startsWith(p + " ")) && (!hit || p.length > hit.p.length)) hit = { p, kind };
      }
    }
    if (!hit) return null;
    kinds.add(hit.kind);
    rest = rest.slice(hit.p.length).trim();
  }
  // "Okay, do it" is the yes in it.
  if (kinds.has("yes")) kinds.delete("okay");
  if (kinds.size !== 1) return null;
  const kind = [...kinds][0];
  return kind === "okay" && !(o && o.plain) ? "yes" : kind;
}

module.exports = { voiceAnswer };
