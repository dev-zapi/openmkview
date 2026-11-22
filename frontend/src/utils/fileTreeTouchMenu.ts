/**
 * Touch long-press → context menu bridge for the Pierre file tree.
 *
 * The tree's ⋮ trigger only appears on hover/focus, so on touch the tap that
 * would reveal it activates the row instead (which opens the file and closes
 * the mobile drawer). Long-press is the iOS HIG gesture for context menus, so
 * this detects touch-and-hold and replays it as a `contextmenu` event on the
 * row — the library's existing right-click path renders the menu at the touch
 * point. Library drag-and-drop must stay disabled on touch, otherwise the
 * library's own long-press (drag) wins the gesture and suppresses `contextmenu`.
 */

/** Coarse pointer = touch is the primary input (phones, tablets). */
export const isCoarsePointer = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches;

const LONG_PRESS_DELAY_MS = 500;
const LONG_PRESS_MOVE_THRESHOLD_PX = 10;
// How long the post-menu click swallow stays armed when the browser never
// synthesizes a click (Safari is inconsistent about compat mouse events).
const CLICK_SWALLOW_WINDOW_MS = 800;

function findRowElement(event: Event): HTMLElement | null {
  if (typeof event.composedPath !== 'function') return null;
  for (const entry of event.composedPath()) {
    if (entry instanceof HTMLElement && entry.dataset.type === 'item') return entry;
  }
  return null;
}

function firstTouchPoint(event: Event): { x: number; y: number } | null {
  const touches = (event as TouchEvent).touches;
  const touch = touches && touches.length > 0 ? touches[0] : null;
  return touch ? { x: touch.clientX, y: touch.clientY } : null;
}

/**
 * Wires touch-and-hold on tree rows to the library's context menu. Returns a
 * disposer. Only call on coarse-pointer devices; desktop uses right-click.
 */
export function setupTouchLongPressMenu(host: HTMLElement): () => void {
  let pressPoint: { x: number; y: number } | null = null;
  let pressRow: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // True between the menu opening and this press ending; the press's remaining
  // default behavior must be swallowed so the compatibility mouse sequence on
  // finger-up can't activate the row (opening the file under the menu) or hit
  // the menu wash (closing the menu instantly).
  let menuOpenForPress = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const swallowClick = (event: Event) => {
    // The ghost click we must eat targets the row (or the menu wash). A tap
    // on a menu item is legitimate and goes through — otherwise a fast user
    // loses their first menu tap to the swallow.
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('[data-file-tree-context-menu-root="true"]')
    ) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
  };

  const disarmClickSwallow = () => {
    document.removeEventListener('click', swallowClick, true);
  };

  const detachPressListeners = () => {
    document.removeEventListener('touchmove', handleTouchMove);
    document.removeEventListener('touchend', handleTouchEnd, true);
    document.removeEventListener('touchcancel', handleTouchCancel);
  };

  const resetPress = () => {
    clearTimer();
    detachPressListeners();
    pressPoint = null;
    pressRow = null;
    menuOpenForPress = false;
  };

  const fire = () => {
    timer = null;
    if (!pressRow || !pressPoint) return;
    menuOpenForPress = true;
    // Swallow the first synthesized click after finger-up; disarm on a timeout
    // so a browser that skips synthesis doesn't eat the next real tap.
    document.addEventListener('click', swallowClick, true);
    setTimeout(disarmClickSwallow, CLICK_SWALLOW_WINDOW_MS);
    pressRow.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: pressPoint.x,
        clientY: pressPoint.y,
      }),
    );
  };

  const handleTouchMove = (event: Event) => {
    if (!pressPoint) return;
    const point = firstTouchPoint(event);
    if (!point) return;
    const dx = point.x - pressPoint.x;
    const dy = point.y - pressPoint.y;
    if (dx * dx + dy * dy > LONG_PRESS_MOVE_THRESHOLD_PX * LONG_PRESS_MOVE_THRESHOLD_PX) {
      resetPress();
    }
  };

  const handleTouchEnd = (event: Event) => {
    if (!pressPoint && !menuOpenForPress) return;
    clearTimer();
    if (menuOpenForPress) {
      // Suppresses the compatibility mousedown/mouseup/click sequence.
      event.preventDefault();
    }
    detachPressListeners();
    pressPoint = null;
    pressRow = null;
    menuOpenForPress = false;
  };

  const handleTouchCancel = () => {
    resetPress();
  };

  const handleTouchStart = (event: Event) => {
    const touches = (event as TouchEvent).touches;
    if (pressPoint || !touches || touches.length !== 1) return;
    const row = findRowElement(event);
    const point = firstTouchPoint(event);
    if (!row || !point) return;
    pressRow = row;
    pressPoint = point;
    timer = setTimeout(fire, LONG_PRESS_DELAY_MS);
    document.addEventListener('touchmove', handleTouchMove, { passive: true });
    // Capture + non-passive: runs before anything can stopPropagation, and
    // preventDefault must be allowed (it kills the compat mouse events).
    document.addEventListener('touchend', handleTouchEnd, { capture: true, passive: false });
    document.addEventListener('touchcancel', handleTouchCancel);
  };

  // Passive: scrolling the tree must never be blocked by long-press tracking.
  host.addEventListener('touchstart', handleTouchStart, { passive: true });

  return () => {
    resetPress();
    disarmClickSwallow();
    host.removeEventListener('touchstart', handleTouchStart);
  };
}
