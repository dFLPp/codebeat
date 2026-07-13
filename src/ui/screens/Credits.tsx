import { BUNDLED_TRACKS } from '../../data/tracks';

/**
 * CREDITS — the attribution the music's licence actually requires.
 *
 * Every bundled track is by Kevin MacLeod and licensed CC BY 4.0. That licence
 * is not satisfied by a line in the README: it requires attribution "in any
 * reasonable manner" *in the work itself*, naming the creator, the title, the
 * licence (with a link), and — this is the part people forget — indicating that
 * changes were made, if they were.
 *
 * So this screen ships inside the app, lists all {@link BUNDLED_TRACKS} by name,
 * and says plainly what CodeBeat did and did not do to the audio: nothing. The
 * files are the originals. What CodeBeat derives is the *beatmap* — timings
 * measured from the audio — which is not a modification of the recording.
 */

const LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
const SOURCE_URL = 'https://incompetech.com/';

/**
 * Tracks whose audio was CHANGED from the original, and how. CC BY 4.0 does not
 * merely permit modification — it requires you to SAY you modified it. Naming
 * the change is the licence term, not a courtesy.
 *
 * Only hand-prepared assets can ever appear here: `scripts/fetch-tracks.mjs`
 * streams the remote bytes straight to disk, so every track it fetches is a
 * verbatim copy by construction. `public/tracks/LICENSE.md` is the source of
 * truth for this list.
 */
const MODIFICATIONS: Record<string, string> = {
  'edm-detection-mode':
    'trimmed to the first 105 seconds, 3-second fade-out, re-encoded to 128 kbps',
};

export interface CreditsProps {
  onBack(): void;
}

export function Credits({ onBack }: CreditsProps) {
  const tracks = [...BUNDLED_TRACKS].sort((a, b) => a.title.localeCompare(b.title));
  const modifiedCount = tracks.filter((track) => track.id in MODIFICATIONS).length;

  return (
    <main className="credits">
      <header className="credits-header">
        <button type="button" onClick={onBack}>
          Back
        </button>
        <h1 className="credits-title">Credits</h1>
      </header>

      <section className="credits-panel" aria-labelledby="credits-music-heading">
        <h2 id="credits-music-heading">Music</h2>
        <p>
          All {tracks.length} bundled tracks are by{' '}
          <strong>
            <a href={SOURCE_URL} target="_blank" rel="noreferrer noopener">
              Kevin MacLeod
            </a>
          </strong>{' '}
          (incompetech.com), licensed under{' '}
          <a href={LICENSE_URL} target="_blank" rel="noreferrer noopener">
            Creative Commons: By Attribution 4.0
          </a>
          .
        </p>
        <p className="credits-note">
          {tracks.length - modifiedCount} of the {tracks.length} files are unmodified
          originals; the {modifiedCount === 1 ? 'one marked ✎ below was' : 'ones marked ✎ below were'}{' '}
          changed, and the change is named there. CodeBeat also <em>analyses</em> every track
          to derive a beatmap — the note times you play — but a beatmap describes the rhythm;
          it does not alter the recording, and the audio is played back exactly as licensed.
          Music you add yourself stays on your device and is never uploaded.
        </p>

        <ul className="credits-list">
          {tracks.map((track) => {
            const change = MODIFICATIONS[track.id];
            return (
              <li key={track.id} className="credits-row">
                <span className="credits-track">
                  “{track.title}”
                  {change !== undefined && (
                    <span className="credits-modified" title={`Modified: ${change}`}>
                      {' '}
                      ✎ modified: {change}
                    </span>
                  )}
                </span>
                <span className="credits-attribution">
                  {track.artist} · {track.license}
                </span>
              </li>
            );
          })}
        </ul>

        <p className="credits-note">
          Attribution format, for each track above:{' '}
          <code>
            “Title” Kevin MacLeod (incompetech.com) — Licensed under Creative Commons: By
            Attribution 4.0 License — {LICENSE_URL}
          </code>
        </p>
      </section>

      <section className="credits-panel" aria-labelledby="credits-software-heading">
        <h2 id="credits-software-heading">Software</h2>
        <p>
          CodeBeat is open source under the <strong>MIT licence</strong>. It is built with{' '}
          <a href="https://react.dev/" target="_blank" rel="noreferrer noopener">
            React
          </a>
          ,{' '}
          <a
            href="https://microsoft.github.io/monaco-editor/"
            target="_blank"
            rel="noreferrer noopener"
          >
            Monaco Editor
          </a>
          ,{' '}
          <a href="https://vite.dev/" target="_blank" rel="noreferrer noopener">
            Vite
          </a>{' '}
          and{' '}
          <a href="https://github.com/jakearchibald/idb" target="_blank" rel="noreferrer noopener">
            idb
          </a>{' '}
          — each MIT-licensed, and each retaining its own copyright notice in the bundle.
        </p>
        <p className="credits-note">
          Audio analysis, charting and scoring are original work. No audio ever leaves your
          browser: decoding, beat tracking and chart generation all run locally in a Web
          Worker.
        </p>
      </section>

      <button type="button" onClick={onBack}>
        Back to menu
      </button>
    </main>
  );
}
