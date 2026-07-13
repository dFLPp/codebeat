import { useEffect, useMemo, useRef, useState } from 'react';
import type { Snippet } from '../../core/types';
import {
  LEARN_LANGS,
  matchingSnippets,
  topicUnion,
  type DifficultyCap,
  type LearnLang,
} from '../../data/snippets/learn';
import { buildQueue } from '../../game/queue';
import {
  deleteCustomSnippet,
  listCustomSnippets,
  saveCustomSnippet,
  type CustomSnippet,
} from '../../persistence/db';
import { CUSTOM_LANGS, validateCustomCode, type CustomLang } from './customProblems';
import type { PlayableProblem } from './types';

/**
 * THE PROBLEMS TAB, shaped like the music tab.
 *
 * Music opens with music: cards, each with one Play button. Problems used to
 * open with a wall of controls — two chip rows, a difficulty slider, and an
 * always-expanded code form — so the thing you came for was below the fold and
 * the thing you rarely want was in your face. Now the controls collapse:
 *
 *   [ search…............ ] [ Filters ] [ + New problem ]
 *   Your problems (only when you have some)
 *   Corpus (N)
 *
 * and Play means the same thing on both tabs: it opens the other half of the
 * pairing (see library/Pickers.tsx).
 */

/** Corpus-wide topic list, computed once (the bundled corpus is static). */
const ALL_TOPICS = topicUnion();

const LANG_LABELS: Record<LearnLang, string> = {
  all: 'All',
  python: 'Python',
  javascript: 'JavaScript',
  java: 'Java',
  cpp: 'C++',
};

const CUSTOM_LANG_LABELS: Record<CustomLang, string> = {
  python: 'Python',
  javascript: 'JavaScript',
  java: 'Java',
  cpp: 'C++',
  plaintext: 'Plain text',
};

const MIN_CAP = 1;
const MAX_CAP = 5;

/** Key-count for a snippet's code (keystrokes to clear it). */
function keyCount(code: string): number {
  return buildQueue(code).cells.length;
}

/** Stable id for a new custom problem (uuid, with a non-crypto fallback). */
function newProblemId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Free-text search over what a card actually SHOWS: title, language, topics. */
function textMatches(query: string, ...fields: readonly string[]): boolean {
  if (query === '') return true;
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  return fields.some((field) => field.toLowerCase().includes(needle));
}

export interface ProblemsTabProps {
  onPlayProblem(problem: PlayableProblem): void;
}

