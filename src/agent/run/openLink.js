// The server's "open" event: the only links a run may open (a mail draft, a
// chat with a message written in), checked here before anything opens.

const { SITE_URLS, SITE_WORDS } = require("./apps.js");

/** Longest link the server's `open` event may carry: a mail draft or a message, not a download. */
const OPEN_URL_MAX = 8000;
/** The only parts of a mailto: link that are an email. `attach` and the like are not. */
const MAILTO_FIELDS = new Set(["to", "cc", "bcc", "subject", "body"]);

/**
 * The https hand-offs an `open` may carry, each a site's own link to write a
 * message, share, search or set a route for the person to finish there: its
 * exact host and the path it is under. A path ending in / is a prefix; any
 * other is that path or one below it (/search and /search/x, never /searchx).
 * Maps links are only Google's documented form (api=1). Phone-only links
 * (upi:, tel:, sms:) are never here: the server keeps them for the phone.
 */
const OPEN_LINKS = [
  { host: "mail.google.com", path: "/mail/" },             // Gmail compose
  { host: "wa.me", path: "/" },                            // WhatsApp chat or share
  { host: "api.whatsapp.com", path: "/send" },
  { host: "t.me", path: "/share/url" },                    // Telegram share (a t.me/<username> chat is below)
  { host: "www.google.com", path: "/maps/dir", query: ["api", "1"] },
  { host: "www.google.com", path: "/maps/search", query: ["api", "1"] },
  { host: "m.uber.com", path: "/ul" },
  { host: "www.amazon.in", path: "/s" },
  { host: "www.flipkart.com", path: "/search" },
  { host: "www.youtube.com", path: "/results" },
  { host: "music.youtube.com", path: "/search" },
  { host: "open.spotify.com", path: "/search" },
  { host: "www.threads.net", path: "/intent/post" },
  { host: "www.threads.com", path: "/intent/post" },
  { host: "www.booking.com", path: "/searchresults.html" },
];
/** A Telegram username as a t.me path: a letter, then letters, digits or _, 4 to 32 in all. */
const TELEGRAM_USER = /^\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/;
/** t.me's own pages, which are no one's username: they join, log in, pay or set a proxy. */
const TELEGRAM_PAGES = new Set([
  "share", "proxy", "socks", "joinchat", "login", "confirmphone", "setlanguage", "addstickers", "addemoji",
  "addtheme", "addlist", "invoice", "giftcode", "boost", "contact", "premium", "stars", "nft",
]);

const under = (pathname, path) => path.endsWith("/") ? pathname.startsWith(path) : pathname === path || pathname.startsWith(path + "/");

/** A t.me/<username> link: that chat, with at most a message written in (`text`), and nothing it does by itself. */
function telegramChat(u) {
  const m = TELEGRAM_USER.exec(u.pathname);
  if (!m || TELEGRAM_PAGES.has(m[1].toLowerCase())) return false;
  for (const k of u.searchParams.keys()) if (k !== "text") return false;
  return true;
}

/**
 * The link the server's `open` event may open on this computer, or null.
 * An https hand-off in OPEN_LINKS (exact host and path, no credentials or
 * port), a t.me/<username> chat, or a mailto: link carrying only mail fields.
 * Anything else, whatever the server says, is dropped, so an `open` can write
 * a message, a search or a route for the person to finish, and can never
 * launch a program, a file, a payment, a call or any other site.
 */
function safeOpenUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > OPEN_URL_MAX) return null;
  if (/[\u0000-\u0020\u007f]/.test(raw)) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol === "https:") {
    if (u.username || u.password || u.port) return null;
    // A site's own home page, exactly as apps.js lists it ("open YouTube" when no app is called that).
    if (SITE_URLS.has(raw) && !u.search && !u.hash) return u.href;
    const link = OPEN_LINKS.find((l) => l.host === u.hostname && under(u.pathname, l.path)
      && (!l.query || u.searchParams.get(l.query[0]) === l.query[1]));
    return link || (u.hostname === "t.me" && telegramChat(u)) ? u.href : null;
  }
  if (u.protocol === "mailto:") {
    for (const k of u.searchParams.keys()) if (!MAILTO_FIELDS.has(k.toLowerCase())) return null;
    return u.pathname ? u.href : null;
  }
  return null;
}

/**
 * SEARCHES, opened as a step of a run ("search Google for flights", "play lofi on YouTube"): a site's own results page
 * for the words, and nothing that acts by itself. Exact host, path under it.
 */
