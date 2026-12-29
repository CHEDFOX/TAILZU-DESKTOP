// The app window's right-click menu (contextMenu.js): what is under the pointer decides it.
const test = require("node:test");
const assert = require("node:assert");
const { menuFor } = require("./contextMenu.js");

const t = (_k, f) => f;
function acts() {
  const did = [];
  return { did, copyImage: (x, y) => did.push(["image", x, y]), copyLink: (u) => did.push(["link", u]), replace: (w) => did.push(["word", w]) };
}
const shape = (items) => items.map((i) => i.type === "separator" ? "-" : i.role || i.label);

test("words selected in a chat: Copy", () => {
  assert.deepEqual(shape(menuFor({ selectionText: "Goa in March is warm", editFlags: {} }, t, acts())), ["copy"]);
});

test("a box being typed in: Cut, Copy, Paste, Select All, each only when it can, the spelling's suggestions first", () => {
  const a = acts();
  const items = menuFor({ isEditable: true, misspelledWord: "tommorow", dictionarySuggestions: ["tomorrow", "tomorrows"],
    editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } }, t, a);
  assert.deepEqual(shape(items), ["tomorrow", "tomorrows", "-", "cut", "copy", "paste", "-", "selectAll"]);
  assert.equal(items.find((i) => i.role === "cut").enabled, false);
  assert.equal(items.find((i) => i.role === "paste").enabled, true);
  items[0].click();
  assert.deepEqual(a.did, [["word", "tomorrow"]]);
});

test("a picture someone sent: Copy Image, the picture as the window drew it", () => {
  const a = acts();
  const items = menuFor({ mediaType: "image", hasImageContents: true, srcURL: "https://files.x0bot.com/p/1.webp", x: 40, y: 90, editFlags: {} }, t, a);
  assert.deepEqual(shape(items), ["Copy Image"]);
  items[0].click();
  assert.deepEqual(a.did, [["image", 40, 90]]);
  // The app's own drawings (a file of the app's) are not offered.
  assert.deepEqual(menuFor({ mediaType: "image", srcURL: "file:///app/assets/blip.png", editFlags: {} }, t, a), []);
});

test("a link: Copy Link; with words selected, both", () => {
  const a = acts();
  const items = menuFor({ linkURL: "https://www.redbus.in/", selectionText: "redBus", editFlags: {} }, t, a);
  assert.deepEqual(shape(items), ["copy", "-", "Copy Link"]);
  items[2].click();
  assert.deepEqual(a.did, [["link", "https://www.redbus.in/"]]);
  assert.deepEqual(menuFor({ linkURL: "javascript:alert(1)", editFlags: {} }, t, a), []);
});

test("nothing to copy under the pointer: no menu at all", () => {
  assert.deepEqual(menuFor({ selectionText: "  ", editFlags: {} }, t, acts()), []);
  assert.deepEqual(menuFor(undefined, t, acts()), []);
});
