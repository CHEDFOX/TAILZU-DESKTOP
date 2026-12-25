// WHAT X0 MAY ASK OF A SERVER, AND THE EXACT SCRIPT EACH ASK RUNS.
//
//   build(op, args) -> { script, change, timeoutSec }     or throws OpError with a sentence for the person
//
// Two things run these scripts: `xode server` on the server itself (agent.js), and X0's own server over SSH, for a server nothing
// can be installed on. Both build them HERE, from the op's name and its arguments, so a look is the same look either way and the
// agent never runs a script that was sent to it: it is sent a name and arguments, and what is not in this file does not exist.
//
//   looks      health, services, logs, list, read, find     change nothing, and run without asking the person
//   changes    run, write, control                          each one is shown to the person, word for word, and waits for their yes
//   raw        for X0's own use before an edit: a file's bytes and its checksum. Held to the same rules as `read`
//
// A file that holds secrets is not read, listed into or written, whoever asks (SECRET below), through a link either: the script asks
// the server where a path really leads before it opens it. A command the person said yes to may do what that command does.
//
// Plain POSIX sh, so it runs on Debian, Alpine and a NAS alike. Every value goes in through q(), never pasted.
// TAILZU-BACKEND keeps a copy, shared/servers/ops.cjs: `node cli/scripts/copy-ops.js ../TAILZU-BACKEND` writes it.

"use strict";

class OpError extends Error {}
const no = (message) => { throw new OpError(message); };

const LIMITS = { command: 2000, path: 1000, text: 200, writeBytes: 256 * 1024, lines: 400, runSec: 1800 };

/** One value as one word of sh, whatever is in it. */
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function pathOf(v, what = "path") {
  if (typeof v !== "string" || !v.trim()) no(`Which ${what}?`);
  if (v.length > LIMITS.path || CONTROL.test(v)) no("That isn't a path I can use.");
  if (!v.startsWith("/")) no("Give the whole path, starting with /.");
  return v;
}
/** A systemd unit's or a container's name. */
function nameOf(v) {
  if (typeof v !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.@:\\-]{0,199}$/.test(v)) no("That isn't the name of a service or a container.");
  return v;
}
function textOf(v, what) {
  if (typeof v !== "string" || !v.trim()) no(`What ${what}?`);
  if (v.length > LIMITS.text || CONTROL.test(v)) no("That's not something I can look for: keep it to one short line.");
  return v;
}
function whole(v, least, most, otherwise) {
  const n = Math.floor(Number(v));
  return v === undefined || v === null || v === "" || !Number.isFinite(n) ? otherwise : Math.min(most, Math.max(least, n));
}

/** What every script starts with: the tools of an administrator on the path, plain words, nothing that waits for a key. */
const HEAD = [
  'PATH="$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"; export PATH',
  "LC_ALL=C; export LC_ALL; PAGER=cat; export PAGER; SYSTEMD_PAGER=; export SYSTEMD_PAGER; SYSTEMD_COLORS=0; export SYSTEMD_COLORS",
  "has() { command -v \"$1\" >/dev/null 2>&1; }",
  // systemctl can be there with nothing behind it, in a container.
  "sd() { has systemctl && [ -d /run/systemd/system ]; }",
  // Managing a service needs root: sudo only where it asks for no password, for nothing can type one.
  'S=""; if [ "$(id -u)" != 0 ] && has sudo && sudo -n true 2>/dev/null; then S="sudo -n"; fi',
].join("\n");

/** Paths that hold keys, passwords and tokens, in lower case, as sh `case` patterns. The last word of each is a file or anything under a folder. */
const SECRET = [
  "*/.env", "*/.env.*", "*/*.env", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.kdbx", "*.ppk",
  "*/id_rsa*", "*/id_dsa*", "*/id_ecdsa*", "*/id_ed25519*", "*/.ssh", "*/.ssh/*", "*/.aws", "*/.aws/*", "*/.gnupg", "*/.gnupg/*", "*/.kube", "*/.kube/*",
  "*/.docker/config.json", "*/.config/gcloud", "*/.config/gcloud/*", "*/.config/gh", "*/.config/gh/*", "*/xode/server.json", "*/.npmrc", "*/.netrc", "*/.pgpass", "*/.my.cnf",
  "*/.git-credentials", "*/.pypirc", "*/.htpasswd", "*_history", "*/credentials", "*/credentials.*", "*/secrets.*", "*/secrets", "*/secrets/*", "*.tfstate", "*.tfstate.*",
  "*/wp-config.php", "/etc/shadow*", "/etc/gshadow*", "/etc/sudoers", "/etc/sudoers.d", "/etc/sudoers.d/*", "/etc/ssh/*key*", "/etc/ssl/private", "/etc/ssl/private/*",
  "/proc", "/proc/*", "/sys", "/sys/*", "/dev", "/dev/*", "/run/secrets", "/run/secrets/*", "/run/credentials", "/run/credentials/*",
];
/** Names that look like the above and are written to be read. */
const OPEN = ["*.env.example", "*.env.sample", "*.env.template", "*.env.dist", "*.env.defaults"];

