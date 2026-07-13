import { describe, expect, it } from 'vitest';
import { baseKey, buildQueue, sameBaseKey } from './queue';
import type { CharQueue } from '../core/types';

function expectPartition(q: CharQueue) {
  if (q.cells.length === 0) {
    expect(q.code).toBe('');
    return;
  }
  expect(q.cells[0].offset).toBe(0);
  for (let i = 1; i < q.cells.length; i++) {
    expect(q.cells[i].offset).toBe(q.cells[i - 1].endOffset);
  }
  expect(q.cells[q.cells.length - 1].endOffset).toBe(q.code.length);
  for (const c of q.cells) {
    expect(c.text).toBe(q.code.slice(c.offset, c.endOffset));
    expect(c.index).toBe(q.cells.indexOf(c));
  }
}

describe('buildQueue normalization', () => {
  it('converts CRLF and CR to LF', () => {
    const q = buildQueue('a\r\nb\rc');
    expect(q.code).toBe('a\nb\nc');
  });

  it('strips trailing whitespace per line and trailing blank lines', () => {
    const q = buildQueue('a  \nb\t\n\n  \n');
    expect(q.code).toBe('a\nb');
  });

  it('handles empty input', () => {
    const q = buildQueue('');
    expect(q.cells).toEqual([]);
    expectPartition(q);
  });
});

describe('buildQueue simple content', () => {
  it('one cell per char, Enter cells between lines', () => {
    const q = buildQueue('ab\ncd');
    expect(q.cells.map((c) => c.key)).toEqual(['a', 'b', 'Enter', 'c', 'd']);
    const enter = q.cells[2];
    expect(enter.isEnter).toBe(true);
    expect(enter.text).toBe('\n');
    expect(enter.line).toBe(0);
    expect(enter.col).toBe(2);
    expect(q.cells[3].line).toBe(1);
    expect(q.cells[3].col).toBe(0);
    expectPartition(q);
  });

  it('single interior space is a real cell', () => {
    const q = buildQueue('a b');
    expect(q.cells.map((c) => c.key)).toEqual(['a', ' ', 'b']);
    expect(q.cells[1].isSpace).toBe(true);
    expect(q.cells[1].text).toBe(' ');
    expectPartition(q);
  });

  it('interior runs of 2+ spaces collapse to one space cell', () => {
    const q = buildQueue('a   b');
    expect(q.cells.map((c) => c.key)).toEqual(['a', ' ', 'b']);
    expect(q.cells[1].text).toBe('   ');
    expect(q.cells[2].col).toBe(4);
    expectPartition(q);
  });
});

describe('buildQueue indentation', () => {
  it('collapses 4-space indents to one Tab cell per level', () => {
    const code = 'def f():\n    if x:\n        return 1';
    const q = buildQueue(code);
    const line1 = q.cells.filter((c) => c.line === 1);
    expect(line1[0].key).toBe('Tab');
    expect(line1[0].isTab).toBe(true);
    expect(line1[0].text).toBe('    ');
    expect(line1[1].key).toBe('i');
    const line2 = q.cells.filter((c) => c.line === 2);
    expect(line2[0].key).toBe('Tab');
    expect(line2[1].key).toBe('Tab');
    expect(line2[0].text).toBe('    ');
    expect(line2[1].text).toBe('    ');
    expect(line2[2].key).toBe('r');
    expectPartition(q);
  });

  it('detects 2-space indent unit', () => {
    const q = buildQueue('a\n  b\n    c');
    expect(q.cells.filter((c) => c.isTab && c.line === 1)).toHaveLength(1);
    expect(q.cells.filter((c) => c.isTab && c.line === 2)).toHaveLength(2);
    expectPartition(q);
  });

  it('uses tab characters as the unit when present', () => {
    const q = buildQueue('a\n\tb\n\t\tc');
    const l2tabs = q.cells.filter((c) => c.isTab && c.line === 2);
    expect(l2tabs).toHaveLength(2);
    expect(l2tabs[0].text).toBe('\t');
    expectPartition(q);
  });

  it('folds alignment remainder into the last indent cell', () => {
    // unit detected = 4 (minimum nonzero leading), line 2 has 6 leading spaces
    const q = buildQueue('a\n    b\n      c');
    const l2tabs = q.cells.filter((c) => c.isTab && c.line === 2);
    expect(l2tabs).toHaveLength(1);
    expect(l2tabs[0].text).toBe('      ');
    expectPartition(q);
  });

  it('empty lines emit only Enter cells', () => {
    const q = buildQueue('a\n\nb');
    expect(q.cells.map((c) => c.key)).toEqual(['a', 'Enter', 'Enter', 'b']);
    expect(q.cells[1].line).toBe(0);
    expect(q.cells[2].line).toBe(1);
    expect(q.cells[2].col).toBe(0);
    expectPartition(q);
  });
});

describe('buildQueue needsShift', () => {
  it('marks uppercase letters and US-shifted symbols', () => {
    const q = buildQueue('A{(:a1,.');
    const byKey = Object.fromEntries(q.cells.map((c) => [c.key, c.needsShift]));
    expect(byKey['A']).toBe(true);
    expect(byKey['{']).toBe(true);
    expect(byKey['(']).toBe(true);
    expect(byKey[':']).toBe(true);
    expect(byKey['a']).toBe(false);
    expect(byKey['1']).toBe(false);
    expect(byKey[',']).toBe(false);
    expect(byKey['.']).toBe(false);
  });

  it('Tab, Enter, and space never need shift', () => {
    const q = buildQueue('a b\n    c');
    for (const c of q.cells.filter((x) => x.isTab || x.isEnter || x.isSpace)) {
      expect(c.needsShift).toBe(false);
    }
  });
});

describe('baseKey / sameBaseKey', () => {
  it('folds uppercase letters and US shifted symbols to their base key', () => {
    expect(baseKey('A')).toBe('a');
    expect(baseKey('a')).toBe('a');
    expect(baseKey('{')).toBe('[');
    expect(baseKey('}')).toBe(']');
    expect(baseKey('@')).toBe('2');
    expect(baseKey('|')).toBe('\\');
    // Unshifted / non-mapped chars pass through unchanged.
    expect(baseKey('[')).toBe('[');
    expect(baseKey('5')).toBe('5');
    expect(baseKey('Enter')).toBe('Enter');
  });

  it('matches shift/case variants but not unrelated keys', () => {
    expect(sameBaseKey('{', '[')).toBe(true);
    expect(sameBaseKey('[', '{')).toBe(true);
    expect(sameBaseKey('A', 'a')).toBe(true);
    expect(sameBaseKey('@', '2')).toBe(true);
    expect(sameBaseKey('{', '}')).toBe(false); // different physical keys
    expect(sameBaseKey('{', ']')).toBe(false);
    expect(sameBaseKey('a', 'b')).toBe(false);
  });
});

describe('buildQueue realistic snippet', () => {
  it('partitions a JS function exactly', () => {
    const code = [
      'function search(arr, x) {',
      '  let lo = 0;',
      '  return lo;',
      '}',
    ].join('\n');
    const q = buildQueue(code);
    expectPartition(q);
    expect(q.code).toBe(code);
    expect(q.cells.filter((c) => c.isTab)).toHaveLength(2);
  });
});
