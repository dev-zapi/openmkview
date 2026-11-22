import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTouchLongPressMenu } from '../../utils/fileTreeTouchMenu';

interface FakeTouch {
  identifier: number;
  clientX: number;
  clientY: number;
  target: EventTarget | null;
}

const makeTouchEvent = (type: string, touch: FakeTouch | null): Event => {
  const event = new Event(type, { bubbles: true, composed: true, cancelable: true });
  const touches = touch ? [touch] : [];
  Object.defineProperty(event, 'touches', { value: touches });
  Object.defineProperty(event, 'changedTouches', { value: touch ? [touch] : [] });
  return event;
};

describe('setupTouchLongPressMenu', () => {
  let host: HTMLElement;
  let row: HTMLButtonElement;
  let dispose: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    row = document.createElement('button');
    row.dataset.type = 'item';
    row.dataset.itemPath = '/README.md';
    host.appendChild(row);
    document.body.appendChild(host);
    dispose = setupTouchLongPressMenu(host);
  });

  afterEach(() => {
    dispose();
    host.remove();
    vi.useRealTimers();
  });

  const press = (x = 100, y = 200) => {
    const touch: FakeTouch = { identifier: 0, clientX: x, clientY: y, target: row };
    row.dispatchEvent(makeTouchEvent('touchstart', touch));
    return touch;
  };

  const lift = () => {
    const event = makeTouchEvent('touchend', null);
    document.dispatchEvent(event);
    return event;
  };

  it('replays a held press as contextmenu on the row at the touch point', () => {
    const seen: MouseEvent[] = [];
    row.addEventListener('contextmenu', (e) => seen.push(e as MouseEvent));
    press(120, 240);
    vi.advanceTimersByTime(500);
    expect(seen).toHaveLength(1);
    expect(seen[0].clientX).toBe(120);
    expect(seen[0].clientY).toBe(240);
    lift();
  });

  it('does nothing for a quick tap', () => {
    const seen: Event[] = [];
    row.addEventListener('contextmenu', (e) => seen.push(e));
    press();
    vi.advanceTimersByTime(300);
    const up = lift();
    vi.advanceTimersByTime(500);
    expect(seen).toHaveLength(0);
    // A normal tap must keep its default behavior (compat click etc.).
    expect(up.defaultPrevented).toBe(false);
  });

  it('cancels when the finger moves past the threshold', () => {
    const seen: Event[] = [];
    row.addEventListener('contextmenu', (e) => seen.push(e));
    const touch = press();
    const move = makeTouchEvent('touchmove', { ...touch, clientX: touch.clientX + 30 });
    document.dispatchEvent(move);
    vi.advanceTimersByTime(600);
    expect(seen).toHaveLength(0);
  });

  it('suppresses finger-up default and the following click once the menu opened', () => {
    const rowClicks: Event[] = [];
    row.addEventListener('click', (e) => rowClicks.push(e));
    press();
    vi.advanceTimersByTime(500);
    const up = lift();
    expect(up.defaultPrevented).toBe(true);
    // The compatibility click after finger-up must never reach the row —
    // otherwise the row activates and closes the drawer under the open menu.
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(rowClicks).toHaveLength(0);
  });

  it('lets menu-item clicks through while swallowing the row ghost click', () => {
    const menuClicks: Event[] = [];
    // Mirrors the app's portaled menu: tagged with the same data attribute.
    const menu = document.createElement('div');
    menu.dataset.fileTreeContextMenuRoot = 'true';
    const item = document.createElement('button');
    menu.appendChild(item);
    document.body.appendChild(menu);
    item.addEventListener('click', (e) => menuClicks.push(e));

    press();
    vi.advanceTimersByTime(500);
    lift();
    // A fast tap on a menu item must survive the swallow window — the target
    // check, not the timeout, is what lets it through.
    const itemClick = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true });
    item.dispatchEvent(itemClick);
    expect(menuClicks).toHaveLength(1);
    expect(itemClick.defaultPrevented).toBe(false);
    menu.remove();
  });

  it('lets a real click through when no menu opened', () => {
    const rowClicks: Event[] = [];
    row.addEventListener('click', (e) => rowClicks.push(e));
    press();
    vi.advanceTimersByTime(100);
    lift();
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(rowClicks).toHaveLength(1);
  });

  it('ignores presses that start outside a tree row', () => {
    const seen: Event[] = [];
    row.addEventListener('contextmenu', (e) => seen.push(e));
    const touch: FakeTouch = { identifier: 0, clientX: 10, clientY: 10, target: host };
    host.dispatchEvent(makeTouchEvent('touchstart', touch));
    vi.advanceTimersByTime(600);
    expect(seen).toHaveLength(0);
  });

  it('stops listening after dispose', () => {
    const seen: Event[] = [];
    row.addEventListener('contextmenu', (e) => seen.push(e));
    dispose();
    press();
    vi.advanceTimersByTime(600);
    expect(seen).toHaveLength(0);
  });
});
