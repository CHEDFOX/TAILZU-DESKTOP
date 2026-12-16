// Builds resources\TzStore.exe (native/TzStore.cs): the Microsoft Store copy's update steps, run from inside the package so
// the Store answers them (src/main/storeUpdate.js). With the C# compiler every Windows has (.NET Framework 4): no SDK, no
// toolchain to install. Not on Windows: nothing to build, said so.
//
//   npm run tzstore
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

if (process.platform !== "win32") { console.log("tzstore: not on Windows, not built"); process.exit(0); }
const win = process.env.WINDIR || "C:\\Windows";
const csc = ["Framework64", "Framework"].map((d) => path.join(win, "Microsoft.NET", d, "v4.0.30319", "csc.exe")).find((p) => fs.existsSync(p));
if (!csc) { console.error("tzstore: no .NET Framework 4 C# compiler on this Windows"); process.exit(1); }
const root = path.join(__dirname, "..");
fs.mkdirSync(path.join(root, "build"), { recursive: true });
const out = path.join(root, "build", "TzStore.exe");
execFileSync(csc, ["/nologo", "/target:exe", "/platform:anycpu", "/optimize+", "/r:System.Management.dll", "/r:System.Core.dll",
  "/out:" + out, path.join(root, "native", "TzStore.cs")], { stdio: "inherit" });
console.log("tzstore: built " + out);
