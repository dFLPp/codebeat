/**
 * Theme token layer. Monaco only themes the syntax colors; everything the
 * game owns — ball/trajectory/judgment colors, decoration CSS, app chrome —
 * resolves from these tokens. Chrome tokens land as CSS variables on :root;
 * the overlay receives its palette object directly.
 */
import type { Grade } from '../core/types';

export type ThemeId = 'dark-plus' | 'light' | 'monokai';

export const THEME_IDS: readonly ThemeId[] = ['dark-plus', 'light', 'monokai'];

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value);
}

/** Colors the play overlay draws with. */
export interface OverlayPalette {
  /** Ball + landing dot for a plain tap. */
  ballNormal: string;
  /** Downbeat accent notes. */
  ballAccent: string;
  /** Shift-chord notes. */
  ballShift: string;
  /** Trajectory line + consumed-path tint (alpha applied at draw time). */
  path: string;
  /** Judgment flash ring colors. */
  grades: Record<Grade, string>;
}

/** Chrome tokens, applied as CSS variables (--cb-<kebab-name>). */
export interface ChromeTokens {
  bg: string;
  panelBg: string;
  panelBgSubtle: string;
  border: string;
  fg: string;
  fgMuted: string;
  fgFaint: string;
  accent: string;
  /** Readable text color on top of `accent` fills. */
  accentContrast: string;
  /** Low-alpha accent wash for selected chips/buttons. */
  accentDim: string;
  /** Translucent backdrop behind the in-game HUD. */
  hudBg: string;
  danger: string;
  warn: string;
  success: string;
  /** Game decoration tokens (editor.css). */
  ghostOpacity: string;
  cursorBg: string;
  cursorOutline: string;
  cursorEolBg: string;
}

export interface Theme {
  id: ThemeId;
  label: string;
  /** Monaco theme name (built-in or defined by ensureMonacoTheme). */
  monacoTheme: string;
  overlay: OverlayPalette;
  chrome: ChromeTokens;
}

const DARK_PLUS: Theme = {
  id: 'dark-plus',
  label: 'Dark+',
  monacoTheme: 'vs-dark',
  overlay: {
    ballNormal: '#4fc1ff',
    ballAccent: '#ffd25e',
    ballShift: '#c586c0',
    path: '#9d9d9d',
    grades: { perfect: '#ffd700', great: '#4ec9b0', ok: '#9cdcfe', miss: '#f14c4c' },
  },
  chrome: {
    bg: '#1e1e1e',
    panelBg: '#252526',
    panelBgSubtle: '#2d2d2d',
    border: '#3c3c3c',
    fg: '#d4d4d4',
    fgMuted: '#9d9d9d',
    fgFaint: '#6d6d6d',
    accent: '#4fc1ff',
    accentContrast: '#1e1e1e',
    accentDim: 'rgba(79, 193, 255, 0.12)',
    hudBg: 'rgba(30, 30, 30, 0.85)',
    danger: '#f14c4c',
    warn: '#ffd25e',
    success: '#89d185',
    ghostOpacity: '0.4',
    cursorBg: 'rgba(255, 255, 255, 0.22)',
    cursorOutline: 'rgba(255, 255, 255, 0.55)',
    cursorEolBg: 'rgba(255, 255, 255, 0.08)',
  },
};

const LIGHT: Theme = {
  id: 'light',
  label: 'Light',
  monacoTheme: 'vs',
  overlay: {
    ballNormal: '#0b6fbf',
    ballAccent: '#b25e00',
    ballShift: '#8a3fa0',
    path: '#767676',
    grades: { perfect: '#b8860b', great: '#0f7b64', ok: '#0b6fbf', miss: '#d13438' },
  },
  chrome: {
    bg: '#ffffff',
    panelBg: '#f3f3f3',
    panelBgSubtle: '#e8e8e8',
    border: '#c8c8c8',
    fg: '#1f1f1f',
    fgMuted: '#5a5a5a',
    fgFaint: '#8a8a8a',
    accent: '#0b6fbf',
    accentContrast: '#ffffff',
    accentDim: 'rgba(11, 111, 191, 0.1)',
    hudBg: 'rgba(255, 255, 255, 0.88)',
    danger: '#d13438',
    warn: '#9a6700',
    success: '#107c10',
    // Light syntax colors are pale pastels: at dark-theme-style ~0.4 they
    // wash out entirely on white. Ghost text must stay READABLE (you type
    // what you read) — only muted relative to the typed reveal.
    ghostOpacity: '0.62',
    cursorBg: 'rgba(11, 111, 191, 0.18)',
    cursorOutline: 'rgba(11, 111, 191, 0.6)',
    cursorEolBg: 'rgba(31, 31, 31, 0.06)',
  },
};

