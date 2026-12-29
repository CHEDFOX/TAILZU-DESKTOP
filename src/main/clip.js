// The computer's clipboard, words and pictures, for main.js.
//
// Electron 44 made every read and write a promise and took the picture calls away for the web's own shape (ClipboardItem).
// The build for Macs older than macOS 13 still has Electron 31, whose calls answer at once, so both are spoken here and
// nowhere else: everything below is a promise, and never throws.
//
// A read is given a moment and no more. The program that copied the words is the one asked for them, and one that hangs
// would otherwise hold every paste behind it.

const READ_MS = 1000;
const PNG = "image/png";

/** `deps`: Electron's clipboard, ClipboardItem (missing before 44) and nativeImage; the timer, for the tests. */
function createClip({ clipboard, ClipboardItem, nativeImage, setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout, readMs = READ_MS }) {
  const within = (work, otherwise) => new Promise((resolve) => {
    let timer = null;
    const end = (v) => { clearTimeoutFn(timer); resolve(v); };
    timer = setTimeoutFn(() => end(otherwise), readMs);
    Promise.resolve().then(work).then(end, () => end(otherwise));
  });

  /** The words on it, or "". */
  const readText = () => within(async () => String((await clipboard.readText()) || ""), "");

  /** Puts words on it. False when the system would not take them. */
  async function writeText(text) {
    try { await clipboard.writeText(String(text)); return true; } catch { return false; }
  }

  /** The picture on it as a PNG, or null (words only, or nothing). */
  const readPng = () => within(async () => {
    if (typeof clipboard.readImage === "function") {
      const img = clipboard.readImage();
      return !img || img.isEmpty() ? null : img.toPNG();
    }
    for (const item of await clipboard.read()) {
      const type = item.types.includes(PNG) ? PNG : item.types.find((t) => /^image\//.test(t));
      if (!type) continue;
      const bytes = Buffer.from(await (await item.getType(type)).arrayBuffer());
      if (type === PNG) return bytes.length ? bytes : null;
      const img = nativeImage.createFromBuffer(bytes);
      return img.isEmpty() ? null : img.toPNG();
    }
    return null;
  }, null);

  /** Puts a picture (a nativeImage) on it. False when the system would not take it. */
  async function writeImage(image) {
    try {
      if (typeof clipboard.writeImage === "function") clipboard.writeImage(image);
      else await clipboard.write([new ClipboardItem({ [PNG]: new Blob([image.toPNG()], { type: PNG }) })]);
      return true;
    } catch { return false; }
  }

  return { readText, writeText, readPng, writeImage };
}

module.exports = { createClip };
