// A Scroll that runs sideways (`props.horizontal`, the phone's components/Scroll.tsx): a row longer than its box, moved
// with the mouse wheel, a trackpad's sideways swipe, a drag with the mouse, or a finger. No scroll bar is drawn: the item
// cut at the edge is what says there is more, as on the phone. First use: what is on a message, inside the type box
// (capability BoxFiles; TAILZU-BACKEND docs/talk-door.md 3a).
//
// nodes.js draws the box (scrollXNode), gate.js bindHandlers wires it after each paint (bindScrollX), and navigation.js
// repaint keeps its place: the scroll offset comes back with every box's (live.js holdView), and a row that gained an item
// on the same screen slides to its end so the newest one, or the file on its way, can be seen (scrollXHold, scrollXFollow).

/** The box. The row's own style comes last, so its gap, padding and alignment are the tree's; items never shrink (.tz-sx). */
function scrollXNode(p, s, kids) {
  const own = cls(p).replace(/^ class="|"$/g, "");
  return '<div class="tz-sx' + (own ? " " + own : "") + '" data-sx style="position:relative;display:flex;' +
    "flex-direction:row;align-items:center;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;flex-shrink:0;" + s + '">' + kids + "</div>";
}

/** How far a wheel turn moves the row, in pixels: a line is 16, a page is the box's width. */
function scrollXWheelPx(e, width) {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? width : 1;
  // A plain mouse wheel turns up and down; a trackpad already says sideways, and the browser moves the row for it.
  const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? 0 : e.deltaY;
  return d * unit;
}

/** Whether the row can still move by `dx` (it is not already at that end). */
function scrollXCanMove(el, dx) {
  const most = el.scrollWidth - el.clientWidth;
  if (most <= 0 || !dx) return false;
  return dx > 0 ? el.scrollLeft < most - 0.5 : el.scrollLeft > 0.5;
}

/** A drag only starts after the pointer has gone this far, so a click on an item (its cross) stays a click. */
const SCROLL_X_DRAG_PX = 5;

function bindScrollX(root) {
  root.querySelectorAll("[data-sx]").forEach((el) => {
    if (el.__sx) return;
    el.__sx = true;
    el.addEventListener("wheel", (e) => {
      const dx = scrollXWheelPx(e, el.clientWidth);
      // At an end, or nothing to move: the wheel is the page's.
      if (!scrollXCanMove(el, dx)) return;
      e.preventDefault();
      el.scrollLeft += dx;
    }, { passive: false });
    // A drag with the mouse (a finger and a pen scroll the box natively).
    let x0 = null, left0 = 0, dragging = false, id = null;
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest("input, textarea, [contenteditable]")) return;
      x0 = e.clientX; left0 = el.scrollLeft; dragging = false; id = e.pointerId;
    });
    el.addEventListener("pointermove", (e) => {
      if (x0 === null || e.pointerId !== id) return;
      const dx = e.clientX - x0;
      if (!dragging) {
        if (Math.abs(dx) < SCROLL_X_DRAG_PX || el.scrollWidth <= el.clientWidth) return;
        dragging = true;
        el.classList.add("tz-sx-drag");
        try { el.setPointerCapture(id); } catch { /* the pointer is gone */ }
      }
      el.scrollLeft = left0 - dx;
    });
    const end = (e) => {
      if (x0 === null || (e && e.pointerId !== id)) return;
      x0 = null;
      if (!dragging) return;
      el.classList.remove("tz-sx-drag");
      try { el.releasePointerCapture(id); } catch { /* already released */ }
      // The click that ends a drag is the drag's, not the item's under the pointer.
      const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
      el.addEventListener("click", eat, { capture: true, once: true });
      setTimeout(() => el.removeEventListener("click", eat, { capture: true }), 0);
      dragging = false;
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  });
}

/** Before a repaint of the same screen: how many items each sideways row holds, by its place among them. */
function scrollXHold(view) {
  return Array.from(view.querySelectorAll("[data-sx]")).map((el) => el.children.length);
}

/** After it: a row that holds more than it did slides to its end, where the new item is. */
function scrollXFollow(view, held) {
  if (!held) return;
  Array.from(view.querySelectorAll("[data-sx]")).forEach((el, i) => {
    if (held[i] === undefined || el.children.length <= held[i]) return;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    try { el.scrollTo({ left: el.scrollWidth, behavior: reduce ? "auto" : "smooth" }); } catch { el.scrollLeft = el.scrollWidth; }
  });
}

if (typeof module === "object" && module && module.exports) {
  module.exports = { scrollXWheelPx, scrollXCanMove, scrollXHold, scrollXFollow, SCROLL_X_DRAG_PX };
}
