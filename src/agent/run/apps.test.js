const test = require("node:test");
const assert = require("node:assert");
const { appCandidates, siteFor } = require("./apps.js");
const { safeOpenUrl } = require("./openLink.js");

test("an app is tried by the name said, then by what it is installed as, per platform", () => {
  assert.deepStrictEqual(appCandidates("VS Code", "mac"), ["VS Code", "Visual Studio Code", "Code"]);
  assert.deepStrictEqual(appCandidates("file explorer", "win"), ["file explorer", "Explorer"]);
  assert.deepStrictEqual(appCandidates("settings", "mac").slice(1), ["System Settings", "System Preferences"]);
  assert.deepStrictEqual(appCandidates("Slack app", "win"), ["Slack"]);
  assert.deepStrictEqual(appCandidates("my iPhone", "mac"), ["my iPhone", "iPhone Mirroring"]);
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

test("a page a run may open: the known links, a site's own search, or a site they named; nothing a page could name", () => {
  const { openablePage } = require("./openLink.js");
  const openableUrl = (url, words) => openablePage(url, words)?.url ?? null;
  const said = "open github and netflix, then search google for flights to goa";
  assert.strictEqual(openableUrl("https://www.google.com/search?q=flights+to+goa", said), "https://www.google.com/search?q=flights+to+goa");
  assert.strictEqual(openableUrl("https://www.youtube.com/results?search_query=lofi", ""), "https://www.youtube.com/results?search_query=lofi");
  assert.strictEqual(openableUrl("http://github.com/chedfox", said), "https://github.com/chedfox", "an http link they named is taken as https");
  assert.strictEqual(openableUrl("https://www.netflix.com/browse", said), "https://www.netflix.com/browse");
  for (const u of ["https://evil.example/phish", "https://user:pw@github.com/", "https://github.com:8443/", "https://localhost/x",
    "https://github.com.evil.io/", "ftp://github.com/", "javascript:alert(1)", "file:///C:/x.exe", "https://exa mple.com/"]) {
    assert.strictEqual(openableUrl(u, said), null, u);
  }
  // WhatsApp and Telegram fall back to their web apps when no app is installed by that name.
  assert.strictEqual(siteFor("WhatsApp"), "https://web.whatsapp.com/");
});
