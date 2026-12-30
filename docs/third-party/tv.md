# The TVs (src/tv/)

Nothing of anybody else's is shipped: the three drivers are written here, over
Node's own sockets. What each one says to its TV was read in these, and not copied.

| Driver | Read in | Licence |
|---|---|---|
| `google.js`: Android TV Remote v2 (TLS on 6467 to be let in, 6466 to work) | [tronikos/androidtvremote2](https://github.com/tronikos/androidtvremote2), and its `.proto` files | Apache-2.0 |
| `samsung.js`: the remote's WebSocket (8002, older sets 8001), UPnP for a volume by number | [xchwarze/samsung-tv-ws-api](https://github.com/xchwarze/samsung-tv-ws-api) | LGPL-3.0 |
| `lg.js`: SSAP (3001, older sets 3000) and its button socket | LG's own [Connect SDK](https://github.com/ConnectSDK/Connect-SDK-Android-Core) | Apache-2.0 |

None of the three is a published, promised interface for a computer. A TV's update can change one;
the rest go on.

LG: X0 asks in its own name with an unsigned request, as LG's Connect SDK does. The
signed request for `com.lge.test` that many projects carry is LG's key, is not
used here, and is turned away by webOS 26.

# TVs that are left out, and why

- **Roku.** Its documentation says its control commands may not be sent from other
  companies' apps: [External Control
  Protocol](https://developer.roku.com/docs/developer-program/dev-tools/external-control-api.md).
- **Fire TV.** Amazon's remote service is undocumented and has no volume; Fire TV
  does not answer Google's.
- **Apple TV.** A private protocol, and the largest of them.

# The links to apps (apps.js)

A Google TV opens an app by a link. YouTube, Netflix, Prime Video, Disney+, Plex
and Twitch are from [Home Assistant's
list](https://www.home-assistant.io/integrations/androidtv_remote/). JioHotstar,
SonyLIV, ZEE5, Spotify and Apple TV are each service's own web address, **not yet
tried on a real TV**. A wrong one is corrected without a release by the
`desktop.tv.apps` knob. A Samsung and an LG are asked for their own list of apps
first, and an id kept here is used only when the app is not on it.
