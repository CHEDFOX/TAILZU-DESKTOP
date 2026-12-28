// OPENING AN APP BY THE NAME PEOPLE SAY: the names an app is called by ("VS Code",
// "Word", "Teams"), each tried in turn by the driver, which only ever launches
// something the system itself lists as an installed app (tzax.swift appURL,
// uia-agent.ps1 TzOpen). And when no app answers to it, the site it may be
// ("open YouTube", "open Gmail"): a fixed list of home pages, opened in the
// browser, never a link anyone else wrote.

const squash = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
const key = (s) => squash(s).toLowerCase().replace(/[’']/g, "").replace(/\s+(?:app|application)$/u, "");

/**
 * What an app may be called, and the names it is installed under, per platform
 * ("all" for both). The first name of each list is tried first. Only names: the
 * driver still decides whether any of them is an app on this computer.
 */
const APPS = [
  { say: ["vs code", "vscode", "code", "visual studio code"], all: ["Visual Studio Code", "Code"] },
  { say: ["chrome", "google chrome"], all: ["Google Chrome", "Chrome"] },
  { say: ["edge", "microsoft edge"], all: ["Microsoft Edge", "Edge"] },
  { say: ["firefox", "mozilla firefox"], all: ["Firefox", "Mozilla Firefox"] },
  { say: ["brave"], all: ["Brave Browser", "Brave"] },
  { say: ["word", "ms word", "microsoft word"], all: ["Microsoft Word", "Word"] },
  { say: ["excel", "ms excel", "microsoft excel"], all: ["Microsoft Excel", "Excel"] },
  { say: ["powerpoint", "power point", "ppt", "microsoft powerpoint"], all: ["Microsoft PowerPoint", "PowerPoint"] },
  { say: ["outlook", "microsoft outlook"], all: ["Microsoft Outlook", "Outlook"] },
  { say: ["onenote", "one note"], all: ["Microsoft OneNote", "OneNote"] },
  { say: ["teams", "microsoft teams", "ms teams"], all: ["Microsoft Teams", "Microsoft Teams (work or school)", "Teams"] },
  { say: ["zoom"], all: ["zoom.us", "Zoom", "Zoom Workplace"] },
  { say: ["whatsapp", "whats app"], all: ["WhatsApp"] },
  { say: ["spotify"], all: ["Spotify"] },
  { say: ["slack"], all: ["Slack"] },
  { say: ["discord"], all: ["Discord"] },
  { say: ["notion"], all: ["Notion"] },
  { say: ["figma"], all: ["Figma"] },
  { say: ["telegram"], all: ["Telegram", "Telegram Desktop"] },
  { say: ["terminal", "command line", "console"], mac: ["Terminal"], win: ["Windows Terminal", "Terminal", "Command Prompt", "PowerShell"] },
  { say: ["command prompt", "cmd"], win: ["Command Prompt"], mac: ["Terminal"] },
  { say: ["settings", "system settings", "system preferences", "preferences", "control panel"], mac: ["System Settings", "System Preferences"], win: ["Settings", "Control Panel"] },
  { say: ["file explorer", "explorer", "files", "my files", "finder", "file manager"], mac: ["Finder"], win: ["File Explorer", "Explorer"] },
  { say: ["app store", "store", "microsoft store"], mac: ["App Store"], win: ["Microsoft Store"] },
  { say: ["calculator", "calc"], all: ["Calculator"] },
  { say: ["notes", "notepad"], mac: ["Notes"], win: ["Notepad"] },
  { say: ["text editor", "textedit"], mac: ["TextEdit"], win: ["Notepad"] },
  { say: ["calendar"], mac: ["Calendar"], win: ["Calendar", "Outlook"] },
  { say: ["mail", "email app"], mac: ["Mail"], win: ["Mail", "Outlook"] },
  { say: ["photos", "pictures"], all: ["Photos"] },
  { say: ["music", "apple music"], mac: ["Music"], win: ["Media Player", "Spotify"] },
  { say: ["camera"], mac: ["Photo Booth"], win: ["Camera"] },
  { say: ["task manager", "activity monitor"], mac: ["Activity Monitor"], win: ["Task Manager"] },
  { say: ["snipping tool", "screenshot", "screenshot tool"], mac: ["Screenshot"], win: ["Snipping Tool"] },
  { say: ["messages", "imessage"], mac: ["Messages"], win: ["Phone Link"] },
  { say: ["safari"], mac: ["Safari"] },
  { say: ["xcode"], mac: ["Xcode"] },
  { say: ["android studio"], all: ["Android Studio"] },
  { say: ["intellij", "intellij idea"], all: ["IntelliJ IDEA", "IntelliJ IDEA Community Edition", "IntelliJ IDEA Ultimate"] },
  { say: ["pycharm"], all: ["PyCharm", "PyCharm Community Edition", "PyCharm Professional Edition"] },
  { say: ["cursor"], all: ["Cursor"] },
  { say: ["obs", "obs studio"], all: ["OBS Studio", "OBS"] },
  { say: ["vlc", "vlc player"], all: ["VLC", "VLC media player"] },
  { say: ["photoshop"], all: ["Adobe Photoshop", "Adobe Photoshop 2025", "Adobe Photoshop 2026", "Photoshop"] },
  { say: ["acrobat", "adobe reader", "pdf reader"], all: ["Adobe Acrobat", "Adobe Acrobat Reader", "Acrobat Reader"] },
  { say: ["steam"], all: ["Steam"] },
];

/**
 * Sites an "open <name>" may mean when no app is called that: each a site's
 * own home page, fixed here. safeOpenUrl (openLink.js) lets exactly these
 * through, so the server's `open` cannot use them for anything else.
 */
const SITES = {
  youtube: "https://www.youtube.com/", "you tube": "https://www.youtube.com/", "youtube music": "https://music.youtube.com/",
  gmail: "https://mail.google.com/", "google mail": "https://mail.google.com/",
  "google drive": "https://drive.google.com/", drive: "https://drive.google.com/",
  "google docs": "https://docs.google.com/", docs: "https://docs.google.com/",
  "google sheets": "https://docs.google.com/spreadsheets/", sheets: "https://docs.google.com/spreadsheets/",
  "google calendar": "https://calendar.google.com/", "google maps": "https://www.google.com/maps", maps: "https://www.google.com/maps",
  google: "https://www.google.com/", "google meet": "https://meet.google.com/", meet: "https://meet.google.com/",
  netflix: "https://www.netflix.com/", "prime video": "https://www.primevideo.com/", hotstar: "https://www.hotstar.com/",
  "disney plus": "https://www.hotstar.com/", twitter: "https://x.com/", x: "https://x.com/",
  facebook: "https://www.facebook.com/", instagram: "https://www.instagram.com/", linkedin: "https://www.linkedin.com/",
  reddit: "https://www.reddit.com/", github: "https://github.com/", chatgpt: "https://chatgpt.com/", claude: "https://claude.ai/",
  amazon: "https://www.amazon.in/", flipkart: "https://www.flipkart.com/", wikipedia: "https://www.wikipedia.org/",
  "whatsapp web": "https://web.whatsapp.com/", whatsapp: "https://web.whatsapp.com/", telegram: "https://web.telegram.org/", spotify: "https://open.spotify.com/", notion: "https://www.notion.so/",
  figma: "https://www.figma.com/", canva: "https://www.canva.com/", outlook: "https://outlook.live.com/",
  "office": "https://www.office.com/", "microsoft 365": "https://www.office.com/", twitch: "https://www.twitch.tv/",
  pinterest: "https://www.pinterest.com/", quora: "https://www.quora.com/", stackoverflow: "https://stackoverflow.com/",
  "stack overflow": "https://stackoverflow.com/",
  // Where food and groceries are ordered: "order some food" names no site, and the order is done on one (openLink.js ORDER_PAGES).
  swiggy: "https://www.swiggy.com/", zomato: "https://www.zomato.com/", blinkit: "https://www.blinkit.com/", zepto: "https://www.zeptonow.com/",
  bigbasket: "https://www.bigbasket.com/", "big basket": "https://www.bigbasket.com/", myntra: "https://www.myntra.com/",
  dominos: "https://www.dominos.co.in/", "domino's": "https://www.dominos.co.in/", "uber eats": "https://www.ubereats.com/", ubereats: "https://www.ubereats.com/",
  doordash: "https://www.doordash.com/", deliveroo: "https://www.deliveroo.co.uk/", "just eat": "https://www.just-eat.co.uk/",
};
const SITE_URLS = new Set(Object.values(SITES));
/** Every word of those names: "netflix", "google", "drive". */
const SITE_WORDS = new Set(Object.keys(SITES).flatMap((n) => n.split(" ")));

/** The names to ask the driver for, in order: the name as said, then what it is installed as. */
function appCandidates(name, platform) {
  const said = squash(name).replace(/\s+(?:app|application)$/iu, "");
  const k = key(said);
  const out = [said];
  for (const a of APPS) {
    if (!a.say.includes(k)) continue;
    for (const n of [...(a.all || []), ...((platform === "win" ? a.win : a.mac) || [])]) out.push(n);
  }
  const seen = new Set();
  return out.filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
}

/** The site "open <name>" may mean, or null. A name that is itself a site's address ("youtube.com") counts. */
function siteFor(name) {
  const k = key(name).replace(/^(?:www\.)/, "").replace(/\.(?:com|in|org|net|tv|ai|so)$/, "");
  return Object.hasOwn(SITES, k) ? SITES[k] : null;
}

module.exports = { appCandidates, siteFor, SITE_URLS, SITE_WORDS };
