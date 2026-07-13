export interface KeyEvent {
  /** KeyboardEvent.key: 'a', '{', ' ', 'Enter', 'Tab'. */
  key: string;
  /** event.timeStamp — performance.now() timeline, ms. */
  tPerfMs: number;
  isDown: boolean;
}

/** True for keys the game consumes: single chars, Enter, Tab. */
export function isGameKey(key: string): boolean {
  return key.length === 1 || key === 'Enter' || key === 'Tab';
}

export interface InputBus {
  subscribe(fn: (e: KeyEvent) => void): () => void;
  /** Add window listeners; returns detach. Detach is idempotent. */
  attach(): () => void;
}

export function createInput(): InputBus {
  const subscribers: Set<(e: KeyEvent) => void> = new Set();

  const handleKeyEvent = (event: KeyboardEvent, isDown: boolean) => {
    // Rule 3 & 4: filter based on event state
    if (isDown && event.repeat) return;
    if (event.isComposing) return;
    // Meta (Cmd/Win) always denotes a shortcut, never a typed game glyph.
    if (event.metaKey) return;
    // AltGr on Windows non-US layouts (German QWERTZ, Brazilian ABNT2, French,
    // Spanish, Nordic) is delivered as Ctrl+Alt and produces a single printable
    // glyph — exactly the game-consumable chars `{ } [ ] \ @ ~ |`. Let those
    // through while still dropping plain Ctrl/Alt shortcut chords.
    const altGrChar =
      event.key.length === 1 &&
      ((typeof event.getModifierState === 'function' &&
        event.getModifierState('AltGraph')) ||
        (event.ctrlKey && event.altKey));
    if (!altGrChar && (event.ctrlKey || event.altKey)) return;
    if (!isGameKey(event.key)) return;

    // Emit to subscribers. stopPropagation: the game OWNS these keys — a
    // focused Monaco editor (player clicked the code) must never see them;
    // its keybinding service would swallow the event before the old
    // bubble-phase window listener ever fired (the "typing does nothing
    // until I pause" bug — pausing worked because the button click moved
    // focus off the editor).
    event.preventDefault();
    event.stopPropagation();
    const keyEvent: KeyEvent = {
      key: event.key,
      tPerfMs: event.timeStamp,
      isDown,
    };

    // Rule 5: iterate snapshot to allow unsubscribe during dispatch
    const snapshot = Array.from(subscribers);
    snapshot.forEach((fn) => fn(keyEvent));
  };

  return {
    // Rule 1: isGameKey already defined above

    // Rule 5: subscribe returns unsubscribe function
    subscribe(fn: (e: KeyEvent) => void): () => void {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },

    // Rule 2: attach adds keydown and keyup listeners on window
    attach(): () => void {
      const handleKeyDown = (event: KeyboardEvent) =>
        handleKeyEvent(event, true);
      const handleKeyUp = (event: KeyboardEvent) =>
        handleKeyEvent(event, false);

      // CAPTURE phase: fires on the way DOWN, before the focused element's
      // handlers — game input must win no matter where focus sits.
      window.addEventListener('keydown', handleKeyDown, { capture: true });
      window.addEventListener('keyup', handleKeyUp, { capture: true });

      // Return idempotent detach function (Rule 2 & 6)
      let attached = true;
      return () => {
        if (!attached) return;
        attached = false;
        window.removeEventListener('keydown', handleKeyDown, { capture: true });
        window.removeEventListener('keyup', handleKeyUp, { capture: true });
      };
    },
  };
}
