// The server's "open" event: the only links a run may open (a mail draft, a
// chat with a message written in), checked here before anything opens.

const { SITE_URLS } = require("./apps.js");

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

/** A host's name as people say it: "www.github.com" → "github", "docs.python.org" → "python". */
function hostWord(host) {
  const parts = String(host).toLowerCase().replace(/^www\./, "").split(".");
  if (parts.length < 2) return "";
  const sld = parts[parts.length - 2];
  return parts.length > 2 && sld.length <= 3 ? parts[parts.length - 3] : sld;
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
  const word = hostWord(host);
  // Their word for a site is its own .com, or the front page of its other endings, and never a link with a query: "open slack"
  // is no leave for slack.evil.example, nor for a link that carries what is on the screen away.
  const labels = host.split(".");
  const plain = !u.search && !u.hash && (labels.at(-1) === "com" ? labels.at(-2) === word : labels.length === 2 && u.pathname === "/");
  const addressed = new RegExp(`(?:^|[^\\p{L}\\p{N}.-])(?:www\\.)?${host.replace(/[.]/g, "\\.")}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`, "u").test(words);
  const named = addressed || (plain && word.length >= 3 && new RegExp(`(?:^|[^\\p{L}\\p{N}])${word.replace(/[-]/g, "[- ]?")}(?:$|[^\\p{L}\\p{N}])`, "u").test(words));
  return named ? u.href : null;
}

module.exports = { safeOpenUrl, openableUrl, SEARCH_LINKS };
