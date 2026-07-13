import { DEFAULT_THEME_ID, isThemeId, type ThemeId } from '../ui/theme';
import { HARD_MIN_FONT_PX, MAX_FONT_PX } from '../ui/autofit';

export interface Settings {
  /** Global input offset in ms; calibration wizard writes it in Phase 2. */
  userOffsetMs: number;
  /** 0..1 master volume. */
  volume: number;
  /** Landing-dot / trajectory lookahead window in seconds (visual only). */
  approachSec: number;
  /** UI + game color theme. */
  theme: ThemeId;
  /**
   * User font-size cap in px, or null for pure auto-fit. The effective play
   * size is min(auto-fitted, cap): a cap can shrink the code but can never
   * make it overflow the viewport.
   */
  fontCap: number | null;
  /** Vibe combo screen-edge visuals (streaks/glow/sparks). */
  vibeEffects: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  userOffsetMs: 0,
  volume: 0.9,
  approachSec: 1.6,
  theme: DEFAULT_THEME_ID,
  fontCap: null,
  vibeEffects: true,
};

const STORAGE_KEY = 'codebeat.settings.v1';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Validates one field against the default: must be a finite number, else fall back. */
function validField(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function sanitize(raw: unknown): Settings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const userOffsetMs = clamp(
    validField(obj.userOffsetMs, DEFAULT_SETTINGS.userOffsetMs),
    -600,
    600,
  );
  const volume = clamp(
    validField(obj.volume, DEFAULT_SETTINGS.volume),
    0,
    1,
  );
  const approachSec = clamp(
    validField(obj.approachSec, DEFAULT_SETTINGS.approachSec),
    0.5,
    2.5,
  );
  const theme = isThemeId(obj.theme) ? obj.theme : DEFAULT_SETTINGS.theme;
  const fontCap =
    typeof obj.fontCap === 'number' && Number.isFinite(obj.fontCap)
      ? clamp(Math.round(obj.fontCap), HARD_MIN_FONT_PX, MAX_FONT_PX)
      : null;
  const vibeEffects =
    typeof obj.vibeEffects === 'boolean' ? obj.vibeEffects : DEFAULT_SETTINGS.vibeEffects;
  return { userOffsetMs, volume, approachSec, theme, fontCap, vibeEffects };
}

function readStored(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return { ...DEFAULT_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    return sanitize(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function loadSettings(): Settings {
  return readStored();
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const merged = sanitize({ ...loadSettings(), ...patch });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore quota / storage errors — return the merged result regardless.
  }
  return merged;
}
