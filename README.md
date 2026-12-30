# Tailzu Desktop

Voice dictation for the desktop — press a hotkey (or hold a key), talk, and the
cleaned-up text is pasted wherever your cursor is. Same product as the mobile
app, but on desktop **none of the iOS keyboard walls exist**: we record the mic
directly and paste into any app. No extension sandbox, no App Store, no build
limits.

It reuses the existing Tailzu backend — `/v1/transcribe-clean` for one-shot
dictations, `/v1/transcribe-stream` + the per-tone `/v1/refine/*` routes for
live mode.

## How it works

```
hotkey / hold-key → record mic ─┬─ batch: POST /v1/transcribe-clean
                                └─ live:  WS /v1/transcribe-stream (+ overlay captions)
        → cleaned text → clipboard → paste keystroke into the focused app
          → the person's own copied text put back on the clipboard
```

Where everything lives, and how the parts connect: [archi.md](archi.md).

- **src/main/main.js** — tray app, global hotkey, hold-to-talk hook, tone menu,
  caption overlay, clipboard + paste, config.
- **src/dictation/recorder/** — hidden window: batch (MediaRecorder→webm)
  and live (WebAudio→16 kHz PCM→WebSocket) capture paths.
- **src/dictation/overlay/** — the floating live-caption strip.
- **src/dictation/pill/** — the dictation pill at the foot of the screen. In
  the Bots look, Blip (**src/shared/blip.js** `createPerformer`) stands in it
  and shows each moment with his own body (`desktop.pill.blip`).
- **src/shared/speechMeter.js** — tells a voice from a breath, a keyboard or a
  hum, so a pause writes only speech and silence is never uploaded (node --test).
- **src/dictation/pasteJoin.js** — the space (or none) between two pasted stretches.
- **src/app/app.html** + **src/app/sdui/** — the app window, drawn from the
  server's screens.
  - The onboarding is two node types the server sends (`OnboardStage`,
    `BlipSpot`) and one friend who is not a node: **src/shared/blip.js**
    `createWalker` draws Blip on `#blipStage`, over both the sign-in gate and
    the app, and walks him to wherever the step on show says he stands. Only
    the steps' content glides; he, the bar and his bubble stay put
    (`html[data-onboard]` is that hold). Its two faces are bundled
    (`assets/fonts`): the window's policy loads fonts from its own files only.
- **Ask** — tap Alt twice and ask about the app in front:
  - **src/agent/ask.js** wires it in the main process: the question's
    microphone, the guide's window, the agent's hands.
  - **src/agent/run/agent.js** is the run loop. It reads the screen through the
    driver, asks `POST /v1/agent`, points, says, and acts. It asks first before
    anything that sends, deletes or pays (node --test). **src/agent/resolver.js**
    matches a question to the screen on the device, for the instant answers.
  - **src/agent/driver/driver.js** picks **axDriver.js** + `native/tzax.swift`
    on a Mac (the accessibility tree) or **uiaDriver.js** on Windows (UI
    Automation). Each is a warm helper speaking JSON lines.
  - **src/agent/guide/** + **src/shared/blip.js** draw the card, the ring on
    the target, the thread from the pill, the marks Ask draws while it
    explains, and Blip, the one-eyed dotted presenter, peeking over the card
    and pointing. The pill parts for the thread.
  - `guide.html?demo` is a review page.

Every page carries a Content-Security-Policy that runs only the app's own
script files, which is why no page has an inline script
(src/app/neuralField.html's one is allowed by hash, written by
scripts/gen-field.js).
- **src/runner/** — Tailzu Code on this computer: the person's own computer as
  a runner for Xode's live sessions (see the section of that name).
- **src/main/preload.js** — the tiny IPC bridge.
- **knobs.js** — the server's values for everything above (see below).

## Run it (dev)

```
npm install
npm run icon          # generate the tray icons (one-time; the app icons are the visor icon, rounded, committed: `python3 scripts/gen-app-icon.py`)
cp config.example.json config.json   # optional — only baseUrl is needed
npm start
```

## config.json

Every key is optional. A key you leave out takes the **server's** default (the
knob named in brackets, sent in the bootstrap); a key you write wins over it.
So the example config carries only `baseUrl` — copying more of this table into
it would pin those values against anything the server later changes.

| key | meaning |
| --- | --- |
| `baseUrl` | your backend, e.g. `https://api.x0bot.com` (a config that still says `https://api.tailzu.space`, the old default, is read as this) — https, or http to `localhost` only: the account's token rides on every request |
| `language` | `auto` or a code like `en` / `hi` / `es` (`desktop.language.default`) |
| `hotkey` | toggle accelerator (`desktop.hotkey.default`, `CommandOrControl+Shift+Space`); if it is taken, `desktop.hotkey.fallbacks` are tried in order |
| `tone` | `none` / `formal` / `casual` / `very-casual` / `excited` (`desktop.tone.default`): only what the tray shows signed out. Dictation writes in the account's voice; the tray's Tone menu changes the account's tone |
| `live` | `true` → live captions while dictating (`desktop.live.default`) |
| `pauseFlush` | `false` → a pause no longer writes out what was said so far (`desktop.pauseFlush.default`) |
| `hold` | `true` → hold-to-talk on `holdKey` (`desktop.hold.default`; needs uiohook-napi) |
| `holdKey` | key name for hold-to-talk, e.g. `F9` (`desktop.hold.key`) |
| `tap` / `tapKeys` | double-tap to dictate, on `["Ctrl", "Alt"]` (`desktop.tap.default`, `desktop.tap.keys`); with the one key, `tap` is whether a quick tap keeps it listening |
| `oneKey` | the one key: Mac `rightCommand`, `fn`, `rightOption`; Windows `rightCtrl`, `rightAlt`; Linux `rightCtrl`, `rightAlt`, `rightSuper`. Default Right ⌘ on a new Mac (a Mac that already ran keeps Fn), Right Ctrl on Windows and Linux (`desktop.oneKey.default.mac` / `.windows` / `.linux`). A Linux Wayland session keeps the keys above (a key hook hears only X11 windows there). On Linux no text box can be read, so the words are typed as they come unless they say where they go. `"off"` → the keys above. Set from Keylessbord's settings in the window |
| `autoStart` | the installed app starts with the computer, no window, only Blip on the screen: on for whoever never said (`desktop.autoStart.on`), off for good once turned off here, in the tray or Settings, or in the computer's own startup apps (`src/main/loginStart.js`; how each start went is in `start.log`, beside this file) |
| `runnerImage` | the Docker image for "Run in a container" (default `node:22-bookworm`; it needs `bash`) |
| `runnerName` | the name this computer is listed under for Xode (default: the computer's name) |

There is no `token` any more. Signed out, nothing is sent with an
Authorization header; dictation needs a signed-in account.

For the **installed** app, config lives in the per-user data dir (Windows:
`%APPDATA%\tailzu-desktop\config.json`) — use the tray's "Edit config…" to open
it. The dev `config.json` (in this repo's root) is git-ignored and never packaged.

## Use it

Dictation needs an account, the same as on the phones — open the window from
the tray and sign in. The hotkey answers a signed-out machine by opening that
window rather than recording into a history no account owns.

- **The one key** (Mac, Windows, and Linux under X11): hold it to talk, let go to finish; a quick
  tap keeps it listening until it is tapped again. What was said goes where it
  is meant (src/dictation/routing.js, router.js): typed into the text box in focus; Ask for
  "Tailzu, …", a question about the screen, or a question with no text box in
  front; meeting notes for "take notes" / "stop notes" (and "notes lo", "नोट्स
  बंद करो"); a bot for a bot's task (the backend's `/v1/shell/route` picks which,
  `/v1/shell/ask` sends it). The pill says where it went, with one tap for the
  other choice ("Typed · Ask instead", "Sent to Plan Ease · Type it instead").
  With the server's brain on (`desktop.route.brain`, `POST /v1/ask/decide`),
  the words are held to the stop and the server says what they were, in any
  language: typed, a message to send, a task, an answer, a routine, notes or a
  bot (a money app never goes to it, nor a private window while
  `desktop.agent.privateWindows` is off; slow or down, the
  word lists decide). A message or task asked for in so many words, with no
  money and nothing deleted, is not asked about again at its ordinary steps.
  "In so many words" is decided here: the person's own words (typed, or the
  live caption) must start with a command verb (`desktop.agent.doWords`) and
  not be a question; the server's "do" alone, or its transcript on a step that
  carried page text, never waives the yes.
  A permission Ask needs and the setup card has not given (using the apps,
  seeing the screen) is asked for at that turn, never before. On Linux no text
  box can be read, so the words are typed as they come unless they say where
  they go. Esc throws a dictation away (`desktop.pill.escCancels`).
  Fn is watched by `native/tzkey.swift` (`npm run tzkey`); the others by the key
  hook. A key that cannot be bound falls back to the toggle hotkey, said once.
- **"Add this"** (`src/dictation/addThis.js`, on while the server sends
  `desktop.plan.addThis`): said with an email, a page or a selection in front
  ("add this", "remind me about this on Friday", "isko plan mein daal do"), and
  going to Plan Ease, the words carry what they point at: the selection, else the
  page's readable text, else the visible window's. They go to Plan Ease's one box
  (`POST /v1/botsapp/bots/plan/box` with `seen`), which adds the item or makes a
  card of the things in it; the pill then says "Added to Plan Ease · Undo", and a
  notification says what was added (a click opens it). Words that point at nothing
  on the screen ("remind me to call Mom this evening") carry nothing, and a
  sensitive app or a private window is never read for it.
- **Plan Ease's reminders and day notes** (`src/main/notices.js`, on while the
  server sends `desktop.notices.enabled`): while the computer is in use, they come
  here as its own notifications, and the phone's copy comes without a sound. A
  click opens the Plan page; on a Mac their buttons (Done, Later, Move it, Keep…)
  answer them where they are. The computer says how long since it was last used
  on its own `/v1/live` socket, and "away" when it locks or sleeps, so the phone
  rings instead.
- **Talk mode** (the one key tapped twice, `desktop.talk.enabled`): a conversation
  with Blip. The microphone opens, a pause ends the turn, the words go to
  `POST /v1/talk`, and the answer is shown in the pill and said as it streams;
  then the microphone opens again. Holding the key takes the turn at once (what
  Blip is saying stops); a tap, Esc, a press on the pill, `desktop.talk.quietMs`
  of silence after an answer or `desktop.talk.maxMs` ends it. An answer can hand
  off to Ask, type into the box in front, save a routine, start or stop notes,
  or send to a bot. A money app sends no screen content. A private window sends
  it as any other, marked `privateWindow` so the server keeps nothing of the
  turn; with `desktop.agent.privateWindows` off it sends none (src/dictation/talk.js).
- **The bot on X0's screen** (Home's Ask, a space): with X0 in front on a screen
  whose bot listens, the one key is his. Held, he listens while it is down and
  the words go to him at the release; tapped, he listens until the first pause
  or the next tap; tapped twice, it is a voice chat with him, turn after turn,
  even with talk mode off. A double-click on him does the same as two taps. He
  shows only the words he hears; a tap on him or Esc stops him and drops what
  he heard of the turn; X0 leaving the front ends it. Nothing is typed and the
  pill stays out of it (the tray's dot still turns amber). With a text field of
  the page in focus (not his own box), the key types into it as it always did;
  with X0 not in front, the pill works as always (src/dictation/windowVoice.js,
  src/app/sdui/listen.js; `desktop.window.voice`, `desktop.window.pauseEndMs`).
- **Toggle** (a Linux Wayland session, or `oneKey: "off"`): press the hotkey → speak → press again.
- **Hold-to-talk** (`hold: true`, without the one key): hold `holdKey` while speaking, release to finish.
- **Live captions** (`live: true`): a caption strip shows your words as you
  talk; the final polished text pastes when you stop. Captions are display-only —
  partial text is never typed into your target app.
- **Tone**: pick in the tray menu; applied to every dictation.
- **Select and say**: select text, start dictating, say what to do with it
  ("bullet points", "shorter", "in Hindi"). The selection is rewritten in place.
- **Ask** (tap **Alt twice**, or the tray): say something about the app in
  front. Alt twice asks with the one key on as well (`src/dictation/askPair.js`,
  `desktop.agent.pairWithOneKey`): the one key's own keycode is never half of
  the pair, so with Right Alt as the one key it is Left Alt twice.
  - **Show**: "where's export?", "how do I turn on captions?". The guide rings
    the thing and Blip points at it.
  - **Explain**: "what does this error mean?". The guide answers on its card
    and out loud.
  - **Opening**: "open VS Code", "launch Word", "go to YouTube". An app is
    tried by the name said and the names it is installed as
    (`src/agent/run/apps.js`); with no app called that, a known site's home
    page opens in the browser. Opening asks for nothing
    (`desktop.agent.confirmOpen` brings the card back), unless the app's own
    name uninstalls, deletes or pays.
  - **Answered out loud**: when a Do it card or a connected app's card is up,
    the microphone opens once it has been said, for one short answer:
    "yes", "do it", "haan" is Do it, "no", "not now", "nahi" is no, "change
    it" is Edit. Anything else leaves the card for its buttons. Not on a
    sign-in card, a muted conversation or during a dictation
    (`desktop.agent.voiceConfirm`, `voiceConfirmMs`; `src/agent/voiceAnswer.js`).
  - **Several actions a step**: the app asks for batches (capability
    `ActionBatch`, `desktop.agent.batch`): the server may send fills and
    typing, then one press, in one answer (`more` on the action event). Each
    is checked and asked about on its own, its target found again by role
    and label on the screen as it is by then; the batch stops at the first
    that is not there.
  - **Small jobs**: "open #design and tell them the mockups are ready". It does
    them step by step and stops before anything risky with **Do it / Not
    now** (or tap Alt twice). Esc or the card's ✕ stops it. A longer job
    (a plan of several steps) ticks its steps off on the card and may run to
    `desktop.agent.jobMaxSteps` steps and `jobDeadlineMs`; a password, code or
    card details is handed back with **Your turn** (Continue / Stop), and
    nothing is typed for you. A question back waits on the card ("Hold
    {key} to answer") until the one key, or Alt twice, is pressed
    (`desktop.agent.askOpensMic` opens the microphone at once instead).
  - **A conversation** (`desktop.agent.thread`, on): once an answer has been
    said the microphone opens again and the next question is answered in the
    same card, a chat that grows up to `desktop.guide.threadMaxH` (0.7 of the
    work area) and then scrolls. Alt twice, Esc or the card's ✕ turns Ask
    off; nobody speaking for `desktop.agent.threadIdleMs` (2 min) ends it
    too. The card's microphone button, or `desktop.agent.muteHotkey`
    (Alt+M, held only while a conversation is up), mutes it: the
    microphone stays closed, and nothing times out, until unmuted. A
    dictation pauses it; a refusal (a sensitive app) ends it.
  - **Instant**: the question streams as it is said, and a plain "where's
    X" is matched on the device (`src/agent/resolver.js`) and ringed before the
    question ends, with no Ask request. Its words still come from the
    server's live transcription, as every question's do.
  - **Pictures**: "what's this graph saying?", "solve this". The window is
    also read from its pixels on the device (the system's own OCR), and a
    question about something drawn sends one cropped picture, to Tailzu and
    the AI providers it answers with. **On by default, for every app**
    ("look at the screen when it's needed", `askPicturesAlwaysAll` in the
    local state: absent is on, only `false` is off); it is said in the
    privacy policy (x0bot.com/privacy section 10), not asked. The tray's
    *Pictures sent without asking › Ask again for all of them* turns it off,
    and then a card asks **Allow once / Always for this app / Not now**
    before each picture. Always is offered for an app, never for a browser
    tab, whose name is the page's own title; the tray lists the apps said
    Always to and asks again for any of them. Signing out puts pictures back
    to the default (on) for whoever signs in next. `desktop.agent.pictures:
    never` turns pictures off, whatever is kept here.
  - **Clips**: "what's happening in this video?", or "what's this?" while
    VLC, QuickTime, YouTube, Netflix… is in front (`src/agent/run/video.js`;
    the players are `desktop.agent.videoApps`). Instead of one picture, the
    window is recorded for `desktop.agent.videoSeconds` (6) at most
    `desktop.agent.videoMaxSide` (960) pixels and `desktop.agent.videoFps`
    (4) frames a second, with the computer's own sound where it can be heard
    (Windows loopback, macOS audiotap unless a note is being taken, Linux's
    output monitor) and never the microphone (`src/agent/watch/`). The card
    says "Watching…" while it records. The same say-so as a picture, never
    from a sensitive app or a private window; over
    `desktop.agent.videoMaxBytes` (8 MB) the still picture goes instead.
    `desktop.agent.video: false` turns clips off.
  - **Out of the pill**: the card grows out of the pill on a thread, stays
    tied to it while it is up, and folds back into it at the end.
  - **Drawing**: while it explains, it circles, underlines, numbers and
    draws arrows on the screen or on the picture, labelled in handwriting.
  - **Peek**: while you dictate, a small Blip peeks over the text box at the
    cursor (`desktop.dictation.peek`).
  - **One-time setup**: the setup card (`DeskAskSetup`) is drawn where the
    server sends it, today only Keylessbord's first-run steps (the Mac's
    Accessibility row). There is no Ask setup card or folders row in
    Settings any more: Ask's file operations work in Downloads, Desktop and
    Documents where the system really keeps them (a Desktop moved into
    OneDrive, iCloud's), plus Pictures, Videos and Music while
    `desktop.files.moreFolders` is on, and everywhere else that is theirs
    while `desktop.files.everywhere` is on: the rest of the home folder as
    "Home" and the other drives ("Drive D", an external disk's name), never
    their system, Library, AppData, hidden or app folders, nor this app's own. A find is loose and ranked ("my resume"
    finds `CV_2025.pdf`, a slip like "reciept" still matches, folders count);
    a move, copy or Trash still picks files by every word.
  - **Connected apps** (when the server has them on): Settings lists the
    apps (state, Connect, how far it may go: Can look / Can draft / Can send,
    Disconnect) and a Tasks tab lists what was done (Waiting for you /
    Running / Done). Both are pages the server builds; the window adds only
    the `connector.connect` action, which asks `POST /v1/connectors/:id/connect`
    and opens the sign-in page it answers with. When a do-run reaches a
    change in one of those apps, the stream's `approve` event carries the
    server's own confirm card (its words, its Approve / Edit / Not now, the
    route each calls). The guide draws it as sent, and the button's route is
    called through `authorizedFetch` (src/agent/run/agent.js `approve`, src/agent/ask.js `call`: a
    task's own approve or deny, nothing else). Alt twice is Approve, on the
    same `desktop.agent.confirmTapMs` wait as any confirm card; Edit says no
    to that one and asks what to change; no answer leaves it waiting in
    Tasks. `desktop.agent.approveCallMs` bounds the call.
  - **Mostly text**: what leaves the machine is a text list of the screen's
    buttons, fields and OCR'd lines (roles, labels, short values, a rough
    position), the question's audio on the live stream, plus that one
    picture when allowed. No frames or window titles, and nothing from a
    sensitive app. A private (incognito) window is read and acted in like any
    other when you ask there, and every step says `privateWindow: true`, so
    the server remembers nothing of it; `desktop.agent.privateWindows` off
    refuses one as before.
  - **Knobs**: `desktop.agent.*` and `desktop.guide.*`; off with
    `desktop.agent.enabled`. While Ask is on, Alt twice asks instead of
    dictating. Ctrl twice dictates.

### Your phone on this computer

The tray's **Your phone on this computer** opens a window with the phone's
screen, worked from here: click to tap, drag to swipe, the wheel to scroll,
the keyboard to type, right click for Back. Ctrl or Cmd+C copies from the
phone, Ctrl or Cmd+V pastes into it. Ctrl or Cmd with a drag pinches.

- **Android, on Windows, Mac or Linux**: with a cable (USB debugging on), or
  over Wi-Fi on Android 11 or later (a code to scan). The first time, X0 asks
  to fetch Google's phone tool, about 10 MB, from Google. Nothing is installed
  on the phone. No sound comes across.
- **iPhone, on a Mac**: the window opens Apple's own iPhone Mirroring (macOS 15
  and iOS 18 or later, the same Apple Account, not offered in the EU), and Ask
  can work in it by looking.
- **iPhone, on Windows**: not yet.
- **What X0 reads**: nothing, until you ask something with the window in front.
  Then Ask sees it as it sees any window, except while a money, health or
  password app is open on an Android phone. X0 can't tell which app an iPhone
  has open, so that rule does not cover it.
- **Knobs**: `desktop.phone.*` (`enabled`, `maxSize`, `bitRate`, `fps`, every
  word); off with `desktop.phone.enabled`.

### Your TV from this computer

The tray's **TV remote** finds the TVs on the network and is their remote:
arrows and OK, back, home, play, volume, apps, and typing on the TV from the
keyboard. The keyboard works it too: arrows, Enter, Esc for back, space to play
or pause, + and - for the volume, M to mute, H for home.

- **Which TVs**: Google TV and Android TV (a six-letter code on the TV, once),
  Samsung from 2016 and LG with webOS (choose Allow on the TV, once). Not Roku,
  Fire TV or Apple TV: `docs/third-party/tv.md` says why.
- **By asking**: "turn the TV down", "open YouTube on the TV", "tv band kar do".
  Asked on the phone, the same words are done by the linked computer, which has
  to be on.
- **Turning it on** works while the TV keeps its network awake. Some can't be
  woken over Wi-Fi.
- **Where it goes**: straight to the TV on the home network, never to a server.
  The key each TV gave this computer is kept sealed in `tvs.json`.
- **Knobs**: `desktop.tv.*` (`enabled`, `shown` for the app buttons, `apps` for
  more of them, every word); off with `desktop.tv.enabled`, and only Ask's part
  with `desktop.agent.tv`.

## Tailzu Code on this computer

Xode works on a project's code and needs somewhere to run commands (tests,
builds, installs). Its first choice is the person's own computer: free, and fast,
because nothing waits for a cloud computer to start. This
app speaks the backend's runner protocol for that
(`TAILZU-BACKEND/docs/desktop-runner-session.md`; the code is `src/runner/`).

**The switch is on by default**: this computer is present for Xode (said in the
privacy policy, x0bot.com/privacy section 10), but **no project's command runs here
until the person allows that project** (below). An install that kept the old default (off) is turned on
once (the runner's state gets `defaultOnV1`); after that the person's choice stands
(tray: *Use this computer for Xode*, on or off at once; *Xode activity…* opens the
runner's own window, which has the same switch). Signing out puts it back to the
default for whoever signs in next. Nothing goes online while signed out.
While it is on and the app is running, one WebSocket stays open to the jobs Worker, so
the router knows this computer is here. That costs one small text frame every 30
seconds and nothing else; reconnects wait 1, 2, 4 … 60 seconds with a little jitter,
each with a new one-use ticket (`POST /v1/code/runner/ticket`).

**Which projects.** Only the ones the person allowed on this computer; none by
default (`src/runner/allow.js`). The first time the server offers a job for a project
nobody answered about, the job is declined (`project_not_allowed`), nothing is fetched
or run, and a notification says *Xode wants to run commands for <project> on this
computer*; a click opens the runner's window, where that project waits at the top
(*wants to run*) with **Allow** and **Don't allow**. It is asked once per run of the app,
and the project is left out of the list the server is told until the person answers. The
answer is kept per project (the runner's state, `projects`): an allowed project runs from
then on with nothing asked; a refused one is never run here and is left out of the list.
Every project the account has is listed in the window with its state, so one can also be
allowed before it ever asks. Signing out forgets the answers. The terminal (`xode`) is the
person starting it in a project's folder, so it offers that one project and no other
(`onlyProject`; `--no-runner` turns it off).

**The code.** `<userData>/workspaces/<projectId>`, a git repository kept from job to
job: the first job fetches the commit (shallow), later ones only what changed (nothing
when the commit is already there), and `node_modules` and other untracked files stay.
The token for it is the server's read-only one for that one repository; it goes to
git in that process's environment as an HTTP header, and is in no file, config or
command line. A project connected by sign-in comes as a one-time download link
instead. Workspaces unused for 30 days are removed.

**What a command gets.** A shell in the workspace with a *scrubbed* environment: `PATH`
(the person's own login PATH, read once from their shell), `HOME`, `LANG`, the temp
folder and the npm, pip and cargo caches, and nothing else of the app's own
environment, so no token or cloud credential. `HOME` is a private folder inside the
app's data (`<userData>/runner/home`), where the caches live, not the person's. Each
command gets the time the step has left (a timeout kills its whole process group, exit
124); output is streamed a line at a time with secrets replaced, with a cap on how much
is sent (a head and a tail; the rest is said to be left out); the exit code is reported.
Unlike the GitHub runner it uses `bash -c`, not `bash -lc` (the login PATH is given
instead), and on Windows `bash` if Git for Windows has put one on the PATH, else `cmd.exe`.

**What it refuses**, with a clear reason, before running anything (every command of a
request is read first; a refusal is `done` with exit code 126):

- paths for file operations that leave the workspace (`..`, absolute, through a link)
- `sudo`, `doas`, `su`, `pkexec`, `runas`
- writes to a home directory's dotfiles or settings folders (`~/.bashrc`, `~/.ssh`,
  `Library`, `AppData`), anywhere else in the person's own home outside the workspace,
  and system folders (`/etc`, `/usr`, `C:\Windows`, ...)
- `rm -rf` (or `find -delete`, `chmod -R`) of `/`, a home folder, `..`, or a parent of the workspace
- naming places where keys live (`~/.aws`, `~/.npmrc`, browser profiles and keyrings, the
  app's own data folder and sign-in file, ...), also through a glob the shell would expand
  there (`/Users/*/.ssh`, `~/.s?h`), a variable (`D=~/.ssh; cat $D/id_rsa`) or an
  interpreter's inline program (`python3 -c "open('/Users/a/.ssh/id_rsa')"`)
- the keychain and credential-store tools (`security`, `secret-tool`, `cmdkey`, `pass`, `op`, ...)
- `curl` or `wget` piped to a shell (`| sh`, `bash <(curl ...)`, `eval "$(curl ...)"`)
- publishing and deploying: `npm publish`, `cargo publish`, `twine upload`, `docker push`,
  `terraform apply`, `vercel deploy`, ... and `git push`, which would fail anyway (the
  server never sends a write token)
- installing software for the whole computer (`apt`, `brew`, `npm -g`, `pip --user`)

This is a guard against mistakes, and against a repository that talks the agent into
one, not a sandbox: a shell can say the same thing many ways, and a command on the host
runs as the person. What keeps the person in control is the per-project consent above;
the wall is the next part.

**Run in a container (Docker).** Until the person chooses in the window, a job runs in a
container whenever Docker is running on this computer, and on the computer itself only
when it is not (the window then says commands run *on this computer itself, as you*).
Once the person turns *Run in a container* on or off (`containerChosen` in the runner's
state), that stands. In a container each command runs in a throwaway container instead: `docker run --rm --init`, the workspace
mounted at `/workspace` (the only part of this computer a command can change), the tool
caches in a folder mounted at `/cache`, all capabilities dropped, `no-new-privileges`, run
as the person's own user, the image `node:22-bookworm` unless `runnerImage` in
`config.json` says another (it needs `bash`), and an environment of exactly what the
command is given: nothing of the app's. The first command pulls the image, which takes a
while. A dev server's one port is published on `127.0.0.1` only. It **fails closed**:
if Docker is not installed or not running, the job is declined and a notification says
why; it never falls back to running on the computer itself. Git (fetching the code) is
still run by the app on the computer, since it holds the token.

**The preview.** For the design round the bot may ask for the project's dev server:
started on `127.0.0.1` with `PORT`, `HOST` and `BROWSER=none`, its port found from what
it prints, and the room's requests passed to it over the session's own socket (never a
WebSocket upgrade, never anywhere but `127.0.0.1` / `::1`, at most 1 MB in and 10 MB out).
It is killed, with everything it started, when the room says, when a command needs the
checkout, and when the session ends.

**Standing down.** Paused (the socket closed, nothing running) while on battery below 20%
(back at 25%) or in a low-power mode: macOS `pmset`, Linux sysfs and power-profiles-daemon,
Windows WMI for the battery (Battery Saver is not read). Where it cannot tell it never pauses.
A job already running is finished.

**Seeing and stopping it.** The tray says *Tailzu is working on <project>* with a **Stop**,
which kills what is running, tells the room, reports the step stopped and turns this off
until the person turns it on again. The window lists the last commands with time, project,
exit code and duration. Every command also goes into an audit log under
`<userData>/runner/audit`, one JSON line per event, a file a day, 7 days kept, owner-only.

**Nothing is left behind.** Every process started is in a process group of its own and
is killed when the session closes, on Stop, when the app quits, when the process exits
or an uncaught error ends it, and, through a small watchdog process, when the app is
killed outright (it holds a pipe to the app and kills the groups when it closes).

Tests: `node --test src/runner/*.test.js` (a fake Worker and room over real sockets, real bash
and git; a local bare repository stands in for GitHub; the battery source is stubbed).

## What comes from the backend

Everything the window draws, and now everything around it. Screens are the same
catalog JSON the phones render. The theme, the typography and the sign-in art
come from the same keys the phones read. The gate's copy, the rail, the tray
menu and every notification come from `flags["desktop.shell"]`, sent only to a
client that reports `device.formFactor: "desktop"`.

**And everything else the app would otherwise decide itself is a knob.**
`knobs.js` is the desktop's copy of the phones' `app/src/sdui/knobs.ts`:
`txt(key, fallback)` reads `bootstrap.labels`, and `num` / `bool` / `str` /
`color` / `list` / `obj` read `bootstrap.flags`. The literal next to each key is
the value that used to be hardcoded, kept only for a launch that has never
reached the server. `tools/knobs/extract.mjs` (in TAILZU-FRONTEND) scans this repo's `*.js`
and `*.html` for those calls, and the backend sends every key it finds, so each is
visible and changeable from the control console. Keys are named
`desktop.<area>.<name>` — hotkey fallbacks, tap timings, recorder thresholds,
window sizes, notification copy, the overlay's look, the window's toasts.

The main process fetches the bootstrap itself — at launch, including a hidden
login-item start, and every `desktop.bootstrap.refreshMs` — as
`{ platform: "web", appVersion, device: { formFactor: "desktop", os } }` with
the account's bearer when signed in. The answer is cached in `bootstrap.json`
in the user-data folder and read before anything else at startup, so the second
launch opens with the server's values, offline or not. The app window also hands
over every bootstrap it receives, and the main process relays the knobs to the
recorder and the caption overlay.

The neural field is the one drawing that ships as a file rather than as JSON:
it is ~400 lines of canvas the phones build at runtime and this window loads in
an iframe. `npm run field` regenerates it from the app's own source, so the two
cannot drift silently. What the phones bake in from the node's props travels in
the iframe's query string: `alpha` and `growth` on their own (they retune the
field in place), and every other prop the server sends as one `cfg` JSON
parameter laid over the baked geometry.

So a wording or tuning change is a backend deploy and a cache bump — no
installer. This matters more here than on the phones: there is no OTA channel on
desktop, and a release is a download the user has to notice, accept past
SmartScreen, and run.

### Quota and updates

- **Out of words.** When the bootstrap says `quota.exceeded`, the hotkey does
  not open the mic: the window opens on `quota.screenId` (the paywall) and a
  notification says why (`desktop.notify.wordsOut`).
- **Updates.** `flags["desktop.update"] = { latest, min, url, notes }`. Below
  `min`, every launch says the build is no longer supported
  (`desktop.notify.updateRequired`); below `latest`, it says once per version
  that an update is out (`desktop.notify.updateAvailable`). Clicking either
  opens `url`.

## Permissions (one-time)

- **Microphone** — granted on first record. The app holds it for its own page,
  so the only gate left is the OS one: Windows **Settings → Privacy & security
  → Microphone**, macOS its own prompt. A blocked mic names the panel to open.
- **macOS auto-paste** — enable Tailzu under **System Settings → Privacy &
  Security → Accessibility** (without it, text is still on the clipboard).
  **Ask** needs the same permission to read and press the app's buttons,
  and **Screen Recording** to read text drawn as pixels and to send a
  picture (it works without it, from the accessibility text alone; a
  question that needs the picture says so, with a button to that page).
- **macOS hold-to-talk** — the key hook also needs **Input Monitoring**.
- **Linux (X11)** — auto-paste needs `xdotool`.

## Build installers (PC build)

```
npm install
npm run icon
npm run dist:win      # Windows: dist/Tailzu-Setup.exe (NSIS, one-click)
npm run dist:mac      # macOS:  dist/Tailzu.dmg (needs a Mac)
npm run dist          # current OS
```

Output lands in `dist/`. Windows builds are local + free — no cloud
service, no store review. Notes:

- The installer is **unsigned**, so Windows SmartScreen shows "Windows protected
  your PC" — click **More info → Run anyway**. Code-signing certificates remove
  that later.
- The installed app starts **signed out** — open the tray → "Open Tailzu" and
  sign in with the same account as the phone. Only `baseUrl` needs to be in
  config.json, and a packaged build already carries the right one.
- macOS `.dmg` must be built on a Mac (electron-builder can't cross-build mac
  from Windows). Notarization is a later step for public distribution.

## Roadmap (not in this MVP)

- Settings UI (replacing config.json)
- Auto-update (electron-updater) — until then the server announces updates
  through `desktop.update`
- Word-replay / history browser backed by /v1/history
