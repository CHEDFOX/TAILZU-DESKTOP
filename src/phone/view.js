// THE PHONE'S WINDOW, THE PART THAT ONLY REASONS: where a click on the picture is on the phone, and what a key on this keyboard is
// there. Loaded by phone.html (window.TailzuPhoneView) and node --test.
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make();
  else root.TailzuPhoneView = make();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** The picture whole and centred in the room there is: { x, y, width, height, scale } in the page's points. */
  function fit(room, picture) {
    const scale = Math.min(room.width / picture.width, room.height / picture.height);
    const width = picture.width * scale, height = picture.height * scale;
    return { x: (room.width - width) / 2, y: (room.height - height) / 2, width, height, scale };
  }

  /** A point of the page as a point of the picture, held inside it; `inside` says whether it was. */
  function place(point, box, picture) {
    const x = ((point.x - box.x) / box.width) * picture.width, y = ((point.y - box.y) / box.height) * picture.height;
    const hold = (v, most) => Math.min(most - 1, Math.max(0, Math.round(v)));
    return { x: hold(x, picture.width), y: hold(y, picture.height), inside: x >= 0 && y >= 0 && x < picture.width && y < picture.height };
  }

  /** The second finger of a pinch: across the middle of the picture from the first. */
  const across = (p, picture) => ({ x: picture.width - 1 - p.x, y: picture.height - 1 - p.y });

  /** A wheel's or a trackpad's movement as notches of a wheel, up and left positive. */
  function notches(e) {
    const unit = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;
    return { dx: -(e.deltaX || 0) / unit, dy: -(e.deltaY || 0) / unit };
  }

  const KEYS = {
    Enter: "enter", Backspace: "backspace", Delete: "delete", Tab: "tab", Escape: "back", ArrowUp: "up", ArrowDown: "down",
    ArrowLeft: "left", ArrowRight: "right", Home: "lineStart", End: "lineEnd", PageUp: "pageUp", PageDown: "pageDown",
  };
  /**
   * What a key press is to the phone: { key, meta } to press there, { copy } or { cut }, "own" when this page's own paste takes it,
   * or null for anything else (a character: it comes as text).
   */
  function keyOf(e, mac) {
    const mod = mac ? e.metaKey : e.ctrlKey;
    if (mod && !e.altKey) {
      const k = String(e.key || "").toLowerCase();
      if (k === "v") return "own";
      if (k === "c") return { copy: true };
      if (k === "x") return { cut: true };
      if (k === "a" || k === "z" || k === "y") return { key: k, meta: ["ctrl", ...(e.shiftKey ? ["shift"] : [])] };
    }
    const key = KEYS[e.key];
    if (!key) return null;
    return { key, meta: [...(e.shiftKey ? ["shift"] : []), ...(e.ctrlKey ? ["ctrl"] : []), ...(e.altKey ? ["alt"] : [])] };
  }

  return { fit, place, across, notches, keyOf };
});
