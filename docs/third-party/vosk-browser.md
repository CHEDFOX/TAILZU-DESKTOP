# vosk-browser 0.0.8

`src/vendor/vosk/vosk.js` is the unmodified `dist/vosk.js` of the npm package
[vosk-browser](https://github.com/ccoreilly/vosk-browser) 0.0.8 by Ciaran O'Reilly:
a WebAssembly build of [Vosk](https://alphacephei.com/vosk/) (Alpha Cephei), Kaldi
speech recognition that runs on this computer. Licensed under the Apache License 2.0
(https://www.apache.org/licenses/LICENSE-2.0).

Used by the wake listener (`src/dictation/wake/listener.html`) and the offline
writer (`src/dictation/offline/writer.html`) only. The models they load are
downloaded from the addresses the server names (`desktop.wake.model`,
`desktop.offline.models`). A model on Vosk's site is a .zip, repacked for the
engine by `src/dictation/offline/modelFile.js`; the Gujarati one does not load.