const SEARCH_LINKS = [
  { host: "www.google.com", path: "/search" },
  { host: "www.bing.com", path: "/search" },
  { host: "duckduckgo.com", path: "/" },
  { host: "www.youtube.com", path: "/results" },
  { host: "www.youtube.com", path: "/watch" },
  { host: "music.youtube.com", path: "/search" },
  { host: "open.spotify.com", path: "/search" },
  { host: "www.amazon.in", path: "/s" },
  { host: "www.amazon.com", path: "/s" },
  { host: "www.flipkart.com", path: "/search" },
  { host: "en.wikipedia.org", path: "/wiki/" },
  { host: "www.google.com", path: "/maps" },
  { host: "github.com", path: "/search" },
  { host: "www.reddit.com", path: "/search" },
];

/** Country endings in two parts, which a name is registered under as it is under .com: bbc.co.uk, irctc.co.in, amazon.com.au. By
 *  their shape, and the odd ones by name. */
const TWO_PART = /\.(?:(?:com?|org?|net?|gov|govt|gob|gouv|gub|go|edu|ac|mil|sch)\.[a-z]{2}|(?:me|ltd|plc|nhs|police)\.uk|(?:nic|res|bank|fin|firm|gen|ind)\.in|(?:in|mi)\.th|web\.id|re\.kr|gv\.at|id\.au)$/;
/** The part of a host that someone registered: "en.wikipedia.org" → "wikipedia.org", "www.bbc.co.uk" → "bbc.co.uk". */
const ownDomain = (host) => host.split(".").slice(TWO_PART.test(host) ? -3 : -2).join(".");
/** An ending is nobody's name: the "com" of "open amazon.com" is no leave for com.de. */
const ENDING = /^(?:com|org|net|gov|govt|gob|gouv|gub|edu|mil|sch)$/;

/** Hosts that give anyone a name of their own under theirs: evil.github.io is not GitHub's page, nor evil.vercel.app Vercel's… */
const SHARED = new RegExp(`(?:^|\\.)(?:sites|script)\\.google\\.com$|\\.(?:${[
  "(?:bitbucket|ghost|gitbook|github|gitlab|itch|ngrok|readthedocs|webflow|wixstudio)\\.io",
  "(?:base44|brave|claude|cloudflare|convex|developer|expo|framer|github|hosted|lovable|netlify|ngrok|ngrok-free|up\\.railway|replit|run|streamlit|vercel|web|windsurf)\\.app",
  "(?:deno|fly|gateway|ngrok|pages|replit|storage|vercel|workers)\\.dev|(?:canva|convex|figma|notion|preview|support)\\.site",
  "(?:build|canva|code|database|development|lovable|vercel|wix)\\.run|(?:lovable|now|surge)\\.sh|(?:hf|project)\\.space",
  "(?:amazonaws|app\\.box|appspot|bandcamp|beehiiv|bigcartel|cloudapp\\.azure|files|firebaseapp|freshdesk|godaddysites|googleusercontent|gumroad|herokuapp|jimdo|jimdosite|jsbin|livejournal|medium|monday|my\\.salesforce|myshopify|mystrikingly|odoo|onrender|pythonanywhere|sharepoint|site|squarespace|strikingly|substack|teachable|thinkific|tripod|trycloudflare|tumblr|typeform|typepad|webnode|weebly|wixsite|wordpress|wpengine|yolasite|zendesk)\\.com",
  "blogspot\\.[a-z.]{2,6}|(?:azurewebsites|cloudfront|windows)\\.net|(?:translate|usercontent)\\.goog|framer\\.(?:ai|website)",
  "bolt\\.host|carrd\\.co|glitch\\.me|neocities\\.org|page\\.link|repl\\.co",
].join("|")})$`);
/** …but these pages there are the site's own, by host and path: its account, login, admin, help and developer pages. */
const THEIR_OWN = /^(?:(?:accounts?|login|auth|admin|app|help|support|developers?)\.(?:beehiiv|freshdesk|gumroad|jimdo|medium|monday|odoo|squarespace|strikingly|substack|teachable|thinkific|tumblr|typeform|weebly|wordpress|zendesk)\.com\/|(?:daily|help|support)\.bandcamp\.com\/|(?:sites|script)\.google\.com\/(?:u\/\d\/)?(?:new|create|home(?:\/[a-z]+)*)?\/?$)/;
/** The sites whose addresses this app holds itself (apps.js), and a few more: the ending is known to be theirs… */
const KNOWN = new Set([...SITE_URLS].map((s) => ownDomain(new URL(s).hostname)).concat("arxiv.org", "bbc.co.uk", "kubernetes.io", "mozilla.org", "nodejs.org", "python.org"));
/** …as is one that is given only to a government, a university or the like… */
const GIVEN = /\.(?:(?:gov|govt|gob|gouv|gub|gv|mil|nhs|police)\.[a-z]{2}|(?:ac|edu)\.(?:at|au|be|br|cn|hk|id|il|in|jp|kr|mx|my|nz|sg|th|tr|uk|za)|nic\.in|edu|gov|mil|int)$/;
/** …and a country's own Amazon or Google. */
const ABROAD = /^google\.(?:com?\.)?[a-z]{2}$|^amazon\.(?:ca|de|fr|it|es|nl|se|pl|ie|ae|sa|sg|eg|in|com\.(?:au|br|mx|tr|be)|co\.(?:uk|jp|za))$/;
/** The names of those sites, and of more that hold money or everything else. Under another ending than .com one is somebody else's: github.top, gmail.xyz. */
const TAKEN = new Set([...SITE_WORDS, ...[...KNOWN].map((d) => d.split(".")[0]),
  "apple", "axis", "binance", "chase", "coinbase", "discord", "dropbox", "hdfc", "icici", "icloud", "microsoft", "paypal", "paytm", "phonepe", "sbi", "stripe"]);
