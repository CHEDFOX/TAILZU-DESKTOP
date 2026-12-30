/**
 * WHAT IS SAID BETWEEN THIS COMPUTER AND AN ANDROID PHONE BEING MIRRORED.
 *
 * The phone's end is scrcpy's server (assets/phone/scrcpy-server, docs/third-party/scrcpy.md), a small program adb starts on the
 * phone for as long as the window is open; nothing is installed. Its protocol is its own and changes between versions, so this
 * file speaks exactly SERVER_VERSION's, and the server refuses any other.
 *
 *   the picture   one socket: the phone's name (64 bytes), the codec, then packets. A "session" packet says the picture's size (again
 *                 each time the phone is turned); every other is a piece of H.264 with a 12-byte head. (createReader)
 *   the hands     another socket: one message for each touch, key, or piece of text (the functions below), and what the phone
 *                 says back, its clipboard when it was asked for (createReplies).
 *
 * Pure: bytes in, bytes out. Loaded by the main process and node --test.
 */
"use strict";

const SERVER_VERSION = "5.2";
/** The file as it was released, so a damaged or swapped copy is never started on anyone's phone. */
const SERVER_SHA256 = "24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56";

const NAME_BYTES = 64;
const H264 = 0x68323634;
/** A packet bigger than this is not a picture: the stream has gone wrong. */
const MAX_PACKET = 32 << 20;

/** The codec's name as WebCodecs takes it ("avc1.42c028"), read from the stream's own SPS; "" when there is none in `buf`. */
function codecOf(buf) {
  for (let i = 0; i + 6 < buf.length; i++) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1 && (buf[i + 3] & 0x1f) === 7) {
      return "avc1." + [buf[i + 4], buf[i + 5], buf[i + 6]].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
  }
  return "";
}

/**
 * The picture's socket, read as it comes in pieces of any size.
 * `on`: name(string), size({ width, height }), config({ codec, data }), frame({ data, key, at }), bad(why).
 * After `bad` nothing more is read.
 */
function createReader(on) {
  let held = Buffer.alloc(0), parts = [], waiting = 0, need = 1 + NAME_BYTES + 4, state = "head", meta = null, dead = false;
  const bad = (why) => { dead = true; parts = []; held = Buffer.alloc(0); on.bad(why); };

  function take(b) {
    if (state === "head") {
      // The first byte is only there to say somebody is listening (a forwarded port opens whether or not the server does).
      const raw = b.subarray(1, 1 + NAME_BYTES), end = raw.indexOf(0);
      const codec = b.readUInt32BE(1 + NAME_BYTES);
      if (codec !== H264) return bad(codec <= 1 ? "no picture" : "a codec this app did not ask for");
      on.name(raw.toString("utf8", 0, end < 0 ? NAME_BYTES : end));
      state = "packet"; need = 12;
      return undefined;
    }
    if (state === "packet") {
      if (b[0] & 0x80) { on.size({ width: b.readUInt32BE(4), height: b.readUInt32BE(8) }); return undefined; }
      const size = b.readUInt32BE(8);
      if (!size || size > MAX_PACKET) return bad("a packet of " + size + " bytes");
      meta = { config: !!(b[0] & 0x40), key: !!(b[0] & 0x20), at: (b.readUInt32BE(0) & 0x1fffffff) * 4294967296 + b.readUInt32BE(4) };
      state = "body"; need = size;
      return undefined;
    }
    if (meta.config) on.config({ codec: codecOf(b), data: b });
    else on.frame({ data: b, key: meta.key, at: meta.at });
    state = "packet"; need = 12;
    return undefined;
  }

  return {
    push(chunk) {
      if (dead) return;
      parts.push(chunk); waiting += chunk.length;
      // Joined only once there is enough for the next piece: a big frame comes in dozens of chunks.
      if (held.length + waiting < need) return;
      held = Buffer.concat([held, ...parts]); parts = []; waiting = 0;
      while (!dead && held.length >= need) {
        const b = held.subarray(0, need);
        held = held.subarray(need);
        take(b);
      }
    },
  };
}

/** What the phone says back on the hands' socket. `on`: clipboard(text), bad(why). */
function createReplies(on) {
  let held = Buffer.alloc(0), dead = false;
  return {
    push(chunk) {
      if (dead) return;
      held = held.length ? Buffer.concat([held, chunk]) : chunk;
      for (;;) {
        if (!held.length) return;
        const type = held[0];
        if (type === 0) {
          if (held.length < 5) return;
          const n = held.readUInt32BE(1);
          if (n > 1 << 18) { dead = true; on.bad("a clipboard of " + n + " bytes"); return; }
          if (held.length < 5 + n) return;
          on.clipboard(held.toString("utf8", 5, 5 + n));
          held = held.subarray(5 + n);
        } else if (type === 1) {
          if (held.length < 9) return;
          held = held.subarray(9);
        } else { dead = true; on.bad("a reply of kind " + type); return; }
      }
    },
  };
}

