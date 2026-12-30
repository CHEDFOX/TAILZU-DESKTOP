// What never leaves this computer with a copy of the folder: files that are named like keys, files with a key written in them,
// and very big ones. The server's own check of what Xode writes (tulmi/src/code/policy.ts) looks for the same things.

"use strict";

const BIG = 5 * 1024 * 1024;

/** Files that hold keys by their name. The examples people commit (.env.example) are not among them. */
function keyName(file) {
  const base = String(file).split("/").pop().toLowerCase();
  if (/^\.env(\..+)?$/.test(base)) return !/\.(?:example|sample|template|dist|defaults?|schema)$/.test(base);
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(base)) return true;
  if (/\.(?:pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|tfstate)$/.test(base)) return true;
  if (/^(?:\.netrc|_netrc|\.pgpass|\.htpasswd|\.git-credentials|credentials|secrets?\.(?:json|ya?ml|toml|env))$/.test(base)) return true;
  return /^(?:credentials|client[_-]secret|service[_-]?account).*\.json$/.test(base);
}

const FIXED = [
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,255}/,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/,
  /\bxapp-[0-9]-[A-Za-z0-9-]{10,}/,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\bwhsec_[A-Za-z0-9]{24,}\b/,
  /\bsk-(?:ant-|or-v1-|proj-)?[A-Za-z0-9_-]{32,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{16,}/,
];
/** A name that says it is a secret, then a long value. */
const NAMED = /(?:api[_-]?key|apikey|secret(?:[_-]?key)?|client[_-]?secret|auth[_-]?token|access[_-]?token|private[_-]?key)["']?\s*[:=]\s*["']?([A-Za-z0-9_\-+/=]{20,})/gi;
const STAND_IN = /example|placeholder|changeme|change[_-]me|your|replace|dummy|sample|redacted|xxxx|0000|1234567890abcdef/i;

function entropy(s) {
  const n = new Map();
  for (const c of s) n.set(c, (n.get(c) || 0) + 1);
  let h = 0;
  for (const k of n.values()) { const p = k / s.length; h -= p * Math.log2(p); }
  return h;
}

/** The keys written in a text, as they stand in it. */
function keysIn(text) {
  const out = [];
  for (const re of FIXED) { const m = re.exec(text); if (m) out.push(m[0]); }
  for (const m of text.matchAll(NAMED)) {
    const v = m[1];
    if (/[A-Za-z]/.test(v) && /[0-9]/.test(v) && !STAND_IN.test(v) && entropy(v) >= 3.2) out.push(v);
  }
  return out;
}

module.exports = { keyName, keysIn, BIG };
