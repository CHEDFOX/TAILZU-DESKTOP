const test = require("node:test");
const assert = require("node:assert");
const { appCandidates, siteFor } = require("./apps.js");
const { safeOpenUrl } = require("./openLink.js");

test("an app is tried by the name said, then by what it is installed as, per platform", () => {
  assert.deepStrictEqual(appCandidates("VS Code", "mac"), ["VS Code", "Visual Studio Code", "Code"]);
  assert.deepStrictEqual(appCandidates("file explorer", "win"), ["file explorer", "Explorer"]);
  assert.deepStrictEqual(appCandidates("settings", "mac").slice(1), ["System Settings", "System Preferences"]);
  assert.deepStrictEqual(appCandidates("Slack app", "win"), ["Slack"]);
  assert.deepStrictEqual(appCandidates("Some Tool", "mac"), ["Some Tool"]);
});

test("a site by its name or its address; nothing else is a site", () => {
  assert.strictEqual(siteFor("YouTube"), "https://www.youtube.com/");
  assert.strictEqual(siteFor("youtube.com"), "https://www.youtube.com/");
  assert.strictEqual(siteFor("gmail"), "https://mail.google.com/");
  assert.strictEqual(siteFor("Photoshop"), null);
});

test("only the sites' exact home pages open; the same host elsewhere does not", () => {
  assert.strictEqual(safeOpenUrl("https://www.netflix.com/"), "https://www.netflix.com/");
  assert.strictEqual(safeOpenUrl("https://www.netflix.com/account/cancel"), null);
  assert.strictEqual(safeOpenUrl("https://github.com/?x=1"), null);
});
