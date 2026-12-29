const test = require("node:test");
const assert = require("node:assert");
const { createClip } = require("./clip.js");

const picture = (bytes) => ({ isEmpty: () => bytes.length === 0, toPNG: () => Buffer.from(bytes) });

/** The clipboard as Electron 44 and later have it: promises, and the web's items. */
function newer(items = []) {
  let words = "";
  class ClipboardItem {
    constructor(data) { this.data = data; this.types = Object.keys(data); }
    async getType(t) { if (!this.data[t]) throw new Error("not there"); return this.data[t]; }
  }
  const box = { items: items.map((d) => new ClipboardItem(d)) };
  const clipboard = {
    readText: async () => words, writeText: async (t) => { words = t; }, read: async () => box.items, write: async (x) => { box.items = x; },
  };
  return { clipboard, ClipboardItem, box, nativeImage: { createFromBuffer: (b) => picture([9, ...b]) } };
}
/** …and as Electron 31 has it: every answer at once. */
function older(image = picture([])) {
  let words = "", img = image;
  return { clipboard: { readText: () => words, writeText: (t) => { words = t; }, readImage: () => img, writeImage: (i) => { img = i; } }, nativeImage: {} };
}

for (const [name, make] of [["Electron 45", newer], ["Electron 31", older]]) {
  test(`${name}: words go on and come back`, async () => {
    const c = createClip(make());
    assert.strictEqual(await c.readText(), "");
    assert.strictEqual(await c.writeText("hello नमस्ते"), true);
    assert.strictEqual(await c.readText(), "hello नमस्ते");
  });
  test(`${name}: a picture goes on and comes back as a PNG; nothing there is null`, async () => {
    const c = createClip(make());
    assert.strictEqual(await c.readPng(), null);
    assert.strictEqual(await c.writeImage(picture([1, 2, 3])), true);
    assert.deepStrictEqual([...(await c.readPng())], [1, 2, 3]);
  });
}

test("a picture that is no PNG is made one, and words beside a picture are passed over", async () => {
  const c = createClip(newer([{ "text/plain": new Blob(["hi"]) }, { "image/tiff": new Blob([Uint8Array.from([5])]) }]));
  assert.deepStrictEqual([...(await c.readPng())], [9, 5]);
});

test("a program that never gives its words holds nothing up", async () => {
  const c = createClip({ clipboard: { readText: () => new Promise(() => {}), read: () => new Promise(() => {}) }, readMs: 5 });
  assert.strictEqual(await c.readText(), "");
  assert.strictEqual(await c.readPng(), null);
});

test("a system that refuses is a no, never a throw", async () => {
  const no = () => { throw new Error("denied"); };
  const c = createClip({ clipboard: { readText: no, writeText: no, readImage: no, writeImage: no } });
  assert.deepStrictEqual([await c.readText(), await c.writeText("x"), await c.readPng(), await c.writeImage(picture([1]))], ["", false, null, false]);
});
