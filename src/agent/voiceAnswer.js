// A CARD ANSWERED OUT LOUD: "yes", "do it", "haan", "not now", "change it".
//
// Only a short answer counts, and only one that says one thing. "Yes, but
// change the subject" is not a yes, "no, do it" is nothing, and a sentence
// the room happened to say near the microphone is longer than an answer: all
// of those leave the card waiting for its buttons, exactly as before.

const YES = [
  "yes", "yeah", "yea", "yep", "yup", "ya", "sure", "ok", "okay", "okey", "alright", "fine", "correct", "right", "absolutely", "definitely",
  "do it", "go", "go ahead", "go for it", "send", "send it", "confirm", "confirmed", "approve", "approved", "allow", "proceed", "continue", "carry on",
  "please do", "yes please", "do that", "that's fine", "sounds good", "looks good", "perfect", "great",
  // Hindi and Hinglish
  "haan", "han", "ha", "haa", "haanji", "haan ji", "ji", "ji haan", "theek hai", "thik hai", "theek", "kar do", "karo", "chalo", "bhej do", "haan karo", "haan bhejo",
  "हाँ", "हां", "जी", "ठीक है", "कर दो", "भेज दो",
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
const YES_SET = asSet(YES), NO_SET = asSet(NO), EDIT_SET = asSet(EDIT);
const MAX_WORDS = 5;

/**
 * What a short spoken answer to a card says: "yes", "no", "edit", or null when it is not plainly one of them.
 * The whole of it must be an answer, or an answer said twice ("yes yes", "no no no").
 */
function voiceAnswer(text) {
  const t = plain(text);
  if (!t || t.split(" ").length > MAX_WORDS) return null;
  const kinds = new Set();
  // The whole phrase, then each answer it is made of ("okay, do it", "no, not now").
  for (const [set, kind] of [[EDIT_SET, "edit"], [NO_SET, "no"], [YES_SET, "yes"]]) if (set.has(t)) return kind;
  let rest = t;
  while (rest) {
    let hit = null;
    for (const [set, kind] of [[EDIT_SET, "edit"], [NO_SET, "no"], [YES_SET, "yes"]]) {
      for (const p of set) {
        if ((rest === p || rest.startsWith(p + " ")) && (!hit || p.length > hit.p.length)) hit = { p, kind };
      }
    }
    if (!hit) return null;
    kinds.add(hit.kind);
    rest = rest.slice(hit.p.length).trim();
  }
  return kinds.size === 1 ? [...kinds][0] : null;
}

module.exports = { voiceAnswer };
