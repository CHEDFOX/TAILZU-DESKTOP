const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const main = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
const body = main.slice(main.indexOf("function loadConfig() {"), main.indexOf("let cfg = loadConfig();"));

// "Wake on your voice" was a switch that saved itself to config.json and was never read back: cfg is only what loadConfig returns.
test("every switch the window or the tray can set is read back from config.json", () => {
  const settable = /const SETTABLE = \{([^}]+)\}/.exec(main)[1].match(/(\w+)(?=:)/g);
  const tray = [...main.matchAll(/setLocal\("(\w+)"/g)].map((m) => m[1]);
  const keys = [...new Set([...settable, ...tray, "oneKey"])];
  assert.ok(keys.includes("wake") && keys.length >= 6);
  for (const k of keys) {
    assert.match(body, new RegExp(`\\n    ${k}:`), `${k} is saved and never read back`);
    assert.match(body, new RegExp(`file\\.${k}\\b`), `${k} does not come from config.json`);
  }
});

test("listening starts only on the person's own yes", () => {
  assert.match(body, /\n {4}wake: file\.wake === true,/);
});