/** Endings that files have too: "fix deploy.sh" names no site. */
const FILE_ENDING = /\.(?:zip|mov|md|sh|py|rs|pl|ps)$/;
/** Pages of a site that only send on to the address in the link. */
const SENDS_ON = /^\/(?:amp|url|redirect|l\.php|away|out)(?:\/|$)/i;
/** The subdomains a site gives its own parts. On an ending this app does not know, any other may be somebody's page on a host. */
const OWN_PARTS = /^(?:(?:[a-z]{1,2}|www\d|web|mobile|app|api|my|docs?|help|support|blog|news|shop|store|play|login|accounts?|mail|chat|dashboard|console|portal|learn|developers?|community|forum|status|about|old|new|beta)\.)?$/;
/** Words of any errand, which name no site: "summarise this page" is no leave for page.top. */
const EVERYDAY = /^(?:this|that|these|those|here|there|the|my|our|your|page|pages|tab|site|website|web|link|links|url|email|emails|e-?mail|mail|mails|inbox|message|messages|file|files|folder|document|doc|docs|photo|photos|image|video|screen|window|app|read|open|close|show|find|search|look|check|send|share|write|reply|copy|paste|save|make|get|give|tell|help|support|official|online|account|bank|please|summari[sz]e|summary|translate|download|upload|buy|order|book|pay|login|sign|form|table|list|text|note|notes|code|report|meeting|calendar|today|tomorrow|now|new|next|last|latest|all|and|for|from|with|about|into)$/;
/**
 * Anyone can buy the name they said under another ending, and whatever the subdomain and the path say goes to them. So the two
 * together are at most 40 characters, with two digits, two of . - _ ~ and four slashes in all: a number does not fit, nor a
 * sentence. A few plain words do.
 */
const PLAIN_WAY = /^(?=.{1,40}$)(?!(?:.*\d){3})(?!(?:.*[._~-]){3})(?!(?:.*\/){5})[\w./~-]+$/;

/** The letters of a search that may be not theirs: a language, an order, a word put another way. */
const ADDED = 24;
/** A day within two years, as sites write it in a link, with a time or without. */
const DAY = /(?<!\p{N})(20\d\d)-?(?:0[1-9]|1[0-2])-?(?:0[1-9]|[12]\d|3[01])(?:t\d{4,6}z?)?(?!\p{N})/gu;
/**
 * What a link asks a site they named to look up ("ebay.com/sch/i.html?_nkw=iphone"): how many letters and digits of it they did not
 * say, two days left out. Infinity for more than two digits, and for what may be another address for the site to send them on to.
 */
