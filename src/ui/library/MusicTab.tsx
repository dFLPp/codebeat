import { useEffect, useRef, useState } from 'react';
import type { Difficulty } from '../../core/types';
import { BUNDLED_TRACKS } from '../../data/tracks';
import {
  deleteTrack,
  libraryFootprintBytes,
  listChartOverrides,
  listTracks,
  renameTrack,
} from '../../persistence/db';
import type { UploadState } from '../screens/uploadController';
import { artworkStyle } from './artwork';
import { formatBytes, formatDuration } from './format';
import type { LibraryEntry, LibraryTrackSummary } from './types';
import {
  IDLE_UPLOAD_STATE,
  isUploadBusy,
  libraryUploadController,
} from './uploadFlow';

export interface MusicTabProps {
  /** Play an entry (App resolves the fit-sorted problem picker). */
  onPlay(entry: LibraryEntry): void;
  /** Open the chart editor for an entry. */
  onEditChart(entry: LibraryEntry): void;
}

function trackLabel(track: LibraryTrackSummary): string {
  return track.displayName ?? track.name;
}

const TIER_ORDER: readonly Difficulty[] = ['easy', 'normal', 'hard'];

/** trackId → tiers with a player-edited chart, in easy→hard order. */
function groupOverrides(
  pairs: Array<{ trackId: string; difficulty: Difficulty }>,
): Map<string, Difficulty[]> {
  const grouped = new Map<string, Difficulty[]>();
  for (const { trackId, difficulty } of pairs) {
    grouped.set(trackId, [...(grouped.get(trackId) ?? []), difficulty]);
  }
  for (const tiers of grouped.values()) {
    tiers.sort((a, b) => TIER_ORDER.indexOf(a) - TIER_ORDER.indexOf(b));
  }
  return grouped;
}

