/**
 * THE APP WINDOW'S RIGHT-CLICK MENU (backend docs/copy-paste.md).
 *
 * Electron draws no menu on a right-click, so nothing in the window could be copied but by a selection and the keys:
 * a bot's answer, a message, a picture someone sent. This is the menu a page in a browser would have, and no more —
 * what is under the pointer decides it:
 *
 *   a box being typed in   the spelling's suggestions, then Cut, Copy, Paste, Select All (each only when it can)
 *   words selected         Copy
 *   a picture              Copy Image (the picture itself, as the window drew it)
 *   a link                 Copy Link
 *
 * Nothing under the pointer that can be copied: no menu at all, rather than an empty one. Pure: `menuFor` turns the
 * event's params into a template, and main.js builds and pops it; Copy Image and a suggestion act on the window's
 * webContents, Copy Link on the clipboard.
 */
"use strict";

/** How many of the spelling's suggestions are offered. */
const SUGGESTIONS = 4;

/**
 * The menu's template for a right-click with these params (Electron's ContextMenuParams), or [] for none.
 * `t(key, fallback)` gives the words; `act` the things it does: { copyImage(x, y), copyLink(url), replace(word) }.
 */
function menuFor(params, t, act) {
  const p = params || {};
  const flags = p.editFlags || {};
  const groups = [];
  if (p.isEditable) {
    const words = Array.isArray(p.dictionarySuggestions) ? p.dictionarySuggestions.slice(0, SUGGESTIONS) : [];
    if (p.misspelledWord && words.length) groups.push(words.map((w) => ({ label: w, click: () => act.replace(w) })));
    groups.push([
      { role: "cut", enabled: !!flags.canCut },
      { role: "copy", enabled: !!flags.canCopy },
      { role: "paste", enabled: !!flags.canPaste },
    ]);
    groups.push([{ role: "selectAll", enabled: flags.canSelectAll !== false }]);
  } else if (String(p.selectionText || "").trim()) {
    groups.push([{ role: "copy" }]);
  }
  const more = [];
  if (p.mediaType === "image" && p.hasImageContents !== false && /^(https:|data:image\/)/i.test(String(p.srcURL || ""))) {
    more.push({ label: t("desktop.menu.copyImage", "Copy Image"), click: () => act.copyImage(p.x, p.y) });
  }
  if (/^(https?:|mailto:)/i.test(String(p.linkURL || ""))) {
    more.push({ label: t("desktop.menu.copyLink", "Copy Link"), click: () => act.copyLink(String(p.linkURL)) });
  }
  if (more.length) groups.push(more);
  const out = [];
  groups.forEach((g, i) => { if (i) out.push({ type: "separator" }); out.push(...g); });
  return out;
}

module.exports = { menuFor };