function unsaid(u, words) {
  const all = [...u.searchParams];
  if (all.length > 8 || all.some(([k]) => !/^[\w.-]{1,24}$/.test(k))) return Infinity;
  let hash, days = 0;
  try { hash = decodeURIComponent(u.hash.slice(1)); } catch { return Infinity; }
  const asked = [...all.map(([, v]) => v), hash].join(" ").toLowerCase().replace(DAY, (d, y) => (Math.abs(y - new Date().getFullYear()) <= 2 && ++days <= 2 ? "" : d)).replace(/(?<=^|\s)\/(?=\s|$)/g, "");
  if (asked.length > 200 || /[/\\:@]|[\p{L}\p{N}]\.\p{L}/u.test(asked)) return Infinity;
  const theirs = new Set(words.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
  const rest = asked.split(/[^\p{L}\p{N}]+/u).filter((w) => !theirs.has(w)).join("");
  return (rest.match(/\p{N}/gu) || []).length > 2 ? Infinity : rest.length;
}

/**
 * A WEB PAGE A RUN MAY OPEN AS ONE OF ITS STEPS (the planner's "OPEN https://…", an "open" action with a url), or null.
 * https only (an http link they named is taken as https), no name or password, no port, and one of:
 *   - a link the server's `open` may already carry (safeOpenUrl: home pages, hand-offs, a t.me chat);
 *   - a site's own search (SEARCH_LINKS);
 *   - a site they NAMED: its name ("github", "netflix") or its address ("example.org") is in their own words (`said`).
 * So text on a page or in a file name, which the planner reads, can never send them to a site they did not name: that is
 * what the third keeps out. The page opens in their browser like a link they clicked.
 */
function openableUrl(raw, said) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
  if (/[\u0000-\u0020\u007f]/.test(raw)) return null;
  let u;
  try { u = new URL(raw.replace(/^http:\/\//i, "https://")); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(u.hostname)) return null;
  const known = safeOpenUrl(u.href);
  if (known) return known;
  if (SEARCH_LINKS.some((l) => l.host === u.hostname && under(u.pathname, l.path))) return u.href;
  const words = String(said || "").toLowerCase();
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const own = ownDomain(host);
  const addressed = new RegExp(`(?:^|[^\\p{L}\\p{N}.-])(?:www\\.)?${host.replace(/[.]/g, "\\.")}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`, "u").test(words);
  // An address they gave is theirs to open, whatever page of it. What it is asked for is looked at as for any site, unless they said the link itself.
  if (words.includes(`${host}${u.pathname}${u.search}${u.hash}`.toLowerCase().replace(/\/$/, "")) && addressed) return u.href;
  if (SENDS_ON.test(u.pathname)) return null;
  const asks = unsaid(u, words);
  if (addressed && asks <= ADDED && (!FILE_ENDING.test(host) || PLAIN_WAY.test(u.pathname))) return u.href;
  // (The government's own site is the one named by an ending: "open gov uk".)
  const word = /^gov\.[a-z]{2}$/.test(own) ? own.replace(".", " ") : own.split(".")[0], part = host.slice(0, -own.length);
  if (word.length < 3 || ENDING.test(word)) return null;
  // Their word for a site is the name it is registered by, and not what an address of theirs ends in: "open linear.app" is no leave
  // for app.top.
  const names = words.replace(/(?<![\p{L}\p{N}-])[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})+/gu, (a) => { const o = ownDomain(a); return a.slice(0, -o.length) + o.split(".")[0]; });
  const inNames = (w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${w}(?:$|[^\\p{L}\\p{N}])`, "u").test(names);
  if (!inNames(word.replace(/-/g, "[- ]?"))) return null;
  // Its own subdomains and pages, and what it looks up in their words. Never a link that carries what is on the screen away.
  if (asks > ADDED) return null;
  const way = PLAIN_WAY.test(part + u.pathname);
  if (SHARED.test(host) && !THEIR_OWN.test(host + u.pathname)) {
    // Somebody's page under its name, when they said whose: "open lenny's substack".
    const whose = part.slice(0, -1);
    return own !== "google.com" && way && !asks && /^[a-z0-9-]{3,}$/.test(whose) && !EVERYDAY.test(whose) && !TAKEN.has(whose) && inNames(whose.replace(/-/g, "[- ]?")) ? u.href : null;
  }
  if (KNOWN.has(own) || ABROAD.test(own)) return u.href;
  // Anyone can buy "whatsapp-web", or the name of a site this app knows with another ending.
  const joined = word.includes("-") && !inNames(word);
  if (joined ? word.split("-").some((w) => EVERYDAY.test(w) || TAKEN.has(w)) : own !== `${word}.com` && TAKEN.has(word)) return null;
  if (GIVEN.test(own)) return u.href;
  if (EVERYDAY.test(word)) return null;
  return (way && !asks && (TWO_PART.test(host) || OWN_PARTS.test(part))) || (own === `${word}.com` && !joined) ? u.href : null;
}

module.exports = { safeOpenUrl, openableUrl };
