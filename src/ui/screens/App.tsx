import { useEffect, useState } from 'react';
import type { SessionFinish } from '../../game/session';
import { Home } from './Home';
import { PlayMenu } from './PlayMenu';
import { Game } from './Game';
import { Learn } from './Learn';
import { Results } from './Results';
import { Calibrate } from './Calibrate';
import { Settings } from './Settings';
import {
  Library,
  type LibraryEntry,
  type LibraryTrackSummary,
  type PlayableProblem,
} from '../library/Library';
import { MusicPicker, ProblemPicker } from '../library/Pickers';
import type {
  FittingMusic,
  FittingProblem,
  PickerBody,
} from '../library/types';
import { libraryUploadController } from '../library/uploadFlow';
import type { Difficulty, Note, TrackMeta } from '../../core/types';
import { BUNDLED_TRACKS } from '../../data/tracks';
import { bundledDefaultRaw, resolveBundledBeatmap } from '../../data/charts';
import { parseBeatmap } from '../../data/tracks/loader';
import {
  getCachedBeatmap,
  getChartOverride,
  getTrackBlob,
  listCustomSnippets,
  listTracks,
  type RawNotes,
} from '../../persistence/db';
import { ALL_SNIPPETS } from '../../data/snippets';
import { buildQueue } from '../../game/queue';
import { fitBadge, fits, fitScore } from '../../game/match';
import {
  buildPracticeBeatmap,
  buildPracticeSnippet,
  buildPracticeTrackMeta,
  buildPracticeWav,
} from '../../game/practice';
import type { GameSelection, PhaseResult } from './Game';
import { Inspect, type InspectSelection } from './Inspect';
import { Credits } from './Credits';

type Screen =
  | 'home'
  | 'play'
  | 'learn'
  | 'library'
  | 'calibrate'
  | 'settings'
  | 'credits'
  | { screen: 'game'; selection: GameSelection }
  | { screen: 'inspect'; selection: InspectSelection; returnTo: 'play' | 'library' }
  | { screen: 'results'; finish: SessionFinish; phases?: PhaseResult[] };

/** Cells a problem demands — memo-free; called on explicit user actions only. */
function cellsOf(code: string): number {
  return buildQueue(code).cells.length;
}

/**
 * Problems the chart can COVER (coverage contract: notes ≥ cells — the
 * music never loops, so a problem larger than the chart is unplayable),
 * best fit first. Custom problems compete with the bundled corpus.
 */
async function fittingProblems(notes: number): Promise<FittingProblem[]> {
  const custom = await listCustomSnippets();
  const problems: PlayableProblem[] = [
    ...custom.map((c) => ({ id: c.id, title: c.title, code: c.code, lang: c.lang })),
    ...ALL_SNIPPETS.map((sn) => ({ id: sn.id, title: sn.title, code: sn.code, lang: sn.lang })),
  ];
  return problems
    .map((problem) => ({ problem, cells: cellsOf(problem.code) }))
    .filter(({ cells }) => fits(cells, notes))
    .map(({ problem, cells }) => ({
      problem,
      cells,
      badge: fitBadge(cells, notes),
      score: fitScore(cells, notes),
    }))
    .sort((a, b) => b.score - a.score || a.problem.id.localeCompare(b.problem.id));
}

/**
 * The MIRROR of {@link fittingProblems}: every track whose chart at `tier`
 * covers a `cells`-key problem, best fit first. Override-aware on both sides —
 * a player-edited chart changes a track's note count, so it is what the matcher
 * must rank against.
 */
