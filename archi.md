# X0 Bot desktop: architecture

X0 Bot for Windows, macOS (and a Linux AppImage) is an Electron app in plain
JavaScript, with no bundler. It does five things:

- **Dictation on one key.** Hold the key (Right ⌘ on a Mac, Fn on one that
  already had it; Right Ctrl on Windows and Linux), talk, let go: the words are
  cleaned by the server and pasted into the text box in front, or sent to Ask,
  to meeting notes, to a routine or to a bot, whichever was meant. Tapped
  twice, it is talk mode: a spoken conversation with Blip, turn after turn.
  With X0 in front on a screen whose bot listens (Home's Ask, a space), the
  key is that bot's: held, tapped or tapped twice, he hears it and nothing is
  typed (src/dictation/windowVoice.js).
- **Ask, the on-screen agent.** A question about the app in front: the guide
  rings the thing, explains it, or does a small job, asking first before
  anything that sends, deletes or pays. A sensitive app (money, health,
  passwords: `frontApp.looksSensitive`) is never read, and a password field
  never is. A private (incognito) window is read and acted in like any other
  when the person calls X0 there, and every request from it carries
  `privateWindow: true` so the server keeps nothing of it; the server can turn
  that off (`desktop.agent.privateWindows`), and one is then refused as a
  sensitive app is (`frontApp.offLimits`, `privateField`).
- **Plan Ease on this computer.** Plan Ease's reminders and day notes come as
  this computer's own notifications while the person is at it (the phone's copy
  then comes without a sound), with their buttons on a Mac (src/main/notices.js).
  "Add this" said with an email, a page or a selection in front carries what is
  there to Plan Ease with the words (src/dictation/addThis.js).
- **Meeting notes.** A hidden recorder hears the microphone and, on a Mac, the
  computer's sound, and uploads it in stretches for the server to organise.
  Stop closes the microphone at once and sends what is left after; a save that
  never ends is given up after `desktop.notes.saveMaxMs` (15 min). The Notes
  page's Stop names its note (`notes.stop`, NotesStop): one this computer is not
  recording (left behind by a quit or a crash) is finished on the server, never
  started again.
- **The app window.** Every screen is JSON from the server, drawn by a renderer
  of the server's node kinds (the same catalog the phone apps draw).
