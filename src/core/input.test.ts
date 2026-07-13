// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createInput, isGameKey, type KeyEvent } from './input';

function press(key: string, init: KeyboardEventInit = {}, type = 'keydown') {
  const ev = new KeyboardEvent(type, { key, cancelable: true, ...init });
  window.dispatchEvent(ev);
  return ev;
}

describe('isGameKey', () => {
  it('accepts single chars, Enter, Tab; rejects the rest', () => {
    expect(isGameKey('a')).toBe(true);
    expect(isGameKey('{')).toBe(true);
    expect(isGameKey(' ')).toBe(true);
    expect(isGameKey('Enter')).toBe(true);
    expect(isGameKey('Tab')).toBe(true);
    expect(isGameKey('Shift')).toBe(false);
    expect(isGameKey('Escape')).toBe(false);
    expect(isGameKey('F5')).toBe(false);
    expect(isGameKey('ArrowLeft')).toBe(false);
  });
});

describe('createInput', () => {
  let detach: (() => void) | null = null;
  afterEach(() => {
    detach?.();
    detach = null;
  });

  function collect() {
    const bus = createInput();
    const events: KeyEvent[] = [];
    bus.subscribe((e) => events.push(e));
    detach = bus.attach();
    return events;
  }

  it('emits keydown and keyup with key, timestamp, direction', () => {
    const events = collect();
    press('a');
    press('a', {}, 'keyup');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ key: 'a', isDown: true });
    expect(events[1]).toMatchObject({ key: 'a', isDown: false });
    expect(typeof events[0].tPerfMs).toBe('number');
  });

  it('prevents default on handled keys', () => {
    collect();
    expect(press('Tab').defaultPrevented).toBe(true);
    expect(press(' ').defaultPrevented).toBe(true);
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(press('/').defaultPrevented).toBe(true);
  });

  it('ignores repeats, composition, modifier combos, non-game keys', () => {
    const events = collect();
    press('a', { repeat: true });
    press('a', { isComposing: true } as KeyboardEventInit);
    press('r', { ctrlKey: true });
    press('a', { metaKey: true });
    press('a', { altKey: true });
    press('Shift');
    press('Escape');
    expect(events).toHaveLength(0);
    expect(press('r', { ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it('shifted chars emit normally (shift chords work by event.key)', () => {
    const events = collect();
    press('{', { shiftKey: true });
    expect(events).toEqual([expect.objectContaining({ key: '{', isDown: true })]);
  });

  it('AltGr glyphs (Ctrl+Alt printable) emit on Windows non-US layouts', () => {
    const events = collect();
    // Windows delivers AltGr as Ctrl+Alt; the produced glyph is a game char.
    const ev = press('{', { ctrlKey: true, altKey: true });
    expect(ev.defaultPrevented).toBe(true);
    expect(events).toEqual([expect.objectContaining({ key: '{', isDown: true })]);
  });

  it('emits AltGraph-modifier glyphs regardless of the ctrl/alt encoding', () => {
    const events = collect();
    const ev = new KeyboardEvent('keydown', {
      key: '@',
      cancelable: true,
      getModifierState: undefined,
    } as KeyboardEventInit);
    // Force a getModifierState that reports AltGraph active (jsdom default is false).
    Object.defineProperty(ev, 'getModifierState', {
      value: (m: string) => m === 'AltGraph',
    });
    window.dispatchEvent(ev);
    expect(events).toEqual([expect.objectContaining({ key: '@', isDown: true })]);
  });

  it('still drops plain Ctrl/Alt shortcut chords (no AltGr glyph)', () => {
    const events = collect();
    expect(press('s', { ctrlKey: true }).defaultPrevented).toBe(false); // Ctrl+S
    expect(press('a', { altKey: true }).defaultPrevented).toBe(false); // Alt+A
    expect(events).toHaveLength(0);
  });

  it('unsubscribe stops delivery; detach is idempotent', () => {
    const bus = createInput();
    const events: KeyEvent[] = [];
    const unsub = bus.subscribe((e) => events.push(e));
    detach = bus.attach();
    press('a');
    unsub();
    press('b');
    expect(events).toHaveLength(1);
    detach();
    detach();
    press('c'); // no listener anymore — and no throw
    expect(events).toHaveLength(1);
  });
});