async function fittingMusic(cells: number, tier: Difficulty): Promise<FittingMusic[]> {
  const out: FittingMusic[] = [];
  const add = (
    entry: LibraryEntry,
    id: string,
    title: string,
    bpm: number,
    durationSec: number,
    notes: number,
  ): void => {
    if (!fits(cells, notes)) return;
    out.push({
      entry,
      id,
      title,
      bpm,
      durationSec,
      notes,
      badge: fitBadge(cells, notes),
      score: fitScore(cells, notes),
    });
  };

  for (const meta of BUNDLED_TRACKS) {
    const beatmap = await resolveBundledBeatmap(meta.id, tier);
    if (beatmap === null || beatmap.notes.length === 0) continue;
    add(
      { kind: 'bundled', meta },
      meta.id,
      meta.title,
      meta.bpm,
      meta.durationSec,
      beatmap.notes.length,
    );
  }
  for (const track of await listTracks()) {
    const raw =
      (await getChartOverride(track.fileHash, tier)) ??
      (await getCachedBeatmap(track.fileHash, tier));
    if (raw === null || raw.length === 0) continue;
    add(
      { kind: 'upload', track },
      track.fileHash,
      track.displayName ?? track.name,
      track.bpm,
      track.durationSec,
      raw.length,
    );
  }
  return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** Long enough to read twice; the pill also has a dismiss button. */
const NOTICE_TIMEOUT_MS = 8_000;

/** Fisher–Yates over a copy (UI layer owns the non-determinism, like Learn). */
function shuffle<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A track's audio and the chart it actually plays at one difficulty. */
interface LoadedEntry {
  trackId: string;
  notes: Note[];
  meta: Omit<TrackMeta, 'audioUrl'>;
  audio: GameSelection['audio'];
}

export function App() {
  const [screen, setScreen] = useState<Screen>('home');
  const [difficulty, setDifficulty] = useState<Difficulty>('normal');
  const [libraryNotice, setLibraryNotice] = useState<string | null>(null);

  // Notices self-dismiss; the button remains for impatient readers.
  useEffect(() => {
    if (libraryNotice === null) return;
    const timer = window.setTimeout(() => setLibraryNotice(null), NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [libraryNotice]);

  /**
   * THE TWO PICKERS. A run is a PAIRING — one track, one problem — and you may
   * arrive from either half. Each picker holds only the half you already chose;
   * its options are RESOLVED from that half plus the current difficulty, by the
   * effects below. So changing the tier inside a picker re-lists it in place
   * (the tier decides which chart exists, and therefore what fits) instead of
   * dumping you back to the library.
   */
  const [pickerTrack, setPickerTrack] = useState<{
    entry: LibraryEntry;
    title: string;
  } | null>(null);
  const [trackBody, setTrackBody] = useState<PickerBody<FittingProblem>>({
    kind: 'loading',
  });
  /** The chart the problem picker is offering problems FOR (null while loading). */
  const [pickerLoaded, setPickerLoaded] = useState<LoadedEntry | null>(null);

  const [pickerProblem, setPickerProblem] = useState<PlayableProblem | null>(null);
  const [musicBody, setMusicBody] = useState<PickerBody<FittingMusic>>({
    kind: 'loading',
  });

  /**
   * A cached upload's audio and the chart it plays at `tier`: the player's
   * override first, else the generated cache (re-analyzing stale caches).
   * Throws with a user-facing message when the audio is gone.
   */
  const loadUpload = async (
    track: LibraryTrackSummary,
    tier: Difficulty,
  ): Promise<LoadedEntry> => {
    const blob = await getTrackBlob(track.fileHash);
    if (blob === null) {
      throw new Error('This track’s audio is missing from the cache. Delete and re-add it.');
    }
    let meta: Omit<TrackMeta, 'audioUrl'> = {
      id: track.fileHash,
      title: track.displayName ?? track.name,
      artist: 'Local upload',
      license: 'User-provided audio',
      licenseUrl: '',
      bpm: track.bpm,
      gridOffset: track.gridOffset,
      // Playback never quantizes — notes carry absolute times — so a record
      // cached before groove measurement plays fine on the pulse. Only the
      // editor needs the real grid, and it re-analyzes to get one.
      grid: track.grid ?? [0, 0.5],
      durationSec: track.durationSec,
    };
    const audio: GameSelection['audio'] = { kind: 'blob', blob };

    const override = await getChartOverride(track.fileHash, tier);
    if (override !== null) {
      try {
        const beatmap = parseBeatmap({
          trackId: track.fileHash,
          difficulty: tier,
          notes: override,
        });
        return { trackId: track.fileHash, notes: beatmap.notes, meta, audio };
      } catch (error) {
        console.warn(
          `Ignoring corrupt chart override for ${track.fileHash}/${tier}; playing the generated chart.`,
          error,
        );
      }
    }
    let raw = await getCachedBeatmap(track.fileHash, tier);
    if (raw === null) {
      // Stale (older generator) — re-analyze from the cached bytes.
      const ready = await libraryUploadController.process(
        new File([blob], track.name, { type: blob.type }),
        () => {},
      );
      raw = ready.beatmaps[tier];
      meta = {
        ...meta,
        bpm: ready.bpm,
        gridOffset: ready.gridOffset,
        grid: ready.grid,
        durationSec: ready.durationSec,
      };
    }
    const beatmap = parseBeatmap({ trackId: track.fileHash, difficulty: tier, notes: raw });
    return { trackId: track.fileHash, notes: beatmap.notes, meta, audio };
  };

  /** Either kind of library entry, resolved to the audio + chart it plays at `tier`. */
  const loadEntry = async (entry: LibraryEntry, tier: Difficulty): Promise<LoadedEntry> => {
    if (entry.kind === 'upload') return loadUpload(entry.track, tier);
    const meta = entry.meta;
    const beatmap = await resolveBundledBeatmap(meta.id, tier);
    if (beatmap === null || beatmap.notes.length === 0) {
      throw new Error(
        `“${meta.title}” has no ${tier} chart` +
          (beatmap !== null
            ? ' (your saved edit is empty) — edit the chart, or reset it to the shipped one.'
            : ' — open the editor and author one.'),
      );
    }
    const { audioUrl, ...trackMeta } = meta;
    return {
      trackId: meta.id,
      notes: beatmap.notes,
      meta: trackMeta,
      audio: { kind: 'url', url: audioUrl },
    };
  };

  // MUSIC CHOSEN → resolve its chart at the current tier, then list the problems
  // that chart can cover. The tier is a dependency, so switching difficulty
  // inside the picker re-lists it in place.
  const pickerEntry = pickerTrack?.entry;
  useEffect(() => {
    if (pickerEntry === undefined) return;
    let cancelled = false;
    setTrackBody({ kind: 'loading' });
    setPickerLoaded(null);
    void (async () => {
      try {
        const loaded = await loadEntry(pickerEntry, difficulty);
        const options = await fittingProblems(loaded.notes.length);
        if (cancelled) return;
        setPickerLoaded(loaded);
        setTrackBody({ kind: 'ready', options });
      } catch (error) {
        if (!cancelled) setTrackBody({ kind: 'error', message: errorText(error) });
      }
    })();
    return () => {
      cancelled = true;
    };
    // loadEntry is rebuilt every render but closes over nothing that changes;
    // listing it would re-resolve the picker on every unrelated re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerEntry, difficulty]);

  // PROBLEM CHOSEN → the mirror: every track whose chart at the current tier
  // covers it.
  useEffect(() => {
    if (pickerProblem === null) return;
    let cancelled = false;
    setMusicBody({ kind: 'loading' });
    void (async () => {
      try {
        const options = await fittingMusic(cellsOf(pickerProblem.code), difficulty);
        if (!cancelled) setMusicBody({ kind: 'ready', options });
      } catch (error) {
        if (!cancelled) setMusicBody({ kind: 'error', message: errorText(error) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pickerProblem, difficulty]);

  const startGame = (loaded: LoadedEntry, problem: PlayableProblem): void => {
    setPickerTrack(null);
    setPickerProblem(null);
    setScreen({
      screen: 'game',
      selection: {
        difficulty,
        trackMeta: loaded.meta,
        beatmap: { trackId: loaded.trackId, difficulty, notes: loaded.notes },
        audio: loaded.audio,
        snippet: problem,
      },
    });
  };

  /** Music chosen from the mirror picker: load its chart, then start the run. */
  const playChosenMusic = async (music: FittingMusic): Promise<void> => {
    if (pickerProblem === null) return;
    try {
      startGame(await loadEntry(music.entry, difficulty), pickerProblem);
    } catch (error) {
      setMusicBody({ kind: 'error', message: errorText(error) });
    }
  };

  const playBundled = async (): Promise<void> => {
    // Quick Play = a RANDOM bundled track, one click: shuffle the tracks
    // that have a chart at this difficulty (the player's edited chart when
    // one is saved, else the shipped one) and take the first with a
    // matcher-fitting problem (coverage contract — short charts that fit
    // nothing are skipped, not refused, since another track may fit).
    const candidates = shuffle(BUNDLED_TRACKS);
    for (const track of candidates) {
      const beatmap = await resolveBundledBeatmap(track.id, difficulty);
      if (beatmap === null || beatmap.notes.length === 0) continue;
      const snippet = (await fittingProblems(beatmap.notes.length))[0]?.problem;
      if (!snippet) continue;
      const { audioUrl, ...trackMeta } = track;
      setScreen({
        screen: 'game',
        selection: {
          difficulty,
          trackMeta,
          beatmap,
          audio: { kind: 'url', url: audioUrl },
          snippet,
        },
      });
      return;
    }
    setLibraryNotice(
      `No bundled track at ${difficulty} fits any problem in the library — ` +
        'add a shorter custom problem or try another difficulty.',
    );
  };

  const playPractice = (): void => {
    // The drill is the same 12 lines; difficulty shapes the metronome
    // (easy 75 BPM beat / normal 100 BPM beat / hard eighth-note stream).
    setScreen({
      screen: 'game',
      selection: {
        difficulty,
        trackMeta: buildPracticeTrackMeta(difficulty),
        beatmap: buildPracticeBeatmap(difficulty),
        audio: { kind: 'blob', blob: buildPracticeWav(difficulty) },
        snippet: buildPracticeSnippet(),
      },
    });
  };

  // Selection refusals (coverage contract) and load errors surface here, on
  // whichever screen the user acted from.
  const notice =
    libraryNotice !== null ? (
      <div className="app-notice" role="alert">
        {libraryNotice}
        <button onClick={() => setLibraryNotice(null)}>dismiss</button>
      </div>
    ) : null;

  if (screen === 'home') {
    return (
      <Home
        onPlay={() => setScreen('play')}
        onLibrary={() => setScreen('library')}
        onSettings={() => setScreen('settings')}
        onCredits={() => setScreen('credits')}
      />
    );
  }
  if (screen === 'play') {
    return (
      <>
        {notice}
        <PlayMenu
          difficulty={difficulty}
          onDifficultyChange={setDifficulty}
          onLearn={() => setScreen('learn')}
          onPractice={playPractice}
          onQuickPlay={() => void playBundled()}
          onCalibrate={() => setScreen('calibrate')}
          onBack={() => setScreen('home')}
        />
      </>
    );
  }
  if (screen === 'learn') {
    return (
      <Learn
        difficulty={difficulty}
        onBack={() => setScreen('play')}
        onStart={(selection) => setScreen({ screen: 'game', selection })}
      />
    );
  }
  if (screen === 'calibrate') {
    return <Calibrate onBack={() => setScreen('home')} />;
  }
  if (screen === 'credits') {
    return <Credits onBack={() => setScreen('home')} />;
  }
  if (screen === 'settings') {
    return (
      <Settings
        onRecalibrate={() => setScreen('calibrate')}
        onCredits={() => setScreen('credits')}
        onBack={() => setScreen('home')}
      />
    );
  }

  /** Opens the chart editor with each tier's DEFAULT chart (overrides load inside). */
  const editChartEntry = async (entry: LibraryEntry): Promise<void> => {
    try {
      if (entry.kind === 'bundled') {
        const meta = entry.meta;
        setScreen({
          screen: 'inspect',
          returnTo: 'library',
          selection: {
            trackId: meta.id,
            title: meta.title,
            bpm: meta.bpm,
            gridOffset: meta.gridOffset,
            grid: meta.grid,
            audio: { kind: 'url', url: meta.audioUrl },
            defaults: {
              easy: bundledDefaultRaw(meta.id, 'easy'),
              normal: bundledDefaultRaw(meta.id, 'normal'),
              hard: bundledDefaultRaw(meta.id, 'hard'),
            },
          },
        });
        return;
      }
      const track = entry.track;
      const blob = await getTrackBlob(track.fileHash);
      if (blob === null) {
        setLibraryNotice('This track’s audio is missing from the cache. Delete and re-add it.');
        return;
      }
      let bpm = track.bpm;
      let gridOffset = track.gridOffset;
      let grid = track.grid;
      let defaults: Record<Difficulty, RawNotes | null> = {
        easy: await getCachedBeatmap(track.fileHash, 'easy'),
        normal: await getCachedBeatmap(track.fileHash, 'normal'),
        hard: await getCachedBeatmap(track.fileHash, 'hard'),
      };
      // Re-analyze when the charts are stale OR when this record predates
      // groove measurement. The editor SNAPS to the grid, so editing a track
      // whose groove was never measured would quantize the player's own taps
      // onto positions the music may never play — the exact defect the grid
      // exists to remove. One extra analysis pass is the honest price.
      if (
        defaults.easy === null ||
        defaults.normal === null ||
        defaults.hard === null ||
        grid === undefined ||
        grid.length === 0
      ) {
        const ready = await libraryUploadController.process(
          new File([blob], track.name, { type: blob.type }),
          () => {},
        );
        defaults = {
          easy: ready.beatmaps.easy,
          normal: ready.beatmaps.normal,
          hard: ready.beatmaps.hard,
        };
        bpm = ready.bpm;
        gridOffset = ready.gridOffset;
        grid = ready.grid;
      }
      setScreen({
        screen: 'inspect',
        returnTo: 'library',
        selection: {
          trackId: track.fileHash,
          title: track.displayName ?? track.name,
          bpm,
          gridOffset,
          grid,
          audio: { kind: 'blob', blob },
          defaults,
        },
      });
    } catch (err) {
      setLibraryNotice(err instanceof Error ? err.message : String(err));
    }
  };

  if (screen === 'library') {
    return (
      <>
        {notice}
        {pickerTrack !== null && (
          <ProblemPicker
            trackTitle={pickerTrack.title}
            notes={pickerLoaded?.notes.length ?? null}
            difficulty={difficulty}
            onDifficultyChange={setDifficulty}
            body={trackBody}
            onPlay={(problem) => {
              if (pickerLoaded !== null) startGame(pickerLoaded, problem);
            }}
            onCancel={() => setPickerTrack(null)}
          />
        )}
        {pickerProblem !== null && (
          <MusicPicker
            problemTitle={pickerProblem.title}
            problemLang={pickerProblem.lang}
            cells={cellsOf(pickerProblem.code)}
            difficulty={difficulty}
            onDifficultyChange={setDifficulty}
            body={musicBody}
            onPlay={(music) => void playChosenMusic(music)}
            onCancel={() => setPickerProblem(null)}
          />
        )}
        <Library
          difficulty={difficulty}
          onDifficultyChange={setDifficulty}
          onBack={() => setScreen('home')}
          onPlayEntry={(entry) =>
            setPickerTrack({
              entry,
              title:
                entry.kind === 'bundled'
                  ? entry.meta.title
                  : (entry.track.displayName ?? entry.track.name),
            })
          }
          onEditChart={(entry) => void editChartEntry(entry)}
          onPlayProblem={setPickerProblem}
        />
      </>
    );
  }
  if (screen.screen === 'inspect') {
    return (
      <Inspect
        selection={screen.selection}
        initialDifficulty={difficulty}
        onBack={() => setScreen(screen.returnTo)}
      />
    );
  }
  if (screen.screen === 'game') {
    return (
      <Game
        selection={screen.selection}
        onFinish={(finish, phases) => setScreen({ screen: 'results', finish, phases })}
        onBack={() => setScreen('home')}
      />
    );
  }
  return (
    <Results
      result={screen.finish.result}
      trackId={screen.finish.trackId}
      difficulty={screen.finish.difficulty}
      trackTitle={screen.finish.trackTitle}
      snippetTitle={screen.finish.snippetTitle}
      previousBest={screen.finish.previousBest}
      phases={screen.phases}
      scoreSaved={screen.finish.scoreSaved}
      persistenceOk={screen.finish.persistenceOk}
      onExit={() => setScreen('home')}
      onRecalibrate={() => setScreen('calibrate')}
    />
  );
}
