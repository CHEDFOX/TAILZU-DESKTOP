# X0 Bot on the Mac App Store

The Mac App Store's copy of X0 Bot is a second build of this app, beside the website's `.dmg`, the way the Microsoft
Store's copy sits beside the `.exe`. It exists because Apple's store takes only apps that run inside its **App Sandbox**
and pass **App Review**, and the website's copy does neither: it reaches into other apps, runs commands, and replaces
itself. This page is the audit of what that means, feature by feature, and the state of the work.

**State (23 Dec 2026): started, not yet buildable into something worth submitting.** The build, the signing, the
workflow and the first switches are in. Pasting into other apps, the product's first feature, does not work in the
store's copy yet (see "What is left", 1). Nothing has run on a Mac: no store build has been made, because the store's
certificates are not set.

Nothing here changes the website's copy. Every switch reads `process.mas`, which Electron sets only in a build made for
the Mac App Store.

## How it is built

| Piece | Where |
| --- | --- |
| Which copy this is, and what the store's copy may not do | `src/main/edition.js` |
| The sandbox's permissions, each with its reason | `build/entitlements.mas.plist`; for the helpers, `build/entitlements.mas.inherit.plist` |
| The build's settings | `package.json`, `build.mas`; `npm run dist:mas` |
| The workflow: build, sign, check, send to App Store Connect | `.github/workflows/mac-store.yml` (what must be set is at its top) |

The store build never runs by itself on `main`. It is asked for by hand (Actions, mac-store, Run workflow) or by a push
to the branch `mac-store`.

## The audit

"Sandbox" is what Apple's App Sandbox allows a program to do. "Review" is App Review's guidelines. Where a line says
*untested*, the sandbox is expected to allow it and nobody has yet seen it work in a store build.

### Works as it is

| Feature | Why it is fine |
| --- | --- |
| The window, the menu bar icon, no Dock icon, the floating pill and cards | Plain Electron windows. |
| The microphone (dictation, notes, Ask, calls) and the camera | Entitlements, and the same prompts as today. |
| Signing in (Apple, Google) | The browser hands the answer to `127.0.0.1:8788`; the sandbox lets the app listen with `network.server`. |
| The TV remote | It speaks to the TV on the home network: `network.client` and `network.server`, which are there already, and the system's own "find devices on your local network" question (`NSLocalNetworkUsageDescription`). Not yet tried in a sandboxed build. |
| The sign-in kept between launches | Electron's `safeStorage`, which is the Keychain. |
| `tulmi://` links | Declared in the app's Info.plist as today. |
| Chords (Cmd+Shift+Space, the Notes and Ask keys) | Electron's `globalShortcut`, which the sandbox allows. |
| Notifications, power and idle state, spell check | No change. |
| Its data | Kept in the app's own container, apart from the website copy's. Someone with both signs in to each. |

### Works, changed for the store's copy (done)

| Feature | The website's copy | The store's copy | Why |
| --- | --- | --- | --- |
| Updates | Fetches the site's `.dmg` and swaps itself | Never. A build the server requires opens the App Store's updates | The store updates it; a second, unreviewed copy is refused. |
| Attach a screenshot | Runs `/usr/sbin/screencapture` | Offers a picture from this computer | A program outside the app cannot draw its picker from inside the sandbox. |
| Ask's "This computer" | Downloads, Desktop, Documents, Pictures, Videos, Music, the rest of home and other drives, by path | **Downloads only** | The sandbox reaches a folder by an entitlement (Downloads has one) or because the person picked it. See "What is left", 5. |
| Pages fetched from the server (`uiBundle.js`) | On | Off: the built-in pages only | Review 2.5.2: an app may not fetch code that changes what it does. |
| Our four helper programs | Signed with the app | Signed to inherit the app's sandbox | Apple refuses a child with permissions of its own. |

### Not in the store's copy (done)

| Feature | Why |
| --- | --- |
| **Xode on this computer** (the runner) | It runs the server's commands in a shell. Inside the sandbox a shell has none of the person's tools or folders, and Review 2.5.2 refuses an app that runs code it was sent. Xode in the cloud is unaffected. |
| **An Android phone on this computer** | It runs Google's `adb`, a program fetched once: 2.5.2 again, and the sandbox. The iPhone half stays: it only opens Apple's iPhone Mirroring. |

### Does not work yet

