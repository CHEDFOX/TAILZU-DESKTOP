// node --test
//
// The listener's model on the disk: fetched once, kept whole or not at all, one at a time.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { makeModelStore } = require("./model.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tz-wake-"));
const answer = (body, status = 200) => async () => ({ ok: status === 200, status, arrayBuffer: async () => body });

test("a model is downloaded once, then read from the disk", async () => {
  const dir = tmp();
  let calls = 0;
  const gz = zlib.gzipSync(Buffer.from("a model"));
  const m = makeModelStore({ dir, fetch: async (u) => { calls++; return answer(gz)(u); } });
  const url = "https://example.test/a.tar.gz";
  assert.strictEqual(m.cached(url), null);
  const [a, b] = await Promise.all([m.ensure(url), m.ensure(url)]);
  assert.strictEqual(a, b);
  assert.strictEqual(calls, 1, "two asks share one download");
  await m.ensure(url);
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(fs.readFileSync(a), gz);
});

test("a page that is not a model, a refusal, or an address that is not https is never kept", async () => {
  const dir = tmp();
  await assert.rejects(makeModelStore({ dir, fetch: answer(Buffer.from("<html>sign in</html>")) }).ensure("https://x.test/m.tar.gz"), /not a \.tar\.gz/);
  await assert.rejects(makeModelStore({ dir, fetch: answer(Buffer.alloc(0), 404) }).ensure("https://x.test/m.tar.gz"), /404/);
  await assert.rejects(makeModelStore({ dir, fetch: answer(zlib.gzipSync(Buffer.from("m"))) }).ensure("http://x.test/m.tar.gz"), /https/);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test("another model replaces the one before it", async () => {
  const dir = tmp();
  const m = makeModelStore({ dir, fetch: answer(zlib.gzipSync(Buffer.from("m"))) });
  const one = await m.ensure("https://x.test/one.tar.gz");
  const two = await m.ensure("https://x.test/two.tar.gz");
  assert.notStrictEqual(one, two);
  assert.deepStrictEqual(fs.readdirSync(dir), [path.basename(two)]);
});
