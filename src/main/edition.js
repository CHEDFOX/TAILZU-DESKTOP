// WHICH COPY OF X0 BOT THIS IS, and what that copy may not do.
//
// There are three: the one from the website (a .dmg, an .exe, an AppImage), the Microsoft Store's (process.windowsStore),
// and the Mac App Store's (process.mas, which Electron sets in a build made for it). The Mac App Store's copy runs inside
// Apple's App Sandbox and under App Review's rules, and both take things away (docs/mac-app-store.md has every one and
// why). This is the one place that says which: the rest of the app asks here, never process.mas itself, so the list of
// what the store's copy lacks can be read in one screen.
//
// Nothing here changes the website's copy: every answer is what it always was while process.mas is unset.
"use strict";

/**
 * @param {{ mas?: boolean, windowsStore?: boolean }} [proc]  process, or a stand-in (the tests)
 */
function edition(proc = process) {
  const macStore = !!(proc && proc.mas), winStore = !!(proc && proc.windowsStore);
  return {
    macStore, winStore,
    /** A store keeps this copy up to date: it never fetches or installs a build of its own. */
    store: macStore || winStore,
    /**
     * Xode on this computer runs the server's commands in a shell. The sandbox leaves a shell almost nothing to work with
     * (no tools of the person's, no folders), and App Review refuses an app that runs code it was sent (guideline 2.5.2).
     */
    runner: !macStore,
    /** An Android phone on this computer runs Google's adb, a program fetched once (src/phone/adb.js): both the sandbox and 2.5.2. */
    fetchedTools: !macStore,
    /** Pages fetched from the server and run in place of the built-in ones (uiBundle.js): the same guideline. */
    fetchedPages: !macStore,
    /** /usr/sbin/screencapture, a program outside the app: the sandbox does not let it draw its picker for us. */
    screenshotTool: !macStore,
    /**
     * Ask's reach into the person's folders by path. In the sandbox a folder is reachable only by an entitlement (Downloads
     * has one, build/entitlements.mas.plist) or because the person picked it in an open panel; the rest of the home folder
     * and other drives are not.
     */
    filesEverywhere: !macStore,
    usualFolders: macStore ? ["downloads"] : null,
  };
}

/** Where the Mac App Store lists the updates it has: opened when the server says this version is too old. */
const MAC_STORE_UPDATES_LINK = "macappstore://showUpdatesPage";

module.exports = { edition, MAC_STORE_UPDATES_LINK };
