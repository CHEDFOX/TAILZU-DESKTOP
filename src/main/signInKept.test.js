// node --test
//
// The ways a sign-in was lost that live in main.js itself, read off its source: the Store copy never brings over a
// sign-in the site's copy is still using (two apps renewing one Supabase sign-in end it for both), a Store install waits
// for a renewal under way as the site's installer does, and why it signed out is written down in auth.log.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const MAIN = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");

test("the Store copy leaves the site copy's sign-in with it when the site's copy is installed", () => {
  const block = MAIN.slice(MAIN.indexOf("if (process.windowsStore) {\n  const shared"), MAIN.indexOf("app.setPath(\"userData\", own);"));
  assert.match(block, /siteInstalled/);
  assert.match(block, /\.\.\.\(siteInstalled \? \[\] : \["session\.json"\]\)/);
  assert.ok(!/\["session\.json", "Local State"/.test(block), "session.json is not in the list brought over every time");
});

test("a Store install holds renewals and waits for one under way, and lets go if the app is still here after", () => {
  assert.match(MAIN, /if \(installs\) \{ await refresher\.settle\(\);/);
  assert.match(MAIN, /finally \{ if \(installs\) refresher\.release\(\); \}/);
});

test("why it signed out is written to auth.log: Supabase's refusals, the window's sign-out, a sealed file that will not open", () => {
  assert.match(MAIN, /const authLogPath = path\.join\(app\.getPath\("userData"\), "auth\.log"\)/);
  assert.match(MAIN, /log: authLog,/);
  assert.match(MAIN, /signed out from the window \(they chose to\)/);
  assert.match(MAIN, /sessionFile\.unreadable\(\)/);
});
