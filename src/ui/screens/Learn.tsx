import { useEffect, useMemo, useState } from 'react';
import type { Difficulty, Snippet } from '../../core/types';
import { BUNDLED_TRACKS } from '../../data/tracks';
import { resolveBundledBeatmap } from '../../data/charts';
import {
  getCachedBeatmap,
  getChartOverride,
  getTrackBlob,
  listCustomSnippets,
  listTracks,
} from '../../persistence/db';
import {
  buildFlowQueue,
  createCycler,
  customDifficultyBand,
  LEARN_LANGS,
  loadCachedTrackEntries,
  matchingCustoms,
  matchingSnippets,
  topicUnion,
  type CustomPoolEntry,
  type DifficultyCap,
  type EndlessTrack,
  type LearnLang,
} from '../../data/snippets/learn';
import { computeDifficulty } from '../../game/snippetMeta';
import { buildQueue } from '../../game/queue';
import { fits, rankMatches } from '../../game/match';
import { InfoTip } from '../components/InfoTip';
import type { GameSelection } from './Game';

/** Corpus-wide topic list, computed once (the bundled corpus is static). */
const ALL_TOPICS = topicUnion();

/** The one-line version of the InfoTip, always on screen for the chosen mode. */
const MODE_NOTE: Record<'flow' | 'endless', string> = {
  flow: 'A finite set list — each problem is a graded phase, then the next one starts.',
  endless: 'One unbroken session — problems and tracks keep coming until you quit.',
};

const LANG_LABELS: Record<LearnLang, string> = {
  all: 'All',
  python: 'Python',
  javascript: 'JavaScript',
  java: 'Java',
  cpp: 'C++',
};

const MIN_CAP = 1;
const MAX_CAP = 5;

/**
 * Fisher–Yates over a copy. Lives at the UI layer because it uses `Math.random`
 * (non-determinism belongs out of the pure/tested provider logic).
 */
function shuffle<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export interface LearnProps {
  /** Rhythm-chart difficulty for the cycling soundtrack (from the menu). */
  difficulty: Difficulty;
  onBack(): void;
  onStart(selection: GameSelection): void;
}

