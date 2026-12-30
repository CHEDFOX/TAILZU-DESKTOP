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

test("one copy holds the sign-in: the lock is taken before session.json is read, and a second copy never reads, renews or writes it", () => {
  const lock = MAIN.indexOf("const primaryInstance = app.requestSingleInstanceLock();");
  assert.ok(lock > 0, "the lock is taken");
  assert.ok(lock > MAIN.indexOf('app.setPath("userData", own);'), "after the Store copy chose its folder (the lock lives there)");
  assert.ok(lock < MAIN.indexOf("const sessionPath ="), "before the sign-in's file is named or read");
  assert.match(MAIN, /function loadSession\(\) \{ return primaryInstance \? sessionFile\.load\(\) : null; \}/);
  assert.match(MAIN, /function saveSession\(v\) \{\n  if \(!primaryInstance\) return;/);
  assert.match(MAIN, /if \(!primaryInstance \|\| !authSession \|\| !authSession\.refresh_token\) return;\n  return refresher\.refresh\(\);/);
  assert.equal((MAIN.match(/requestSingleInstanceLock\(\)/g) || []).length, 1, "taken once");
  // A tulmi:// link a second copy was started with is handed to the first, not opened in a window of its own.
  assert.match(MAIN, /app\.whenReady\(\)\.then\(\(\) => \{\n  \/\/ A second copy hands its link[^\n]*\n  if \(!primaryInstance\) return;/);
});

test("a save that did not land is said and tried again, and the renewal looks at the file first", () => {
  assert.match(MAIN, /the sign-in could not be saved \(\$\{sessionFile\.lastError\(\) \|\| "unknown"\}\); trying again/);
  assert.match(MAIN, /newer: \(\) => newerOnDisk\(\),/);
  assert.match(MAIN, /keepSaved\(\); void refreshSession\(\);/);
});

test("the window's 401 is renewed once and sent again, at a pace, and signs out only when the account is gone", () => {
  assert.match(MAIN, /ipcMain\.handle\("app:sessionRenew"/);
  assert.match(MAIN, /desktop\.auth\.forceRenewMs", 30000/);
  const preload = fs.readFileSync(path.join(__dirname, "preload.js"), "utf8");
  assert.match(preload, /renewSession: \(\) => ipcRenderer\.invoke\("app:sessionRenew"\)/);
  const auth = fs.readFileSync(path.join(__dirname, "..", "app", "sdui", "auth.js"), "utf8");
  assert.match(auth, /async function authedFetch\(url, init\)/);
  const backend = fs.readFileSync(path.join(__dirname, "..", "app", "sdui", "backend.js"), "utf8");
  assert.match(backend, /const res = await authedFetch\(ENV\.baseUrl \+ path, \{/);
});

test("this computer's key: made on sign-in, traded before any sign-out, tried again while signed out, and gone when they sign out", () => {
  // Made whenever a session is adopted (once per account: keepKey.js), and at launch for an app updated from a build without one.
  assert.match(MAIN, /if \(authSession && primaryInstance\) void keeper\.ensure\(authSession\);/);
  // Supabase's no is traded first (sessionRefresh.js), not signed out.
  assert.match(MAIN, /resume: \(\) => \(primaryInstance \? keeper\.resume\(\{ force: true \}\) : null\),/);
  // Signed out with the key still here: at launch, on the timer, on waking, and the window opened again.
  assert.match(MAIN, /function resumeIfSignedOut\(\)/);
  // A window opened while it runs waits on it (app:resumed) and is not reloaded after it.
  assert.match(MAIN, /ipcMain\.handle\("app:resumed"/);
  assert.match(MAIN, /!windowWaited\) appWin\.webContents\.reload\(\)/);
  assert.ok((MAIN.match(/void resumeIfSignedOut\(\)/g) || []).length >= 3);
  // Their own sign-out takes the key with it, so nothing signs them back in.
  const setSession = MAIN.slice(MAIN.indexOf('ipcMain.handle("app:setSession"'), MAIN.indexOf('ipcMain.handle("app:session"'));
  assert.match(setSession, /void keeper\.forget\(\)/);
  assert.ok(setSession.indexOf("keeper.forget()") < setSession.indexOf("adoptSession("), "forgotten before the session is dropped");
  // The Store copy never brings over the site copy's key.
  const block = MAIN.slice(MAIN.indexOf("if (process.windowsStore) {\n  const shared"), MAIN.indexOf("app.setPath(\"userData\", own);"));
  assert.ok(!/keep\.json/.test(block));
});
