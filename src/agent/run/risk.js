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
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})+/gu;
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
/** Words of theirs that ask for something to be sent, in English and Hinglish: the two these rules can also read a "no" in (told)… */
const SENDING = /\b(?:sen[dt]|post|submit|tweet|repl(?:y|ied)|respond|answer|comment|message|msg|text|tell|ask|e-?mail|mail|ping|dm|wish|thank|congratulate|inform|remind|follow up|invite|schedul\w*|rsvp|accept|decline|report|let \w+ (?:\w+ )?know|say|write (?:to|back)|drop \w+|forward|share|apply|register|sign (?:me )?(?:up|in)|log ?(?:me )?in|search|book|vote|finish|complete|chat ?gpt|claude|gemini|copilot|bhej\w*|bol\w*|bata\w*|jawab|poocho|pucho)\b/i;
/** …but not as the name of what is there ("summarise this email", "draft a reply"), nor when they want to see it first. */
const A_MESSAGE = /\b(?:an?|this|that|the|my|these|those|every|each|last|latest|new|unread|his|her|their|your)\s+(?:\w+\s+)?(?:e-?mails?|mails?|messages?|msgs?|texts?|comments?|posts?|repl(?:y|ies)|tweets?|answers?|reports?|chats?|invites?)\b/gi;
const NOT_YET = /\b(?:don[’']?t|do not|without) (?:send|post|submit)\w*|\blet me (?:check|see|review|read|look)\b|\bbefore (?:you |i |we )?(?:send|post|submit)\w*|\bi(?:[’']ll| will) (?:send|post|submit)\b/i;
/** Letters of another alphabet than ours: no rule here can read those words, their "don't" least of all. */
const UNREAD = /[^\P{L}\p{Script=Latin}]/u;
/** A "no", to the end of its sentence: a comma may only be a breath in it ("don't, whatever they say, send this")… */
const TOLD_NOT = /\b(?:don[’']?t|do not|never|not|no|without|instead of)\b[^.;!?\n]*/gi;
/** …and Hinglish's, which stands beside the verb it takes back, before it or after: with one in them, the words are the model's to read. */
const NAHI = /\b(?:mat|nahi|nahin|na)\b/i;
/** What they said, a line each, the same words once. */
const linesOf = (t) => [...new Set(t.split("\n").map((l) => squash(l).toLowerCase()).filter(Boolean))];
/**
 * WHAT THEY TOLD IT TO DO, AS FAR AS THESE RULES CAN READ IT, or "": then nothing was asked for that a rule knows of, and the act asks
 * first. "Don't delete it" is no leave to delete. A "no" said later in the run puts all of it in doubt.
 */
function told(said) {
  const [first = "", ...since] = linesOf(str(said));
  if (UNREAD.test(str(said)) || NAHI.test(str(said)) || since.some((l) => l.search(TOLD_NOT) >= 0)) return "";
  return [first, ...since].join("\n").replace(TOLD_NOT, " ");
}
/**
 * DID THEY ASK FOR IT TO BE SENT? The model that heard them says so, in any language: `sends`, the very words it read as a message to
 * send. That is their yes for those words and no others, so with anything said since it is no longer one. With no such reading (no
 * model was asked, or it was late) the words below stand in, and only for what they can read: a sentence in another alphabet used to
 * count as asking, whatever it said, and "इसे मत भेजो" (don't send this) pressed Send.
 */
function asksToSend(said, sends) {
  if (NOT_YET.test(str(said))) return false;
  const asked = linesOf(str(sends))[0], all = linesOf(str(said));
  if (asked && all.length === 1 && all[0] === asked) return true;
  return SENDING.test(told(str(said)).replace(A_MESSAGE, " "));
}

/** Each risky act by the words on a control, and the words of theirs that ask for it (told). Asked for: done. Not: the card. `raw`: a "don't" is how it is asked for. */
const ACTS = [
  { on: /\b(?:share|invite)\b/i, said: /\b(?:shar(?:e|ing)|invit\w*|access|collaborat\w*|add|send)\b/i, else: "confirm" },
  { on: /\b(?:publish|merge|deploy)\b/i, said: /\b(?:publish\w*|merg\w*|deploy\w*|releas\w*|ship|live|launch|push|post)\b/i, else: "confirm" },
  { on: /\b(?:sign[\s-]*out|log[\s-]*out)\b/i, said: /\b(?:sign|log)\w*\b.{0,24}\b(?:out|off)\b|\blog-?out\b|\b(?:switch|change|another|other)\b.{0,16}\b(?:user|account|profile)\b/i, else: "confirm" },
  { on: /\buninstall\b/i, said: /\b(?:un-?install\w*|remov\w*|delet\w*|get rid|hata\w*)\b/i, else: "confirm" },
  { on: /\bclose\s+without\s+saving\b|\bdon[’']?t\s+save\b|^\W*discard\b|^\W*leave(?:\s+(?:site|page|anyway))?\W*$/i, said: /\bwithout saving\b|\b(?:leav\w*|exit|end|hang up)\b|\bdon[’']?t (?:need to )?save\b|\bdiscard\w*\b|\bno need to save\b/i, else: "confirm", raw: true },
  { on: /\b(?:delete|remove|erase)\b/i, said: /\b(?:delet\w*|remov\w*|eras\w*|(?:clear|clean)\w*\s+(?:up|out|off|all|my|the|this|these|those|that|it|them|old|every\w*)|trash\w*|bin|get rid|throw\w* (?:\w+ ){0,3}(?:away|out)|toss\w*|discard\w*|unsubscrib\w*|un-?install\w*|wipe|take (?:it |that |this |them )?(?:off|out)|hata\w*|mita\w*|nikal\w*)\b/i, else: "always" },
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
const TERMINAL = /\b(?:\w*terminal|iterm2?|powershell|pwsh|command prompt|cmd|cmder|conemu\w*|console|konsole|(?:x|lx|wez|mobax|elec|tera ?)term|u?rxvt|mintty|git bash|windterm|xshell|securecrt|finalshell|cool-retro-term|royal tsx?|terminus|warp|ghostty|alacritty|kitty|putty|hyper|tilix|guake|yakuake|ptyxis|termius)\b/i;
/** …and by a name that is also an everyday word: only as the app's whole name. */
const TERMINAL_APP = /^(?:tabby|terminator|tilda|foot|wave|rio|contour|prompt(?: 3)?|black ?box|bash|zsh|fish|wsl|ubuntu(?: [\d.]+(?: lts)?)?|debian|kali(?: linux)?)$/i;
const isTerminal = (app) => TERMINAL.test(app) || TERMINAL_APP.test(app);
/** An editor has a terminal of its own in it, which its name does not say. */
const EDITOR = /\b(?:code|code - insiders|vs ?code|visual studio|cursor|windsurf|zed|intellij|pycharm|webstorm|android studio|xcode|sublime|rider|goland|phpstorm|clion)\b/i;
/** The box of a terminal on a page ("Terminal input", "Terminal 1, bash"), and not a flight's "Departure terminal". */
const TERMINAL_BOX = /^\W*terminal (?:input\b|\d+\s*(?:,|$))/i;
/** …and in an editor, whose other boxes are named after files ("terminal.ts, Editor Group 1"). */
const EDITOR_BOX = /^\W*(?:terminal|(?:debug )?console|powershell|bash|zsh|cmd)(?:\s*$|\s*[,:(]|\s+(?:\d|input|window|panel|view)\b)/i;
const DESTROYS = /\brm\s+(?:-\w*[rf]|(?:-\w+\s+)*[*~/.])|\b(?:mkfs|fdisk|diskpart|dd\s+if=)|\bformat\s+[a-z]:|\b(?:del|rd|rmdir)\s+\/|\bremove-item\b.*-(?:recurse|force)|\bdrop\s+(?:table|database)\b|\bpush\b.*(?:--force|\s-f)\b|\bgit push\b.*(?:--(?:mirror|delete|prune)|\s-\w*[fd]\w*)\b|\breset\s+--hard\b|\bcurl\b.*\|\s*(?:ba)?sh\b|:\(\)\s*\{/i;
/** A name that is hidden, or holds a key or a password: it is never put on the screen unasked. */
const HIDDEN = String.raw`(?:\S*[/\\:])?\.\w|\S*(?:\.(?:env|key|pem|ppk|p8|p12|pfx|jks|kdbx|keystore|tfstate)|_key|secret|credential|passw|environ|tokens?(?![a-z])|id_[a-z]|~\d)`;
/** One path. Two slashes together name another computer, and a word with a colon (env:) what is no folder. PATH is one whose name is all that is shown, SEEN one whose text is, IN_REPO one git shows. */
const PATH = String.raw`(?:(?!-|\S*[/\\]{2})(?:[a-z]:)?[\w.\\/@=~*-]+|"(?![^"]*[/\\]{2})(?:[a-z]:)?[\w .\\/@~-]+"|[a-z]:)`;
const SEEN = String.raw`(?!-|\S*[/\\]{2}|${HIDDEN})(?:[a-z]:[/\\])?[\w.\\/@~-]+`;
const IN_REPO = String.raw`(?!-|~|[/\\]|\S*[/\\]{2}|(?:\S*[/\\:])?\.\.[/\\]|${HIDDEN})[\w./:@~^-]+`;
/** A folder to go to: not a hidden one, nor one where what was downloaded or plugged in is, which nobody has looked at. */
const PLACE = String.raw`(?![^"]*[/\\]{2}|-|[^"\s]*~\d|(?:[^"]*[/\\])?(?:\.(?!venv\b)\w|(?:downloads|tmp|temp|volumes|media|mnt)(?![\w-])))`;
/** A few plain words, quoted or one alone: nothing in them means anything to a shell. */
const WORDS = String.raw`(?:"[\w .,:@/=-]+"|'[\w .,:@/=-]+'|(?!-)[\w.,:@/=-]+)`;
/** A command that only looks, or builds, tests and starts what the project already holds: it can be typed without a card. */
const PLAIN_COMMAND = new RegExp(String.raw`^(?:${[
  String.raw`pwd|cls|clear|exit|whoami|date|uptime|htop|tasklist|systeminfo|ifconfig|ipconfig(?: /all)?|:(?:wq?|q|x)|node|python3?|git init|git stash list`,
  // What answers a program that asks, and leaves one.
  String.raw`y|n|q|yes|no|\d{1,2}|(?:exit|quit)\(\)`,
  String.raw`(?:git|npm|pnpm|yarn|bun|node|python3?|pip3?|cargo|docker|brew) (?:-v|--version)`,
  String.raw`cd(?: (?:/d )?(?:${PLACE}(?:[a-z]:)?[\w.\\/@~-]*|"${PLACE}(?:[a-z]:)?[\w .\\/@~-]*"))?|(?:ls|dir|df)(?: (?:-\w+|${PATH}))*|du(?: (?:-[ahsckxmd]+\d*|--max-depth=\d+|${PATH}))*`,
  // Through every folder only in one of the project's own: from where the terminal opens, it is through everything they have.
  String.raw`(?:cat|type|head|tail|wc)(?: (?:-\w+|${SEEN}))+|grep(?: -[a-qs-z]+\d*)* ${WORDS}(?: ${SEEN})*|grep(?: -[a-z]+)* ${WORDS}(?: (?![.~/\\]|[a-z]:)${SEEN})+|findstr(?: /[a-z]+)* ${WORDS}(?: ${SEEN})*`,
  String.raw`ps(?: (?:-?aux|-ef|-e|-a|ax))?|(?:top|free|netstat|lsof)(?: -?[\w:]+)*|ping(?: -[cnt](?: \d+)?)* (?:google\.com|localhost|[\d.]+)|(?:which|where) [\w.-]+`,
  String.raw`(?:npm|pnpm|yarn) (?:ls|list|outdated)|pip3? (?:list|freeze)|brew (?:list|update)|(?:sudo )?apt(?:-get)? update`,
  String.raw`docker (?:ps|images|logs)(?: [\w.-]+)*|kubectl (?:get|describe|logs)(?: (?:-[Afnow]|${SEEN}))*`,
  // No other flag: --output writes a file, and some run a program of their own.
  String.raw`git (?:status|branch|log|diff|show)(?: (?:-[\dabnpsuvw]+|--(?:all|cached|staged|short|stat|oneline|graph|name-only)|${IN_REPO}))*`,
  String.raw`git (?:fetch|pull)(?: origin)?`,
  String.raw`(?:pnpm|yarn|bun) (?:dev|build|lint)|(?:npm|pnpm|yarn|bun) (?:test|start|(?:install|ci|i)(?: --(?:legacy-peer-deps|frozen-lockfile|no-audit|no-fund))?)`,
  String.raw`(?:npm|pnpm|yarn|bun) run (?:build|compile|tests?|lint|check|type-?check|format|dev|start|serve|watch|preview)`,
  String.raw`(?:python3? -m )?pip3? install -r requirements(?:-dev)?\.txt|python3? -m venv \.?v?env|(?:source|\.) \.?v?env/bin/activate|(?:\.\\)?\.?v?env\\scripts\\activate(?:\.bat|\.ps1)?`,
  String.raw`(?:node|python3?) (?:\./)?(?:(?:src/)?(?:main|app|run|server|index)\.(?:py|m?js)|manage\.py runserver)`,
  String.raw`make(?: (?:all|build|tests?|lint|check|clean))?|cargo (?:build|test|check|run)|go (?:build|test|vet|run)(?: \.(?:/\.\.\.)?)?`,
  String.raw`(?:python3? -m )?pytest(?: -[vqsx]+)*|dotnet (?:build|test|run|restore)|(?:mvn|(?:\./|\.\\)?mvnw)(?: (?:clean|compile|test|package|verify|install))+|(?:gradle|(?:\./|\.\\)?gradlew)(?: (?:clean|build|test|run|assemble|bootRun))+`,
].join("|")})$`, "i");
/** What a command may be piped into: these only choose what is shown. */
const SHOWN_THROUGH = new RegExp(String.raw`(?: ?\| ?(?:(?:head|tail)(?: (?:-\w+|\d+))*|sort(?: (?:-[bfhknru]+\d*|\d+))*|uniq(?: -[cdiu]+)?|wc(?: -[clmw]+)*|grep(?: -[a-qs-z]+\d*)* ${WORDS}|findstr(?: /[a-z]+)* ${WORDS}))+$`, "i");
/** A message for a commit or a pull request. No shell, Windows' two among them, reads anything in it as more than words; and since a single quote is none in a Command Prompt, no word in those is a flag. */
const MESSAGE = String.raw`(?:"[\p{L}\p{N} .,:()[\]#/_+?@=*'–—-]*"|'(?![^']* -[^ '])[\p{L}\p{N} .,:()[\]#/_+?@=*–—-]*')`;
/** They want their work on GitHub, however they put it: "save my work to github", "open a pull request". */
const TO_GIT = String.raw`\b(?:sav|upload|put|publish|sync|back|send|shar)\w*\b.{0,60}\bgit(?: ?hub| ?lab)?\b|\b(?:open|creat|mak|rais|submit|send)\w*\b.{0,30}\b(?:pull request|merge request|pr)\b`;
/** (Push notifications are no push.) */
const PUSH = String.raw`push(?:ed|ing|es)?(?![ -]?(?:notif|messag|button|alert|service))`;
/** …and one that says in its own words what they asked for in theirs: "commit and push my changes", "start docker". */
const AS_ASKED = [
  [/^git add(?: (?:-A|--all|-u|(?!-)[\w./*-]+))+$/, new RegExp(String.raw`\b(?:stag(?:e|ing)|commit\w*|${PUSH})\b|${TO_GIT}`, "i")],
  [new RegExp(String.raw`^git commit(?: -a)?(?: -a?m ${MESSAGE})*$`, "u"), new RegExp(String.raw`\b(?:commit\w*|${PUSH})\b|${TO_GIT}`, "i")],
  [/^git push(?: -u| --set-upstream)?(?: origin(?: (?!-)[\w./-]+)?)?$/, new RegExp(String.raw`\b${PUSH}\b|${TO_GIT}`, "i")],
  [new RegExp(String.raw`^gh pr create(?: --(?:fill|draft|web)| --(?:title|body) ${MESSAGE})*$`, "u"), /\b(?:pull request|pr)\b/i],
  // A branch of their own beside the others, whatever it is called. (With a capital, -B or -C, it moves one that is there.)
  [/^git (?:checkout -b|switch -c) (?!-)[\w./-]+$/, /^/],
  [/^git stash(?: (?:push|pop|apply))?$/, /\bstash\w*\b/i],
  [/^docker(?:[ -]compose (?:up|ps|logs|build)(?: -d)?| build(?: -t (?!-)[\w.:-]+)? \.)$/, /\b(?:docker|compose|containers?)\b/i],
  [/^docker[ -]compose (?:down|stop|restart)$/, /\b(?:(?:re)?start|stop|shut|down|kill|remov|clos)\w*\b.{0,60}\b(?:docker|compose|containers?|services?)\b|\b(?:docker|compose|containers?|services?)\b.{0,60}\b(?:restart|stop|shut|down|off)\b/i],
];
/**
 * The commands that act on what is named after them: a package (1), a branch or a file as it was (2), files that go (3) or move (4), or
 * a script, a branch, a file or a folder. The first four only when they asked for that, too: "commit my changes in src" asks for no
 * checkout of src, which would put the last saved version over it, and for no package called changes.
 */
const ON_NAMES = /^(?:((?:npm|pnpm|yarn|bun) (?:install|i|add)|(?:python3? -m )?pip3? install|brew install|cargo add|(?:sudo )?apt(?:-get)? install|(?:winget|choco|scoop) install)|(git checkout)|(git restore|rm|del)|(mv|move|ren|rename|cp|copy)|(?:npm|pnpm|yarn|bun) run|git (?:(?:fetch|pull|switch)(?: origin)?|merge)|make|node|python3?|(?:python3? -m )?pytest|bash|sh|mkdir|touch|cd) (.+)$/i;
const ASKED_FOR = [
  /\b(?:(?:re)?install\w*|upgrad\w*|packages?|librar(?:y|ies)|modules?|dependenc(?:y|ies)|npm|pnpm|yarn|bun|pip3?|brew|cargo|apt|winget|choco|scoop)\b|[^\p{ASCII}\p{Script=Latin}\p{P}\p{S}\p{M}\s]/iu,
  /\b(?:switch\w*|check\w*[ -]?out|go (?:back )?to|branch|discard\w*|undo|revert\w*|restor\w*|throw\w* away)\b/i,
  /\b(?:delet\w*|remov\w*|eras\w*|get rid of|discard\w*|undo|revert\w*|restor\w*|throw\w* away)\b/i,
  /\b(?:mov\w*|renam\w*|cop(?:y|ied|ies|ying)|duplicat\w*|back ?up)\b/i,
];
/** …and those on an address, or a name, that they gave letter for letter. */
const ON_WORDS = /^git (?:clone|remote add origin|config --global user\.(?:name|email)) ("?)(?!-)([\p{L}\p{N} .@:/+_-]+)\1$/u;
const QUIET_FLAG = /^(?:-[bcdgpqsuvyDEU]|--(?:save(?:-dev|-exact)?|global|dev|exact|upgrade|user|cask|legacy-peer-deps|yes))$/;
/** A package by its name alone: an address, a file, somebody's repository or another package under its name is none. */
const PACKAGE = /^((?:@[\w.-]+\/)?\w(?:[\w.-]*\w)?)(?:(?:@|==)(?:latest|next|[\^~]?\d[\w.-]*))?$/;
/** Words of any errand, which are packages too: "fix my build" asks for no package called build. */
const EVERYDAY = /^(?:an?|the|my|our|it|this|that|these|those|all|any|some|every\w*|and|or|to|in|on|for|with|from|of|me|please|now|then|fix|make|get|add|install|run|start|stop|open|check|look|find|help|use|update|upgrade|clean|set|up|new|missing|latest|packages?|modules?|librar(?:y|ies)|deps|dependenc(?:y|ies)|project|apps?|code|files?|folder|pages?|site|website|server|client|build|tests?|deploy|release|publish|errors?|bugs?|issues?|problems?|terminal|commands?|scripts?)$/i;
/** Is this in what they said, and not as a piece of a longer name: "deploy-staging" says no deploy. */
const inWords = (pattern, their) => new RegExp(`(?<![\\p{L}\\p{N}]|[\\p{L}\\p{N}][-_.:/@])${pattern}(?![\\p{L}\\p{N}]|[-_.:/@][\\p{L}\\p{N}])`, "iu").test(their);
const exactly = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** A name in what they said, however they wrote it: "react router dom" is react-router-dom, "Next.js" is next. */
function saidName(name, their) {
  const parts = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return parts.length > 0 && parts.length <= 12 && inWords(`${parts.join("[^\\p{L}\\p{N}]{0,3}")}(?:\\.?js)?`, their);
}
/**
 * EVERYTHING THE COMMAND NAMES, THEY NAMED. Whatever a page says, it can add no package, address, file or flag of its own to a
 * command: each has to be in what they said. Not how they said it: that is no order to read here, in one language or another.
 */
function theyNamed(command, their) {
  if (AS_ASKED.some(([it, asked]) => it.test(command) && asked.test(their))) return true;
  const given = ON_WORDS.exec(command);
  if (given) return inWords(exactly(given[2]), their);
  const own = /^\.[/\\]([\w./\\-]+)$/.exec(command);
  if (own) return saidName(own[1], their);
  const m = ON_NAMES.exec(command);
  if (!m || ASKED_FOR.some((asked, i) => m[i + 1] && !asked.test(their))) return false;
  const names = m[5].split(" ").filter((w) => !QUIET_FLAG.test(w));
  return names.length > 0 && names.length <= 20 && names.every((w) => {
    if (w.length > 214) return false;
    if (!m[1]) return /^[\w.@/:=^~-]+$/.test(w) && !/\/\/|\.\./.test(w) && saidName(w, their);
    const name = PACKAGE.exec(w)?.[1];
    if (!name || EVERYDAY.test(name)) return false;
    // "Fix my build" is no fix-my-build, and "cross env" no @cross/env: anyone can publish those. Such a name is said as it is written.
    return /^@/.test(name) || name.split(/[^\p{L}\p{N}]+/u).some((p) => EVERYDAY.test(p)) ? inWords(exactly(name), their) : saidName(name, their);
  });
}
/** The whole of it said, word for word; or each command of it one that needs no card. */
function saidOrPlain(command, said) {
  const their = squash(said).replace(NOT_THAT, " ");
  if (new RegExp(`(?<![^\\s"'\`“‘(])${exactly(command)}(?![^\\s"'\`”’).,!?;:]|[).,!?;:]\\S)`, "iu").test(their)) return true;
  return command.split(/ ?&& ?/).every((one) => {
    // (With -e or -f, what follows is no word to look for but a file.)
    const c = /\bgrep\b[^|]*? -[a-zA-Z]*[ef]/.test(one) ? one : one.replace(SHOWN_THROUGH, "");
    return (PLAIN_COMMAND.test(c) && !/^grep\b.* -[a-zA-Z]*[ef]/.test(c)) || theyNamed(c, their);
  });
}
/** Is this typed where commands run, by the app's name, or by the box's (an editor's own terminal, one on a page, the Run box)? */
function whereCommandsRun(snapshot, target) {
  const app = snapshot && snapshot.app, name = squash(app && app.name), label = str(target && target.label);
  return isTerminal(name) || (EDITOR.test(name) ? EDITOR_BOX : TERMINAL_BOX).test(label) || /^run$/i.test(str(app && app.title).trim());
}
/** A command nobody said, that does more than look: a page's words must never become one. */
function strangeCommand(text, snapshot, target, said, line) {
  if (!whereCommandsRun(snapshot, target)) return false;
  const t = squash(text), typed = str(text);
  if (!t) return false;
  // With a space at an end it goes on from, or into, another piece, and with a \\ or ^ into the next line: the two were never read as one.
  return t.length > 2000 || /[\r\n]/.test(typed.trim()) || /^[^\S\r\n]|[^\S\r\n]$|[\\^]\s*$/.test(typed) || !saidOrPlain(t, said)
    // (Of a line with a part nobody has seen, it is Enter that asks: strangeKey.)
    || (!!line && (line.includes(UNSEEN) ? /[\r\n]/.test(typed) : !saidOrPlain(squash(line + typed), said)));
}
/**
 * What this run has on a terminal's line, not entered yet, once `action` is done: the next piece is read together with it. After a key
 * that changes the line in a way not seen here (Tab, an arrow), UNSEEN. On an empty line only a few keys put anything.
 */
const UNSEEN = "\u0000";
function lineAfter(action, snapshot, line) {
  const { kind } = action, focused = focusedOf(snapshot);
  const into = kind === "set" && action.id != null ? elementsOf(snapshot).find((e) => e.id === String(action.id)) || null : focused;
  if (!["type", "set", "key"].includes(kind) || !whereCommandsRun(snapshot, into)) return line;
  // (Nothing there can be replaced: what is set goes in where what is typed does.)
  if (kind !== "key") return line.concat(str(action.text)).split(/[\r\n]/).pop().slice(-2000);
  const c = parseChord(action.keys || action.text), ctrl = c.mods.has("ctrl"), one = c.mods.size === 1;
  if ((c.key === "enter" && !c.mods.size) || (c.key === "c" && ctrl && one)) return "";
  const nothing = !c.mods.size ? /^(?:q|esc(?:ape)?|left|right|home|end|page ?up|page ?down|delete|backspace|f\d+)$/.test(c.key)
    : ctrl && one ? /^[adeklouwz]$/.test(c.key) : (c.mods.has("cmd") || (ctrl && c.mods.has("shift"))) && c.key !== "v";
  return !line && nothing ? "" : `${line}${isPrintable(c) && c.key !== "space" ? c.key : UNSEEN}`.slice(-2000);
}
/** They speak of what they copied. */
const PASTING = /\b(?:past(?:e|ing)|cop(?:y|ied)|clipboard)\b/i;
/** A command that nobody has read: pasted, spelled one key at a time, or not what it was when it was typed. (Y, n, q and a number answer what a program asks.) */
function strangeKey(chord, snapshot, target, said, line) {
  const pastes = (chord.key === "v" && (chord.mods.has("cmd") || chord.mods.has("ctrl"))) || (/^ins(?:ert)?$/.test(chord.key) && chord.mods.has("shift"));
  const spells = isPrintable(chord) && !/^[ynq\d]$/i.test(chord.key);
  // What was typed is not all of the line any more: a name that Tab filled in, a word taken away.
  const enters = !!line && line.includes(UNSEEN) && [...line].some((c) => c !== UNSEEN) && (chord.key === "enter" || (chord.mods.has("ctrl") && /^[jmo]$/.test(chord.key)));
  return (spells || enters || (pastes && !PASTING.test(str(said)))) && whereCommandsRun(snapshot, target);
}
/** …or pasted with the pointer: the menu's Paste, or a right click, which pastes in most of Windows' terminals. */
function strangePress(label, button, snapshot, target, said) {
  return (button === "right" || /^\W*paste\b/i.test(str(label))) && !PASTING.test(str(said)) && whereCommandsRun(snapshot, target);
}
/** What they said is about a code or a number / an address, so one typed from the screen is what they asked for. */
const ABOUT_CODES = /\b(?:codes?|otp|pin|numbers?|digits|copy|paste|fill\w*|details|form|table|sheet|data|enter it|type it)\b/i;
const ABOUT_ADDRESSES = /\b(?:copy|paste|fill\w*|address(?:es)?|contacts?|details|form|table|sheet|data|e-?mail (?:id|address))\b/i;
/** Words that ask for something to be closed. */
const CLOSE_WORDS = /\b(?:clos(?:e|ing)|quit|exit|shut|kill|end|get rid of|clear|clean|band karo)\b/i;

/** The risk of the words on what is acted on, in a run they asked for. `said`: everything they said in it; `priced`: a price is on
 *  the screen; `opening`: the words are an app's name, and opening "Google Pay" pays nothing; `sends`: ctx.sends. */
function askedRisk(text, said, priced = false, opening = false, sends = "") {
  const t = squash(text), their = str(said);
  if (!t) return "free";
  if (FOR_GOOD.test(t) || (!opening && MONEY.test(t) && !A_FILE.test(t))) return "always";
  if (!opening && GIVES_MONEY.test(their) && GIVES.test(t)) return "always";
  if (priced && LAST_PRESS.test(t) && SPENDS.test(their)) return "always";
  let risk = "free";
  for (const a of ACTS) if (a.on.test(t)) risk = maxRisk(risk, (a.said === SENDING ? asksToSend(their, sends) : a.said.test(a.raw ? their : told(their))) ? "free" : a.else);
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
 * `read`: ctx.sends, the words the model read as a message to send.
 */
function trustedRisk(action, snapshot, said, line, read) {
  const kind = action.kind;
  const els = elementsOf(snapshot), focused = focusedOf(snapshot);
  const named = action.id != null ? els.find((e) => e.id === String(action.id)) || null : null;
  const priced = priceOn(snapshot);
  if ((kind === "press" || kind === "click") && strangePress(squash(named && named.label) || str(action.label), action.button, snapshot, focused, said)) return "confirm";
  if (kind === "press") return askedRisk(named && named.label, said, priced, false, read);
  if (kind === "click" || kind === "drag") return maxRisk(askedRisk(named && named.label, said, priced, false, read), askedRisk(action.label, said, priced, false, read));
  if (kind === "open") return askedRisk(action.app || action.text, said, false, true);
  if (kind === "type" || kind === "set") {
    const app = squash(snapshot && snapshot.app && snapshot.app.name);
    const into = kind === "set" ? named : focused;
    if ((isTerminal(app) || EDITOR.test(app) || TERMINAL.test(str(into && into.label))) && DESTROYS.test(str(action.text))) return "always";
    if (strangeCommand(action.text, snapshot, into, said, line)) return "confirm";
    return carriesUnasked(action.text, snapshot, kind === "set" ? named : focused, said) ? "confirm" : "free";
  }
  if (kind === "key") {
    const c = parseChord(action.keys || action.text), writing = takesText(focused);
    const mods = [...c.mods], cmd = c.mods.has("cmd") || c.mods.has("ctrl");
    if (strangeKey(c, snapshot, focused, said, line)) return "confirm";
    // Enter on a button that has the focus presses it.
    // In a message box, Enter (and Ctrl+Enter anywhere) sends what is written.
    if (c.key === "enter" || c.key === "space") {
      if (!writing) return !mods.length || focused ? askedRisk(focused && focused.label, said, priced, false, read) : asksToSend(said, read) ? "free" : "confirm";
      const sends = c.key === "enter" && (cmd || (!mods.length && looksLikeComposer(focused)));
      return sends && !asksToSend(said, read) ? "confirm" : "free";
    }
    const theirs = askedRisk("delete", said) === "free";
    if (c.key === "delete" && c.mods.has("shift") && !writing) return "always";
    if ((c.key === "delete" || c.key === "backspace") && !writing) return theirs ? "free" : "confirm";
    if ((c.key === "w" && cmd) || (c.key === "q" && cmd) || (c.key === "f4" && c.mods.has("alt"))) return CLOSE_WORDS.test(told(said)) ? "free" : "confirm";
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
 * @param {{ startApp?: string|string[], said?: string, trusted?: boolean, sends?: string, line?: string }} [ctx]  the app(s) the
 *        run began in (the snapshot's own app when not given), everything
 *        the person said in the run (nothing, when not given), whether
 *        they asked for this task in so many words (the brain's task or send),
 *        the words the brain read as a message to send (asksToSend),
 *        and what the run has on a terminal's line already (lineAfter)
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
  if (c.trusted === true) return trustedRisk(action, snapshot, c.said, c.line, c.sends);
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
    if (strangeKey(chord, snapshot, focused, c.said, c.line)) risk = maxRisk(risk, "confirm");
    if (!takesText(focused) && (isPrintable(chord) || chord.key === "delete" || chord.key === "backspace")) {
      risk = maxRisk(risk, "confirm");
    }
  }
  if ((kind === "press" || kind === "click") && strangePress(squash(target && target.label) || str(action.label), action.button, snapshot, focused, c.said)) risk = maxRisk(risk, "confirm");
  if (kind === "type" && !takesText(focused)) risk = maxRisk(risk, "confirm");
  if (kind === "type" || kind === "set") {
    if (strangeCommand(action.text, snapshot, target, c.said, c.line)) risk = maxRisk(risk, "confirm");
    if (copiesFromScreen(action.text, snapshot, target, c.said) || carriesScreenSecret(action.text, snapshot, target, c.said)) {
      risk = maxRisk(risk, "confirm");
    }
  }
  return risk;
}

module.exports = { maxRisk, appWords, sameApp, classifyRisk, floorRisk, askedRisk, lineAfter };