export function Learn({ difficulty, onBack, onStart }: LearnProps) {
  const [lang, setLang] = useState<LearnLang>('all');
  const [topic, setTopic] = useState<string | null>(null);
  const [maxDifficulty, setMaxDifficulty] = useState<DifficultyCap>(MAX_CAP);
  const [mode, setMode] = useState<'flow' | 'endless'>('flow');
  // Coverage-contract refusal: no music long enough for any matching problem.
  const [flowNotice, setFlowNotice] = useState<string | null>(null);
  useEffect(() => {
    if (flowNotice === null) return;
    const timer = window.setTimeout(() => setFlowNotice(null), 8_000);
    return () => window.clearTimeout(timer);
  }, [flowNotice]);

  const matches = useMemo(
    () => matchingSnippets({ lang, topic, maxDifficulty }),
    [lang, topic, maxDifficulty],
  );

  // User-authored problems join the pool (difficulty derived from typing
  // complexity; no topics, so they hide under topic filters).
  const [customs, setCustoms] = useState<CustomPoolEntry[]>([]);
  useEffect(() => {
    let active = true;
    void listCustomSnippets()
      .then((snippets) => {
        if (!active) return;
        setCustoms(
          snippets.map((snippet) => ({
            id: snippet.id,
            title: snippet.title,
            code: snippet.code,
            lang: snippet.lang,
            difficulty: customDifficultyBand(computeDifficulty(snippet.code)),
          })),
        );
      })
      .catch(() => {
        if (active) setCustoms([]);
      });
    return () => {
      active = false;
    };
  }, []);
  const matchedCustoms = useMemo(
    () => matchingCustoms(customs, { lang, topic, maxDifficulty }),
    [customs, lang, topic, maxDifficulty],
  );

  const count = matches.length + matchedCustoms.length;

  // Bundled tracks that actually have a chart for the chosen rhythm difficulty
  // — the player's edited chart when one exists, else the shipped default
  // (which is why this is async state, not a memo). Audio stays as its static
  // URL; no object URL is created here.
  const [bundledEntries, setBundledEntries] = useState<EndlessTrack[]>([]);
  useEffect(() => {
    let active = true;
    void (async () => {
      const entries: EndlessTrack[] = [];
      for (const track of BUNDLED_TRACKS) {
        const beatmap = await resolveBundledBeatmap(track.id, difficulty);
        if (beatmap === null || beatmap.notes.length === 0) continue;
        const { audioUrl, ...meta } = track;
        entries.push({ meta, beatmap, audio: { kind: 'url', url: audioUrl } });
      }
      if (active) setBundledEntries(entries);
    })().catch(() => {
      // Resolution never rejects (db reads degrade to null); belt-and-braces.
      if (active) setBundledEntries([]);
    });
    return () => {
      active = false;
    };
  }, [difficulty]);

  // Cached uploads, loaded from IndexedDB and appended to the cycle pool. The
  // entries hold Blobs (not object URLs), so nothing here needs revoking; the
  // game screen mints/revokes object URLs per mount. Persistence unavailable ->
  // empty (db helpers degrade), so the pool is bundled-only.
  const [cachedEntries, setCachedEntries] = useState<EndlessTrack[]>([]);
  useEffect(() => {
    let active = true;
    void loadCachedTrackEntries(difficulty, {
      listTracks,
      getTrackBlob,
      getCachedBeatmap,
      getChartOverride,
    })
      .then((entries) => {
        if (active) setCachedEntries(entries);
      })
      .catch(() => {
        // Any unexpected persistence failure -> bundled-only, silently.
        if (active) setCachedEntries([]);
      });
    return () => {
      active = false;
    };
  }, [difficulty]);

  const trackEntries = useMemo(
    (): EndlessTrack[] => [...bundledEntries, ...cachedEntries],
    [bundledEntries, cachedEntries],
  );

  const canStart = count > 0 && trackEntries.length > 0;

  // Coverage contract transparency: how many matched problems the CURRENT
  // music library can actually cover (notes ≥ cells) at this difficulty —
  // flow skips the rest, and that must never be silent.
  const playableCount = useMemo(() => {
    const maxChartNotes = trackEntries.reduce(
      (max, entry) => Math.max(max, entry.beatmap.notes.length),
      0,
    );
    const pool = [...matches, ...matchedCustoms];
    return pool.filter((p) => fits(buildQueue(p.code).cells.length, maxChartNotes)).length;
  }, [matches, matchedCustoms, trackEntries]);

  const startEndless = (): void => {
    // Snippet stream: shuffled, reshuffles on wrap (endless). The first snippet
    // is pulled from the same provider so it never immediately repeats.
    const endlessPool: Snippet[] = [
      ...matches,
      // Customs ride along as pseudo-snippets (topics unused by the cycler).
      ...matchedCustoms.map(
        (custom): Snippet => ({
          id: custom.id,
          title: custom.title,
          code: custom.code,
          lang: custom.lang,
          topics: [],
          difficulty: custom.difficulty,
        }),
      ),
    ];
    const snippetProvider = createCycler<Snippet>(endlessPool, shuffle);
    const firstSnippet = snippetProvider();
    if (firstSnippet === null) return; // unreachable: canStart implies count > 0

    // Soundtrack: cycles bundled + cached tracks, looping so the session is
    // endless until the player quits. The first track is pulled from the same
    // provider (not trackEntries[0]) so its shuffle order is authoritative.
    const trackProvider = createCycler(trackEntries, shuffle);
    const first = trackProvider();
    if (first === null) return; // unreachable: canStart implies pool non-empty

    onStart({
      difficulty,
      trackMeta: first.meta,
      beatmap: first.beatmap,
      audio: first.audio,
      snippet: firstSnippet,
      endless: { snippetProvider, trackProvider },
    });
  };

  const startFlow = (): void => {
    // One finite pass: the player's own problems first, then the corpus slice.
    const queue = buildFlowQueue(
      matchedCustoms.map((c) => ({ id: c.id, title: c.title, code: c.code, lang: c.lang })),
      matches.map((sn) => ({ id: sn.id, title: sn.title, code: sn.code, lang: sn.lang })),
      shuffle,
    );
    const entries = trackEntries;

    const nextSelection = (): GameSelection | null => {
      // Coverage contract: a phase only pairs a problem with music whose
      // chart covers every key (notes ≥ cells) — problems no track can
      // cover are skipped; music never loops.
      for (;;) {
        const problem = queue.shift();
        if (problem === undefined) return null;
        const cells = buildQueue(problem.code).cells.length;
        const playable = entries
          .map((entry, index) => ({
            id: `${entry.meta.id}#${index}`,
            notes: entry.beatmap.notes.length,
            entry,
          }))
          .filter((candidate) => fits(cells, candidate.notes));
        if (playable.length === 0) continue;
        const best = rankMatches(cells, playable)[0].candidate.entry;
        return {
          difficulty,
          trackMeta: best.meta,
          beatmap: best.beatmap,
          audio: best.audio,
          snippet: problem,
          flow: { next: nextSelection },
        };
      }
    };

    const first = nextSelection();
    if (first === null) {
      setFlowNotice(
        `No track is long enough for any matching problem at ${difficulty} — ` +
          'add longer music to the library or pick shorter problems.',
      );
      return;
    }
    setFlowNotice(null);
    onStart(first);
  };

  const start = (): void => {
    if (!canStart) return;
    if (mode === 'flow') startFlow();
    else startEndless();
  };

  return (
    <main className="learn">
      <div className="learn-header">
        <button type="button" onClick={onBack}>
          Back
        </button>
        <div>
          <h1 className="learn-title">Learn</h1>
          <p className="learn-subtitle">
            Pick a slice of the corpus and play it phase by phase — or go endless.
          </p>
        </div>
      </div>

      <section className="learn-panel" aria-labelledby="learn-lang-heading">
        <h2 id="learn-lang-heading">Language</h2>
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
      </section>

      <section className="learn-panel" aria-labelledby="learn-topic-heading">
        <h2 id="learn-topic-heading">Topic</h2>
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
      </section>

      <section className="learn-panel" aria-labelledby="learn-difficulty-heading">
        <h2 id="learn-difficulty-heading">Max difficulty</h2>
        <div className="learn-slider-row">
          <input
            id="learn-difficulty"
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
          <output htmlFor="learn-difficulty" className="learn-cap-value">
            ≤ {maxDifficulty}
          </output>
        </div>
      </section>

      <section className="learn-panel" aria-labelledby="learn-mode-heading">
        <h2 id="learn-mode-heading" className="learn-heading">
          Mode
          <InfoTip label="How Flow and Endless differ">
            <strong>⛓ Flow</strong> plays the problems you filtered as a <em>set list</em>.
            Each one is a phase: it gets the track that best fits it, and when you finish it
            you are graded on the spot — a CLEAR stamp — and the next phase starts behind it.
            The run <strong>ends</strong> when the list runs out, and Results scores every
            phase you played. Problems no track is long enough to cover are skipped.
            <hr />
            <strong>∞ Endless</strong> never ends. It is one unbroken session: problems keep
            arriving in a shuffled stream (and repeat once it wraps), with no stamps and no
            phase breaks, and a new track starts each time the last one runs out. It stops
            when <strong>you</strong> quit, and scores what you played up to that point.
          </InfoTip>
        </h2>
        <div className="chip-row" role="group" aria-label="Mode">
          <button
            type="button"
            className="chip"
            aria-pressed={mode === 'flow'}
            onClick={() => setMode('flow')}
          >
            ⛓ Flow
          </button>
          <button
            type="button"
            className="chip"
            aria-pressed={mode === 'endless'}
            onClick={() => setMode('endless')}
          >
            ∞ Endless
          </button>
        </div>
        {/* The tip explains BOTH; this line always states the one you picked, so
            the difference is legible without hovering anything (and on touch). */}
        <p className="learn-mode-note">{MODE_NOTE[mode]}</p>
      </section>

      {flowNotice !== null && (
        <div className="app-notice" role="alert">
          {flowNotice}
          <button onClick={() => setFlowNotice(null)}>dismiss</button>
        </div>
      )}
      <div className="learn-footer">
        <span className="learn-count" role="status" aria-live="polite">
          {count === 1 ? '1 snippet' : `${count} snippets`} match
        </span>
        {playableCount < count && (
          <span className="learn-count-playable" role="status">
            {playableCount} playable with your music
          </span>
        )}
        <button
          className="learn-start"
          type="button"
          disabled={!canStart}
          onClick={start}
        >
          Start
        </button>
      </div>
    </main>
  );
}