// ---- The hands -----------------------------------------------------------------------------------------------------------------

const TOUCH = { down: 0, up: 1, move: 2 };
/** Android's names for the keys a computer's keyboard and this window's buttons have (android.view.KeyEvent). */
const KEY = Object.freeze({
  home: 3, back: 4, up: 19, down: 20, left: 21, right: 22, volumeUp: 24, volumeDown: 25, power: 26, a: 29, tab: 61, enter: 66,
  backspace: 67, pageUp: 92, pageDown: 93, escape: 111, delete: 112, lineStart: 122, lineEnd: 123, recents: 187, y: 53, z: 54,
});
const META = Object.freeze({ shift: 0x41, alt: 0x12, ctrl: 0x3000 });
/** One finger, and the second one of a pinch. */
const FINGER = Object.freeze({ one: -2n, two: -3n });
const TEXT_BYTES = 300;
const CLIPBOARD_BYTES = (1 << 18) - 14;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const whole = (v, hi) => clamp(Math.round(Number(v) || 0), 0, hi);

/** A place in the picture, and the picture's size: a touch meant for the picture as it was before the phone was turned is dropped there. */
function placeAt(buf, at, p) {
  buf.writeInt32BE(whole(p.x, p.width - 1), at);
  buf.writeInt32BE(whole(p.y, p.height - 1), at + 4);
  buf.writeUInt16BE(whole(p.width, 0xffff), at + 8);
  buf.writeUInt16BE(whole(p.height, 0xffff), at + 10);
}

/** p: { kind: "down"|"move"|"up", x, y, width, height, second? } */
function touch(p) {
  const b = Buffer.alloc(32);
  b[0] = 2; b[1] = TOUCH[p.kind];
  b.writeBigInt64BE(p.second ? FINGER.two : FINGER.one, 2);
  placeAt(b, 10, p);
  b.writeUInt16BE(p.kind === "up" ? 0 : 0xffff, 22);
  return b;
}

/** p: { x, y, width, height, dx, dy } in notches of a wheel, up and left positive, as Android has them. */
function scroll(p) {
  const b = Buffer.alloc(21);
  const fixed = (v) => clamp(Math.round(clamp((Number(v) || 0) / 16, -1, 1) * 0x8000), -0x8000, 0x7fff);
  b[0] = 3;
  placeAt(b, 1, p);
  b.writeInt16BE(fixed(p.dx), 13); b.writeInt16BE(fixed(p.dy), 15);
  return b;
}

function key(code, down, meta = 0, repeat = 0) {
  const b = Buffer.alloc(14);
  b[1] = down ? 0 : 1;
  b.writeInt32BE(code, 2); b.writeInt32BE(repeat, 6); b.writeInt32BE(meta, 10);
  return b;
}
/** A key pressed and let go. */
const press = (code, meta = 0) => Buffer.concat([key(code, true, meta), key(code, false, meta)]);

/** `text` cut to `max` bytes, never through a character. */
function cut(text, max) {
  const raw = Buffer.from(String(text), "utf8");
  if (raw.length <= max) return raw;
  let n = max;
  while (n > 0 && (raw[n] & 0xc0) === 0x80) n--;
  return raw.subarray(0, n);
}

/** Text put in the phone's clipboard, and pasted where its cursor is. */
function paste(text) {
  const raw = cut(text, CLIPBOARD_BYTES), b = Buffer.alloc(14);
  b[0] = 9; b[9] = 1; b.writeUInt32BE(raw.length, 10);
  return Buffer.concat([b, raw]);
}

/**
 * Text typed on the phone. Android can press keys only for what its own keyboard map has, plain ASCII for sure, and drops the
 * rest without a word; anything else (Hindi, an accent, an emoji), and anything long, is pasted, which every text box takes.
 */
function typed(text) {
  const s = String(text);
  if (!s) return Buffer.alloc(0);
  if (!/^[\x20-\x7e]*$/.test(s) || s.length > TEXT_BYTES) return paste(s);
  const b = Buffer.alloc(5);
  b[0] = 1; b.writeUInt32BE(s.length, 1);
  return Buffer.concat([b, Buffer.from(s, "ascii")]);
}

/** Copy (or cut) what is selected on the phone, and send it here. */
const copy = (cutIt = false) => Buffer.from([8, cutIt ? 2 : 1]);
/** Back; or, with the phone's screen off, wake it. */
const backOrWake = () => Buffer.from([4, 0, 4, 1]);
/** The phone's own screen, dark or lit; the picture here goes on either way. */
const display = (on) => Buffer.from([10, on ? 1 : 0]);
const notifications = () => Buffer.from([5]);
const rotate = () => Buffer.from([11]);
/** Ask for the picture from the start again: the size, and a whole frame. */
const fresh = () => Buffer.from([17]);

module.exports = {
  SERVER_VERSION, SERVER_SHA256, KEY, META, codecOf, createReader, createReplies,
  touch, scroll, key, press, typed, paste, copy, backOrWake, display, notifications, rotate, fresh,
};
