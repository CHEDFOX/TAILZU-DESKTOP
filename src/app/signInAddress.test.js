// A number-only account signed in from the phone's QR carries the server's sign-in address (auth/signInAddress.ts).
// The window's corner names the person, so it never shows that address.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

test("the masthead's name passes over a sign-in address for the number", () => {
  const src = fs.readFileSync(path.join(__dirname, "sdui", "chrome.js"), "utf8");
  const line = src.split("\n").find((l) => l.includes("@signin"));
  assert.ok(line, "chrome.js checks for the sign-in address");
  const re = new RegExp(line.match(/\/(@signin[^/]+)\/i/)[1], "i");
  assert.ok(re.test("phone-44444444-4444-4444-8444-444444444444@signin.x0bot.com"));
  assert.ok(!re.test("aanya@example.in"));
  assert.match(src, /\|\| email \|\| claims\.phone \|\|/);
});