const CLOSED = 'echo "X0 does not open that: it can hold keys or passwords." >&2; exit 97';

/**
 * Sets $p to where the path really leads, links followed, and stops there when it is one of SECRET. For a file not made yet it is the
 * folder that is followed, so a link cannot carry a write somewhere else.
 */
function follow(path, { missing = false } = {}) {
  return [
    `p=${q(path)}`,
    // Asked of what was named as well as of where it leads: a link called .env is somebody's secrets whatever it points at.
    "closed() { l=$(printf %s \"$1\" | tr '[:upper:]' '[:lower:]')",
    `case "$l" in ${OPEN.join("|")}) return 1;; ${SECRET.join("|")}) return 0;; esac; return 1; }`,
    `if closed "$p"; then ${CLOSED}; fi`,
    missing
      ? 'if [ -e "$p" ] || [ -L "$p" ]; then p=$(readlink -f -- "$p") || { echo "I can\'t follow that path." >&2; exit 96; }\nelse d=$(readlink -f -- "$(dirname -- "$p")") && [ -d "$d" ] || { echo "There is no such folder." >&2; exit 96; }; p="${d%/}/$(basename -- "$p")"; fi'
      : '[ -e "$p" ] || { echo "There is nothing at that path, or this account may not see it." >&2; exit 96; }\np=$(readlink -f -- "$p") || { echo "I can\'t follow that path." >&2; exit 96; }',
    `if closed "$p"; then ${CLOSED}; fi`,
  ].join("\n");
}
const FILE_ONLY = '[ -f "$p" ] || { echo "That is not a file." >&2; exit 96; }\n[ -r "$p" ] || { echo "This account may not read that file." >&2; exit 96; }';

/** grep's own way of leaving out what must not be read, by name: it never opens them. */
const GREP_OUT = [".env", ".env.*", "*.env", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.kdbx", "*.ppk", "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", ".npmrc", ".netrc",
  ".pgpass", ".my.cnf", ".git-credentials", ".pypirc", ".htpasswd", "*_history", "credentials", "credentials.*", "secrets.*", "*.tfstate", "*.tfstate.*", "wp-config.php", "shadow*", "gshadow*", "sudoers", "server.json"]
  .map((x) => `--exclude=${q(x)}`).concat([".ssh", ".aws", ".gnupg", ".kube", ".docker", "gcloud", "gh", "secrets", "private", "credentials", "sudoers.d", "node_modules", ".git", "proc", "sys", "dev"]
  .map((x) => `--exclude-dir=${q(x)}`)).join(" ");