const MONOKAI: Theme = {
  id: 'monokai',
  label: 'Monokai',
  monacoTheme: 'codebeat-monokai',
  overlay: {
    ballNormal: '#66d9ef',
    ballAccent: '#e6db74',
    ballShift: '#ae81ff',
    path: '#90908a',
    grades: { perfect: '#e6db74', great: '#a6e22e', ok: '#66d9ef', miss: '#f92672' },
  },
  chrome: {
    bg: '#272822',
    panelBg: '#2e2f29',
    panelBgSubtle: '#383830',
    border: '#49483e',
    fg: '#f8f8f2',
    fgMuted: '#a6a698',
    fgFaint: '#75715e',
    accent: '#66d9ef',
    accentContrast: '#272822',
    accentDim: 'rgba(102, 217, 239, 0.12)',
    hudBg: 'rgba(39, 40, 34, 0.85)',
    danger: '#f92672',
    warn: '#e6db74',
    success: '#a6e22e',
    ghostOpacity: '0.42',
    cursorBg: 'rgba(248, 248, 242, 0.22)',
    cursorOutline: 'rgba(248, 248, 242, 0.55)',
    cursorEolBg: 'rgba(248, 248, 242, 0.08)',
  },
};

export const THEMES: Record<ThemeId, Theme> = {
  'dark-plus': DARK_PLUS,
  light: LIGHT,
  monokai: MONOKAI,
};

export const DEFAULT_THEME_ID: ThemeId = 'dark-plus';

export function themeById(id: ThemeId): Theme {
  return THEMES[id];
}

/**
 * Monokai token rules for monaco.editor.defineTheme. Kept as plain data so
 * this module stays Monaco-free; editor.ts feeds it to the API.
 */
export const MONOKAI_MONACO_THEME = {
  name: 'codebeat-monokai',
  data: {
    base: 'vs-dark' as const,
    inherit: true,
    rules: [
      { token: '', foreground: 'f8f8f2', background: '272822' },
      { token: 'comment', foreground: '75715e' },
      { token: 'string', foreground: 'e6db74' },
      { token: 'number', foreground: 'ae81ff' },
      { token: 'constant', foreground: 'ae81ff' },
      { token: 'keyword', foreground: 'f92672' },
      { token: 'operator', foreground: 'f92672' },
      { token: 'type', foreground: '66d9ef' },
      { token: 'type.identifier', foreground: 'a6e22e' },
      { token: 'identifier', foreground: 'f8f8f2' },
      { token: 'delimiter', foreground: 'f8f8f2' },
      { token: 'tag', foreground: 'f92672' },
      { token: 'attribute.name', foreground: 'a6e22e' },
    ],
    colors: {
      'editor.background': '#272822',
      'editor.foreground': '#f8f8f2',
      'editorLineNumber.foreground': '#90908a',
      'editor.selectionBackground': '#49483e',
      'editorCursor.foreground': '#f8f8f2',
    },
  },
};

/** Apply a theme's chrome tokens as CSS variables on :root. */
export function applyChromeTheme(theme: Theme): void {
  const root = document.documentElement;
  const c = theme.chrome;
  const vars: Record<string, string> = {
    '--cb-bg': c.bg,
    '--cb-panel-bg': c.panelBg,
    '--cb-panel-bg-subtle': c.panelBgSubtle,
    '--cb-border': c.border,
    '--cb-fg': c.fg,
    '--cb-fg-muted': c.fgMuted,
    '--cb-fg-faint': c.fgFaint,
    '--cb-accent': c.accent,
    '--cb-accent-contrast': c.accentContrast,
    '--cb-accent-dim': c.accentDim,
    '--cb-hud-bg': c.hudBg,
    '--cb-danger': c.danger,
    '--cb-warn': c.warn,
    '--cb-success': c.success,
    '--cb-ghost-opacity': c.ghostOpacity,
    '--cb-cursor-bg': c.cursorBg,
    '--cb-cursor-outline': c.cursorOutline,
    '--cb-cursor-eol-bg': c.cursorEolBg,
    '--cb-note-normal': theme.overlay.ballNormal,
    '--cb-note-accent': theme.overlay.ballAccent,
    '--cb-note-shift': theme.overlay.ballShift,
    '--cb-grade-perfect': theme.overlay.grades.perfect,
    '--cb-grade-great': theme.overlay.grades.great,
    '--cb-grade-ok': theme.overlay.grades.ok,
    '--cb-grade-miss': theme.overlay.grades.miss,
    '--cb-miss': theme.overlay.grades.miss,
  };
  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }
  // Native form controls (checkboxes, sliders, scrollbars) follow
  // color-scheme, and `only light` is the documented opt-out that stops
  // Chrome's Auto Dark Theme (force-dark) from re-darkening the light
  // theme into unreadable soup — the app's colors are authored, never
  // user-agent-adjusted.
  root.style.colorScheme = theme.id === 'light' ? 'only light' : 'dark';
  root.setAttribute('data-cb-theme', theme.id);
}
