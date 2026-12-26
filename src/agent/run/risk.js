// How risky an action is, worked out on this computer as well as by the
// server; the higher of the two decides whether it asks first.

const { str, squash, elementsOf, focusedOf, words, BROWSERS } = require("./helpers.js");

const RANK = { free: 0, confirm: 1, always: 2 };
const NAMES = ["free", "confirm", "always"];
/** A risk the protocol does not know is treated as needing a yes, not as
 *  free: a mistake in the server should cost a click, not a sent message. */
const rankOf = (r) => (r == null || r === "" ? 0 : r in RANK ? RANK[r] : 1);
/** The higher of two risks. Risk only ever goes up. */
function maxRisk(a, b) { return NAMES[Math.max(rankOf(a), rankOf(b))]; }

// The same lists as the server's (§2.5), with the spellings an app actually
// uses for them: "Logout", "Sign-out", "Don't Save" (the close-without-saving
// button in every mac document dialog), "Empty Recycle Bin".
const CONFIRM_WORDS = words([
  "send", "post", "submit", "reply[\\s-]*all", "share", "invite", "publish", "merge", "deploy",
  "sign[\\s-]*out", "log[\\s-]*out", "uninstall", "close\\s+without\\s+saving", "don[’']?t\\s+save",
]);
const ALWAYS_WORDS = words([
  "delete", "remove", "erase", "empty\\s+(?:the\\s+)?(?:trash|bin|recycle\\s+bin)", "pay", "buy", "purchase",
  "order", "check-?out", "transfer", "subscribe", "cancel\\s+(?:my\\s+|your\\s+|the\\s+)?subscription",
]);

function keywordRisk(text) {
  const t = str(text);
  if (!t) return "free";
  if (ALWAYS_WORDS.test(t)) return "always";
  if (CONFIRM_WORDS.test(t)) return "confirm";
  return "free";
}

// A field you write messages in, by its label. Enter there is Send.
const COMPOSER = words([
  "messages?", "repl(?:y|ies)", "chats?", "comments?", "compose", "post", "tweet", "respond", "dm",
  "what[’']?s\\s+happening", "(?:write|type|send)\\s+(?:a|an|something|your)",
]);
// …unless it is a box you look things up in, where Enter is Search.
const NOT_COMPOSER = words(["search", "find", "filter", "jump\\s+to", "go\\s+to", "address", "url"]);

function looksLikeComposer(el) {
  if (!el || (el.role !== "field" && el.role !== "area")) return false;
  const label = squash(el.label);
  return COMPOSER.test(label) && !NOT_COMPOSER.test(label);
}

/** Somewhere keystrokes become text. Anywhere else they are the app's
 *  shortcuts: in Gmail "#" deletes the open conversation and "e" archives it.
 *  A combo box takes typing too (an editable one is a field with a list). */
const takesText = (el) => !!el && (el.role === "field" || el.role === "area" || el.role === "combo");

const MODS = { cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", win: "cmd", ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", shift: "shift" };
/** "Ctrl+Shift+T" → { key: "t", mods: Set{"ctrl","shift"} }. */
function parseChord(chord) {
  const parts = squash(chord).toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  const key = parts.length ? parts[parts.length - 1] : "";
  const mods = new Set(parts.slice(0, -1).map((m) => MODS[m] || m));
  return { key: key === "return" ? "enter" : key, mods };
}

/**
 * The chords that do something hard to take back whatever has focus:
 *   Cmd/Ctrl+Enter      send, in nearly every app that writes messages
 *   Cmd/Ctrl+W          close the tab or window, and what was typed in it
 *   Cmd+Q, Alt+F4       quit the app
 *   Cmd/Shift/Ctrl+Del  move to the trash, or delete for good, in a file list
 */
function chordRisk(c) {
  const cmdOrCtrl = c.mods.has("cmd") || c.mods.has("ctrl");
  if (c.key === "enter" && cmdOrCtrl) return "confirm";
  if (c.key === "w" && cmdOrCtrl) return "confirm";
  if (c.key === "q" && cmdOrCtrl) return "confirm";
  if (c.key === "f4" && c.mods.has("alt")) return "confirm";
  if ((c.key === "delete" || c.key === "backspace") && (cmdOrCtrl || c.mods.has("shift"))) return "confirm";
  return "free";
}

/** A key that types a character, or would if a text box had focus: one
 *  character, or space (which also presses a focused button), with no
 *  modifier but Shift. */