- **The runner.** On by default (said in the privacy policy, x0bot.com/privacy
  section 10), this computer runs the commands of Xode's live sessions (tests,
  builds, a dev server) in a guarded workspace, but only for projects the
  person allowed here: the first offer for any other is declined and they are
  asked (a notification that opens the runner's window). In a Docker container
  when Docker is running, unless the person chose otherwise; the tray or the
  runner's window turns it off.

The server (TAILZU-BACKEND) decides almost everything the app shows: words,
numbers and switches arrive as *knobs* in the bootstrap, and screens arrive as
JSON, so most changes ship without an installer.

## Layout

```
package.json            entry point (main), npm scripts, electron-builder config (build.files)
README.md               what the app does, configuration, permissions, use
RELEASE.md              building, signing, publishing; release notes
archi.md                this file
config.example.json     a dev config.json (only baseUrl)
knobs.js                the server's values (txt/num/bool/...), shared by the main process and every page
botTiles.js             GENERATED: the living bot tiles' physics and drawing (from TAILZU-FRONTEND)
botLooks.js             GENERATED: the bots' looks and moments, the starter catalog (from TAILZU-FRONTEND)

src/
  main/                 the Electron main process
    main.js             entry: lifecycle, config, session, bootstrap, windows, tray, keys, paste, IPC
    preload.js          the bridges every window of ours gets (window.tailzu, tailzuApp, ...)
    windows.js          web preferences, hardening, and the floating windows' bounds
    contextMenu.js      the app window's right-click menu: Copy, Copy Image, Copy Link, and editing a box
    shell.js            the tray's and notifications' built-in words, and their merge with the server's
    oauth.js            Apple/Google sign-in without a window: authorize URL, loopback page, code exchange
    links.js            which screen a tulmi:// link may open
    sessionFile.js      session.json (the account's tokens): sealed with safeStorage where it can be, else the plain 0600 file; written whole (a temporary file renamed over it)
    problems.js         an error, a page or a helper that died, told to the server without a word of the person's (TAILZU-BACKEND/docs/app-problems.md)
    sessionRefresh.js   renewing the sign-in: one at a time, none while quitting or an update goes in, a spent token checked against the file, signed out only on Supabase's own no
    notices.js          the server's notifications on this computer (Plan Ease's reminders and day notes): a /v1/live socket of
                        its own, "notices" and "here" said on it, a notice shown with its buttons on a Mac, a press answered at
                        the act door and kept until it lands
    updater.js          in-place updates: only a newer version (on a Mac, the .app's own too), download, verify SHA-512, swap, restart
    testkit.js          for tests: main.js run whole with Electron faked (not shipped)

  phone/                the person's phone on this computer: its screen, worked with the mouse and keyboard
  tv/                   the TVs at home, worked from this computer: one driver a kind, and the remote's window
    phone.js            main process: the window, which step it is at, which phone, what X0 may read of it; opens Apple's
                        iPhone Mirroring for an iPhone on a Mac
    session.js          one phone's session: scrcpy's server put on it and started, the picture and the hands' sockets, the app in front
    wire.js             scrcpy 5.2's protocol, bytes only
    adb.js              Google's adb: fetched once when the person asks, run, the list of phones, pairing over Wi-Fi
    view.js             where a click on the picture is on the phone; keys; the wheel (shared by the page and the tests)
    phone.html, phoneUi.js  the window: the steps, the code to scan, the live picture (WebCodecs) and its buttons

  dictation/            one-key dictation
    oneKey.js           the one key: choice and first default per OS, the Fn helper's protocol, the hold/tap/two-tap gesture
    tapDetector.js      double-tap on a modifier without false positives
    askPair.js          Ask's pair beside the one key: Alt twice asks, the one key's own code never half of it
    router.js           where the words go (type, Ask, notes, a bot), from cheap local signals; words that point at the screen
    addThis.js          "add this": what is on the screen (the selection, else the page) to Plan Ease's one box with the words
    routing.js          doing it, session by session; the server's brain when on; undoing pastes ("Ask instead")
    talk.js             talk mode: the conversation's turns, /v1/talk's stream, the voice, barge-in, handoffs
    windowVoice.js      the bot on X0's screen listening (a double-click; the one key with X0 in front): the turns, the
                        whole turn's words and the level, to the app window on app:voice
    pasteJoin.js        the space, or none, between two pasted stretches
    recorder/           the hidden recorder window (microphone, batch and live capture)
      recorder.html     the page; loads the parts below in order
      core.js           the session's state and the main process's messages
      bands.js          the voice, band by band, for the pill
      pauseFlush.js     the level watch: a pause writes what was said so far
      stretches.js      stretches in order; what is sent to main; the token; teardown
      mic.js            opening the microphone; failure wording
      refine.js         the live path's fallback (POST /v1/refine)
      offline.js        a stretch the server can't be reached for, handed to dictation/offline as samples
      batch.js          MediaRecorder, webm, POST /v1/transcribe-clean
      live.js           WebAudio, 16 kHz PCM, WS /v1/transcribe-stream (captions)
      heldStop.js       a full stop held at a pause until the next stretch decides
      testkit.js        for tests: recorder.html's scripts in order (not shipped)
    offline/            dictation with no internet, written on this computer
      offline.js        main process: the models fetched ahead, the hidden window, a recording in and its words out
      writer.html       the window's page; Vosk, then writer.js
      writer.js         each model reads the whole recording: its stretches, when they were said, how sure it was
      languages.js      which models this computer keeps (two at most)
      tidy.js           each stretch in its own language, as a sentence
      modelFile.js      a downloaded model (.zip or .tar.gz) as the .tar.gz the engine reads
    restSpot.js         where Blip rests (the screen's right edge) and when: after a while with no command
    rest/               the rest window: Blip behind the edge, his antennae out, peeking now and then (some on his long neck), ducking from the pointer
    pill/               the dictation pill at the foot of the screen
      pill.html         the page; shared/blip.js, then core, frame, capsule, bots (with Blip), pointer,
                        voice (talk mode's voice), start, demo in order
      pillSplit.js      the split pill's geometry and spring (no drawing)
      roam.js           Blip strolling the bottom of the screen: idle, while a task runs, off to the edge (no drawing)
    overlay/            the live-caption strip (when the pill is off)

  context/              what the person is looking at
    frontApp.js         the app in front, the focused field, the text around it (AppleScript / PowerShell); on Windows also presses paste and undo
    screenRead.js       the screen's text: accessibility first, on-device OCR to fill the gaps
    pageRead.js         the whole page, off-screen parts included, for understanding (never acted on):
                        the helper's page read, a screen at a time when that is thin; cut for the server

  agent/                Ask
    ask.js              createAsk: the guide's window, the question's microphone, the agent's hands
    run/                the run on this computer
      agent.js          createAgent: the loop (read the screen, ask /v1/agent, point, say, act); long jobs, handover
      screen.js         the elements sent (coarse regions, no URL queries)
      picture.js        OCR lines as elements; the crop a picture question sends
      video.js          whether a question is about something moving (a clip, not a picture)
      marks.js          what an answer draws, mapped to screen positions
      changes.js        what an action changed; where focus went
      risk.js           the device's own risk rating (it only ever raises the server's)
      actions.js        an action in words: history line, confirm sentence, progress
      stream.js         the step request and its NDJSON event stream
      text.js           the guide's words when a run stops here
      approval.js       the server's confirm card for a connected app
      openLink.js       the "open" event: the only links a run may open
      helpers.js        shared small helpers
    resolver.js         instant answers: "where's Export?" matched on the device
    localfiles.js       "This computer": Ask's file operations, guarded, in Downloads, Desktop and Documents
    peek.js             Blip over the text box while dictating: the caret watch
    askSetup.js         the one-time setup card's main-process side
    pillAsk.js          what a question may do with the pill; the capsule's rectangle
    watch/              a few seconds of the window in front, for a question about a video playing in it
      clipper.js        main process: finds the window by its title, picks how the computer's sound is heard
      watch.html        the hidden window that records it
      watchRecorder.js  desktop capture + the computer's sound (never the microphone) into a WebM
    driver/             the screen's buttons and fields, per OS
      driver.js         picks the driver for this platform
      axDriver.js       macOS: talks to native/tzax.swift (accessibility, look, caret)
      uiaDriver.js      Windows: talks to native/uia-agent.ps1 (UI Automation, OCR, caret)
      page.js           a "page" answer (the window's whole text) as callers see it, from either helper
      fixtures/         fake helpers the driver tests run against
    guide/              the guide window: card, ring, thread, Blip, marks
      guide.html        the page; core, placement, card, ring, tether, peek, pen, frame, speech,
                        messages, demo in order (guide.html?demo is the review page)

  notes/                meeting notes
    notes.html          the hidden notes window
    notesRecorder.js    two tracks (mic, computer sound), recorded in stretches and whole
    notesCore.js        what to upload, in what order, and what to do on failure

  app/                  the app window, drawn by the server
    app.html            the window; its fonts, CSS and scripts in load order
    sdui/               the renderer, one file per part (core.js first, boot.js last)
      core.js           constants, the node kinds this build draws, the window's state
      auth.js           Supabase email/phone codes, the session, error wording
      backend.js        capability handshake, authorised requests, bootstrap, fetching a screen
      theme.js          theme, labels, conditions, style to CSS
      nodes.js          node(): one server node to markup; a stack's `hint` (HoverHint) drawn as a small card on hover or focus; a
                        node's on.onAppear, run once as it comes onto the screen (navigation.js appearNew), as on the phones; a
                        node's on.onSwipeLeft / onSwipeRight (Swipe1, swipeWrap): a sideways drag, or the arrow keys when it has focus
      scrollX.js        a Scroll that runs sideways (`horizontal`): no bar, the wheel, a mouse drag, its place kept, sliding to a new item
      askSetupCard.js   DeskAskSetup (Keylessbord's first-run Accessibility row)
      bots.js           BotTiles, BotCard, BotBuddy (with ../../botTiles.js)
      homeHead.js       WriteOn, LiveMark, HeadBar
      stage.js          Spaces: BotStage (a bot with a thought: its trail, its box, the veil), BotCrowd, Vanish
      personBot.js      PersonBot: a person as their own tiny bot (never initials), one loop for all of them
      mention.js        MentionField: "@" for a person, "/" for a bot — then that bot's THING to share, or (pick "bot",
                        capability MentionCommands) the bot itself, which is how Talk names where a message goes
                        (TAILZU-BACKEND/docs/talk-door.md); its own DOM, kept across paints. Each bot in "/" is its
                        own tiny bot (personBot.js, its kind); "@" with nobody: the screen's + "add people" (MentionAdd)
      draftKeepCore.js  DraftKeep's rules (pure): a box's words kept on this computer and the account, either shape read
      draftKeep.js      DraftKeep in the window: the per-account record, GET / PUT of `keep.path`, the paint's hooks, focus, quit
      listen.js         voiceLive / voiceStop and LiveWords (the window's half of windowVoice.js); talkTo; Escape
      chat.js           ChatThread       voice.js     the in-page mic and the spoken session
      charts.js         word meter, pie, bars
      onboarding.js     OnboardStage, BlipSpot      signIn.js    the sign-in screen's pieces
      paying.js         checkout, entitlement, one-click update
      refresh.js        the data tabs refreshed on return   permissions.js  mic/Accessibility answers
      actions.js        run(): what an action does, and the toast
      askStream.js      an answer written as it streams      connectors.js  connecting an app
      navigation.js     go, back, tabs, paint(), repaint(); where each page was left, so coming back lands there (PLACES)
      field.js          the neural field (neuralField.html in a frame)
      chrome.js         flip lines, tabs, masthead, the look, the first frame
      gate.js           the sign-in gate      boot.js   where the window lands; the start
    media.js            send a file (picked, pasted into a box: mediaPasted, or dropped on one: mediaDropped), play a sound
    linkSignIn.js       sign in with the phone (QR)
    shareIn.js          files, links or text dropped on the window (on the Plan page: from=plan, the capture card with no bot picker);
                        files dropped on a type box that takes them go on the message instead
    live.js             live updates over /v1/live
    liveView.js         a running page in a webview (liveViewMain.js: its main-process half;
                        liveViewGuest.js: the webview's preload)
    siteView.js         a real site signed in or read here (siteViewMain.js: its main-process half,
                        the session's cookies and the per-site partition; docs/site-view.md)
    outbox.js           offline: the outbox and the Offline page
    remoteFonts.js      faces the server supplies
    neuralField.html    the neural field page (generated by scripts/gen-field.js)
    fixtures/           server trees the renderer tests draw
    testkit.js          for tests: app.html's scripts in order, a small DOM and a page on it (not shipped)

  runner/               Xode's live runner on this computer
    index.js            createRunner: the switch, presence socket, jobs, Stop
    protocol.js presence.js ws.js session.js   the backend's runner protocol
    workspace.js gitrun.js overlay.js changes.js search.js   the per-project checkout
    exec.js env.js guard.js docker.js procs.js watchdog.js redact.js   running commands safely
    preview.js          the dev server for the design round
    power.js allow.js audit.js activity.js   battery, the projects allowed or refused here (none allowed until the person says so), audit log, activity
    runner.html ui.js   the runner's own window (the tray's "Xode activity…")
    testkit.js          for tests (not shipped)

  shared/               used by more than one window
    blip.js             Blip, drawn in dots (guide, app window, pill); one file, see "Contracts". His moves and poses
                        are the server's catalog (the backend repo's blip doc): blipCatalog.js compiles it,
                        blipStarter.js is the copy the build carries, main/blipSync.js fetches a newer one
    speechMeter.js      voice versus breath, keys or hum (recorder, notes)

native/                 helpers built per OS (not JavaScript)
  tzax.swift            macOS accessibility, look and caret helper (npm run tzax)
  tzocr.swift           macOS Vision OCR (npm run tzocr)
  tzkey.swift           macOS Fn key watcher (npm run tzkey)
  audiotap.swift        macOS system-audio capture for notes (npm run audiotap)
  uia-agent.ps1         Windows UI Automation, OCR and caret helper
  TzStart.cs            the Store copy's start with the computer: what its startup task runs (npm run tzstore)
  ocr-test.png          the image CI reads with both OCR engines

scripts/                run by hand or by CI, never shipped
  gen-icon.js           the tray icons (npm run icon)
  gen-app-icon.py       every app icon (mac, Windows .ico, Linux, Store tiles) from the visor icon SVG in TAILZU-FRONTEND; --store DIR adds the .icns and sizes to hand over
  gen-field.js          neuralField.html from TAILZU-FRONTEND's page (npm run field)
  nativeCheck.js        CI: the Mac and Windows helpers, run where they can be

test/
  paths.test.js         every relative path resolves; everything loaded is shipped, nothing else

assets/                 fonts (OFL), tray and app icons
build/                  electron-builder resources: icon.ico, entitlements, NSIS include, Store tiles
docs/microsoft-store.md the Store listing
.github/workflows/build.yml   installers for macOS, Windows and Linux; publishing on a manual run
.github/workflows/xode-vscode.yml  the VS Code extension: tests on every push that touches it; the .vsix, and the stores, on a manual run
.github/workflows/xode.yml    xode (cli/): tests on every push that touches it; publishing to npm on a manual run

vscode/                 Xode in VS Code, its own extension (no dependencies): vscode/src/extension.js the button, "Ask Xode About This" and
                        "Fix With Xode"; terminal.js the terminal that runs xode itself, words put at its prompt and never sent;
                        find.js where xode is; words.js a file and its lines as xode names them; test/ with a stand-in for VS Code
cli/                    xode: Xode in the terminal, its own npm package (no runtime dependencies; the backend repo's xode-cli doc)
                        `xode` in a project folder is the whole of it: sign-in inline, the folder's project, a welcome box,
                        the prompt; Ctrl+C twice (or /exit) leaves, and leaving never stops a job
cli/package.json        name xode, bin xode, Node 20+; prepack copies the runner in (cli/scripts/bundle-runner.js)
cli/.gitignore          cli/runner/, the packed copy of src/runner (made by npm pack, never committed)
cli/bin/xode.js         the arguments, to a command; only the session and the sign-in read the keyboard; exit 0, 1 or 2
cli/src/args.js         reading the arguments (words, -p, doctor, update, the older login/logout/status/stop, the flags)
cli/src/config.js       the server (XODE_SERVER), its host, the config and cache folders
cli/src/api/            client.js: the server, as the terminal's sign-in; redact.js: no secret is ever printed
cli/src/auth/           link.js: the code sign-in; store.js picks keychain.js (macOS), secretTool.js (Linux) or fileStore.js (600),
                        and says where the sign-in is kept (for doctor)
cli/src/commands/chat.js       xode and xode "words": sign-in when needed, the project, the runner, the welcome, the session
cli/src/commands/login.js      the code sign-in (signIn: inline at the start, /login, and the unadvertised xode login)
cli/src/commands/print.js      xode -p: one answer from the folder's chat (POST /say), piped text after the question (20 KB);
                               never a plan approved, a job, or the runner
cli/src/commands/doctor.js     xode doctor: Node, the sign-in, the server, git, the folder's project, the runner; one line each
cli/src/commands/update.js     xode update: the command that updates, this version and the newest
cli/src/commands/       logout, status (also /status), stop (also /stop), help
cli/src/chat/session.js one session: talk (/say), the plan's picker (/approve), the job followed while the prompt stays open
                        (/work for what is typed meanwhile), "/" and "!" commands, and leaving with the job left running
cli/src/chat/controls.js       what Ctrl+C, Ctrl+D and Esc mean: cancel what is in flight, Esc twice stops a job, Ctrl+C
                               twice leaves
cli/src/chat/slash.js   the "/" commands and their list (/localize goes to Xode as typed); cli/src/chat/shell.js: "!" commands, their output kept for the next
                        message; cli/src/chat/diff.js: /diff, the last work branch against the default branch, or the copy it started
                        from; cli/src/chat/folderNote.js: what is here and not on GitHub, told to Xode with a message
cli/src/chat/follow.js  a job to its end, quietly: "● Build" per stage, dim activity lines, the status line; live.js: the job's
                        room, else polling; needs.js: its questions and yeses as pickers
cli/src/chat/           flowApi.js, jobsApi.js: the routes; gate.js: the project's first read; stages.js, activity.js: progress
                        words; thread.js: the app's own chat (or a fresh one: --new, /clear)
cli/src/net/ws.js       a copy of src/runner/ws.js (a test keeps the two the same), so the package stands alone
cli/src/git/run.js      git through execFile (no shell), with a time limit and errors in one sentence; the repository's top
cli/src/project/resolve.js     which project: a flag, XODE_PROJECT, or the folder's own (its remote against the projects)
cli/src/project/remote.js      which remote: origin, the only one, or the person picks
cli/src/project/remoteUrl.js   a remote's address read: which GitHub repository, if any
cli/src/project/connect.js     a repository not connected yet: the app's connect link, then a wait until it is a project
cli/src/project/publish.js     a folder that isn't on GitHub: put there as a private repository on a yes (git, a first commit, a
                               remote, a push); keys and big files stay; a remote somewhere else is kept, ours is named "xode"
cli/src/work/startFrom.js      where a plan's work starts: asked when the folder holds what the default branch doesn't
cli/src/work/copy.js           the folder as one commit on top of what GitHub has, built beside it (nothing in it is touched), sent to
                               a branch of its own that is taken away once the job has its branch
cli/src/work/afterJob.js       after a job: its branch into the folder, its pull request, both kept for /status and /diff
cli/src/work/bringOnTop.js     the work of a job that started from a copy: Xode's changes on top of the folder's, uncommitted, all or
                               nothing
cli/src/work/bringBack.js      the work branch into the folder: left alone with uncommitted changes, a fast-forward on the
                               branch, else the branch made and switched to; then git's diff --stat
cli/src/computer/host.js       this computer for Xode while xode is open: src/runner run headless, the folder's project only,
                               shut down at the end and on SIGTERM
cli/src/computer/load.js       finds the runner: cli/runner/ when packed, else ../src/runner
cli/src/computer/state.js      the runner's state per server and project (~/.config/xode/runner/state.json, 600)
cli/src/computer/power.js      the stand-in for the battery monitor (unknown reads as mains power)
cli/src/computer/statusLine.js "Working on this computer." when a job starts here, or a problem; nothing otherwise
cli/src/state/          folders.js: per server and folder, the project, the chat, the last job and its branch
                        (~/.config/xode/state.json)
cli/src/state/folderOf.js      the folder state is kept under: the repository's top
cli/src/ui/input.js     the keyboard and the bottom of the screen: keys one by one on a terminal (lines from a pipe), the
                        prompt, pickers and questions over it, the status line above it, a hint under it
cli/src/ui/keys.js      key presses in raw mode (Esc at once, pastes marked); cli/src/ui/screen.js: the redrawn region
cli/src/ui/editor.js    the line being typed; cli/src/ui/history.js: Up and Down, per folder (~/.config/xode/history.json,
                        never a line that looks like a secret); cli/src/ui/complete.js: Tab for "/" and "@" (git ls-files)
cli/src/ui/picker.js    a choice like a permission prompt; cli/src/ui/twoPress.js: "press again"
cli/src/ui/statusBar.js the spinner, the stage, the time and "esc to stop"; cli/src/ui/welcome.js: the welcome box
cli/src/ui/             term, paint, wrap, markdown, refs (file:line), box, plan, progress, out
cli/src/upkeep/updateCheck.js  a newer xode on npm: asked at most once a day in the background (~/.config/xode/update.json)
cli/src/util/           atomicWrite, sleep, which, shortPath (~ for home)
cli/src/util/keep.js    what never leaves the computer with a copy: files named like keys, a key in a text, files over 5 MB
cli/src/util/open.js    a link in the browser, with the platform's opener and no shell
cli/scripts/bundle-runner.js  npm prepack: src/runner's runtime files (followed from index.js) into cli/runner/
cli/test/               node --test against fakeServer.js (runCli.js runs the real binary in a real clone; keys through a pipe
                        with XODE_KEYS=1)
cli/test/screen.js      a small terminal: what xode drew, as a person would see it, at a width
cli/test/gitFixture.js  a bare "GitHub" repository and a clone of it, in a temporary folder
cli/test/chat.test.js   the session: pickers, the job, Esc twice, Ctrl+C twice, "/", "!", history, pastes
cli/test/look.test.js   60 and 76 columns: boxes, the welcome, the status line redrawn in place, NO_COLOR, plain pipes
cli/test/prompt.test.js the prompt's parts on their own, and the update check
cli/test/upkeep.test.js xode -p, doctor and update
cli/test/folder.test.js the folder's project, a repository not connected yet, and the branch coming back
cli/test/copy.test.js   a job that starts from the folder: the copy, what stays, and the way back
cli/test/publish.test.js  a folder that isn't on GitHub, put there on a yes
cli/test/computer.test.js  the runner headless, for one project, shut down at the end; the packed copy
cli/dev/demo-server.js  the fake server with a slow, realistic script, and a project folder whose work branch comes back
```

Unit tests sit beside the code they test (`x.test.js` next to `x.js`); `test/`
holds checks of the repository as a whole.

## Where to find

| What | Where |
| --- | --- |
| Main process entry | `src/main/main.js` (sections, in order: Store folder, Config, Session, Bootstrap, Server-drawn chrome, Updates, Tone, Apple/Google, recorder window, app window, pill, tray, Notes, runner, app-window IPC, Dictation toggle, Hold-to-talk, the one key, Paste, Ask, routing, talk mode, the window's own voice, recorder IPC, lifecycle, links) |
| Preload bridges | `src/main/preload.js` |
| Window creation and hardening | `src/main/windows.js`; each `loadFile` in `main.js` and `ask.js` |
| Dictation hotkey | `main.js` "Dictation toggle", "Hold-to-talk", "The one key"; `src/dictation/oneKey.js`, `tapDetector.js`; `native/tzkey.swift` |
| Recording | `src/dictation/recorder/` |
| Calling Blip by voice ("hey Blip", "Wake on your voice") | `src/dictation/wake/`: `listener.js` (the page that hears, on this computer only), `listenerWin.js` (its window, its microphone; `hold` and `tail` hand the question its first words), `calling.js` (which words are a call; `dropCall`), `wake.js` (whether a call counts now); `main.js` (`wakeSummon`, `wakeSays`, `wakeTick`); the recorder puts the first words in front (`recorder/live.js` `headFrom`). Knobs `desktop.wake.*`; the person's switch is off until they turn it on |
| Dictation with no internet ("Write without internet") | The server always goes first; `src/dictation/recorder/offline.js` is asked when it can't be reached (no answer, or a 5xx; `uploadPatience` waits less when this can take over) and turns the stretch into samples. `src/dictation/offline/`: `offline.js` (main process: the models fetched ahead, one hidden window, let go a minute after its last job), `writer.html` and `writer.js` (that window: Vosk, the engine that hears "hey Blip"), `languages.js` (which models: the language chosen, or the computer's first two; Indian English and Hindi in India), `tidy.js` (each stretch in the language that was surer of it, made a sentence), `modelFile.js` (a model's .zip as the .tar.gz the engine reads). `main.js` "Dictation with no internet" (`offlineSwitch`, `offlineModels`, `offlineTick`, `saidOffline`). Words written here are always typed, never routed (`routing.js`), and never over selected text. Knobs `desktop.offline.*`; the switch is off until they turn it on, as a language is a download of about 40 MB (`desktop.offline.default` turns it on for whoever has said nothing) |
| The computer itself, by asking (shut down, lock, volume, a screenshot) | `src/agent/system.js` (what is run on each system, the timers), `run/agent.js` `perform` "system" (the moment to call it off, `desktop.system.graceMs`), `main.js` `computer`; the words are TAILZU-BACKEND `agent/system.ts` |
| A task from the phone (Talk: "open Spotify on my laptop") | All of it in pages the server hands out, so no release is needed: `src/surfaces/tasks/tasks.js` (starts it at once, its small card with a Stop, how it ended); `src/agent/guide/quiet.js` (Ask's page keeps the question off the screen: no Blip, card, voice or ring, except a card that needs a yes; one that asked for Blip, "show me on my laptop", is left as it is, with him out); `src/surfaces/relay/relay.js` (no "hmm" for it) and `src/dictation/pill/start.js` (a Blip resting at the edge is not called in for it), told by the tasks page in a note; TAILZU-BACKEND `tulmi/src/computer`, which writes the answer in Talk |
| The pages the server hands out (the UI bundle) | `scripts/ui-bundle.js` (what goes in, `PAGE_QUERY_APP`: the oldest app it is for, 0.4.1474, the first that takes Ask's pages from it), `.github/workflows/ui.yml` (published on a push to `main` that touches them), `src/main/uiBundle.js` (checked, kept, served in the app). A window already open keeps the pages it was loaded with: surfaces are loaded again at once, the pill and Ask's windows when the app is next opened |
| When Ask's card asks | `src/agent/run/risk.js` (`trustedRisk` in a run they asked for: money, what cannot be undone, what they did not ask for), the same rules as TAILZU-BACKEND `agent/risk.ts`; the person's files in `run/agent.js` (`theirs`) |
| Drawing on the screen by asking | `src/surfaces/board/board.js` (`glass`); TAILZU-BACKEND `agent/sketch.ts` |
| Blip shows them what is marked (his arm stretches, his neck cranes, or he stands and points) | `src/agent/guide/body.js` "SHOWING THEM" (which way, for how long, how far there is room; knobs `desktop.guide.show*`); `src/shared/blip.js` `aim`, `armOut` (the drawing); told by `guide/core.js` `tellBlip` (rings and pen marks) and `board.js` `tellBlip`, as a note to "guide" (`messages.js` `shows`); his arm in the window's shape: `bodyArmBoxes` |
| The phone on this computer | `src/phone/`: `phone.js` (what happens when), `session.js` (one phone), `wire.js` (scrcpy's bytes); `main.js` `setupPhone`; the tray's `phone` row; knobs `desktop.phone.*`. Ask works in it by looking: `run/agent.js` `handsOn`, `deps.shows`. A bank app in front on the phone is not read: `frontApp.js` `alsoSensitive`. `docs/third-party/scrcpy.md` |
| The TV | `src/tv/`: `tv.js` (what happens when), `google.js`, `samsung.js`, `lg.js` (one kind of TV each), `find.js` (who is on the network), `apps.js` (apps by the names people say); `main.js` `setupTv`; the tray's `tv` row; knobs `desktop.tv.*`. Ask works it with the `tv` action (`run/agent.js` `perform`; the server's `agent/tv.ts`) |
| Where the words go | `src/dictation/router.js` (decide), `routing.js` (do; the brain); `main.js` "routing" (`decide`, `needGrant`) |
| "Add this" (the screen to Plan Ease) | `src/dictation/addThis.js`; `router.js` `pointsAtScreen` (lists `desktop.router.pointsAt`, `notThings`) and the "add this" tasks; `routing.js` `seenFor`, `addedThis` (the pill's Undo); `main.js` `addThis` |
| The server's notifications (Plan Ease's reminders and notes) | `src/main/notices.js`; `main.js` "The server's notifications on this computer" (`setupNotices`, `noticesCan`); `src/app/live.js` LiveClient (`onReady`, `send`) |
| Talk mode | `src/dictation/talk.js`; `oneKey.js` createHoldTap (two taps, the key in talk mode); `main.js` "Talk mode" (`pageFor`, the voice through the pill); `pill/bots.js`, `pill/voice.js` |
| The bot on X0's screen listening | `src/dictation/windowVoice.js`; `main.js` "The window's own voice" (`winVoiceOn`, `app:voice`, `app:talkTo`) and the one key's branches; `sdui/listen.js`, `sdui/stage.js` |
| A type box that remembers (DraftKeep: words not sent stay after a quit and show on the other devices) | `sdui/draftKeepCore.js` (the rules), `sdui/draftKeep.js` (the record, the requests, the window); hooked in `sdui/navigation.js` (land, repaint, the input listener), `sdui/nodes.js` TextField, `sdui/mention.js` (mentionFieldNode, mfWrite, mountMentions, mentionKeepWrite), `live.js` (topic `draft:<box>`), `sdui/chrome.js` signOutHere; declared in `sdui/backend.js` |
| What is on a message, inside the type box (BoxFiles: pictures and file tiles in a sideways row, each with its x, the file on its way) | the tree is the server's (TAILZU-BACKEND `ask.ts` boxFiles, boxSend); `sdui/scrollX.js` (the row), `sdui/nodes.js` (Scroll `horizontal`, a bound Image's blob: address, a clipping box's height), `media.js` (`sent.pic` and `sent.picked`, mediaKindOf, mediaDropBox, mediaDropped), `shareIn.js` (a drop on the box), `sdui/actions.js` (`appendState` `max`), `app.html` (img-src blob:, `.tz-sx`, the two sends, `.tz-dropbox`); declared in `sdui/backend.js` |
| Spaces' blocks (a bot with a thought, the crowd, @ and /) | `sdui/stage.js`, `sdui/mention.js`, `sdui/listen.js`; CSS `.tz-st-*`, `.tz-th-*`, `.tz-cr-*`, `.tz-vn-*`, `.tz-mf-*`, `.tz-lw*` in `app.html` |
| Text that MEANS an "@" and is not a catalog key (`\@Mom`, an email address, Talk's "@" mark): without the escape a string starting with "@" is looked up in the bootstrap's copy | `sdui/theme.js` `label`; the server writes the backslash (`experience/bots/kit.ts atText`), and the phone reads it in `Renderer.tsx` and `fill.ts` |
| People as their own tiny bots, and a space's messages' face | `sdui/personBot.js` (PersonBot; the "@" list's rows through `personBotEl`, `sdui/mention.js` mfFace); CSS `.tz-pb*` and the "Tailzu Bricolage" faces in `app.html`; the Bricolage Grotesque files in `assets/fonts/` |
| Paste | `main.js` "Paste into the focused app"; `src/dictation/pasteJoin.js` |
| The pill / captions | `src/dictation/pill/`, `src/dictation/overlay/` |
| App and field in front | `src/context/frontApp.js`, `screenRead.js` |
| Ask (agent) | `src/agent/ask.js`, `src/agent/run/agent.js`, `src/agent/guide/` |
| Reading and acting on the screen | `src/agent/driver/`, `native/tzax.swift`, `native/uia-agent.ps1` |
| The whole page (understanding, not acting) | `src/context/pageRead.js`; the helpers' "page" command and `src/agent/driver/page.js`; step 0's `page` in `src/agent/run/agent.js` |
| Ask's file operations | `src/agent/localfiles.js` |
| Notes | `src/notes/`; `main.js` "Notes"; `native/audiotap.swift` |
| Server-drawn app window | `src/app/app.html`, `src/app/sdui/` (node kinds: `sdui/core.js` COMPONENTS) |
| Sign-in | window: `sdui/auth.js`, `gate.js`, `signIn.js`; main: `main.js` "Session", "Apple / Google", `oauth.js` |
| Knobs | `knobs.js`; the bootstrap is fetched in `main.js` "Bootstrap" and by `sdui/backend.js` |
| Runner (Xode jobs) | `src/runner/` (entry `index.js`); `main.js` "Tailzu Code on this computer" |
| Updater | `src/main/updater.js`; `main.js` "Updates"; `sdui/paying.js` installUpdate |
| Start with the computer | `src/main/loginStart.js`; `main.js` "Started with the computer"; `native/TzStart.cs`, `build/startup-task.xml` (the Store copy) |
| One copy at a time on a Windows computer with both | `src/main/oneCopy.js`; `main.js` `otherCopy()` |
| Native helpers | `native/` (build: `npm run tzax|tzocr|tzkey|audiotap`, output in `build/`) |
| Packaging and release | `package.json` `build`; `build/`; `.github/workflows/build.yml`; `RELEASE.md`; `docs/microsoft-store.md` |

## How the parts connect

**Processes.** The main process (Node) owns everything that must be trusted or
must persist: the config, the session's tokens, the cached bootstrap, the
windows, the tray, global keys, the paste keystroke, the drivers' native
helpers and the runner. Every window is a sandboxed renderer with context
isolation and no Node; each page loads only its own files (CSP `script-src
'self'`), as classic scripts in a fixed order. Code shared between the main
process, pages and tests is written as small UMD modules (`knobs.js`,
`botTiles.js`, `botLooks.js`, `shared/*.js`, `notesCore.js`, `pillSplit.js`, `roam.js`,
`heldStop.js`): `require()`d in Node, `window.Tailzu*` in a page.

**Windows.** Hidden recorder (`dictation/recorder`), pill (`dictation/pill`),
caption overlay (`dictation/overlay`), guide (`agent/guide`), app window
(`app`), hidden notes window (`notes`), runner window (`runner/runner.html`),
hidden wake listener (`dictation/wake`) and offline writer (`dictation/offline`), each in a session in memory only.
Live pages inside the app window are `<webview>`s in a session of their own
(`app/liveViewMain.js`), with one preload (`app/liveViewGuest.js`). A SiteView's webview alone keeps its own persistent
partition per site (`persist:x0-site-<host>`, `app/siteViewMain.js`, passed by the gate in liveViewMain.js); its session cookies are
read and written in the main process only.

**IPC.** `preload.js` exposes one bridge per kind of window, and the main
process checks which window sent each message (`isFrom` in `main.js`; every
handler, `wake:*` from the recorder only, and `app:knobs`, which every window
of ours asks, from a top-level page loaded from the app's own files,
`fromOwnPage`):

- `window.tailzu` (recorder, pill, overlay): `start-recording`,
  `recording-target`, `recording-field`, `recording-around`, `stop-recording`,
  `cancel-recording`, `dictation-segment`, `dictation-result`,
  `dictation-idle`, `dictation-error`, `dictation-level`, `live-partial`,
  `ask-audio`, `ask-pause`, `ask-text`, `recorder:token`, `offline:write`; `pill`,
  `pill-level`, `pill:hover`, `pill:action`, `pill:spoken`; `overlay-text`;
  `app:knobs`, `knobs`. A talk turn, and a turn of the bot on X0's screen,
  is recorded in the recorder's "ask" mode, so its `ask-*`, `live-partial`,
  `dictation-level` and `dictation-error` go to windowVoice.js, then talk.js
  (main.js), by session.
- `window.tailzuApp` (app window): `app:env`, `app:config`, `app:setConfig`,
  `app:session`, `app:setSession`, `app:oauth`, `app:boot`, `app:navigate`,
  `app:dictate`, `app:dictated`, `app:notes`, `app:changed`,
  `app:openExternal`, `app:readClipboard`, `app:micStatus`, `app:axStatus`,
  `app:captureScreen`, `app:allowSystemAudio`, `app:askSetup` / `ask-setup` /
  `app:askSetupAction`, `app:installUpdate` / `app:updateProgress`, `live:open`,
  `app:voice` (both ways: the window's start, stop, again, cancel; main's
  listen, words, level, heard, end, error), `app:talkTo`, `knobs`.
- `window.tailzuGuide` (guide): `guide` (main to page), `guide:mouse`,
  `guide:confirm`, `guide:permit`, `guide:spoken`, `guide:dismiss`, `guide:offer`.
- `window.tailzuNotes` (notes): `notes:start`, `notes:stop`, `notes:pcm`,
  `notes:system`, `notes:token`, `notes:status`, `notes:done`.
- `window.tailzuRunner` (runner window, the only window main.js answers
  `runner:*` for): `runner:state`, `runner:set`, `runner:project`,
  `runner:checkDocker`, `runner:stop`, `runner:openAudit`, `runner:update`.
- `window.tailzuOffline` (the offline writer, the only window offline.js answers):
  `offline:job`, `offline:model`, `offline:done`.
- `window.tailzuLive` (a live page's webview): `tz-live`, to its host page.

**The server.** `config.json`'s `baseUrl` (default `https://api.x0bot.com`).
The main process fetches `POST /v1/app/bootstrap` (knobs, the tray's words
under `flags["desktop.shell"]`, updates under `flags["desktop.update"]`) and
caches it; dictation uses `/v1/transcribe-clean`, `/v1/transcribe-stream` and
`/v1/refine`; routing `/v1/shell/route`, `/v1/shell/ask`, `/v1/ask/decide` (the
brain) and `/v1/routines/draft` then `/v1/routines`; talk mode `/v1/talk`
(NDJSON) and `/v1/talk/stop`, its voice `/v1/speak` when the server's voice is on; Ask `/v1/agent`
(NDJSON; step 0 may carry the whole page as `page`) and `/v1/tasks/:id/approve|deny`; notes `/v1/notes`; the app window
`/v1/app/screen`, `/v1/live`, `/v1/files`, `/v1/connectors/:id/connect`,
`/v1/auth/link`; the server's notices a `/v1/live` socket of the main process's own and `/v1/widgets/act` for their buttons;
"add this" `/v1/botsapp/bots/plan/box` (and `/v1/widgets/act` for its Undo); the runner `/v1/code/runner/*` and a WebSocket to the jobs
Worker (protocol: `TAILZU-BACKEND/docs/desktop-runner-session.md`). Accounts
are Supabase's (email or phone codes in the window; Apple and Google through
the browser and a loopback port, `oauth.js`).

## Contracts with the other repositories

These are kept as they were; change them only together with the other side.

- **API paths and SDUI node kinds** the server sends: unchanged. The kinds this
  build draws are `COMPONENTS` and the capability names in `src/app/sdui/core.js`.
- **The server's notices** (`src/main/notices.js`), declared as `DeskNotices` in both
  bootstraps (only where a notification can be shown at all), and on only while the
  server sends `desktop.notices.enabled: true`. On the main process's own `/v1/live`
  socket, after `ready`: `{ type: "notices", v: 1, buttons }` (true on a Mac), then
  `{ type: "here", idleMs }` at once, every `desktop.notices.hereMs` (60 s) and on unlock
  and waking, and `{ type: "here", away: true }` on lock and sleep. The server sends
  `{ type: "event", topic: "notice", data: { id, kind, title, body, screenId?, params?,
  item?, category?, silent?, until? } }` with lock-safe words, and `{ id, gone: true }`
  when it was answered elsewhere. Buttons come from the bootstrap's `push.categories`
  (the phone's list; `act` and `open` only, two at most) and answer at
  `POST /v1/widgets/act { item, action, key }` with the session. A click, or an
  `open` button, opens `screenId` in the window; a hand-off screen's `onAppear`
  opens its link there (an `https:` page or a `mailto:` draft; a `upi://` link
  has nothing to open it on a computer).
- **"Add this"** (`src/dictation/addThis.js`), declared as `DeskAddThis`, and on only
  while the server sends `desktop.plan.addThis: true`:
  `POST /v1/botsapp/bots/plan/box { words, tz, seen: { from: "selection" | "page" |
  "screen", text, app?, title?, where? } }`, answered with the box's own reply (a line,
  `undo: { item, action }`, `open: { screen, params }`; `kind: "chat"` sends the words
  the old way). The one key's brain may say `seen: true | false` with a `bot` decision.
- **`botTiles.js` plays looks format 2 (scenes).** It is generated from TWO sources now, `scene.ts` and `core.ts`,
  and its header carries a hash of each. A scene is data the same engine draws: morphing shapes, dot fields,
  springs, ropes and soft rings, repeats, keyframes, and live inputs (a click inside a live tap scene's box rings
  the scene instead of pressing the stage; the window's voice feeds `level`). The window declares `BotMoments2`
  (`sdui/core.js`), keeps its catalog under `tz.botLooks.f2` as `{ f, spec }` and compares (v, f) rather than v
  alone (`sdui/bots.js`): it starts at the starter's OWN format, and takes a kept copy only when its version is
  newer, or the same version cut less far down — an older copy never wins because it carries a higher `f`, and reports `looks: { v, f, ok, why?, bad?, slow? }` on every bootstrap. The canvas has
  no `dots()`, so a dot field is drawn as arcs at the same quantized radii the phone uses — the same picture, more
  calls. A scene that throws is caught inside the engine and dropped alone, and the tile loop now survives three
  failing frames instead of stopping at the first, as the phone's does. The canvas has no `dots()` and the engine
  never asks it to `rotate` or `scale` for a scene — it works out every transform itself, so the window and the
  phone draw the same picture; only a scene's `rig`, around the bot himself, uses those two.
- **`botTiles.js` and `botLooks.js` stay at the root**: TAILZU-FRONTEND's
  `app/src/botTiles/genDesktop.mjs` and `genStarter.mjs` write them there, and
  tests on both sides compare their sha256 headers. Never edit them by hand.
- **`knobs.js` stays at the root**: TAILZU-FRONTEND's `tools/knobs/extract.mjs`
  finds this checkout by it, then scans every `*.js` and `*.html` here for knob
  calls. Its manifest records the file of each "dynamic" knob, so it needs a
  regeneration after files move.
- **Installer names** (`Tailzu-Setup.exe`, `Tailzu.dmg`, `Tailzu.AppImage`,
  `Tailzu.appx`) are what the server's `/download` and
  `deploy/receive-download.sh` serve; `artifactName` in `package.json` keeps them.
- **`src/shared/blip.js` is one file**: the backend's
  `tulmi/scripts/make-blip-loops.ts` retunes its motions by text and counts
  matches.
- Dev tools in the other repositories read files here by path (they take a
  path argument; their defaults still name the old root layout): TAILZU-BACKEND
  `tulmi/scripts/bots-render/render.ts` and `preview.ts` (`src/app/app.html`
  and its scripts), `make-blip-loops.ts` (`src/shared/blip.js`);
  TAILZU-FRONTEND `tools/media/capture-desk.mjs` (`src/app/app.html`) and
  `capture-pill.mjs` (`src/dictation/pill/pill.html`).

## Run, test, build, release

```
npm install
npm run icon                          # tray icons (once)
cp config.example.json config.json    # optional
npm start                             # electron .  ->  src/main/main.js
npm test                              # node --test: every *.test.js, and test/
```

A dev run keeps `config.json`, `session.json` and `shell.json` at the
repository root (git-ignored); an installed app keeps them in its user-data
folder. `session.json` is encrypted with Electron's safeStorage (the Keychain,
DPAPI, a Linux keyring) where it is available; an older build's plain file is
read and sealed at the next launch, and on Linux without a keyring (or with
only its basic_text store) it stays plain JSON, 0600.

Installers: `npm run dist:win`, `npm run dist:mac` (on a Mac), `npm run dist`.
electron-builder ships only what `build.files` matches (`src/**` without tests,
fixtures and test kits, plus `knobs.js`, `botTiles.js`, `botLooks.js` and
`assets/**`); the native helpers go in as `extraResources`.
`test/paths.test.js` fails when something loaded is not shipped, or something
shipped is loaded by nothing. CI (`.github/workflows/build.yml`) builds all
three installers on every push and publishes them only on a manual run.
Signing, notarization and publishing: `RELEASE.md`. The Store listing:
`docs/microsoft-store.md`.
