# scrcpy 5.2 (its server)

`assets/phone/scrcpy-server` is the unmodified `scrcpy-server-v5.2` of
[scrcpy](https://github.com/Genymobile/scrcpy) by Genymobile and Romain Vimont,
SHA-256 `24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56` (the
project's own `SHA256SUMS`, and checked before every use: `src/phone/wire.js`).
Licensed under the Apache License 2.0; the licence travels with it as
`assets/phone/scrcpy-LICENSE.txt`.

It is the part that runs on the phone: X0 copies it to `/data/local/tmp` for one
session, it sends the screen as H.264 and takes touches, and it deletes itself
when the session ends. Nothing is installed. scrcpy's own computer program is not
here: `src/phone/` speaks to the server itself, by the protocol of this version
and no other. A newer server needs `SERVER_VERSION`, `SERVER_SHA256` and the
message layouts in `wire.js` read again against scrcpy's source.

# adb (Google's platform-tools)

Not in the app. Its licence is Google's Android SDK terms, so the person fetches
it from Google by pressing the button that says so, with the terms linked under
it (`src/phone/adb.js`): platform-tools 37.0.3, from `dl.google.com`, checked by
SHA-256 for each system.
