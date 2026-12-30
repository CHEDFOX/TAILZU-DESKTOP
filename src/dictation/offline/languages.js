/**
 * WHICH LANGUAGES A COMPUTER WRITES IN WITHOUT THE INTERNET.
 *
 * One model hears one language, and each is a download, so at most two are kept: the language the person chose for dictation, or, on
 * "auto", the first two their computer is set to. In India it is Indian English and Hindi unless the computer says otherwise: many
 * computers there are set to US English and nothing else, so its clock's place counts as well as its languages.
 *
 *   modelsFor({ language, system, country, zone, models })   -> [{ lang, id, url }]
 *
 * `models` is the server's list (desktop.offline.models): a language ("hi"), or a language and a country ("en-in"), and its address.
 * Loaded by the main process and node --test.
 */

const INDIA = new Set(["Asia/Kolkata", "Asia/Calcutta"]);
const MOST = 2;

function modelsFor(o) {
  const models = o.models && typeof o.models === "object" ? o.models : {};
  const url = (k) => (Object.prototype.hasOwnProperty.call(models, k) && typeof models[k] === "string" && /^https:\/\//i.test(models[k]) ? models[k] : "");
  const india = String(o.country || "").toUpperCase() === "IN" || INDIA.has(String(o.zone || ""));
  const out = [];
  /** A language as a computer names it ("en-IN", "hi", "pt_BR"): its own country's model first, then the language's. */
  const add = (tag) => {
    const [lang, ...rest] = String(tag || "").toLowerCase().replace(/_/g, "-").split("-");
    if (!lang || out.length >= MOST || out.some((m) => m.lang === lang)) return;
    const country = india && lang === "en" ? "in" : rest[rest.length - 1] || "";
    const at = [`${lang}-${country}`, lang].map(url).find(Boolean);
    if (at) out.push({ lang, id: at, url: at });
  };
  const chosen = String(o.language || "auto").toLowerCase();
  if (chosen !== "auto") add(chosen);
  if (out.length) return out;
  for (const tag of o.system || []) add(tag);
  if (india) { add("en"); add("hi"); }
  if (!out.length) add("en");
  return out;
}

module.exports = { modelsFor };