export function MusicTab({ onPlay, onEditChart }: MusicTabProps) {
  const [status, setStatus] = useState<UploadState>(IDLE_UPLOAD_STATE);
  const [tracks, setTracks] = useState<LibraryTrackSummary[]>([]);
  const [footprint, setFootprint] = useState(0);
  const [edited, setEdited] = useState<Map<string, Difficulty[]>>(new Map());
  const [renamingHash, setRenamingHash] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const requestId = useRef(0);

  const refresh = async (currentRequest: number): Promise<void> => {
    const [nextTracks, nextFootprint, overridePairs] = await Promise.all([
      listTracks(),
      libraryFootprintBytes(),
      listChartOverrides(),
    ]);
    if (requestId.current === currentRequest) {
      setTracks(nextTracks);
      setFootprint(nextFootprint);
      setEdited(groupOverrides(overridePairs));
    }
  };

  useEffect(() => {
    const currentRequest = ++requestId.current;
    void refresh(currentRequest);
    return () => {
      requestId.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const processFile = async (file: File): Promise<void> => {
    const currentRequest = ++requestId.current;
    try {
      await libraryUploadController.process(file, (nextStatus) => {
        if (requestId.current === currentRequest) setStatus(nextStatus);
      });
      if (requestId.current !== currentRequest) return;
      await refresh(currentRequest);
    } catch {
      // The controller emits the user-facing error state before rejecting.
    }
  };

  const removeTrack = async (fileHash: string): Promise<void> => {
    const currentRequest = ++requestId.current;
    await deleteTrack(fileHash);
    await refresh(currentRequest);
  };

  const beginRename = (track: LibraryTrackSummary): void => {
    setRenamingHash(track.fileHash);
    setRenameDraft(trackLabel(track));
  };

  const commitRename = async (fileHash: string): Promise<void> => {
    const draft = renameDraft;
    setRenamingHash(null);
    const currentRequest = ++requestId.current;
    await renameTrack(fileHash, draft);
    await refresh(currentRequest);
  };

  const editedBadge = (trackId: string) => {
    const tiers = edited.get(trackId);
    if (tiers === undefined || tiers.length === 0) return null;
    return (
      <span className="lib-badge lib-badge-edited">edited: {tiers.join(', ')}</span>
    );
  };

  const busy = isUploadBusy(status);
  const empty = tracks.length === 0;

  // The LABEL is the button (see .lib-file-input in library.css): the native
  // file widget is clipped away, so what you click is this box and nothing
  // inside it can sit off-centre.
  const fileInput = (
    <label className={empty ? 'lib-add-cta' : 'lib-add-compact'}>
      <span>{empty ? 'Add a new track' : '+ Add music'}</span>
      {empty && (
        <span className="lib-add-hint">MP3, WAV, OGG or FLAC — analyzed on your device</span>
      )}
      <input
        className="lib-file-input"
        type="file"
        accept="audio/*"
        disabled={busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void processFile(file);
        }}
      />
    </label>
  );

  return (
    <div className="lib-music">
      {empty ? (
        <div className="lib-empty-state">
          {fileInput}
          <p className="lib-privacy">your audio never leaves your device</p>
        </div>
      ) : (
        <div className="lib-add-row">{fileInput}</div>
      )}

      <div className="lib-status" role="status" aria-live="polite">
        {status.message && (
          <span className={status.phase === 'error' ? 'lib-error' : undefined}>
            {status.message}
          </span>
        )}
        {busy && (
          <progress
            className="lib-progress"
            max={1}
            value={status.progress > 0 ? status.progress : undefined}
            aria-label="Audio analysis progress"
          />
        )}
      </div>

      {!empty && (
        <ul className="lib-track-grid">
          {tracks.map((track) => {
            const label = trackLabel(track);
            const renaming = renamingHash === track.fileHash;
            return (
              <li key={track.fileHash} className="lib-track-card">
                <div className="lib-art" style={artworkStyle(track.fileHash)} aria-hidden="true" />
                <div className="lib-track-body">
                  <div className="lib-track-name">
                    {renaming ? (
                      <input
                        className="lib-rename-input"
                        type="text"
                        autoFocus
                        maxLength={60}
                        value={renameDraft}
                        aria-label={`New name for ${label}`}
                        onChange={(event) => setRenameDraft(event.currentTarget.value)}
                        onBlur={() => void commitRename(track.fileHash)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void commitRename(track.fileHash);
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            setRenamingHash(null);
                          }
                        }}
                      />
                    ) : (
                      <>
                        <strong className="lib-track-title">{label}</strong>
                        <button
                          type="button"
                          className="lib-rename-button"
                          aria-label={`Rename ${label}`}
                          onClick={() => beginRename(track)}
                        >
                          ✏
                        </button>
                      </>
                    )}
                  </div>
                  <div className="lib-badges">
                    <span className="lib-badge">{formatDuration(track.durationSec)}</span>
                    <span className="lib-badge">{Math.round(track.bpm)} BPM</span>
                    <span className="lib-badge">
                      {Math.round(track.confidence * 100)}% fit
                    </span>
                    {editedBadge(track.fileHash)}
                  </div>
                  <div className="lib-track-actions">
                    <button
                      type="button"
                      className="lib-action-primary"
                      aria-label={`Play ${label}`}
                      onClick={() => onPlay({ kind: 'upload', track })}
                    >
                      Play
                    </button>
                    <button
                      type="button"
                      aria-label={`Edit chart ${label}`}
                      onClick={() => onEditChart({ kind: 'upload', track })}
                    >
                      Edit chart
                    </button>
                    <button
                      type="button"
                      className="lib-action-danger"
                      aria-label={`Delete ${label}`}
                      onClick={() => void removeTrack(track.fileHash)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!empty && (
        <p className="lib-footprint">
          Storage used: {formatBytes(footprint)} across{' '}
          {tracks.length === 1 ? '1 track' : `${tracks.length} tracks`}
        </p>
      )}

      <h2 className="lib-section-title">
        Bundled library ({BUNDLED_TRACKS.length})
      </h2>
      <ul className="lib-bundled-grid">
        {BUNDLED_TRACKS.map((meta) => (
          <li key={meta.id} className="lib-bundled-card">
            <div className="lib-art" style={artworkStyle(meta.id)} aria-hidden="true" />
            <div className="lib-track-body">
              <div className="lib-track-name">
                <strong className="lib-bundled-title">{meta.title}</strong>
              </div>
              <div className="lib-badges">
                <span className="lib-badge">{formatDuration(meta.durationSec)}</span>
                <span className="lib-badge">{Math.round(meta.bpm)} BPM</span>
                {editedBadge(meta.id)}
              </div>
              <div className="lib-track-actions">
                <button
                  type="button"
                  className="lib-action-primary"
                  aria-label={`Play ${meta.title}`}
                  onClick={() => onPlay({ kind: 'bundled', meta })}
                >
                  Play
                </button>
                <button
                  type="button"
                  aria-label={`Edit chart ${meta.title}`}
                  onClick={() => onEditChart({ kind: 'bundled', meta })}
                >
                  Edit chart
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
