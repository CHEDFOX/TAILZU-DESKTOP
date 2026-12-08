# SiteView: a real site signed in on this computer

The server's `SiteView` node (TAILZU-BACKEND `shared/types/sdui.ts`) draws a real site (Amazon, Swiggy...) so a person signs in
here and pages are read here, from this computer's own internet address. The sign-in belongs to the ACCOUNT: the server holds the
session (cookies + localStorage) and every device loads it before opening the site and saves it back after.

Files: `src/app/siteView.js` (the window: slot, layer, the sign-in walk, the read loop), `src/app/siteViewMain.js` (main process:
partition, cookies, storage, navigation rules), `src/app/liveViewMain.js` (the webview gate), `main.js` (`site:open`, `site:storage`,
`site:save`, `apiRaw`), `preload.js` (`tailzuApp.siteOpen / siteStorage / siteSave`). Capabilities `SiteView`, `SiteViewWait`,
`SiteViewSession` are declared in `sdui/backend.js` only where the window can make a webview AND has the site calls.

- **Partition**: `persist:x0-site-<site host>`, one per site, never the app's session, never shared. The gate in liveViewMain.js
  keeps it only if the name is exactly that with a valid host AND `site:open` registered it first; else the webview is forced to
  `tz-live` as ever (or refused, for an unregistered site-looking name). No preload, same locked webPreferences as LiveView.
- **Cookies are secrets, and never reach the window.** The GET and PUT of `session.at` (must be `/v1/...`) go through `apiRaw` in
  main.js, the app's own authorised client (renewal, one retry on 401). `site:open` puts the cookies in the partition BEFORE the
  webview exists; the localStorage rows wait in the main process until the first page of their origin has loaded
  (`site:storage` writes them, the window then reloads once); `site:save` reads the partition's cookies (httpOnly included) and the
  page's localStorage (200 rows, values up to 8192 chars) and PUTs `{ cookies, storage }`. The window gets back a yes or a count.
  Nothing logs a cookie. 404 on the GET clears the site's cookies in the partition; any other failure carries on.
- **Navigation**: top-level navigation, redirects and popups only to `hosts` (or subdomains), https only, no port, no credentials. A
  popup to an allowed host loads in the same view. Frames inside the page need only be https. Permissions refused, downloads cancelled.
- **signin**: full size under a bar that always names the current host. `shape` is asked after each load/navigation and every 1.5 s.
  Through = a sign-in was on screen and a later page has neither sign-in nor login link: save, then `onComplete { site, url }`.
- **read**: loaded for real in a layer off the screen. `read` is asked on load; `{ wait: true }` is asked again every 2 s. One
  `onResult`, then the session is saved. `onError` after 25 s (40 s in all when it waited) or a load failure.

Decisions the contract left open: a save with no cookies in the partition is skipped (it must not wipe the account's session); a
cookie keeps host-only vs domain by the leading dot of its domain; cookies outside `hosts` from the server are ignored; the signin
slot is `calc(100vh - 150px)` high (min 420 px) unless the node gives `height`.

Tests: `src/app/siteView.test.js` (rules, main-process half against a stand-in session, gate, capabilities). Never run in this repo's
tests: a real `<webview>` loading a real https site (it needs Electron and the real internet).
