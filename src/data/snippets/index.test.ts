import { describe, expect, it } from 'vitest';
import { buildQueue } from '../../game/queue';
import { ALL_SNIPPETS, filterSnippets, snippetById } from './index';

describe('snippet registry filters', () => {
  it('combines lang, topic, and inclusive maxDifficulty filters', () => {
    const jsBinary = filterSnippets({
      lang: 'javascript',
      topic: 'binary-search',
      maxDifficulty: 2,
    });
    expect(jsBinary.map((s) => s.id)).toEqual(['js-binary-search']);

    const python = filterSnippets({ lang: 'python' });
    expect(python).toHaveLength(11);
    expect(python.every((s) => s.lang === 'python')).toBe(true);

    const sorting = filterSnippets({ topic: 'sorting' });
    expect(sorting.length).toBeGreaterThan(0);
    expect(sorting.every((s) => s.topics.includes('sorting'))).toBe(true);

    const easiest = filterSnippets({ maxDifficulty: 1 });
    expect(easiest.length).toBeGreaterThan(0);
    expect(easiest.every((s) => s.difficulty === 1)).toBe(true);
  });

  it('returns all candidates when no filters are supplied', () => {
    expect(filterSnippets({})).toEqual(ALL_SNIPPETS);
  });

  it('loads the migrated snippet and supports id lookup', () => {
    const migrated = snippetById('js-binary-search');
    expect(migrated?.title).toBe('Binary search');
    expect(ALL_SNIPPETS).toContain(migrated);
    expect(snippetById('missing')).toBeUndefined();
  });
});

describe('corpus composition (plan Global Constraints)', () => {
  it('holds 32 snippets: easy python, medium js/java, hard cpp (+2 shorts)', () => {
    // The original 30 (10/10/10 per band) plus two SHORT snippets
    // (js-clamp, py-vowel-count) added so short charts still have fitting
    // problems under the no-loop coverage contract.
    expect(ALL_SNIPPETS).toHaveLength(32);

    const python = ALL_SNIPPETS.filter((s) => s.lang === 'python');
    const jsJava = ALL_SNIPPETS.filter((s) => s.lang === 'javascript' || s.lang === 'java');
    const cpp = ALL_SNIPPETS.filter((s) => s.lang === 'cpp');

    expect(python).toHaveLength(11);
    expect(python.every((s) => s.difficulty >= 1 && s.difficulty <= 2)).toBe(true);
    expect(jsJava).toHaveLength(11);
    expect(jsJava.every((s) => s.difficulty >= 1 && s.difficulty <= 4)).toBe(true);
    expect(cpp).toHaveLength(10);
    expect(cpp.every((s) => s.difficulty >= 3 && s.difficulty <= 5)).toBe(true);
  });

  it('every snippet fits the auto-fit gate (≤32 lines, ≤76 cols) so play never scrolls', async () => {
    // These bounds feed the fitFont guarantees (see autofit.test.ts): a
    // gate-conforming snippet renders ≥15px fully visible on a 1080p viewport.
    const { codeDims } = await import('../../ui/autofit');
    for (const snippet of ALL_SNIPPETS) {
      const dims = codeDims(snippet.code);
      expect(dims.lineCount, `${snippet.id} lines`).toBeLessThanOrEqual(32);
      expect(dims.maxCols, `${snippet.id} cols`).toBeLessThanOrEqual(76);
    }
  });

  it('has unique ids and every snippet builds a queue of at least 60 cells', () => {
    const ids = new Set(ALL_SNIPPETS.map((s) => s.id));
    expect(ids.size).toBe(32);
    for (const snippet of ALL_SNIPPETS) {
      const queue = buildQueue(snippet.code);
      expect(queue.cells.length, `${snippet.id} cells`).toBeGreaterThanOrEqual(60);
    }
  });
});

describe('computed difficulty tracks the authored bands (corpus-level)', () => {
  it('scores every snippet in [0,1] and orders cpp above python on average', async () => {
    const { computeDifficulty } = await import('../../game/snippetMeta');
    const byLang = (lang: string) =>
      ALL_SNIPPETS.filter((s) => s.lang === lang).map((s) => computeDifficulty(s.code));
    const python = byLang('python');
    const cpp = byLang('cpp');
    for (const score of [...python, ...cpp]) {
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(cpp)).toBeGreaterThan(mean(python));
  });
});