export function ProblemsTab({ onPlayProblem }: ProblemsTabProps) {
  const [query, setQuery] = useState('');
  const [lang, setLang] = useState<LearnLang>('all');
  const [topic, setTopic] = useState<string | null>(null);
  const [maxDifficulty, setMaxDifficulty] = useState<DifficultyCap>(MAX_CAP);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);

  const [customSnippets, setCustomSnippets] = useState<CustomSnippet[]>([]);
  const requestId = useRef(0);

  // New-problem form.
  const [title, setTitle] = useState('');
  const [formLang, setFormLang] = useState<CustomLang>('python');
  const [code, setCode] = useState('');

  const reloadCustom = async (currentRequest: number): Promise<void> => {
    const snippets = await listCustomSnippets();
    if (requestId.current === currentRequest) setCustomSnippets(snippets);
  };

  useEffect(() => {
    const currentRequest = ++requestId.current;
    void reloadCustom(currentRequest);
    return () => {
      requestId.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const matches = useMemo(
    () =>
      matchingSnippets({ lang, topic, maxDifficulty }).filter((snippet) =>
        textMatches(query, snippet.title, snippet.lang, ...snippet.topics),
      ),
    [lang, topic, maxDifficulty, query],
  );

  // Custom problems answer the search box, but not the corpus-only axes (they
  // carry no topics and no difficulty rating) — except language, which they have.
  const customMatches = useMemo(
    () =>
      customSnippets.filter(
        (snippet) =>
          (lang === 'all' || snippet.lang === lang) &&
          textMatches(query, snippet.title, snippet.lang),
      ),
    [customSnippets, lang, query],
  );

  // Key counts, memoized over the visible corpus + custom sets (buildQueue is
  // cheap but re-running it on every render across two lists is wasteful).
  const keyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const snippet of matches) counts.set(snippet.id, keyCount(snippet.code));
    for (const snippet of customMatches) counts.set(snippet.id, keyCount(snippet.code));
    return counts;
  }, [matches, customMatches]);

  const validation = useMemo(() => validateCustomCode(code), [code]);
  const canSave = validation.ok && title.trim() !== '';

  const activeFilters =
    (lang === 'all' ? 0 : 1) + (topic === null ? 0 : 1) + (maxDifficulty === MAX_CAP ? 0 : 1);

  const clearFilters = (): void => {
    setLang('all');
    setTopic(null);
    setMaxDifficulty(MAX_CAP);
  };

  const saveProblem = async (): Promise<void> => {
    if (!canSave) return;
    const currentRequest = ++requestId.current;
    await saveCustomSnippet({
      id: newProblemId(),
      title: title.trim(),
      lang: formLang,
      code,
      addedAt: Date.now(),
    });
    setTitle('');
    setCode('');
    setFormOpen(false); // saved — get out of the way and show the new card
    await reloadCustom(currentRequest);
  };

  const removeProblem = async (id: string): Promise<void> => {
    const currentRequest = ++requestId.current;
    await deleteCustomSnippet(id);
    await reloadCustom(currentRequest);
  };

  const playCorpus = (snippet: Snippet): void =>
    onPlayProblem({
      id: snippet.id,
      title: snippet.title,
      code: snippet.code,
      lang: snippet.lang,
    });

  return (
    <div className="lib-problems">
      <div className="lib-toolbar">
        <input
          className="lib-search"
          type="search"
          placeholder="Search problems…"
          value={query}
          aria-label="Search problems"
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <button
          type="button"
          className="lib-toggle"
          aria-expanded={filtersOpen}
          aria-controls="lib-filter-panel"
          onClick={() => setFiltersOpen((open) => !open)}
        >
          Filters
          {activeFilters > 0 && <span className="lib-toggle-count">{activeFilters}</span>}
        </button>
        <button
          type="button"
          className="lib-toggle"
          aria-expanded={formOpen}
          aria-controls="lib-new-problem"
          onClick={() => setFormOpen((open) => !open)}
        >
          + New problem
        </button>
      </div>

      {filtersOpen && (
        <div className="lib-filters" id="lib-filter-panel">
          <div className="chip-row" role="group" aria-label="Language">
            {LEARN_LANGS.map((option) => (
              <button
                key={option}
                type="button"
                className="chip"
                aria-pressed={lang === option}
                onClick={() => setLang(option)}
              >
                {LANG_LABELS[option]}
              </button>
            ))}
          </div>
          <div className="chip-row" role="group" aria-label="Topic">
            <button
              type="button"
              className="chip"
              aria-pressed={topic === null}
              onClick={() => setTopic(null)}
            >
              All
            </button>
            {ALL_TOPICS.map((option) => (
              <button
                key={option}
                type="button"
                className="chip"
                aria-pressed={topic === option}
                onClick={() => setTopic((current) => (current === option ? null : option))}
              >
                {option}
              </button>
            ))}
          </div>
          <div className="lib-slider-row">
            <label htmlFor="lib-difficulty">Max difficulty</label>
            <input
              id="lib-difficulty"
              className="settings-slider"
              type="range"
              min={MIN_CAP}
              max={MAX_CAP}
              step={1}
              value={maxDifficulty}
              aria-label="Maximum snippet difficulty"
              onChange={(event) =>
                setMaxDifficulty(Number(event.currentTarget.value) as DifficultyCap)
              }
            />
            <output htmlFor="lib-difficulty" className="lib-cap-value">
              ≤ {maxDifficulty}
            </output>
          </div>
          {activeFilters > 0 && (
            <div className="lib-filter-foot">
              <button type="button" onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          )}
        </div>
      )}

      {formOpen && (
        <form
          className="lib-new-problem"
          id="lib-new-problem"
          onSubmit={(event) => {
            event.preventDefault();
            void saveProblem();
          }}
        >
          <div className="lib-new-problem-head">
            <input
              className="lib-title-input"
              type="text"
              placeholder="Title"
              maxLength={80}
              autoFocus
              value={title}
              aria-label="Problem title"
              onChange={(event) => setTitle(event.currentTarget.value)}
            />
            <select
              className="lib-lang-select"
              value={formLang}
              aria-label="Problem language"
              onChange={(event) => setFormLang(event.currentTarget.value as CustomLang)}
            >
              {CUSTOM_LANGS.map((option) => (
                <option key={option} value={option}>
                  {CUSTOM_LANG_LABELS[option]}
                </option>
              ))}
            </select>
          </div>
          <textarea
            className="lib-code-input"
            placeholder="Paste code to type..."
            rows={6}
            spellCheck={false}
            value={code}
            aria-label="Problem code"
            onChange={(event) => setCode(event.currentTarget.value)}
          />
          <div className="lib-new-problem-foot">
            {code.trim() !== '' && !validation.ok && (
              <span className="lib-validation" role="alert">
                {validation.reason}
              </span>
            )}
            {validation.ok && (
              <span className="lib-validation lib-validation-ok">
                {validation.cells} keystrokes · {validation.dims.lineCount} lines
              </span>
            )}
            <button type="button" onClick={() => setFormOpen(false)}>
              Cancel
            </button>
            <button className="lib-save-problem" type="submit" disabled={!canSave}>
              Save problem
            </button>
          </div>
        </form>
      )}

      {customMatches.length > 0 && (
        <section className="lib-custom" aria-labelledby="lib-custom-heading">
          <h3 id="lib-custom-heading">
            Your problems (
            {customMatches.length === 1 ? '1 problem' : `${customMatches.length} problems`})
          </h3>
          <ul className="lib-problem-grid">
            {customMatches.map((snippet) => (
              <li key={snippet.id} className="lib-problem-card is-custom">
                <div className="lib-problem-info">
                  <strong className="lib-problem-title">{snippet.title}</strong>
                  <span className="lib-problem-meta">
                    {CUSTOM_LANG_LABELS[snippet.lang as CustomLang] ?? snippet.lang} ·{' '}
                    {keyCounts.get(snippet.id) ?? 0} keys
                  </span>
                </div>
                <div className="lib-problem-actions">
                  <button
                    type="button"
                    className="lib-action-primary"
                    aria-label={`Play ${snippet.title}`}
                    onClick={() =>
                      onPlayProblem({
                        id: snippet.id,
                        title: snippet.title,
                        code: snippet.code,
                        lang: snippet.lang,
                      })
                    }
                  >
                    Play
                  </button>
                  <button
                    type="button"
                    className="lib-action-danger"
                    aria-label={`Delete problem ${snippet.title}`}
                    onClick={() => void removeProblem(snippet.id)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="lib-corpus" aria-labelledby="lib-corpus-heading">
        <h3 id="lib-corpus-heading">
          Corpus ({matches.length === 1 ? '1 problem' : `${matches.length} problems`})
        </h3>
        {matches.length === 0 ? (
          <p className="lib-empty">
            No problems match {query.trim() === '' ? 'these filters' : `“${query.trim()}”`}.
          </p>
        ) : (
          <ul className="lib-problem-grid">
            {matches.map((snippet) => (
              <li key={snippet.id} className="lib-problem-card">
                <div className="lib-problem-info">
                  <strong className="lib-problem-title">{snippet.title}</strong>
                  <span className="lib-problem-meta">
                    {LANG_LABELS[snippet.lang as LearnLang] ?? snippet.lang} · Lv
                    {snippet.difficulty} · {keyCounts.get(snippet.id) ?? 0} keys
                  </span>
                </div>
                <div className="lib-problem-actions">
                  <button
                    type="button"
                    className="lib-action-primary"
                    aria-label={`Play ${snippet.title}`}
                    onClick={() => playCorpus(snippet)}
                  >
                    Play
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
