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
 * for the words, and nothing that acts by itself. Exact host, path under it. (DuckDuckGo's is its first page: openablePage.)
 */
const SEARCH_LINKS = [
  { host: "www.google.com", path: "/search" },
  { host: "www.bing.com", path: "/search" },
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

/**
 * WHERE AN ORDER STARTS, opened as a step though they named no site: "order some food" is done on the food site they use, and the gate
 * below refused it for want of a name they never needed to say. A site's own search, a restaurant's page or a product's, and nothing
 * that orders or pays by itself. Exact host; the server holds the same list (tulmi agent/sites.ts SITE_LINKS) and sends any other
 * site as a web search. Their home pages are in apps.js SITES.
 */
const ORDER_PAGES = [
  { host: "swiggy.com", path: /^\/(?:search\/?$|restaurants\/)/ },
  { host: "amazon.in", path: /^\/(?:[^/]+\/)?dp\// },
  { host: "flipkart.com", path: /^\/[^/]+\/p\// },
];
/** The longest address of one: a dish or a page's own, never the text of a screen. */
const ORDER_PAGE_MAX = 300;

/** Hosts that give anyone a page of their own under theirs: evil.github.io is not GitHub's page, nor evil.vercel.app Vercel's. */
const SHARED = new RegExp(`(?:^|\\.)(?:sites|script)\\.google\\.com$|\\.(?:${[
  "(?:bitbucket|ghost|gitbook|github|gitlab|itch|ngrok|readthedocs|webflow|wixstudio)\\.io",
  "(?:base44|claude|convex|expo|framer|hosted|lovable|netlify|ngrok|ngrok-free|railway|replit|run|streamlit|vercel|web|windsurf)\\.app",
  "(?:deno|fly|gateway|ngrok|pages|replit|storage|vercel|workers)\\.dev|(?:canva|convex|figma|notion)\\.site",
  "(?:build|canva|code|lovable|vercel|wix)\\.run|(?:lovable|now|surge)\\.sh|(?:hf|project)\\.space",
  "(?:amazonaws|app\\.box|appspot|bandcamp|beehiiv|bigcartel|cloudapp\\.azure|files|firebaseapp|freshdesk|godaddysites|googleusercontent|gumroad|herokuapp|jimdo|jimdosite|jsbin|livejournal|medium|monday|myshopify|mystrikingly|odoo|onrender|pythonanywhere|salesforce|sharepoint|squarespace|strikingly|substack|teachable|thinkific|tripod|trycloudflare|tumblr|typeform|typepad|webnode|weebly|wixsite|wordpress|wpengine|yolasite|zendesk)\\.com",
  "blogspot\\.[a-z.]{2,6}|(?:atlassian|azurewebsites|cloudfront|windows)\\.net|(?:translate|usercontent)\\.goog|framer\\.(?:ai|website)",
  "bolt\\.host|carrd\\.co|glitch\\.me|neocities\\.org|page\\.link|repl\\.co|workers\\.dev",
].join("|")})$`);
/** …but these parts there are the site's own. */
const THEIR_OWN = /^(?:accounts?|app|auth|admin|daily|help|login|support|developers?)\.[a-z]+\.com$/;
/** Country endings in two parts, which a name is registered under as it is under .com: bbc.co.uk, irctc.co.in. */
const TWO_PART = /\.(?:(?:com?|org?|net?|gov|govt|gob|gouv|gub|go|edu|ac|mil|sch)\.[a-z]{2}|(?:me|ltd|plc|nhs|police)\.uk|(?:bank|nic|res|fin|firm|gen|ind)\.in)$/;
/** The part of a host that someone registered: "en.wikipedia.org" → "wikipedia.org", "www.bbc.co.uk" → "bbc.co.uk". */
const ownDomain = (host) => host.split(".").slice(TWO_PART.test(host) ? -3 : -2).join(".");
/** Sites that are who they say they are, whatever page of them: the ones this app holds itself (apps.js), and more that people name. */
const KNOWN = new Set([...SITE_URLS].map((s) => ownDomain(new URL(s).hostname)).concat(`
  agoda.com airbnb.com airbnb.co.in airbnb.co.uk amazon.com amazon.jobs apple.com archlinux.org arxiv.org asos.com atlassian.com autotrader.co.uk bbc.co.uk bbc.com
  bestbuy.com booking.com claude.com cleartrip.com cloudflare.com cnn.com coursera.org craigslist.org crates.io currys.co.uk deepl.com
  deutsche-bank.de discord.com discord.gg docker.com docs.rs dropbox.com duolingo.com ebay.com ebay.co.uk ebay.de ebay.in etsy.com expedia.com
  fandom.com github.blog gitlab.com glassdoor.com glassdoor.co.in godaddy.com goodreads.com google.dev hdfcbank.com hp.com huggingface.co
  icicibank.com idealo.de ikea.com imdb.com indeed.com irctc.co.in ixigo.com just-eat.co.uk justdial.com kayak.com kayak.co.in kayak.co.uk
  khanacademy.org kubernetes.io last.fm lg.com magicbricks.com makemytrip.com meesho.com microsoft.com mozilla.org myntra.com nationalrail.co.uk
  naukri.com next.co.uk nodejs.org notion.com nykaa.com nytimes.com olx.in olx.pl opentable.com paypal.com perplexity.ai pinterest.co.uk
  pinterest.de pypi.org python.org redbus.in rightmove.co.uk sainsburys.co.uk sbi.co.in skyscanner.co.in skyscanner.net slack.com sncf-connect.com
  stackexchange.com steampowered.com stripe.com swiggy.com target.com temu.com tesco.com theguardian.com threads.com threads.net tripadvisor.com
  tripadvisor.in trello.com twitter.com udemy.com vinted.co.uk vinted.fr walmart.com weather.com webpack.js.org wikimedia.org wiktionary.org
  wolframalpha.com yahoo.com yelp.com zillow.com zomato.com zoom.us zoopla.co.uk`.trim().split(/\s+/)));
/** …as is one whose ending is given only to a government, a university, a bank or the like, and a country's own Google or Amazon. */
const GIVEN = /\.(?:(?:gov|govt|gob|gouv|gub|gv|mil|nhs|police)\.[a-z]{2}|(?:bank|nic)\.in|edu|gov|mil|int)$|^google\.(?:com?\.)?[a-z]{2}$|^amazon\.(?:ca|de|fr|it|es|nl|se|pl|ie|ae|sa|sg|eg|in|com\.(?:au|br|mx|tr|be)|co\.(?:uk|jp|za))$/;
/** The names of those sites. Another site with one of them is somebody else's: github.top, paypal-login.com. */
const TAKEN = new Set([...SITE_WORDS, ...[...KNOWN].map((d) => d.split(".")[0])]);
/** Endings that people's sites have. On others, a name costs next to nothing, and is mostly somebody else's. */
const USUAL = /\.(?:com|org|net|io|ai|app|dev|co|me|tv|fm|so|gg|eu|us|uk|in|de|fr|es|it|nl|be|at|ch|pl|se|no|dk|fi|ie|pt|ca|au|nz|jp|kr|br|mx|sg|ae|za)$/;
/** Words of any errand, which name no site: "summarise this page a bit" is no word for page.com or bit.ly. */
const EVERYDAY = /^(?:th(?:is|at|ese|ose|ere|e|en)|here|my|our|your|all|any|some|and|for|from|with|about|into|bit|tiny|pages?|tabs?|sites?|website|web|links?|urls?|e?mails?|inbox|messages?|chats?|threads?|posts?|articles?|blogs?|news|files?|folder|documents?|docs?|pdf|photos?|images?|pictures?|videos?|screen|window|apps?|read|open|close|show|find|search|look|check|send|share|write|reply|copy|paste|save|make|get|give|tell|help|support|official|online|accounts?|bank|please|summar\w*|translate|download|upload|buy|order|orders|book|pay|payment|invoice|bill|login|sign|form|table|list|text|notes?|code|reports?|meeting|calendar|today|tomorrow|now|new|next|last|latest)$/;
/** Hosts and pages that only send on, or take in what the link carries. */
const SENDS_ON = /^(?:hooks?|webhooks?|api|links?|click|go|track\w*|redirect)\.|^[^/]+\/+(?:m\/+)?(?:amp|url|redirect|l|l\.php|away|out)(?:\/|$)|\/(?:collect|formresponse)$/i;
/** A day within two years, as sites write it in a link, with a time or without. */
const YEARS = [-1, 0, 1, 2].map((n) => new Date().getFullYear() + n).join("|");
const DAY = new RegExp(`(?<!\\d)(?:(?:${YEARS})[-/]?(?:0[1-9]|1[0-2])[-/]?(?:0[1-9]|[12]\\d|3[01])(?:t\\d{4,6}z?)?|(?:0[1-9]|[12]\\d|3[01])[-/]?(?:0[1-9]|1[0-2])[-/]?(?:${YEARS}))(?!\\d)`, "g");

/**
 * Does the link carry little that they did not say: at most 40 letters and three digits, but for two days? Whoever has the site reads
 * all of it, so nothing off the screen may be in it.
 */
function carriesLittle(u, part, words) {
  let all;
  try { all = decodeURIComponent([part, u.pathname, u.hash, ...[...u.searchParams].flat().map(encodeURIComponent)].join(" ")).toLowerCase(); } catch { return false; }
  let days = 0;
  const theirs = new Set(words.replace(/(\d),(?=\d{3}(?!\d))/g, "$1").split(/[^\p{L}\p{N}]+/u));
  const rest = all.replace(DAY, (day) => (++days <= 2 ? " " : day)).split(/[^\p{L}\p{N}]+/u).filter((w) => !theirs.has(w)).join("");
  return all.length <= 400 && rest.length <= 40 && (rest.match(/\p{N}/gu) || []).length <= 3;
}

/** Is it plainly the site they meant, and no more than they asked of it? Otherwise they are asked. */
function plainlyTheirs(u, said) {
  // Who wrote to them is no site they named.
  const words = said.replace(/[^\s@]{1,64}@[^\s@]+/g, " ");
  const host = u.hostname.toLowerCase().replace(/^www\./, ""), own = ownDomain(host), part = host.slice(0, -own.length);
  const inWords = (w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.]/g, "\\.")}(?![\\p{L}\\p{N}])`, "u").test(words);
  const given = new RegExp(`(?<![a-z0-9.@-])(?:www\\.)?${host.replace(/[.]/g, "\\.")}(?![a-z0-9-]|\\.[a-z0-9])`).test(words);
  if (given && words.includes(`${host}${u.pathname}${u.search}${u.hash}`.toLowerCase().replace(/\/$/, ""))) return true;
  if (SENDS_ON.test(host + decodeURI(u.pathname)) || [...u.searchParams.values()].some((v) => /^\s*(?:[a-z]+:)?[/\\]{2}/i.test(v))) return false;
  if (SHARED.test(host)) {
    // Somebody's page there, when they said whose: "open lenny's substack".
    const whose = part.slice(0, -1);
    return THEIR_OWN.test(host) || (given || (!EVERYDAY.test(whose) && !TAKEN.has(whose) && inWords(whose))) && carriesLittle(u, "", words);
  }
  if (KNOWN.has(own) || KNOWN.has(host) || GIVEN.test(own)) return true;
  const word = own.split(".")[0];
  if (!given && (TAKEN.has(word) || word.split("-").some((w) => TAKEN.has(w)))) return false;
  return (given || (USUAL.test(own) && !EVERYDAY.test(word) && inWords(word))) && carriesLittle(u, part, words);
}

/** A host's name as people say it: "www.github.com" → "github", "docs.python.org" → "python". */
function hostWord(host) {
  const parts = String(host).toLowerCase().replace(/^www\./, "").split(".");
  if (parts.length < 2) return "";
  const sld = parts[parts.length - 2];
  return parts.length > 2 && sld.length <= 3 ? parts[parts.length - 3] : sld;
}

/**
 * A WEB PAGE A RUN MAY OPEN AS ONE OF ITS STEPS (the planner's "OPEN https://…", an "open" action with a url): { url, sure }, or null.
 * https only (an http link they named is taken as https), no name or password, no port, and one of:
 *   - a link the server's `open` may already carry (safeOpenUrl: home pages, hand-offs, a t.me chat);
 *   - a site's own search (SEARCH_LINKS), or the page an order starts at (ORDER_PAGES);
 *   - a site they NAMED: its name ("github", "netflix") or its address ("example.org") is in their own words (`said`).
 * So text on a page or in a file name, which the planner reads, can never send them to a site they did not name: that is
 * what the third keeps out. The page opens in their browser like a link they clicked: at once when `sure`, and when it is not
 * plainly the site they meant, or carries more than they said, once they have seen the address and said yes.
 */
function openablePage(raw, said) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
  if (/[\u0000-\u0020\u007f]/.test(raw)) return null;
  let u;
  try { u = new URL(raw.replace(/^http:\/\//i, "https://")); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(u.hostname)) return null;
  const known = safeOpenUrl(u.href);
  if (known) return { url: known, sure: true };
  // (DuckDuckGo's other pages, a search there with a ! or \, and Google's btnI send on to a site of the link's choosing.)
  if (u.hostname === "duckduckgo.com" ? u.pathname === "/" && !/^\s*[!\\]|\s!\w/.test(u.searchParams.get("q") || "") : !u.searchParams.has("btnI") && SEARCH_LINKS.some((l) => l.host === u.hostname && under(u.pathname, l.path))) return { url: u.href, sure: true };
  const words = String(said || "").toLowerCase();
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (u.href.length <= ORDER_PAGE_MAX && ORDER_PAGES.some((p) => p.host === host && p.path.test(u.pathname))) return { url: u.href, sure: true };
  const named = words.includes(host) || [hostWord(host), ownDomain(host).split(".")[0]].some((w) => w.length >= 3
    && new RegExp(`(?:^|[^\\p{L}\\p{N}])${w.replace(/-/g, "[- ]?")}(?:$|[^\\p{L}\\p{N}])`, "u").test(words));
  if (!named) return null;
  let sure = false;
  try { sure = plainlyTheirs(u, words); } catch { /* an address that does not decode */ }
  return { url: u.href, sure };
}

module.exports = { safeOpenUrl, openablePage };
