/** The apps people name for a TV: what each is called, and what each kind of TV opens it by. A TV that lists its own apps (LG, most
 *  Samsungs) is asked by name first, so these are only what is known without asking. Google TV gives no list: it opens a link, and the app
 *  that owns the link comes up. The server may add to them (desktop.tv.apps: [{ name, also, google, samsung, lg }]). */
"use strict";

const APPS = [
  { name: "YouTube", also: ["you tube", "yt"], google: "https://www.youtube.com", samsung: ["111299001912"], lg: ["youtube.leanback.v4"] },
  { name: "Netflix", google: "netflix://", samsung: ["3201907018807", "11101200001"], lg: ["netflix"] },
  { name: "Prime Video", also: ["prime", "amazon prime", "amazon prime video", "amazon"], google: "https://app.primevideo.com", samsung: ["3201910019365", "3201512006785"], lg: ["amazon"] },
  { name: "JioHotstar", also: ["hotstar", "jio hotstar", "disney hotstar", "disney plus hotstar", "disney+ hotstar"], google: "https://www.hotstar.com" },
  { name: "Disney+", also: ["disney", "disney plus"], google: "https://www.disneyplus.com", samsung: ["3201901017640"], lg: ["com.disney.disneyplus-prod"] },
  { name: "Spotify", google: "https://open.spotify.com", samsung: ["3201606009684"], lg: ["spotify-beehive"] },
  { name: "Apple TV", also: ["apple tv plus", "apple tv+"], google: "https://tv.apple.com", samsung: ["3201807016597"], lg: ["com.apple.appletv"] },
  { name: "SonyLIV", also: ["sony liv"], google: "https://www.sonyliv.com" },
  { name: "ZEE5", also: ["zee 5", "zee five"], google: "https://www.zee5.com" },
  { name: "Plex", google: "plex://" },
  { name: "Twitch", google: "twitch://home" },
  { name: "Browser", also: ["internet", "web browser"], samsung: ["org.tizen.browser", "3202010022079", "3201907018784"], lg: ["com.webos.app.browser"] },
];

const plain = (s) => String(s || "").toLowerCase().replace(/\bapp\b/g, " ").replace(/\+/g, " plus ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tight = (s) => plain(s).replace(/ /g, "");
/** The app these words name: { name, also, google?, samsung?, lg? }; one nobody listed is only its name. */
function appNamed(said, more) {
  const want = tight(said);
  if (!want) return null;
  const all = (Array.isArray(more) ? more.filter((a) => a && typeof a.name === "string") : []).concat(APPS);
  return all.find((a) => [a.name, ...(Array.isArray(a.also) ? a.also : [])].some((n) => tight(n) === want)) || { name: String(said).trim().slice(0, 60) };
}
/** Of the apps a TV says it has ([{ id, name }]), the one meant: by its own name, else by a longer one that starts with it. */
function inList(app, list) {
  const names = [app.name, ...(Array.isArray(app.also) ? app.also : [])].map(tight);
  return list.find((x) => names.includes(tight(x.name))) || list.find((x) => names.some((n) => n.length > 3 && tight(x.name).startsWith(n))) || null;
}

module.exports = { APPS, appNamed, inList };
