// Drag to reorder the items of a list, with a mouse or a finger. A mouse drag starts after a few
// pixels of movement; on a touch screen the finger holds still briefly first, so a normal swipe
// still scrolls the list. The item moves in the DOM as it passes its neighbours; `onEnd` gets the
// list and the new order of its `data-sort-id`s, only when it changed.
//
// Attached once to a container that outlives re-renders: any element whose children carry
// data-sort-id is a sortable list, and an item stays within its own list.

const MOUSE_SLOP = 6;
const TOUCH_HOLD_MS = 450;
const TOUCH_SLOP = 8;
const EDGE = 48;

/**
 * @param root      container of the sortable lists (stays in the page)
 * @param handle    selector of the part of an item that starts a drag
 * @param scroller  the scrolling ancestor, scrolled when the pointer nears its edges
 * @param onEnd(list, ids)  called when a drag ends with a new order
 */
export function makeSortable(root, { handle, scroller, onEnd }) {
  let drag = null;

  const items = (list) => [...list.children].filter((n) => n.dataset.sortId);
  const order = (list) => items(list).map((n) => n.dataset.sortId).join('\n');

  function begin(p) {
    p.started = true;
    p.before = order(p.list);
    p.item.classList.add('dragging');
    p.list.classList.add('sorting');
    navigator.vibrate?.(10);
    p.raf = requestAnimationFrame(autoScroll);
  }

  function move(y) {
    const p = drag;
    p.y = y;
    const { item } = p;
    const top = p.top0 + (y - p.y0) + (scroller.scrollTop - p.scroll0);
    const bottom = top + item.offsetHeight;
    // Swap with a neighbour once the dragged item passes its middle.
    let next = item.nextElementSibling;
    while (next?.dataset.sortId && bottom > next.offsetTop + next.offsetHeight / 2) {
      next.after(item);
      next = item.nextElementSibling;
    }
    let prev = item.previousElementSibling;
    while (prev?.dataset.sortId && top < prev.offsetTop + prev.offsetHeight / 2) {
      prev.before(item);
      prev = item.previousElementSibling;
    }
    item.style.transform = `translateY(${top - item.offsetTop}px)`;
  }

  function autoScroll() {
    const p = drag;
    if (!p?.started) return;
    const r = scroller.getBoundingClientRect();
    const step = p.y < r.top + EDGE ? -8 : p.y > r.bottom - EDGE ? 8 : 0;
    if (step) {
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop !== before) move(p.y);
    }
    p.raf = requestAnimationFrame(autoScroll);
  }

  function finish(commit) {
    const p = drag;
    drag = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (!p.started) return;
    cancelAnimationFrame(p.raf);
    p.item.classList.remove('dragging');
    p.item.style.transform = '';
    p.list.classList.remove('sorting');
    // The click that ends the drag must not also open or toggle the item.
    const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 400);
    const changed = commit && order(p.list) !== p.before;
    onEnd?.(p.list, changed ? items(p.list).map((n) => n.dataset.sortId) : null);
  }

  root.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0 || !e.target.closest(handle)) return;
    const item = e.target.closest('[data-sort-id]');
    const list = item?.parentElement;
    if (!item || !root.contains(list) || items(list).length < 2) return;
    const p = {
      item, list, id: e.pointerId, touch: e.pointerType !== 'mouse', x0: e.clientX, y0: e.clientY, y: e.clientY,
      top0: item.offsetTop, scroll0: scroller.scrollTop, started: false,
    };
    drag = p;
    if (p.touch) p.timer = setTimeout(() => { if (drag === p) begin(p); }, TOUCH_HOLD_MS);
  });

  window.addEventListener('pointermove', (e) => {
    const p = drag;
    if (!p || e.pointerId !== p.id) return;
    const far = Math.hypot(e.clientX - p.x0, e.clientY - p.y0);
    if (!p.started) {
      if (p.touch) { if (far > TOUCH_SLOP) finish(false); return; } // a swipe: let it scroll
      if (far < MOUSE_SLOP) return;
      begin(p);
    }
    e.preventDefault();
    move(e.clientY);
  }, { passive: false });

  // Once a touch drag has started, the page must not scroll under the finger.
  root.addEventListener('touchmove', (e) => { if (drag?.started) e.preventDefault(); }, { passive: false });
  root.addEventListener('contextmenu', (e) => { if (drag) e.preventDefault(); });
  window.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.id) finish(true); });
  window.addEventListener('pointercancel', (e) => { if (drag && e.pointerId === drag.id) finish(false); });
  return { active: () => Boolean(drag?.started) };
}
