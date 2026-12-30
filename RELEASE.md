# Publishing the desktop app

> **Main is the release.** Every push to `main` runs the tests, builds all three installers, gives the build its own
> version (`<major>.<minor>` from `package.json`, then 1000 + the run's number), and publishes it: the website's
> download is the new build at once, and every installed copy hears of it within a minute
> (`GET /v1/app/desktop/latest`, `desktop.update.checkMs`) and puts it in the moment it is not in use
> (`desktop.update.idleMinutes`, 0). A failing test publishes nothing. Merge to `main` only what every user should
> have in the next few minutes; what follows about manual runs still holds for publishing from another branch.

### The Microsoft Store copy updates itself

A Store install cannot be replaced by the site's installer, and the Store's own background updates wait for a running
app to close, which a tray app never does. So the Store copy puts its own updates in (`src/main/storeUpdate.js`):
when the server names a newer build it asks the Store (Windows PowerShell, `Windows.Services.Store.StoreContext`),
downloads silently, and installs at a quiet moment or a quit; a helper started outside the package opens the app again.
It works when "Update apps automatically" is on in the Store and the network is not metered. Otherwise the window shows
the update card (the server draws it when the window says which version the Store has waiting); its **Update now**
asks the Store in the Store's own small window, and the app opens again on the new version. Where the Store cannot be
asked from the app, the button opens X0 Bot's page in the Store, at its Update button. At most one check per 30 minutes
and 8 a day (Microsoft's limit is 10). What happens is written to
`store-update.log` in the app's data folder (`%APPDATA%\Tailzu Store`). Knobs: `desktop.storeUpdate.enabled`,
`retryMinutes`, `periodicHours`, `maxChecksPerDay`, `productUrl` (the Store page the card falls back to).

### It starts with the computer

Blip is on the screen after the computer starts because the installed app starts with it, with no window
(`src/main/loginStart.js`). The app puts itself in the computer's list of startup apps once, at its first start, for
whoever never said (`desktop.autoStart.on`; false: new copies do not, those already in the list stay). A no holds
wherever it was said: the switch in Settings or the tray, Windows' Settings > Apps > Startup or Task Manager, a Mac's
Login Items, a Linux desktop's startup apps. The site's copy is in Windows' Run key; the Store copy has a startup task
(`build/startup-task.xml`, whose `TaskId` must never change: Windows keeps the person's choice under it), which starts
`TzStart.exe` (`native/TzStart.cs`), which starts the app hidden; on Linux it is a file in `~/.config/autostart`. How each
run was started, and where Blip was 15 seconds in, is in `start.log` in the app's data folder. The `login-check` workflow
proves it on a real Windows, both copies.

A Windows computer can have both copies, the site's and the Store's, and then has both in its lists. One of them runs at a
time (`src/main/oneCopy.js`): started with the computer, the one that is signed in stays, then the one opened last; one
opened by hand takes the other's place, unless that one's window is up or it is in the middle of something.

### The Microsoft Store copy, submitted by the same run

A Store install does not update itself (the Store does), so the same run also submits each build to the Store with
Microsoft's Store Developer CLI, once this is set up. One time:

1. In **Microsoft Entra** (entra.microsoft.com), register an application; note its **Tenant ID** (Identity > Overview)
   and **Application (client) ID**, and under Certificates & secrets create a **client secret** (copy its value at
   once; it is shown only then).
2. In **Partner Center** > Account settings > User management > **Microsoft Entra applications**, add that application
   with the **Manager** role. The **Seller ID** is under Account settings > Developer settings (or Identifiers).
3. In this repo, Settings > Secrets and variables > Actions, add the secrets `PARTNER_CENTER_TENANT_ID`,
   `PARTNER_CENTER_SELLER_ID`, `PARTNER_CENTER_CLIENT_ID`, `PARTNER_CENTER_CLIENT_SECRET`, and (only if the Store ID
   ever changes) the variable `MSSTORE_PRODUCT_ID`.

Until then the package stays an artifact on the run page, as before. Microsoft certifies each submission in its own
time, and the CLI only updates an app that is already live and free in the Store. A build the Store will not take (one
still in certification, say) is a warning on the run, not a failure.

This repo's `build` workflow builds all three installers on every push and
publishes them only on a manual run (Actions → build → Run workflow), with
the `DOWNLOADS_SSH_KEY` secret set. The delivery side is already built. `x0bot.com/download` detects the
visitor's OS and links to `/downloads/Tailzu-Setup.exe`, `/downloads/Tailzu.dmg`
or `/downloads/Tailzu.AppImage`, HEAD-checks each one, and shows "coming soon"
for whatever is not published yet. The server serves that directory from a host
bind mount, so publishing a release is one copy:

```
scp "dist/Tailzu-Setup.exe" server:~/tulmi/downloads/
```

The filenames are fixed on purpose. The page's links never change, so a release
replaces a file and nothing else moves.

**What is not built is signing, and that is the part that decides whether a
stranger can install this.**

## Windows

```
npm run dist:win      # on Windows
```

Produces `dist/Tailzu-Setup.exe`. It installs and runs.

Unsigned, SmartScreen shows "Windows protected your PC" with the Run button
hidden behind "More info". Most people stop there. A signing certificate is
what removes it:

- **OV certificate** — the warning goes away once the binary accumulates
  reputation, which takes downloads and time. Each new release starts partway
  back.
- **EV certificate** — trusted by SmartScreen immediately, no reputation
  period.

Since June 2023 both must live on a hardware token or an HSM, so signing
happens on a machine with the token plugged in, or through a cloud signing
service. Plan for that before wiring any CI.

Nothing here blocks a beta. Unsigned is fine for people you send it to
directly; it is not fine for a public download page.

## macOS

**The Mac App Store's copy is a separate build with its own certificates, workflow and rules: docs/mac-app-store.md.
What follows is the website's `.dmg`.**

**The app must be built on a Mac, signed, and notarized. There is no way
around this and no way to do it from Linux.** Since Catalina, an unsigned or
un-notarized app downloaded from the web is refused by Gatekeeper — not
warned about, refused, usually with "Tailzu is damaged and can't be opened",
which reads to a user like a broken download rather than a policy.

You already have an Apple Developer Program membership for the App Store
submissions. Notarization needs no second membership — it needs a different
certificate from the same account:

1. In the Developer portal, create a **Developer ID Application** certificate.
   This is NOT the "Apple Distribution" certificate used for the App Store.
   Download it and double-click to add it to the login keychain.
2. Create an **app-specific password** at appleid.apple.com (Sign-In and
   Security → App-Specific Passwords). Your real Apple password will not work.
3. Find your **Team ID** in the Developer portal's Membership page — ten
   characters, e.g. `A1B2C3D4E5`.
4. On the Mac:

```
export APPLE_ID="you@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="A1B2C3D4E5"
npm run dist:mac:signed
```

Notarization uploads the app to Apple and waits for a verdict — usually a few
minutes, occasionally much longer. electron-builder staples the ticket to the
.dmg when it succeeds, which is what lets the app open on a machine that has
never been online.

Then:

```
scp "dist/Tailzu.dmg" server:~/tulmi/downloads/
```

### Check it before you publish it

A signed build that cannot record is worse than an unsigned one, because it
looks like it works. The hardened runtime is required for notarization and it
switches off what Electron needs unless `build/entitlements.mac.plist` asks
for it — which is why that file exists and why the microphone entitlement is
in it. `NSMicrophoneUsageDescription` is the prompt; the entitlement is the
permission, and an app with the prompt and not the entitlement asks politely
and then records silence.

On a Mac that has never seen the app, from a normal user account:

```
spctl -a -vvv -t install /Applications/Tailzu.app   # should say: accepted, Notarized Developer ID
```

Then open it, grant the microphone, and dictate once. Test from a copy that
was actually **downloaded** — a build sitting in your own `dist/` folder skips
the quarantine flag, so it will open on your machine whether or not
notarization worked.

## Updates

From 0.2.2 a build installs its own updates (src/main/updater.js). Publishing records
the installer's SHA-512 beside it (receive-download.sh, backend), and the
window's update card gets an "Update now" button: it downloads the new build
from our site (x0bot.com; tailzu.space for builds up to 0.4.4, which trust no
other host) over https, refusing a redirect anywhere else, into a
fresh private temp folder, checks it against that checksum, puts it in place of the
running one and restarts on it, still signed in. Windows runs the installer
silently over the install; macOS swaps the .app; Linux swaps the AppImage.

A copy that cannot replace itself (a Mac app run from the disk image, an
Applications folder the user cannot write to, a Linux build that is not an
AppImage) gets the download link instead. Builds before 0.2.2 have no updater,
so reaching 0.2.2 is one last manual download.

**Silently, from 0.4.8** (src/main/silentUpdate.js): a copy that can replace
itself fetches the new build in the background (resumed, retried, checked),
keeps it in userData/updates, and puts it in when the app quits or after
`desktop.update.idleMinutes` (15) of no input with nothing of ours running,
then comes back up with one quiet "Updated to {version}." Required builds
(`min`) go in after a minute's quiet. Any failure falls back to the notice.
`desktop.update.silent` false restores the old behaviour. Never a Store copy.

On a Mac, until the app is signed with a Developer ID, macOS treats each new
build as a new app: it may ask again for the microphone and Accessibility.

### Two Mac builds, and which Electron

The app is on Electron 45, which needs macOS 13. An installed copy replaces itself with the build it is given, so a
single build would end the app on every older Mac. Each release therefore builds the Mac app twice from the same code
(build.yml): `dist/Tailzu.dmg` on Electron 45, and `dist-older/Tailzu.dmg` on Electron 31 (`OLDER_ELECTRON`), which
opens on macOS 10.15 and later. The server gives each Mac the one it can open (backend `desktopRelease.ts`):

- a copy says which macOS it is on (`osVersion`, with the bootstrap and `/v1/app/desktop/latest`). One from before it
  did gets the older build, which opens everywhere and does say, so the release after that is the right one;
- a server from before the two builds refuses the pair, and the workflow then publishes only the older one, as
  `Tailzu.dmg`. Nothing breaks in whichever order the two repositories are merged; deploy the backend for the rest;
- and a copy checks for itself: a build whose `LSMinimumSystemVersion` is above its own macOS is never swapped in
  (updateRules.js `opensHere`).

So the code has to run on both. What changed between them is kept in one place each: the clipboard in
`src/main/clip.js`, screen capture's permission in main.js. Before moving to Electron 46: `safeStorage`'s calls that
answer at once go (sessionFile.js, keepKey.js), for its async ones. The Mac App Store needs none of this: it keeps
giving older Macs the last version they can open.

An Electron release is supported for about six months. The current ones are on https://releases.electronjs.org.

### Taking a bad release back

1. On the server: `./deploy/undo.sh desktop`. The build before is the download again, and nobody else gets the bad one.
2. Actions > build > Run workflow, with the last good commit in the `commit` box. The good code goes out under a new,
   higher number, which every copy on the bad build takes by itself.
3. Revert the bad commit on `main`, or the next push brings it back.

The Microsoft Store and the App Store have their own review; step 2 submits the good build to the first by itself.

### 0.4.0 — Ask: it points at things, explains them, and does small jobs

Tap **Alt twice** (or the tray's *Ask about this screen*) and say something
about the app in front. A small guide comes up over it:

- **"Where's export?" "How do I turn on captions?"** The thing gets an amber
  ring with marching dots and a label. Blip, the films' one-eyed dotted
  presenter, peeks over the card's edge and points at it, a dotted thread
  from its finger to the ring. The answer is written on the card word by
  word and said out loud in the computer's own voice (the server's
  read-aloud voice is a knob, desktop.agent.serverVoice, off by default: it
  would count against the month's words).
- **"What does this error mean?"** An answer, on the card and out loud.
- **"Open #design and tell them the mockups are ready."** It does it step by
  step, with the plan as a checklist. It stops before anything that sends,
  deletes or pays, quoting exactly what will happen, with **Do it / Not
  now** (or tap Alt twice). Esc or the card's ✕ stops it.

How it stays cheap and private: the screen is read as text by a warm native
helper (`native/tzax.swift` on a Mac, the accessibility tree; `native/
uia-agent.ps1` on Windows, UI Automation), and only roles, labels, short
values and a rough position leave the machine — never frames or window
titles, never a password field's value or an address bar's, nothing from a
private window or a sensitive app, and pixels only as the one picture a
person allowed (below). A server step (`POST /v1/agent`)
answers free when a rule can (open an app, scroll, undo, "where's X" against
the labels) and otherwise with one call to a small, fast model with no
reasoning. The device decides what needs asking first and can only make the
server's rating stricter: Enter in a composer, a key outside a text field,
any click in a browser (pages write their own labels), a code or an e-mail
copied from the screen. Every screen it reads is checked again for a
private window or a sensitive app (the window's title is read for that and
never sent), and when it cannot tell which window is in front it does not
look. It never watches your input to stop itself (the key
hook cannot tell its keys from yours) and never puts an old clipboard back.

The explanation box is redesigned with it (`src/agent/guide/guide.html`): ink and pale with
the films' dots under it, a mono eyebrow with the state, what you said in
the serif, the answer in the sans. The live-caption strip (`src/dictation/overlay/overlay.html`)
is restyled to match. While Ask is on, **Alt twice asks** and **Ctrl twice
dictates**; `desktop.agent.enabled` turns Ask off (Alt dictates again).
`guide.html?demo` shows every state. Needs the Accessibility permission the
auto-paste already asks for. Linux has no driver yet, so no Ask.

**Instant answers.** A question records on the live stream, so its words
arrive while it is still being said. The device matches them against what
is on screen itself (`src/agent/resolver.js`, the server's matcher ported), and a
confident "where's export?" rings the button as the word is said, a thinner
dotted ring that firms up when the question ends. A question that is only
"where is X" makes no Ask request at all; its words still come from the
server's live transcription, which is how they arrive while it is said. A
question streamed this way is metered as Ask, never against the month's
dictation words.

**Pictures.** The screen is also read from its pixels on the device: the
helper takes one capture of the front window (ScreenCaptureKit on macOS
14+, `CGWindowListCreateImage` before; a screen copy on Windows) and reads
its text with the system's own OCR (Vision; Windows.Media.Ocr). Those lines
join the list as plain text (`o1`, `o2`, …), so a button drawn in a canvas
or a word in a screenshot can be found too; the capture itself stays on the
device. Only a question about something drawn ("what's this graph saying?",
"solve this", a photo, a diagram, an equation) sends a picture: one JPEG of
that part of the screen (the image under the pointer, else the biggest
image, else the window), at most 1024 px, after a card asks **Allow once /
Always for <app> / Not now**. The part that would go is ringed while the
card asks, and the card says "this window" when it is the whole window. The
picture goes to Tailzu and on to the AI providers that answer it, and the
card says so. Always is offered for an app, never for a browser tab (its
name is the page's own title), and only the person's own Always skips the
card: `desktop.agent.pictures` can turn pictures off (never), not on. The
tray lists the apps said Always to, to ask again for any of them, and
signing out forgets them. A part too small to crop sends no picture, never
the whole window. The card says "1 picture sent" when one went. The answer
streams back sentence by sentence and is spoken as it grows, and the card
stays up until the last sentence has been said (Esc puts it away, and a
dictation started meanwhile does too); maths comes in plain symbols (x², √,
π). The text path can also say it needs to look, and the same step is asked
again with the picture. On a Mac the pixels need the **Screen Recording**
permission; without it Ask still works from the accessibility text alone,
and when an answer needs the picture the card says so, with a button that
opens System Settings at Screen Recording (Tailzu never asks for it on its
own). The picture is cut below the window's title bar and a browser's
address bar, which both helpers now point out even when the OCR did not
read them.

**Out of the pill.** Ask now comes out of the pill, the way dictation does
but upward: the pill's halves part a little, a thread rises out of the gap,
and the card blooms at its end. The card stays tied to the pill on that
thread while it is up: amber and plucked by the voice while it listens,
dots with a light running up them while it thinks, still dots once it
answers. Blip still points across the screen from the card, so it reads
as one line: pill, card, the thing. When it is over, the card folds back
into the thread, the thread is pulled down into the pill and the halves
click shut. A ring near the pill slides the card aside along the bottom.
With the pill switched off, the thread rises from a small dot in the same
place. `desktop.guide.dock` off puts the card back by the cursor.

**It draws.** While it explains, Ask can mark up the screen like a
teacher's pen: a circle round the right angle, an arrow to the long side
with "c, what we want" in handwriting, the formula underlined, the places
to click numbered 1, 2, 3 to match the card's steps. Marks are drawn
stroke by stroke, amber with an ink edge, with labels in Caveat on small
ink chips that keep off the card. On a picture they land on what the model
saw (it gives places in the picture; the device maps them through the
crop); otherwise on the buttons and lines it read. The first mark on
another display than the card's takes the guide there, as a ring does
(the pointer on one screen, the app on the other). They go before Ask acts
on the screen, and with the card. The server checks every mark (ids it
was shown, picture places only with a picture, at most 12 a step);
`desktop.agent.draw` turns them off. Nothing new leaves the machine for
them.

**Blip watches you write.** While you dictate, a small Blip peeks over the
top edge of the text box at the cursor, its antenna amber while the
microphone is open. It slides along as each chunk of words lands, watches
while the rest is written, hops when it is done, and ducks away. In a tall
field (a document) it peeks over the cursor's own line instead, never over
the words. It needs Ask's helper (Mac and Windows, Ask on), shows nothing
in a password field, a private window or a sensitive app, and reads only
where the cursor is, never any text. `desktop.dictation.peek` turns it off.

**Asked once, in the app.** The permission card on screen now says only "To
answer that I need to see it." A one-time card at the top of the desk, "Let
Ask see what you see.", allows the three things Ask needs: reading the
screen (Accessibility), seeing it (the Mac's Screen Recording) and looking
at it when a question needs it. Allowed there, no working screen stops to
ask; each row turns to a tick when you come back from System Settings, and
the same rows stay in Settings. The privacy policy has an Ask section that
says what is read, what is sent and when.

**Pictures answered faster.** The picture path now asks Gemini 2.5 Flash
first, through OpenRouter's lowest-latency provider, with Claude Haiku 5.5
behind it: measured on the server, the first sentence came in about 2.1 s
(2.4 s at worst) against about 4 s for the others.

### 0.3.13 — said with text selected, it rewrites the selection

Select a paragraph, say "make this bullet points" (or "shorter", "more
formal", "in Hindi"), and the paragraph is rewritten that way and put back
in its place. It used to write the instruction itself over the selection:
the selection never left this computer, so the server took what was said as
a dictation. The field read at the press (src/context/frontApp.js) now reads what is
selected too (AXSelectedText on a Mac; UI Automation's TextPattern selection
on Windows, only in a field that can be written in), and it goes with the
session's first request (`selection` on `/v1/transcribe-clean` and on the
live path's `/v1/refine`). The server rewrites it to follow what was said
and answers `replacedSelection`, joined to nothing, and the rewrite is
pasted over the selection with the selection's own leading and trailing
whitespace, so a paragraph selected with its line break keeps it. Words said
over a selection that are not an instruction replace it, as typing would.
A selection is sent whole or not at all (8,000 characters at most), never
out of a password field, a private window or a sensitive app, and only
once: a pause's later stretches are plain dictation after the rewrite. Same
request, no extra round trip. `desktop.field.selection` turns it off.

### 0.3.12 — no black sheet between pages, and Train speaks

**Train speaks, in the voice you picked.** The spoken session read its replies
with the window's built-in synthesiser — the OS's voices — and handed it the
dictation setting as a locale ("hinglish", which no synthesiser has), so on many
machines it said nothing at all. Replies are now read by the server
(`/v1/speak`, the read-aloud voice chosen in Settings, in whatever language the
reply is in) and played through Web Audio; the built-in voice is the fallback,
with a real locale (`speakLanguage`, e.g. en-IN). The desk's session opens by
saying its greeting again (the server sends it to the desk only), with the
microphone opening underneath, and the field now moves with the voice's own
level, not only when words come back. Knobs: `desktop.voice.serverTts`,
`desktop.voice.serverTtsWaitMs`, `desktop.voice.inputLevel`.


When a page took more than `desktop.screen.slowMs` (700 ms) to arrive, the
window swapped the page that was up for "Loading…" on the legacy ground, which
is black — a dark slab across the desk's paper until the next page landed. Now
the page that is up **stays up**, under a veil of its own paper colour and out
of reach, and a thin amber line runs along the top of the window until the
next one lands (`#main[data-wait]` in src/app/app.html, set by `paint()` in src/app/sdui/navigation.js).
The line's delay is a new knob, `desktop.screen.waitMs` (700 ms). The old
`desktop.screen.slowMs` only timed the black sheet, so the server now holds it
at a minute: builds before 0.3.12 stop showing the sheet without an update and
just keep the old page up until the new one lands. The first paint after
sign-in is unchanged. The server now also reads a page's
data in parallel, so the wait is shorter on every build — the new charts on
Today, Insights and Notes need no build at all.

### 0.3.11 — the pill is pulled apart and pulled home on a thread

The split pill's separation is no longer paced on a clock — it is a **damped
spring** (src/dictation/pill/pillSplit.js), so the thread between the two halves reads as a
physical thing. Coming apart, the halves ease out and the thread stretches
taut. On stop, the thread's tension **pulls both halves home**: a stiffer,
lighter-damped yank that accelerates them inward and overshoots the join a
touch, which the capsule's click-shut swallows — so it looks like the thread
snapped the pill back into one. Both ends are driven symmetrically, so it
reassembles exactly where it started. The four spring constants
(`desktop.pill.splitIn/OutStiff`, `…Damp`) are server-tunable; the old
constant-pace `desktop.pill.splitMs` is retired.

### 0.3.10 — the desk scrolls, the masthead is just the mark, Today & Insights stay fresh

Three fixes to the desk window:

- **Scrolling works again on every page.** In the desk's column layout the
  content column had no `min-height:0`, so a flex item grew to its content's
  full height and the scroll view never got a bounded box — every page was
  clipped at the window's foot with no way down. One line fixes it.
- **The masthead is the mark alone** — the "Tailzu" wordmark beside it is
  gone. (The legacy rail, old builds only, keeps its name.)
- **Today and Insights refresh like the phone.** A dictation happens in
  another app, so the window's numbers were stale until you switched tabs.
  Now the data tabs re-fetch when you return to the window or switch to them,
  and again a moment after a dictation lands — not only Today (Insights too),
  never over a live capture, throttled by `desktop.desk.refreshMs`.

### 0.3.9 — it can read the screen even when the app hides its text

0.3.8 read the window through the accessibility layer, which most apps
answer. Some — Google Docs, a PDF, Figma — draw their text as pixels and
answer nothing. 0.3.9 fills that gap: when the accessibility read comes
back empty or thin, the focused window is captured and read with on-device
OCR (macOS Vision, via the bundled tzocr helper; Windows via
Windows.Media.Ocr on the shared PowerShell). The accessibility text still
leads where it exists — it is exact; OCR only adds the lines it did not
have, and never repeats one.

The image never leaves the machine: it is read into text on the device,
and only the text joins the rest as `surroundings`, under the same
reference-only, screen-off-limits rules (no private windows, no money or
health apps, no password fields). It runs only as a fallback, is bounded
(the window at ≤1600px), time-boxed (a slow capture or OCR yields nothing
and the mic carries on), and cached per window so dictating twice into the
same window reads the picture once.

On macOS the first capture shows the system's Screen Recording prompt
once; Windows shows none. Knobs: `desktop.ocr.read` (on),
`desktop.ocr.minChars` (the thin threshold, 80), `desktop.ocr.maxSide`,
`desktop.ocr.timeoutMs`, `desktop.ocr.cacheMs`. CI builds the Vision helper
and runs both OCR engines against a known test image (scripts/nativeCheck.js). Not
yet tried in real apps on a real machine; `desktop.ocr.read` turns it off.

### 0.3.8 — it reads the screen around the field

0.3.7 knew the field; this reads what is around it. When dictation starts,
the focused window's text — the conversation being replied to, the
recipient, the subject — is gathered through the same accessibility layer
(macOS Accessibility; Windows UI Automation, a bounded walk of the window)
and sent as `surroundings`. The server treats it the way the Reply helper
treats a pasted message: read to understand this one (who "he" is, how a
name is spelled, what is being answered), never written into the field.
"yeah friday works" against a thread becomes "Friday works for me".

Where it does NOT read:
- a private or incognito window (known from its title: Incognito, InPrivate,
  Private Browsing);
- a money or health app (Chase, a bank, 1Password, a patient portal…),
  matched by name;
- a password field (already, since 0.3.7).
In those the request is marked private and the server keeps nothing off the
screen — not the surroundings, and not even the field's own prior text,
which in those apps is a balance or a card number.

The gather is bounded and time-boxed (≤1.4 s, a few hundred nodes): a slow
or empty read costs nothing but the help — the mic starts regardless. It
is one shared blob, cleaned and cut to 2000 characters from the newest
lines. Knobs: `desktop.surroundings.read` (on), `desktop.surroundings.chars`,
`desktop.surroundings.timeoutMs`. CI runs the Windows walk for real and
compiles the Mac gather (scripts/nativeCheck.js). Not yet tried in real apps on a
real machine; the knob disables it instantly if it ever misbehaves.

### 0.3.7 — it knows the field it is writing into

Screen and app awareness first. The app was known
("Chrome: Gmail"); the field never was, so the search box, the To line,
the subject and the message were all just Gmail. When dictation starts,
the field with the keyboard's focus is now read through the system's
accessibility layer (macOS Accessibility, the permission the paste already
needs; Windows UI Automation, through the PowerShell already kept open for
the app's name):

- its kind: a search box, an address bar, an email address field, a text
  field, a message box or a text area;
- its label or placeholder: "Search mail", "Subject", "Message #design";
- what is already written before the cursor, as the phone keyboards send
  it, and only when the cursor itself was read.

All three go with the dictation (`fieldKind`, `fieldLabel`, `context`), so
the server writes a search as words and a subject as a subject, and the
first stretch continues what is there. The first paste now joins that
text the way later pastes join each other: "Hello" and "how are you" is
"Hello how are you", not "Hellohow are you". A password field is never
read or described. On a Mac, Electron and Chromium apps are asked to build
their accessibility tree (AXManualAccessibility), which changes nothing
else about them. Linux reads no field yet. `desktop.field.read` turns it
off; `desktop.field.chars` and `desktop.field.timeoutMs` bound it. CI now
runs the Windows reader for real and compiles the Mac one (scripts/nativeCheck.js).

### 0.3.6 — the pill comes apart while it listens

At rest the pill is a capsule: two halves, ink and cream, and they are the
✕ and the ✓. Hover opens it around "Tap Ctrl twice to talk" with the cream
half a cap at the end. Listening, it comes apart: the halves round into the
✕ and ✓ discs on their way to the edges of the screen. Stopped, they come
home and click shut; writing, a glint runs over the shut capsule; an error
opens it around the reason with the cap gone rose. `desktop.pill.capsule`
turns it off (the slim pill with three squares), and its size is
`desktop.pill.capsuleWidth`/`capsuleHeight`.

Listening, the pill comes apart where it sits: ✕ glides out to the
left edge of the screen, ✓ to the right, and a thread the voice plucks runs
between them (slack and barely moving when you are quiet, ringing when you
talk, plucked when a pause writes a chunk). Stopped, the halves glide home
and go back into the pill, small again in its own place. The thread
replaces the bars. Only the two halves
take clicks; the thread and the screen between them stay the app's.

The pill never grows into a wide pill of dots: not to listen, and not to
write (it writes shut, small, in its own place). Once it has written it goes straight back to rest: no "✓ 12
words", since the words are already in the field. `desktop.pill.showDone` brings the
count back.

For it the pill's window now spans the screen's work area, still
transparent and click-through. `desktop.pill.split` (server) turns it off and
brings back the joined pill with its bars; `desktop.pill.splitMaxWidth` caps
the reach on an ultrawide. The thread's look and feel are knobs too
(`desktop.pill.thread*`, `desktop.pill.hand*`, `desktop.pill.splitMs`).

### 0.3.5 — a fresh install starts signed out, an update never signs out

Downloading the same version from the site and running it over the
installed one opened signed in to whoever used the PC last: electron-builder
removes the old copy as an update, which keeps app data. The installer now
reads which version is installed before it starts: nothing, or this same
version, and it forgets the account (session.json); any other version is an
update and keeps it, as "Update now" (`--updated`) always does. Settings stay
either way.

The Microsoft Store copy keeps its data in its own folder (`Tailzu Store`).
It used the site build's folder name, and Windows lets a Store app write a
folder that already exists in place, so it read the site build's sign-in and
left its own behind on uninstall. Its first launch in the new folder brings
over what it kept in the old one, so updating from 0.3.4 stays signed in.

### 0.2.2 — the network shows

The neural network was drawn behind the desk's page colour, so the live
training screen was plain black. The page colour now sits under it. Builds
from this one declare `DeskField`, and the server puts the network on the
Train page only for them. Error toasts say the error, not `$event`.

Dictation: only the written text is ever pasted, never the raw transcript,
and in the account's own voice (no tone is sent; the server uses the
account's, as it does for the phone). A pause writes a paragraph, not a
phrase: short dictations are written whole when they stop. Nothing without
a voice in it is uploaded — the meter reads every sample and tells a voice
from a breath, a keyboard, a fan or a hum (src/shared/speechMeter.js) — so silence no
longer comes back as "Thank you.". Stretches go one after another, each with
exactly what was written before it, and join with one space or none as the
script and punctuation want (the server's `joinWithSpace`, or src/dictation/pasteJoin.js).
Each request gets a fresh token, and a refused one is renewed and resent. A
live dictation sends the second engine's reading to the refine step; a
failed refine is said as a failure, not pasted raw.

The pill: its hint shows on hover from the first launch (it was dropped
while the page loaded), it follows the screens when a monitor, the scaling
or the taskbar changes and after sleep, it comes back from a crashed page,
and no state can leave it stuck on "writing" (a stop always settles). The
paste helper on Windows opens no console window that could take the
keyboard, and the caption overlay no longer activates the app on macOS.

Publishing now sends the version with each installer; every older install
on that OS sees an update card in its window.

Updates install from the window: "Update now" downloads the new build, checks
its SHA-512, swaps it in and restarts (see Updates above).

Live dictation writes from the whole recording: the stream only draws the
captions, and on stop the audio goes through /v1/transcribe-clean like every
other dictation (no doubled sentences, no rough stream text). The pill and the
caption overlay sit at the screen-saver level and reclaim the top while a
dictation runs, so no app can cover them.

Opening the window no longer flashes the old rail on black: the window stays
hidden until its first frame is drawn, on the desk's own sheet, and the page
keeps the shell hidden until the server has said which look to wear.

### 0.2.0 — the desk and the pill

The window is Tailzu's own desk: a masthead with Today, Insights, Words,
Voices and Train, and Settings and Plan behind the gear. The pill sits at the
foot of the screen while you talk. Both are drawn from the server, so after
this one install every change to them is a backend deploy. An older install
keeps the phone screens it had until it updates.

Until then the server tells installed builds about a release. Bump `version` in
`package.json` before `npm run dist` (every build reports it as
`appVersion` in its bootstrap), publish, then set the flag from the control
console:

```
desktop.update = { "latest": "0.1.2", "min": "", "url": "https://x0bot.com/download", "notes": "" }
```

- A build older than `latest` gets one notification per version, and a click
  on it opens `url`.
- A build older than `min` is told on every launch that it is no longer
  supported. Raise `min` only when an old build would actually break against
  the backend — it is the loud one.
