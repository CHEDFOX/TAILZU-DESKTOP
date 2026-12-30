// node --test
//
// A downloaded model as the engine reads it: a zip repacked as a .tar.gz, and nothing that is not a model kept.
const test = require("node:test");
const assert = require("node:assert");
const zlib = require("node:zlib");
const { asTarGz } = require("./modelFile.js");

/** A zip of these files, as a zip tool writes one: [name, text, stored?]. */
function zip(files) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, text, stored] of files) {
    const n = Buffer.from(name), raw = Buffer.from(text), data = stored ? raw : zlib.deflateRawSync(raw);
    const local = Buffer.alloc(30), extra = Buffer.alloc(4);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26); local.writeUInt16LE(extra.length, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(stored ? 0 : 8, 10);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(local, n, extra, data); dir.push(c, n);
    at += 30 + n.length + extra.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}
/** What is in a tar: [name, kind, text]. */
function untar(buf) {
  const out = [];
  for (let at = 0; at + 512 <= buf.length && buf[at];) {
    const h = buf.subarray(at, at + 512), size = parseInt(h.toString("latin1", 124, 135), 8);
    const sum = [...h].reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    assert.strictEqual(parseInt(h.toString("latin1", 148, 154), 8), sum, "its checksum");
    out.push([h.toString("utf8", 0, 100).replace(/\0.*$/s, ""), String.fromCharCode(h[156]), buf.toString("utf8", at + 512, at + 512 + size)]);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

test("a zip becomes a .tar.gz with the same files, each folder named before what is in it", async () => {
  const long = "words ".repeat(300);
  const got = await asTarGz(zip([["m/", "", true], ["m/am/final.mdl", long], ["m/conf/model.conf", "--beam=10", true], ["m/empty", "", true]]));
  assert.deepStrictEqual(untar(zlib.gunzipSync(got)), [
    ["m/", "5", ""], ["m/am/", "5", ""], ["m/am/final.mdl", "0", long], ["m/conf/", "5", ""], ["m/conf/model.conf", "0", "--beam=10"], ["m/empty", "0", ""],
  ]);
});

test("a .tar.gz is left as it is", async () => {
  const gz = zlib.gzipSync(Buffer.from("a model"));
  assert.strictEqual(await asTarGz(gz), gz);
});

test("a page, half a zip, a zip that reaches outside itself, or one too big is refused", async () => {
  await assert.rejects(asTarGz(Buffer.from("<html>sign in to the network</html>")), /not a model/);
  const z = zip([["m/a", "hello"]]);
  await assert.rejects(asTarGz(z.subarray(0, z.length - 30)), /cut short/);
  for (const name of ["../../evil", "/etc/evil", "m/../../evil", "C:\\evil"]) await assert.rejects(asTarGz(zip([[name, "x"]])), /outside/);
  await assert.rejects(asTarGz(zip([["m/a", "x".repeat(5000)]]), 1000), /too big/);
});
