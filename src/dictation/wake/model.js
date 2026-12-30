/**
 * THE LISTENER'S SPEECH MODEL, ON THIS COMPUTER.
 *
 * A Vosk model (a .tar.gz, about 40 MB) from the server's address for it (desktop.wake.model), fetched once the first
 * time the person turns listening on, kept under the app's own data folder, and fetched again only when the server names
 * another one. It is a file of numbers about how words sound: nothing about the person goes into it, or out with it.
 *
 *   const m = makeModelStore({ dir, fetch, log, maxBytes, convert, keep });
 *   await m.ensure(url)   -> the file's path, downloaded first if it is not here
 *   m.cached(url)         -> the path when it is already here, else null
 *   m.clear()             every model here goes
 *
 * `convert(buf)` turns what was downloaded into the .tar.gz the engine reads (offline/modelFile.js); `keep()` names the other addresses
 * whose models stay when a new one arrives (the offline writer has one for each language), none without it.
 *
 * A download goes to a ".part" file and is renamed only once it is whole, so a computer switched off mid-download never
 * leaves a half model that the listener would fail on forever. Two asks for the same model share one download.
 * Loaded by the main process and node --test.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function makeModelStore(o) {
  const opts = o || {};
  const dir = opts.dir;
  const log = typeof opts.log === "function" ? opts.log : () => {};
  const maxBytes = typeof opts.maxBytes === "number" ? opts.maxBytes : 300 * 1024 * 1024;
  const fetchFn = opts.fetch || globalThis.fetch;
  const convert = typeof opts.convert === "function" ? opts.convert : (b) => b;
  const keep = typeof opts.keep === "function" ? opts.keep : () => [];
  const pending = new Map();

  /** The file a model is kept in: named by its address, so a new model is a new file and the old one is cleared out. */
  function fileFor(url) {
    const id = crypto.createHash("sha256").update(String(url)).digest("hex").slice(0, 16);
    return path.join(dir, `model-${id}.tar.gz`);
  }

  function cached(url) {
    const f = fileFor(url);
    try { return fs.statSync(f).size > 0 ? f : null; } catch { return null; }
  }

  async function download(url) {
    if (!/^https:\/\//i.test(String(url))) throw new Error("the model's address is not https");
    const f = fileFor(url);
    fs.mkdirSync(dir, { recursive: true });
    const res = await fetchFn(url);
    if (!res || !res.ok) throw new Error(`the model did not download (${res ? res.status : "no answer"})`);
    const got = Buffer.from(await res.arrayBuffer());
    if (!got.length || got.length > maxBytes) throw new Error(`the model is ${got.length} bytes, which is not a model`);
    const buf = await convert(got);
    // gzip's own first two bytes: anything else (a sign-in page, an error page) is not kept.
    if (buf[0] !== 0x1f || buf[1] !== 0x8b) throw new Error("the model is not a .tar.gz");
    const part = `${f}.part`;
    fs.writeFileSync(part, buf);
    fs.renameSync(part, f);
    // Older models go: on the disk are this one and the ones still wanted beside it.
    clear([url, ...keep()]);
    log(`model downloaded (${Math.round(buf.length / 1024 / 1024)} MB)`);
    return f;
  }

  /** The models here go, but for these addresses'. */
  function clear(but) {
    const stay = new Set((but || []).map(fileFor));
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (/^model-[0-9a-f]+\.tar\.gz(\.part)?$/.test(name) && !stay.has(path.join(dir, name)) && !stay.has(path.join(dir, name.replace(/\.part$/, "")))) {
        try { fs.unlinkSync(path.join(dir, name)); } catch { /* in use or gone */ }
      }
    }
  }

  return {
    cached,
    fileFor,
    clear,
    ensure(url) {
      const have = cached(url);
      if (have) return Promise.resolve(have);
      if (pending.has(url)) return pending.get(url);
      const p = download(url).finally(() => pending.delete(url));
      pending.set(url, p);
      return p;
    },
  };
}

module.exports = { makeModelStore };
