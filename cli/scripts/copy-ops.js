#!/usr/bin/env node
// Copies src/server/ops.js and output.js into the backend repository, as shared/servers/*.cjs: X0's own server builds the same scripts
// for a server it reaches over SSH, and cleans what they print the same way. Run it whenever either changes, and commit both sides.
//
//   node cli/scripts/copy-ops.js ../TAILZU-BACKEND

"use strict";

const fs = require("fs");
const path = require("path");

const FROM = path.resolve(__dirname, "..", "src", "server");
const head = (name) => `// GENERATED from TAILZU-DESKTOP cli/src/server/${name}.js by cli/scripts/copy-ops.js. Change it there, not here.\n`;

const repo = process.argv[2] && path.resolve(process.argv[2]);
if (!repo || !fs.existsSync(path.join(repo, "shared"))) {
  process.stderr.write("copy-ops: give the backend repository's folder.\n");
  process.exit(1);
}
const into = path.join(repo, "shared", "servers");
fs.mkdirSync(into, { recursive: true });
for (const name of ["ops", "output"]) {
  fs.writeFileSync(path.join(into, `${name}.cjs`), head(name) + fs.readFileSync(path.join(FROM, `${name}.js`), "utf8"));
  process.stdout.write(`copy-ops: wrote ${path.join(into, `${name}.cjs`)}\n`);
}
