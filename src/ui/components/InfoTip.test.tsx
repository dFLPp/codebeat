// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { InfoTip } from './InfoTip';

afterEach(cleanup);

describe('InfoTip', () => {
  const tip = () => screen.queryByRole('tooltip');

  it('opens on hover and closes again', () => {
    render(<InfoTip label="How Flow and Endless differ">Flow ends; Endless does not.</InfoTip>);
    const button = screen.getByRole('button', { name: 'How Flow and Endless differ' });
    expect(tip()).toBeNull();

    fireEvent.mouseEnter(button);
    expect(tip()!.textContent).toContain('Flow ends');

    fireEvent.mouseLeave(button);
    expect(tip()).toBeNull();
  });

  it('opens on FOCUS — a keyboard user must be able to read it', () => {
    render(<InfoTip label="tip">body</InfoTip>);
    const button = screen.getByRole('button', { name: 'tip' });
    fireEvent.focus(button);
    expect(tip()).not.toBeNull();
    fireEvent.blur(button);
    expect(tip()).toBeNull();
  });

  it('CLICK pins it open — the only thing that works where there is no hover', () => {
    render(<InfoTip label="tip">body</InfoTip>);
    const button = screen.getByRole('button', { name: 'tip' });

    fireEvent.click(button);
    fireEvent.mouseLeave(button); // pinned: leaving must not close it
    expect(tip()).not.toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(button); // click again unpins
    expect(tip()).toBeNull();
  });

  it('a pinned tip closes on Escape and on a click outside', () => {
    render(<InfoTip label="tip">body</InfoTip>);
    const button = screen.getByRole('button', { name: 'tip' });

    fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(tip()).toBeNull();

    fireEvent.click(button);
    fireEvent.mouseDown(document.body);
    expect(tip()).toBeNull();
  });

  it('describes the button while open, so screen readers announce it', () => {
    render(<InfoTip label="tip">body</InfoTip>);
    const button = screen.getByRole('button', { name: 'tip' });
    expect(button.getAttribute('aria-describedby')).toBeNull();

    fireEvent.click(button);
    expect(button.getAttribute('aria-describedby')).toBe(tip()!.id);
  });
});
