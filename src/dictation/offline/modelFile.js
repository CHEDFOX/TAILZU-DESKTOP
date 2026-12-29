/**
 * A SPEECH MODEL AS THE ENGINE READS IT.
 *
 * Vosk's own site hands its models out as .zip; the engine in this app (vendor/vosk) opens only a .tar.gz. `asTarGz` takes what was
 * downloaded and gives back the .tar.gz: as it is when it is one already, repacked when it is a zip, and an error for anything else (a
 * sign-in page, an error page), so nothing that is not a model is ever kept.
 *
 * Only what a model's zip has is read: files stored or deflated, no zip64, no encryption, and names that stay inside the archive. The
 * packing runs off the main thread, so a download finishing never holds up a key press.
 * Loaded by the main process and node --test.
 */
const zlib = require("zlib");
const { promisify } = require("util");
const inflateRaw = promisify(zlib.inflateRaw);
const gzip = promisify(zlib.gzip);

const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
const isZip = (b) => b.length > 22 && b.readUInt32LE(0) === 0x04034b50;

/** The files in a zip: [{ name, data }]. `maxBytes` holds what they may come to once unpacked. */
async function unzip(buf, maxBytes) {
  // The directory at the end says where each file is. Its own record is within the last 64 KB (a comment may follow it).
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("the model's zip is cut short");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const files = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) throw new Error("the model's zip is damaged");
    const flags = buf.readUInt16LE(at + 8), method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20), size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLen);
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    if (/^[/\\]|^[a-z]:|\\|(^|\/)\.\.(\/|$)|\0/i.test(name)) throw new Error("the model's zip has a file outside it");
    if ((flags & 1) || (method !== 0 && method !== 8)) throw new Error("the model's zip is packed in a way this app does not read");
    total += size;
    if (total > maxBytes) throw new Error("the model is too big");
    // The file's own header repeats its name, with extra fields of another length.
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(from, from + packed);
    const data = method === 0 ? raw : await inflateRaw(raw, { maxOutputLength: Math.max(1, size) });
    if (data.length !== size) throw new Error("the model's zip is damaged");
    files.push({ name, data });
  }
  if (!files.length) throw new Error("the model's zip is empty");
  return files;
}

/** Files as a tar (ustar), each folder before what is in it: the engine's unpacker makes no folder it was not told of. */
function tar(files) {
  const out = [];
  const octal = (n, len) => `${n.toString(8).padStart(len - 1, "0")}\0`;
  const entry = (name, data, dir) => {
    if (Buffer.byteLength(name) > 100) throw new Error("the model has a file with too long a name");
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, "utf8");
    h.write(octal(dir ? 0o755 : 0o644, 8), 100); h.write(octal(0, 8), 108); h.write(octal(0, 8), 116);
    h.write(octal(data.length, 12), 124); h.write(octal(0, 12), 136);
    h.write("        ", 148); h.write(dir ? "5" : "0", 156); h.write("ustar\0", 257); h.write("00", 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    out.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  };
  const made = new Set();
  for (const f of files) {
    const at = f.name.split("/");
    for (let i = 1; i < at.length; i++) {
      const dir = `${at.slice(0, i).join("/")}/`;
      if (!made.has(dir)) { made.add(dir); entry(dir, Buffer.alloc(0), true); }
    }
    entry(f.name, f.data, false);
  }
  out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}

async function asTarGz(buf, maxBytes = 600 * 1024 * 1024) {
  if (isGzip(buf)) return buf;
  if (!isZip(buf)) throw new Error("what was downloaded is not a model");
  // Lightly packed: it is read back whole each time it is used, and a model hardly shrinks.
  return gzip(tar(await unzip(buf, maxBytes)), { level: 1 });
}

module.exports = { asTarGz, unzip };