const OPS = {
  health: {
    timeoutSec: 20,
    script: () => [
      'if [ -r /etc/os-release ]; then . /etc/os-release; echo "System: ${PRETTY_NAME:-$NAME}"; else echo "System: $(uname -sr)"; fi',
      'echo "Kernel: $(uname -r)  Processors: $( (nproc || getconf _NPROCESSORS_ONLN) 2>/dev/null)"',
      'echo "Up and load: $(uptime)"',
      "echo; echo 'Memory (MB):'; free -m 2>/dev/null || true",
      "echo; echo 'Disks:'; df -hP 2>/dev/null | grep -vE '^(tmpfs|devtmpfs|overlay|shm|udev|none|squashfs|/dev/loop)' || true",
      // Names only: a program's arguments are where people put passwords.
      "echo; echo 'Busiest (%cpu %mem name):'; (ps -eo pcpu,pmem,comm --sort=-pcpu 2>/dev/null || ps -o comm 2>/dev/null) | head -n 9",
      "if sd; then echo; echo 'Services that failed:'; f=$(systemctl --failed --no-legend --plain --no-pager 2>/dev/null | head -n 20); echo \"${f:-none}\"; fi",
      "if [ -e /var/run/reboot-required ]; then echo; echo 'It is waiting for a restart after updates.'; fi",
    ],
  },
  services: {
    timeoutSec: 20,
    script: () => [
      "if sd; then echo 'Services:'; systemctl list-units --type=service --state=running,failed,activating --no-legend --plain --no-pager 2>&1 | awk '{print $1, $3, $4}' | head -n 120; fi",
      "if has docker; then echo; echo 'Containers (name, image, state, ports):'; { docker ps -a --format '{{.Names}} | {{.Image}} | {{.Status}} | {{.Ports}}' 2>/dev/null || $S docker ps -a --format '{{.Names}} | {{.Image}} | {{.Status}} | {{.Ports}}' 2>&1; } | head -n 60; fi",
      "if ! sd && ! has docker; then echo 'Programs running:'; ps -o pid,comm 2>/dev/null | head -n 60; fi",
    ],
  },
  logs: {
    timeoutSec: 30,
    script: (a) => {
      const lines = whole(a.lines, 1, LIMITS.lines, 100);
      const find = a.find === undefined || a.find === "" ? "" : textOf(a.find, "should I look for");
      // Looked for in more than is shown: the last few thousand lines, then the last `lines` of what matched.
      const take = find ? 5000 : lines;
      const only = find ? ` | { grep -iF -- ${q(find)} || echo "Nothing in the last ${take} lines says that."; } | tail -n ${lines}` : "";
      if (a.from === "service") {
        const n = q(nameOf(a.name));
        return ["has journalctl || { echo 'This server keeps no service logs.' >&2; exit 96; }", `$S journalctl -u ${n} -n ${take} --no-pager -o short-iso 2>&1${only}`];
      }
      if (a.from === "container") {
        const n = q(nameOf(a.name));
        return ["has docker || { echo 'There is no Docker here.' >&2; exit 96; }", `{ docker logs --timestamps --tail ${take} ${n} 2>&1 || $S docker logs --timestamps --tail ${take} ${n} 2>&1; }${only}`];
      }
      if (a.from === "file") return [follow(pathOf(a.name, "log file")), FILE_ONLY, `tail -n ${take} -- "$p"${only}`];
      return no("Logs come from a service, a container or a file.");
    },
  },
  list: {
    timeoutSec: 15,
    script: (a) => [follow(pathOf(a.path, "folder")), 'echo "$p"', 'ls -lA -- "$p" 2>&1 | head -n 300'],
  },
  read: {
    timeoutSec: 15,
    script: (a) => {
      const from = whole(a.from, 1, 10_000_000, 1);
      const lines = whole(a.lines, 1, LIMITS.lines, 200);
      return [follow(pathOf(a.path, "file")), FILE_ONLY, 'echo "$p: $(wc -l < "$p" | tr -d " ") lines"', `sed -n ${q(`${from},${from + lines - 1}p;${from + lines - 1}q`)} "$p"`];
    },
  },
  find: {
    timeoutSec: 30,
    script: (a) => {
      const text = q(textOf(a.text, "should I look for"));
      return [follow(pathOf(a.path, "folder")),
        // No pipe before the count is known: grep's own "not found" is an answer, not a failure.
        `grep -rnIF ${GREP_OUT} -e ${text} -- "$p" 2>/dev/null | cut -c1-300 | head -n 100 | { o=$(cat); echo "\${o:-Nothing there says that.}"; }`];
    },
  },
  raw: {
    timeoutSec: 20,
    script: (a) => [
      follow(pathOf(a.path, "file"), { missing: true }),
      'if [ ! -e "$p" ]; then echo "new"; echo "$p"; exit 0; fi', FILE_ONLY,
      `[ "$(wc -c < "$p")" -le ${LIMITS.writeBytes} ] || { echo "That file is too big for me to change." >&2; exit 96; }`,
      'echo "sum $(cksum < "$p" | tr " " -)"; echo "$p"; base64 < "$p"',
    ],
  },
  run: {
    change: true,
    script: (a) => {
      if (typeof a.command !== "string" || !a.command.trim()) no("What should I run?");
      if (a.command.length > LIMITS.command) no("That command is too long to show whole. Put it in a file on the server first, or do it in steps.");
      if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(a.command)) no("That command has characters in it that can't be shown."); // eslint-disable-line no-control-regex
      const inside = a.folder ? [`cd -- ${q(pathOf(a.folder, "folder"))} || exit 96`] : [];
      return ["unset LC_ALL", ...inside, `if has bash; then exec bash -lc ${q(a.command)}; else exec sh -c ${q(a.command)}; fi`];
    },
    timeout: (a) => whole(a.timeoutSec, 5, LIMITS.runSec, 600),
  },
  write: {
    change: true, timeoutSec: 30,
    // `sum` is the checksum of the file the person was shown ("new" when there was none): one that changed since is left alone.
    script: (a) => {
      const path = pathOf(a.path, "file");
      if (typeof a.content !== "string" || Buffer.byteLength(a.content) > LIMITS.writeBytes) no("That's more than I can write to one file.");
      if (a.sum !== "new" && !/^[0-9]{1,12}-[0-9]{1,12}$/.test(String(a.sum))) no("I have to read that file before I change it.");
      const b64 = Buffer.from(a.content, "utf8").toString("base64").replace(/.{1,1000}/g, "$&\n");
      return [
        follow(path, { missing: true }),
        'now=new; if [ -e "$p" ]; then [ -f "$p" ] || { echo "That is not a file." >&2; exit 96; }; now=$(cksum < "$p" | tr " " -); fi',
        `[ "$now" = ${q(a.sum)} ] || { echo "That file changed since I read it. Nothing was written." >&2; exit 95; }`,
        // The file as it was is kept out of the way of whatever reads that folder (a copy beside an nginx site is a second site).
        'if [ "$now" != new ]; then b="$HOME/.x0/before"; mkdir -p "$b" && chmod 700 "$HOME/.x0" "$b" && b="$b/$(date +%Y%m%d-%H%M%S)-$(basename -- "$p")" && cp -p -- "$p" "$b" || { echo "I could not keep a copy of it first, so I left it alone." >&2; exit 96; }; fi',
        't=$(mktemp "$(dirname -- "$p")/.x0.XXXXXX") || { echo "This account may not write there." >&2; exit 96; }',
        "trap 'rm -f -- \"$t\"' EXIT",
        // Into the new copy, then into place in one move: nobody ever reads half a file. An old file keeps its owner and mode.
        'if [ "$now" != new ]; then cp -p -- "$p" "$t" || exit 96; else chmod 644 "$t"; fi',
        `base64 -d > "$t" <<'X0_END' || { echo "It could not be written." >&2; exit 96; }\n${b64}X0_END`,
        'mv -f -- "$t" "$p" || exit 96',
        'echo "Wrote $p."; if [ "$now" != new ]; then echo "The file as it was: $b"; fi',
      ];
    },
  },
  control: {
    change: true, timeoutSec: 120,
    script: (a) => {
      const n = q(nameOf(a.name));
      const acts = a.kind === "container" ? ["restart", "start", "stop"] : ["restart", "reload", "start", "stop"];
      if (a.kind !== "service" && a.kind !== "container") no("Is that a service or a container?");
      if (!acts.includes(a.action)) no(`A ${a.kind} can be told to ${acts.join(", ")}.`);
      return a.kind === "container"
        ? [`{ docker ${a.action} ${n} 2>/dev/null || $S docker ${a.action} ${n}; } || exit 1`, `docker ps -a --filter name=${n} --format '{{.Names}}: {{.Status}}' 2>/dev/null || true`]
        : [`$S systemctl ${a.action} ${n} || { c=$?; $S systemctl status ${n} --no-pager -n 15 2>&1 | tail -n 20; exit $c; }`, `echo "${a.action}: done. It is now $(systemctl is-active ${n} 2>/dev/null)."`];
    },
  },
};

/** The script of one op. `change`: it needs the person's yes, and a server set to look only refuses it. */
function build(op, args) {
  const def = Object.prototype.hasOwnProperty.call(OPS, op) ? OPS[op] : null;
  if (!def) no("This server doesn't know how to do that. Update xode on it.");
  const a = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  const lines = def.script(a);
  // In braces, so the shell has read all of it before the first line runs: it comes in on stdin, and nothing in it may eat the rest.
  return { script: `${HEAD}\n{\n${lines.join("\n")}\n} </dev/null\n`, change: def.change === true, timeoutSec: def.timeout ? def.timeout(a) : def.timeoutSec };
}

module.exports = { build, OpError, LIMITS, q };
