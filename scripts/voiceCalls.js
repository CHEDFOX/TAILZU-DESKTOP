/**
 * DOES "HEY BLIP" OPEN ASK, IN THE WHOLE APP? node scripts/voiceCalls.js <repo> (Windows).
 *
 * Not the listener alone: that passed while the app's own switch was saved and never read back, so nobody was ever heard.
 * Here the app itself is started, signed in to a stand-in server on this computer, with "Wake on your voice" saved on as
 * Settings saves it. Windows' own voice says the call, Chromium plays it as the microphone, and the app's own log
 * (ask.log) says whether a question was opened for it. It builds and publishes nothing.
 */
const { spawn, execFileSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");

const repo = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-"));
const wav = path.join(dir, "call.wav"), data = path.join(dir, "data");
const config = path.join(repo, "config.json"), session = path.join(repo, "session.json");
for (const f of [config, session]) if (fs.existsSync(f)) { console.error(f + " is somebody's own; not run over it"); process.exit(2); }
fs.mkdirSync(data);

execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Speech
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, 'Sixteen', 'Mono')
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile('${wav}', $f)
$p = New-Object System.Speech.Synthesis.PromptBuilder
$p.AppendBreak([TimeSpan]::FromSeconds(4)); $p.AppendText('Hey Blip, what is the time?'); $p.AppendBreak([TimeSpan]::FromSeconds(6))
$s.Speak($p); $s.Dispose()`]);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 30 * 86400;
const server = http.createServer((q, r) => { r.statusCode = q.url.includes("bootstrap") ? 200 : 404; r.setHeader("content-type", "application/json"); r.end("{}"); });
server.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(config, JSON.stringify({ wake: true }));
  fs.writeFileSync(session, JSON.stringify({ access_token: `${b64({ alg: "HS256" })}.${b64({ sub: "check", exp })}.x`, refresh_token: "x", expires_at: exp }));
  const env = Object.assign({}, process.env, { TAILZU_BASE_URL: "http://127.0.0.1:" + server.address().port });
  const app = spawn(require("electron"), [repo, "--user-data-dir=" + data, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--use-file-for-fake-audio-capture=" + wav], { cwd: repo, env });
  let out = "";
  app.stdout.on("data", (d) => { out += d; }); app.stderr.on("data", (d) => { out += d; });
  const asks = () => { try { return fs.readFileSync(path.join(data, "ask.log"), "utf8"); } catch { return ""; } };
  const started = Date.now();
  const t = setInterval(() => {
    const opened = /tap from a call heard by voice[\s\S]*\n.*show /.test(asks());
    if (!opened && Date.now() - started < 75000) return;
    clearInterval(t);
    setTimeout(() => {
      try { execFileSync("taskkill", ["/pid", String(app.pid), "/T", "/F"]); } catch { /* gone */ }
      for (const f of [config, session]) try { fs.unlinkSync(f); } catch { /* gone */ }
      console.log(opened ? "ASK OPENED for the call" : "NOTHING HAPPENED for the call");
      console.log(out.split(/\r?\n/).filter((l) => l.startsWith("[wake]")).slice(0, 12).join("\n") || "(the listener never started)");
      console.log(asks().trim() || "(ask.log is empty)");
      process.exit(0);
    }, 4000);
  }, 500);
});
