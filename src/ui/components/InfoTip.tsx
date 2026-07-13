import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface InfoTipProps {
  /** Names the button for screen readers, e.g. "How Flow and Endless differ". */
  label: string;
  /** The explanation. Rendered in a popover. */
  children: ReactNode;
}

/**
 * An "ⓘ" button that explains something without spending permanent screen space.
 *
 * Opens on HOVER and on FOCUS (so it is reachable by keyboard), and CLICK pins it
 * open — which is the only thing that works on touch, where there is no hover.
 * Escape or a click outside closes a pinned tip.
 */
export function InfoTip({ label, children }: InfoTipProps) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const open = hovered || pinned;

  useEffect(() => {
    if (!pinned) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setPinned(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPinned(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pinned]);

  return (
    <span className="infotip" ref={rootRef}>
      <button
        type="button"
        className="infotip-button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setPinned((current) => !current)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
      >
        i
      </button>
      {open && (
        <span className="infotip-bubble" id={id} role="tooltip">
          {children}
        </span>
      )}
    </span>
  );
}