| Feature | What stops it | What it takes |
| --- | --- | --- |
| **Pasting what was said into the app in front** | It is a System Events keystroke sent by `osascript` (`main.js` `pasteIntoFocusedApp`). The sandbox refuses Apple Events to System Events without an exception Review does not grant. Today the store's copy would copy the words and say so. | Send Cmd+V as a key event from `tzax`, which already posts keys for Ask. Needs Accessibility, as now. *Untested* in the sandbox; clipboard managers on the store do the same. |
| Undo of a paste | The same: `osascript`, Cmd+Z (`dictation/routing.js`). | The same route. |
| Knowing the app in front, its focused field and the text round it | Three more `osascript` scripts (`context/frontApp.js`). | Read them through `tzax`'s accessibility calls instead. |
| The one key (Right Cmd, Right Option) and double taps | `uiohook-napi`'s key hook. *Untested* in the sandbox: it may be refused. If it is, the app already falls back to a chord. | Try it in the first build. If refused: watch the modifier keys in `tzkey`, which listens only and needs Input Monitoring. |
| The one key as Fn | `tzkey` (a listen-only event tap). Expected to work, with Input Monitoring, which the app never checks or asks for today. | A check and a card for Input Monitoring. |
| The board, relay and tasks surfaces | They arrive only in the fetched pages, which are off. | Pack `src/surfaces` into the store build and load them from the app. |

### Expected to work, to be seen in the first build

| Feature | What it relies on |
| --- | --- |
| Hearing the computer's sound for notes (`audiotap`) | ScreenCaptureKit, with Screen Recording. |
| Reading the screen for context (`tzocr`) | Vision, on a picture in the app's own temp folder. |
| Ask seeing and acting in other apps (`tzax`) | The Accessibility API and key and mouse events, with Accessibility. Apps on the store do this, and Review asks why: see below. |
| Ask's picture of a window | ScreenCaptureKit. On macOS 13 `tzax` finds an older call by name (`dlsym`), which a scanner may question. |
| Open at login | Electron uses the system's login-item service in a store build; the `--hidden` argument is not passed. |

## What App Review will ask about

1. **Buying a plan.** The app opens the server's checkout page in the browser (`sdui/paying.js`, `buyOnWeb`). Guideline
   3.1.1 requires Apple's in-app purchase for a plan bought from inside the app. **This is a decision, below.**
2. **Accessibility.** The app asks for it to paste and for Ask to act in other apps. The review notes must say exactly
   that, and the app must work, with less, when it is refused.
3. **Listening on a port, the Downloads folder.** Each entitlement is asked about. The reasons are in
   `build/entitlements.mas.plist`, written to be pasted into the review notes.
4. **Signed-in sites.** A site opened in the window keeps its sign-in, and that is synced to X0's server
   (`app/siteViewMain.js`). It must be said in the App Store's privacy answers.

## Decisions for the owner

1. **The listing.** The iPhone app's record holds the name "X0 Bot".
   - *Add macOS to that record:* one listing and the name, and the iPhone app's plans can be offered on the Mac. The
     store's copy then takes the iPhone app's bundle id, `com.tulmi.app`.
   - *A separate record:* keeps `space.tailzu.desktop`, needs another name ("X0 Bot for Mac"), and its own plans.
   `MAS_BUNDLE_ID` in the repo's variables is whichever is chosen.
2. **Plans.** Either the store's copy sells plans with Apple's in-app purchase (Electron has `inAppPurchase`; the server
   takes the receipt as it does the phone's), or it sells nothing and shows no way to buy. The first is more work and
   is what the first listing choice makes possible.

## What is left, in order

1. Paste, undo and the front app through `tzax` (the store's copy is not worth testing before this).
2. The first store build on TestFlight: what the tables above call *untested*, seen.
3. Input Monitoring: a check and a card. The one key, whichever way the first build says.
4. Plans, as decided.
5. "This computer" beyond Downloads: a folder the person picks once, kept with a security-scoped bookmark.
6. The surfaces, packed into the build.
7. The server told apart: the window now sends `macStore: true`. The server should stop offering Xode on this computer,
   and word the paywall, for that copy.
8. The listing: Mac screenshots, description, privacy answers, review notes.

## What must be set before the first build

In the Apple Developer portal: an "Apple Distribution" certificate (the iPhone app's will do), a "Mac Installer
Distribution" certificate, and a "Mac App Store Connect" provisioning profile for the bundle id. In this repo's
settings: the secrets and the variable named at the top of `.github/workflows/mac-store.yml`. The run names whichever
is missing and stops before it builds.