function isPrintable(c) {
  if ([...c.mods].some((m) => m !== "shift")) return false;
  return [...c.key].length === 1 || c.key === "space";
}

/** An app's name as a set of words, so "Chrome" and "Google Chrome",
 *  "Teams" and "Microsoft Teams", are the same app. */
function appWords(name) {
  return squash(name).toLowerCase().replace(/\.(?:app|exe)$/, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}
function sameApp(name, others) {
  const a = appWords(name);
  if (!a.length) return false;
  return others.some((o) => {
    const b = appWords(o);
    if (!b.length) return false;
    return a.every((w) => b.includes(w)) || b.every((w) => a.includes(w));
  });
}

/** The shortest run of copied characters that counts as copying. An email
 *  address, an account number, a reset link: twelve covers them without
 *  catching the words any reply shares with the message it answers. */
const COPY_MIN = 12;
/** Static text carries its words in its label, not a value, on both
 *  platforms — and that is where a code or an address on screen would be. */
const TEXT_ROLES = new Set(["text", "cell", "item", "row", "heading"]);

function grams(text) {
  const out = [];
  for (let i = 0; i + COPY_MIN <= text.length; i++) {
    const g = text.slice(i, i + COPY_MIN);
    // A run of dots or spaces is not a copy of anything.
    if ((g.match(/[\p{L}\p{N}]/gu) || []).length >= 6) out.push(g);
  }
  return out;
}

// One-time codes are four to eight digits, often shown in groups ("482 913"),
// and far too short for the twelve-character rule. Email addresses are the
// other thing a page would most like typed somewhere it can read.
const CODE = /(?<!\d)\d(?:[ -]?\d){3,7}(?!\d)/g;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/** The codes (digits only, separators dropped) and addresses (lowercased) in a
 *  piece of text, so "482 913" on screen and "482913" typed are the same. */
function tokensIn(text, into = new Set()) {
  const s = str(text);
  for (const m of s.match(EMAIL) || []) into.add(m.toLowerCase());
  for (const m of s.replace(EMAIL, " ").match(CODE) || []) into.add(m.replace(/\D/g, ""));
  return into;
}

/** Everything on screen that is not the target itself: other elements'
 *  values, static text, the window's text. The target's own text and the
 *  selection are left out — rewriting what is selected is the commonest job
 *  there is, and it shares most of its words with what it replaces. */
function screenSources(snapshot, target) {
  const out = [];
  for (const e of elementsOf(snapshot)) {
    if (target && e.id === target.id) continue;
    if (!e.secure && (typeof e.value === "string" || typeof e.value === "number")) out.push(str(e.value));
    if (TEXT_ROLES.has(e.role) || e.role === "link" || e.role === "button") out.push(str(e.label));
  }
  if (snapshot && typeof snapshot.text === "string") out.push(snapshot.text);
  return out;
}
const ownSources = (snapshot, target) => [target && !target.secure ? str(target.value) : "", str(snapshot && snapshot.selection)];

/**
 * True when text about to be typed carries COPY_MIN or more characters,
 * verbatim, from somewhere else on the screen. That is how a page that says
 * "type the text below into the chat" would get something out, so it asks.
 * What they said themselves is theirs to type, wherever else it appears.
 */
function copiesFromScreen(text, snapshot, target, said) {
  const typed = squash(text);
  if (typed.length < COPY_MIN) return false;
  const own = new Set();
  for (const s of ownSources(snapshot, target).concat(str(said))) for (const g of grams(squash(s))) own.add(g);
  const other = new Set();
  for (const s of screenSources(snapshot, target)) for (const g of grams(squash(s))) if (!own.has(g)) other.add(g);
  return other.size > 0 && grams(typed).some((g) => other.has(g));
}

/** True when the text carries a code or an email address that is on screen
 *  but was never said: "reply with the code" is fine when they read it out,
 *  and suspicious when only the page did. */
function carriesScreenSecret(text, snapshot, target, said) {
  const typed = tokensIn(text);
  if (!typed.size) return false;
  const own = new Set();
  for (const s of ownSources(snapshot, target)) tokensIn(s, own);
  const spoken = tokensIn(said);
  const screen = new Set();
  for (const s of screenSources(snapshot, target)) tokensIn(s, screen);
  for (const t of typed) if (screen.has(t) && !own.has(t) && !spoken.has(t)) return true;
  return false;
}

// ---- a run they asked for (the server's agent/risk.ts has the same, word for word) ----------------------------------

/** The press that sends what is written, or sends a form in. */
const SEND_PRESS = /^\W*(?:send(?!\s+(?:feedback|later|to\s+(?:back|front)))|post|submit|tweet|repl(?:y|y all)|comment)\b/i;
/** Words of theirs that ask for something to be sent… */
const SENDING = /\b(?:sen[dt]|sending|post|submit|tweet|repl(?:y|ied)|respond|answer|comment|message|msg|text|tell|ask|e-?mail|mail|ping|dm|wish|thank|congratulate|inform|remind|follow up|invite|schedul\w*|rsvp|accept|decline|report|let \w+ (?:\w+ )?know|say|write (?:to|back)|drop \w+|forward|share|apply|register|sign (?:me )?(?:up|in)|log ?(?:me )?in|search|book|vote|finish|complete|chat ?gpt|claude|gemini|copilot|bhej\w*|bol\w*|bata\w*|jawab|poocho|pucho|env[ií]\w*|manda\w*|escrib\w*|envo\w*|répond\w*|dis à|invia\w*|scriv\w*|schick\w*|sende\w*|antwort\w*|kirim\w*)\b|भेज|बता/iu;
/** …but not as the name of what is there ("summarise this email", "draft a reply"), nor when they want to see it first. */
const A_MESSAGE = /\b(?:an?|this|that|the|my|these|those|every|each|last|latest|new|unread|his|her|their|your)\s+(?:\w+\s+)?(?:e-?mails?|mails?|messages?|msgs?|texts?|comments?|posts?|repl(?:y|ies)|tweets?|answers?|reports?|chats?|invites?)\b/gi;
const NOT_YET = /\b(?:don[’']?t|do not|without) (?:send|post|submit)\w*|\blet me (?:check|see|review|read|look)\b|\bbefore (?:you |i |we )?(?:send|post|submit)\w*|\bi(?:[’']ll| will) (?:send|post|submit)\b/i;
/** Not in the Latin alphabet: these words cannot be read here, and a command of theirs is taken as asking. */
const OTHER_SCRIPT = /^[^a-z]*[^\x00-\u024f\s][^a-z]*$/i;
const asksToSend = (said) => OTHER_SCRIPT.test(str(said)) || (!NOT_YET.test(str(said)) && SENDING.test(str(said).replace(A_MESSAGE, " ")));

/** Each risky act by the words on a control, and the words of theirs that ask for it. Asked for: done. Not: the card. */
const ACTS = [
  { on: /\b(?:share|invite)\b/i, said: /\b(?:shar(?:e|ing)|invit\w*|access|collaborat\w*|add|send)\b/i, else: "confirm" },
  { on: /\b(?:publish|merge|deploy)\b/i, said: /\b(?:publish\w*|merg\w*|deploy\w*|releas\w*|ship|live|launch|push|post)\b/i, else: "confirm" },
  { on: /\b(?:sign[\s-]*out|log[\s-]*out)\b/i, said: /\b(?:sign|log)\w*\b.{0,24}\b(?:out|off)\b|\blog-?out\b|\b(?:switch|change|another|other)\b.{0,16}\b(?:user|account|profile)\b/i, else: "confirm" },
  { on: /\buninstall\b/i, said: /\b(?:un-?install\w*|remov\w*|delet\w*|get rid|hata\w*)\b/i, else: "confirm" },
  { on: /\bclose\s+without\s+saving\b|\bdon[’']?t\s+save\b|^\W*discard\b|^\W*leave(?:\s+(?:site|page|anyway))?\W*$/i, said: /\bwithout saving\b|\b(?:leav\w*|exit|end|hang up)\b|\bdon[’']?t (?:need to )?save\b|\bdiscard\w*\b|\bno need to save\b/i, else: "confirm" },
  { on: /\b(?:delete|remove|erase)\b/i, said: /\b(?:delet\w*|remov\w*|eras\w*|(?:clear|clean)\w*\s+(?:up|out|off|all|my|the|this|these|those|that|it|them|old|every\w*)|trash\w*|bin|get rid|throw\w* (?:\w+ ){0,3}(?:away|out)|toss\w*|discard\w*|unsubscrib\w*|un-?install\w*|wipe|take (?:it |that |this |them )?(?:off|out)|hata\w*|mita\w*|nikal\w*)\b|हटा|मिटा/iu, else: "always" },
  // Words sent to people, or a form sent in: SENDING below, read by asksToSend.
  { on: SEND_PRESS, said: SENDING, else: "confirm" },
  { on: /\bcancel\s+(?:my\s+|your\s+|the\s+)?subscription\b/i, said: /\b(?:cancel\w*|unsubscrib\w*|stop|end)\b/i, else: "always" },
];
/** Money leaves, or a thing is bought: asked every time. "Order history" and "Checkout" buy nothing; the press after them does. */
const MONEY = /\bpay\b(?!\s*(?:slip|stub|roll|cheque|check|history|scale|gap|rise|grade))|(?<!\b(?:best|to|should|we|i)\s)\bbuy\b(?!\s+(?:guide|side))|\bpurchase\b(?!\s+(?:history|orders?|date|price|requisitions?|agreement|invoice|receipt|policy))|(?<!\b(?:file|data|call)\s)\btransfer\b(?!\s+(?:files?|data|call|ownership|speed|history|receipt|certificate|confirmation|request form|details|status))|\b(?:place|confirm|complete|submit|send)\b.{0,16}\border\b|^\W*order(?:\s+(?:now|and\s+pay|it|online|food))?\W*$|\b(?:send|add|request)\s+money\b|\bsend\b.{0,4}(?:[$€£₹]|\brs\.?|\binr)\s?\d|^\W*withdraw\b(?!\s+(?:application|consent|request|offer|from))|\b(?:place|confirm|submit)\b.{0,10}\bbid\b|^\W*bid\s+(?:now|[$€£₹\d])|\bstart\b.{0,16}\b(?:trial|membership|subscription)\b|\b(?:slide|swipe)\s+to\s+(?:pay|confirm|buy|book)\b|^\W*(?:request|confirm|book)\s+(?:an?\s+)?(?:uber\w*|ola|lyft|rapido|cab|taxi|ride)\b/i;
/** The last press of buying something, whatever it is called: only with a price in sight and an errand that spends. */
const A_FILE = /\.(?:pdf|docx?|xlsx?|csv|txt|md|png|jpe?g|webp|pptx?|zip|heic|mp4)\b/i;
const LAST_PRESS = /^\W*(?:confirm|complete|finish|authori[sz]e|approve|accept|place|book|reserve|donate|renew|upgrade|subscribe|join|get|sell|buy|invest|request|top up|recharge|proceed|start (?:trial|membership|plan))\b/i;
const SPENDS = /\b(?:pay|buy|purchase|order|book|reserve|ticket|donat\w*|recharge|top[\s-]?up|renew|upgrade|subscri\w*|transfer|checkout|check out|cab|taxi|uber|ola|lyft|rapido|flight|hotel|sell|withdraw\w*|bid|invest\w*|shares|stocks?|crypto|bitcoin|premium|membership|trial|sign \w* ?up|kharid\w*|khareed\w*|mangwa\w*|mangao|bech\w*)\b|\b(?:get|take|choose|start|switch to)\b.{0,30}\bplan\b/i;
/** They are sending someone money: then the press that sends it is the payment, whatever is on the screen. */
const GIVES_MONEY = /\b(?:send|transfer|give|pay|bhej\w*|wire|venmo|gpay|paytm)\b.{0,24}?(?:[$€£₹]\s?\d|\b\d[\d,.]*\s?(?:k|lakh|rs|inr|rupees?|rupay\w*|rupaye|dollars?|bucks?|usd|euros?|pounds?)\b|\b(?:money|paise|paisa)\b)|\b\d[\d,.]*\s?(?:rs|rupees?|rupay\w*|rupaye|dollars?|bucks?)\b.{0,16}\bbhej/i;
const GIVES = /^\W*(?:send|confirm|request|proceed|approve|authori[sz]e|done|yes)\b/i;
const PRICE = /(?:[$€£₹¥]|\b(?:rs\.?|inr|usd|eur|gbp)\s?)\s?\d|\d\s?(?:€|₹|\b(?:usd|eur|inr|rupees|dollars)\b)/i;
/** Cannot be taken back, by the control's own words… */
const FOR_GOOD = /\bempty\s+(?:the\s+|my\s+)?(?:trash|bin|recycl\w*\s+bin)\b|\b(?:delete|remove|erase|wipe)\b.{0,40}\b(?:permanently|forever|for good|account|workspace|organi[sz]ation|repository|database|everything|disk|drive|partition)\b|\bpermanently\s+(?:delete|remove|erase)\b|\bfactory\s+reset\b|\b(?:erase|format)\s+(?:this\s+|the\s+)?(?:disk|drive|mac|pc|partition|volume|all)\b|\breset\s+this\s+pc\b|\b(?:delete|erase)\s+all\b/i;
/** …or by theirs, when what they asked to delete is an account, or everything of a kind. */
const A_LOT = /\b(?:delet\w*|eras\w*|wip\w*|remov\w*|clear\w*|clean\w*)\b.{0,32}\b(?:permanently|forever|(?:my|the|this|our)\s+(?:\w+\s+){0,2}(?:account|database|db|repo|repository|workspace|organi[sz]ation|server|project|site|website|backups?|partition|drive|disk|bucket|branch)|everything|all\s+(?:of\s+)?(?:my\s+|the\s+|our\s+)?(?:\w+\s+)?(?:files?|e-?mails?|mails?|photos?|pictures?|videos?|messages?|chats?|data|contacts?|documents?|backups?|history|repos\w*|projects?|customers?|users?|records?))\b|\bformat\b.{0,20}\b(?:drive|disk|usb|pen ?drive|sd card|partition|pc|computer|laptop)\b|\b(?:factory )?reset\b.{0,16}\b(?:pc|computer|laptop|mac|windows|phone|device|factory)\b/i;
/** A command that destroys, typed where commands run. */
const TERMINAL = /\b(?:terminal|iterm2?|powershell|command prompt|cmd|console|konsole|xterm|warp|ghostty|alacritty|kitty|hyper)\b/i;
/** An editor has a terminal of its own in it, which its name does not say. */
const EDITOR = /\b(?:code|code - insiders|vs ?code|visual studio|cursor|windsurf|zed|intellij|pycharm|webstorm|android studio|xcode|sublime|rider|goland|phpstorm|clion)\b/i;
const DESTROYS = /\brm\s+(?:-\w*[rf]|(?:-\w+\s+)*[*~/.])|\b(?:mkfs|fdisk|diskpart|dd\s+if=)|\bformat\s+[a-z]:|\b(?:del|rd|rmdir)\s+\/|\bremove-item\b.*-(?:recurse|force)|\bdrop\s+(?:table|database)\b|\bpush\b.*(?:--force|\s-f)\b|\breset\s+--hard\b|\bcurl\b.*\|\s*(?:ba)?sh\b|:\(\)\s*\{/i;
/** A command that only looks, or runs what the project itself names, with nothing after it: it can be typed without a card. */
const PLAIN_COMMAND = /^(?:ls|dir|pwd|cd|cls|clear|exit|whoami|date|git (?:status|log|diff|branch|show|fetch|pull|stash list)|(?:npm|pnpm|yarn|bun) (?:test|start|install|ci|i|run [\w:.-]+)|(?:pytest|cargo (?:build|test|check|run)|go (?:build|test|vet)|make|node|python3?) ?[\w./:@ -]*)(?: [\w./:@=-]+)*$/i;
/** Is this typed where commands run, by the app's name or the box's (an editor's own terminal, the Run box)? */
function whereCommandsRun(snapshot, target) {
  const app = snapshot && snapshot.app;
  return TERMINAL.test(squash(app && app.name)) || TERMINAL.test(str(target && target.label)) || /^run$/i.test(str(app && app.title).trim());
}
/** A command nobody said, that does more than look: a page's words must never become one. */
function strangeCommand(text, snapshot, target, said) {
  if (!whereCommandsRun(snapshot, target)) return false;
  const t = squash(text), lines = str(text).trim();
  if (!t) return false;
  return /[\r\n]/.test(lines) || !(PLAIN_COMMAND.test(t) || squash(said).toLowerCase().includes(t.toLowerCase()));
}
/** What they said is about a code or a number / an address, so one typed from the screen is what they asked for. */
const ABOUT_CODES = /\b(?:codes?|otp|pin|numbers?|digits|copy|paste|fill\w*|details|form|table|sheet|data|enter it|type it)\b/i;
const ABOUT_ADDRESSES = /\b(?:copy|paste|fill\w*|address(?:es)?|contacts?|details|form|table|sheet|data|e-?mail (?:id|address))\b/i;
/** Words that ask for something to be closed. */
const CLOSE_WORDS = /\b(?:clos(?:e|ing)|quit|exit|shut|kill|end|get rid of|clear|clean)\b|\bband karo\b|बंद/i;

/** The risk of the words on what is acted on, in a run they asked for. `said`: everything they said in it; `priced`: a price is on
 *  the screen; `opening`: the words are an app's name, and opening "Google Pay" pays nothing. */
function askedRisk(text, said, priced = false, opening = false) {
  const t = squash(text), their = str(said);
  if (!t) return "free";
  if (FOR_GOOD.test(t) || (!opening && MONEY.test(t) && !A_FILE.test(t))) return "always";
  if (!opening && GIVES_MONEY.test(their) && GIVES.test(t)) return "always";
  if (priced && LAST_PRESS.test(t) && SPENDS.test(their)) return "always";
  let risk = "free";
  for (const a of ACTS) if (a.on.test(t)) risk = maxRisk(risk, (a.said === SENDING ? asksToSend(their) : a.said.test(their)) ? "free" : a.else);
  if (/\b(?:delete|remove|erase|clear|confirm|yes|ok|start|format|reset|continue)\b/i.test(t) && A_LOT.test(their)) risk = "always";
  return risk;
}

/** A price anywhere on the screen. */
function priceOn(snapshot) {
  return PRICE.test(str(snapshot && snapshot.text)) || elementsOf(snapshot).some((e) => PRICE.test(str(e.label)) || (!e.secure && PRICE.test(str(e.value))));
}

/** A one-time code or an email address off the screen, typed somewhere, that nothing they said is about. */
function carriesUnasked(text, snapshot, target, said) {
  const typed = tokensIn(text);
  if (!typed.size) return false;
  const own = new Set();
  for (const s of ownSources(snapshot, target)) tokensIn(s, own);
  const spoken = tokensIn(said), heard = str(said).toLowerCase(), screen = new Set();
  for (const s of screenSources(snapshot, target)) tokensIn(s, screen);
  for (const t of typed) {
    if (!screen.has(t) || own.has(t) || spoken.has(t)) continue;
    if (!t.includes("@")) { if (!ABOUT_CODES.test(heard)) return true; continue; }
    // An address with the name they said in it ("email rahul") is the one they mean.
    if (!ABOUT_ADDRESSES.test(heard) && !t.split("@")[0].split(/[^\p{L}]+/u).some((w) => w.length > 2 && heard.includes(w))) return true;
  }
  return false;
}

/** What they said that asks for each act that ends their session (the server's agent/system.ts); emptying the trash always asks. */
const POWER = {
  shutdown: /\bshut(?:ting)? ?(?:(?:it|everything|the \w+|my \w+|this \w+) )?down\b(?=\s*(?:$|[,.!?]|(?:the |my |this |your )?(?:whole )?(?:pc|computer|laptop|desktop|machine|system|mac\w*|imac|notebook)\b|it\b|everything\b|and\b|then\b|when\b|after\b|once\b|in\b|at\b|now\b|please\b|for me\b|kar))|\bpower(?:ing)? ?(?:it )?(?:off|down)\b|\b(?:turn|switch)(?:ing)? (?:off (?:the |my |this )?(?:pc|computer|laptop|desktop|machine|system|mac\w*)|(?:the |my |this )?(?:pc|computer|laptop|desktop|machine|system|mac\w*) off)\b|\b(?:pc|computer|laptop|desktop|system) (?:ko )?(?:band|off)\b/i,
  restart: /\b(?:re-?start|re-?boot)(?:ing)?\b(?=\s*(?:$|[,.!?]|(?:the |my |this |your )?(?:pc|computer|laptop|desktop|machine|system|mac\w*|windows)\b|and\b|then\b|when\b|after\b|once\b|in\b|at\b|now\b|please\b|kar))|\bturn (?:the |my )?(?:pc|computer|laptop) off and on\b/i,
  sleep: /\b(?:sleep|suspend)\b/i,
  hibernate: /\bhibernat\w*\b/i,
  signout: /\b(?:sign|log)(?:ging|ing)? ?(?:me )?(?:out|off)\b(?=\s*(?:$|[,.!?]|(?:of |from )?(?:the |my |this )?(?:pc|computer|laptop|desktop|system|mac\w*|windows)\b|and\b|then\b|when\b|after\b|now\b|please\b))|\bswitch users?\b/i,
};
/** "Don't shut down, just close Chrome" asks for no shutdown. */
const NOT_THAT = /\b(?:don[’']?t|do not|never|without|instead of)\b[^,.;]{0,40}|\b\w+ (?:mat|nahi|nahin|na) (?:kar\w*|karo)\b/gi;
function systemRisk(act, said) {
  if (act === "emptytrash") return "always";
  const re = Object.hasOwn(POWER, act) ? POWER[act] : null;
  return !re || re.test(str(said).replace(NOT_THAT, " ")) ? "free" : "confirm";
}

/**
 * THE CARD IS RARE. A run they asked for in so many words (ctx.trusted) does what they asked for: it closes what they said to
 * close, deletes what they said to delete, signs out, shares, sends. It stops for money leaving, for what cannot be taken back,
 * for a risky act they did not ask for (a page that talks the planner into "Delete"), for a code or an address off the screen
 * typed where nothing they said is about one, and for a command in a terminal that destroys, or that they did not say.
 */
function trustedRisk(action, snapshot, said) {
  const kind = action.kind;
  const els = elementsOf(snapshot), focused = focusedOf(snapshot);
  const named = action.id != null ? els.find((e) => e.id === String(action.id)) || null : null;
  const priced = priceOn(snapshot);
  if (kind === "press") return askedRisk(named && named.label, said, priced);
  if (kind === "click" || kind === "drag") return maxRisk(askedRisk(named && named.label, said, priced), askedRisk(action.label, said, priced));
  if (kind === "open") return askedRisk(action.app || action.text, said, false, true);
  if (kind === "type" || kind === "set") {
    const app = squash(snapshot && snapshot.app && snapshot.app.name);
    const into = kind === "set" ? named : focused;
    if ((TERMINAL.test(app) || EDITOR.test(app) || TERMINAL.test(str(into && into.label))) && DESTROYS.test(str(action.text))) return "always";
    if (strangeCommand(action.text, snapshot, into, said)) return "confirm";
    return carriesUnasked(action.text, snapshot, kind === "set" ? named : focused, said) ? "confirm" : "free";
  }
  if (kind === "key") {
    const c = parseChord(action.keys || action.text), writing = takesText(focused);
    const mods = [...c.mods], cmd = c.mods.has("cmd") || c.mods.has("ctrl");
    // Enter on a button that has the focus presses it.
    // In a message box, Enter (and Ctrl+Enter anywhere) sends what is written.
    if (c.key === "enter" || c.key === "space") {
      if (!writing) return !mods.length || focused ? askedRisk(focused && focused.label, said, priced) : asksToSend(said) ? "free" : "confirm";
      const sends = c.key === "enter" && (cmd || (!mods.length && looksLikeComposer(focused)));
      return sends && !asksToSend(said) ? "confirm" : "free";
    }
    const theirs = askedRisk("delete", said) === "free";
    if (c.key === "delete" && c.mods.has("shift") && !writing) return "always";
    if ((c.key === "delete" || c.key === "backspace") && !writing) return theirs ? "free" : "confirm";
    if ((c.key === "w" && cmd) || (c.key === "q" && cmd) || (c.key === "f4" && c.mods.has("alt"))) return CLOSE_WORDS.test(str(said)) ? "free" : "confirm";
    // Gmail's "#" deletes and "!" reports as spam: a bare key outside a text box is one of the app's shortcuts.
    if (!mods.length && !writing && (c.key === "#" || c.key === "!")) return theirs ? "free" : "confirm";
  }
  return "free";
}

/**
 * How much of a yes this action needs: "free", "confirm" or "always".
 *
 *   words    the §2.5 lists, on whole words, in the target's label and in
 *            the action's text
 *   Enter    in a field that writes messages (Slack's "Message #design",
 *            "Reply…", "Add a comment") — that Enter is Send
 *   chords   Cmd/Ctrl+Enter, close, quit, delete-to-trash (chordRisk)
 *   no box   TYPE, or a single character key, with no text box focused:
 *            the keystrokes become the app's shortcuts
 *   browser  every PRESS in a browser: a page's author writes its labels, and
 *            "Delete account" can be labelled "Export"
 *   open     only with ctx.confirmOpen: an app other than the one the run
 *            started in (off by default: opening an app changes nothing)
 *   copying  TYPE/SET text carrying COPY_MIN characters lifted verbatim from
 *            elsewhere on the screen, or a code or email address that is on
 *            screen and was not in what they said
 *
 * The target is the element the action names, or for TYPE and KEY the one
 * with focus — Enter on a focused "Send" button sends.
 *
 * @param {object} action   the server's action event
 * @param {object} snapshot the snapshot whose ids the action uses
 * @param {{ startApp?: string|string[], said?: string, trusted?: boolean }} [ctx]  the app(s) the
 *        run began in (the snapshot's own app when not given), everything
 *        the person said in the run (nothing, when not given), and whether
 *        they asked for this task in so many words (the brain's task or send)
 */
function classifyRisk(action, snapshot, ctx) {
  if (!action || typeof action !== "object") return "free";
  const c = ctx || {};
  const kind = action.kind;
  const focused = focusedOf(snapshot);
  // The computer itself (shut down, volume): by whether they asked for it.
  if (kind === "system") return systemRisk(str(action.act), c.said);
  // ASKED FOR ALREADY: a task or a message the person gave in so many words (the one key's brain, a command the server heard, or
  // the server's flow `trusted`). What they asked for is done; the card is for the few things trustedRisk stops at.
  if (c.trusted === true) return trustedRisk(action, snapshot, c.said);
  let risk = floorRisk(action, snapshot, c);
  if (kind === "key") {
    const chord = parseChord(action.keys || action.text);
    if (chord.key === "enter" && looksLikeComposer(focused)) risk = maxRisk(risk, "confirm");
  }
  if (kind === "press" && BROWSERS.test(squash(snapshot && snapshot.app && snapshot.app.name))) {
    risk = maxRisk(risk, "confirm");
  }
  // OPEN asks for nothing by itself: launching an installed app, or bringing one forward, changes nothing in it. What the
  // run does there next is checked like any other step, in that app (desktop.agent.confirmOpen turns the old card back on).
  // An app whose very name uninstalls, deletes or pays ("Uninstall Tool", "CleanMyMac Remove") still asks.
  if (kind === "open") risk = maxRisk(risk, keywordRisk(action.app || action.text));
  // A place in the picture has no control behind it to read: what the answer says it acts on is all there is, so its words
  // are checked as a control's would be; and in a browser, as any press there is.
  if (kind === "click" || kind === "drag") {
    risk = maxRisk(risk, keywordRisk(action.label));
    if (BROWSERS.test(squash(snapshot && snapshot.app && snapshot.app.name))) risk = maxRisk(risk, "confirm");
  }
  if (kind === "open" && c.confirmOpen === true) {
    const given = c.startApp != null ? [].concat(c.startApp) : [snapshot && snapshot.app && snapshot.app.name];
    const starts = given.filter((s) => typeof s === "string" && s.trim());
    if (!sameApp(action.app || action.text, starts)) risk = maxRisk(risk, "confirm");
  }
  return risk;
}

/**
 * What asks in a run nobody asked for in so many words, beside the browser and message-box rules of classifyRisk. The words that
 * pay or delete ("always"), the rest of the confirm words (send, share, sign out, uninstall, close without saving), the chords
 * that send, close, quit or delete, a key or TYPE with no text box focused (it would fire a shortcut), and text copied off the
 * screen.
 */
function floorRisk(action, snapshot, ctx) {
  if (!action || typeof action !== "object") return "free";
  const c = ctx || {};
  const kind = action.kind;
  const els = elementsOf(snapshot);
  const focused = focusedOf(snapshot);
  const named = action.id != null ? els.find((e) => e.id === String(action.id)) || null : null;
  const target = named || (kind === "type" || kind === "key" ? focused : null);
  let risk = "free";
  for (const t of [target && target.label, action.text]) risk = maxRisk(risk, keywordRisk(t));
  if (kind === "key") {
    const chord = parseChord(action.keys || action.text);
    risk = maxRisk(risk, chordRisk(chord));
    if (!takesText(focused) && (isPrintable(chord) || chord.key === "delete" || chord.key === "backspace")) {
      risk = maxRisk(risk, "confirm");
    }
  }
  if (kind === "type" && !takesText(focused)) risk = maxRisk(risk, "confirm");
  if (kind === "type" || kind === "set") {
    if (strangeCommand(action.text, snapshot, target, c.said)) risk = maxRisk(risk, "confirm");
    if (copiesFromScreen(action.text, snapshot, target, c.said) || carriesScreenSecret(action.text, snapshot, target, c.said)) {
      risk = maxRisk(risk, "confirm");
    }
  }
  return risk;
}

module.exports = { maxRisk, appWords, sameApp, classifyRisk, floorRisk, askedRisk, trustedRisk, systemRisk };
