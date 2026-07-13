import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';
import type { CharCell } from '../core/types';
import { fitFont, type Fit } from './autofit';
import { MONOKAI_MONACO_THEME, type Theme } from './theme';
import './editor.css';

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

declare global {
  interface Window {
    /**
     * e2e observability probe: Monaco virtualizes line rendering, so tests
     * cannot read document growth (endless appendCode chaining) from the DOM.
     * Read-only; owned by the live editor and removed on dispose.
     */
    __cbEditorLines?: () => number;
  }
}

// Custom Monaco themes register once per page, not per editor instance.
let monokaiDefined = false;
function ensureMonacoTheme(theme: Theme): string {
  if (theme.monacoTheme === MONOKAI_MONACO_THEME.name && !monokaiDefined) {
    monaco.editor.defineTheme(
      MONOKAI_MONACO_THEME.name,
      MONOKAI_MONACO_THEME.data as monaco.editor.IStandaloneThemeData,
    );
    monokaiDefined = true;
  }
  return theme.monacoTheme;
}

/** Dimensions of the code block the fit targets. */
export interface BlockDims {
  maxCols: number;
  lineCount: number;
}

/** Where an appendCode() call landed in the document (0-based lines). */
export interface AppendedBlock {
  /** First content line of the appended snippet (separator newlines skipped). */
  startLine: number;
  /** Content line count of the appended snippet. */
  lineCount: number;
  /** Longest content line, in characters. */
  maxCols: number;
}

export interface EditorHandle {
  /** Chars at offset < n show in full color; chars at offset >= n render as ghost text. */
  revealUpTo(offsetExclusive: number): void;
  /** Append source text while preserving the current reveal boundary. */
  appendCode(code: string): AppendedBlock;
  /** Persistent red mark + squiggly on the cell's range (miss). */
  markMiss(cell: CharCell): void;
  /** Highlight the next expected cell (game cursor). null clears it. */
  setCursor(cell: CharCell | null): void;
  /**
   * Squash-and-recover animation on the char the ball just struck (paint-only
   * CSS transform — neighbors never move). No-ops on Enter cells.
   */
  squash(cell: CharCell): void;
  /**
   * Auto-fit the font so `dims` fits the container on both axes (play never
   * scrolls). Re-applies itself on container resize/zoom relayouts until the
   * next call changes the target block. Returns the applied fit.
   */
  fitToBlock(dims: BlockDims, fontCap?: number | null): Fit;
  /** Instantly scroll so the given 0-based line block is vertically centered. */
  centerLines(startLine: number, lineCount: number): void;
  /** Disable/enable user scrolling (wheel). Gameplay disables; menus re-enable. */
  setUserScrollEnabled(enabled: boolean): void;
  /**
   * Duration of the animated page-turn/center scroll, seconds. The session
   * derives it from the TRACK's tempo (~2 beats) so fast charts scroll
   * faster and the view never lags the rhythm.
   */
  setScrollBeatSec(sec: number): void;
  /** The Monaco editor instance (overlay needs scroll/font info). */
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  dispose(): void;
}

export function createEditor(
  container: HTMLElement,
  snippet: { code: string; lang: string },
  uiTheme: Theme,
): EditorHandle {
  const editor = monaco.editor.create(container, {
    value: snippet.code,
    language: snippet.lang,
    theme: ensureMonacoTheme(uiTheme),
    fontFamily: 'Consolas, "Courier New", monospace',
    readOnly: true,
    domReadOnly: true,
    minimap: { enabled: false },
    fontLigatures: false,
    // The playfield is the code, not an IDE: no line numbers or folding —
    // they cost horizontal space the auto-fit would rather give to the font.
    lineNumbers: 'off',
    glyphMargin: false,
    folding: false,
    // monaco 0.55 defaults stickyScroll ON: pinned scope headers render OVER
    // the code once the view scrolls (windowed page turns) — on a playfield
    // they read as corrupted half-cut lines.
    stickyScroll: { enabled: false },
    lineDecorationsWidth: 16,
    scrollBeyondLastLine: false,
    contextmenu: false,
    links: false,
    matchBrackets: 'never',
    occurrencesHighlight: 'off',
    selectionHighlight: false,
    renderLineHighlight: 'none',
    guides: { indentation: false },
    automaticLayout: true,
    wordWrap: 'off',
    tabSize: 4,
    scrollbar: { vertical: 'hidden', horizontal: 'hidden' },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
  });

  const model = editor.getModel();
  if (!model) {
    throw new Error('createEditor: editor model was not created');
  }

  let codeLength = model.getValueLength();

  const ghostDecorations = editor.createDecorationsCollection();
  const missDecorations = editor.createDecorationsCollection();
  const cursorDecorations = editor.createDecorationsCollection();
  const squashDecorations = editor.createDecorationsCollection();

  // Internal state mutated synchronously by public methods; only the
  // rAF-scheduled `applyDecorations` reads it and touches Monaco.
  let revealedOffset = 0;
  const missedCells: CharCell[] = [];
  let cursorCell: CharCell | null = null;
  // Cells currently in their strike-squash animation, keyed by queue index.
  const squashCells = new Map<number, { cell: CharCell; timer: ReturnType<typeof setTimeout> }>();

  let rafHandle: number | null = null;
  let dirty = false;
  let disposed = false;

  // Fit state: the current target block re-fits on every relayout (resize,
  // browser zoom) so the no-scroll invariant survives viewport changes.
  let fitTarget: { dims: BlockDims; fontCap: number | null } | null = null;
  let appliedFit: Fit | null = null;

  /** Paged scroll (windowed fits): trigger and landing lines of the viewport. */
  const PAGE_TRIGGER_FRACTION = 0.7;
  const PAGE_TARGET_FRACTION = 0.25;

  /**
   * Windowed mode: when the active line crosses the trigger line, one smooth
   * page-turn parks it at the target line. Fires on cursor advancement — i.e.
   * right after a judgment, the least-attention-critical moment — and never
   * scrolls continuously (moving targets are unaimable; page turns are not).
   */
  // Animated scroll: Monaco's built-in Smooth is a fast dry cut. Page turns
  // ease over ~2 beats of the current track (setScrollBeatSec) — slow songs
  // glide, fast songs keep up, and the trigger-at-70% headroom exists
  // precisely so this glide has time to be pleasant.
  let scrollBeatSec = 0.5;
  let scrollAnim: number | null = null;

  function cancelScrollAnim(): void {
    if (scrollAnim !== null) {
      cancelAnimationFrame(scrollAnim);
      scrollAnim = null;
    }
  }

  function animateScrollTo(target: number): void {
    cancelScrollAnim();
    const start = editor.getScrollTop();
    const delta = target - start;
    if (Math.abs(delta) < 1) return;
    const durMs = Math.min(1.2, Math.max(0.35, scrollBeatSec * 2)) * 1000;
    const t0 = performance.now();
    const ease = (t: number): number =>
      t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // easeInOutCubic
    const step = (): void => {
      if (disposed) return;
      const t = Math.min(1, (performance.now() - t0) / durMs);
      editor.setScrollTop(start + delta * ease(t), monaco.editor.ScrollType.Immediate);
      scrollAnim = t < 1 ? requestAnimationFrame(step) : null;
    };
    scrollAnim = requestAnimationFrame(step);
  }

  function maybePageTurn(line: number): void {
    if (appliedFit === null || !appliedFit.windowed) return;
    if (scrollAnim !== null) return; // one glide at a time — no retarget thrash
    const viewHeight = editor.getLayoutInfo().height;
    const lineTop = editor.getTopForLineNumber(line + 1) - editor.getScrollTop();
    if (lineTop <= viewHeight * PAGE_TRIGGER_FRACTION) return;
    const target = Math.max(
      0,
      editor.getTopForLineNumber(line + 1) - viewHeight * PAGE_TARGET_FRACTION,
    );
    animateScrollTo(target);
  }

  function rangeForCell(cell: CharCell): monaco.Range {
    const start = model!.getPositionAt(cell.offset);
    const end = model!.getPositionAt(cell.endOffset);
    return new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
  }

  function missDecoration(cell: CharCell): monaco.editor.IModelDeltaDecoration {
    if (cell.isEnter) {
      // A missed line break marks ONLY the seam (an injected ↵ at the line
      // end) — painting the whole line red reads as "you failed everything
      // on this line" when only the Enter was late.
      const pos = model!.getPositionAt(cell.offset);
      return {
        range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
        options: { after: { content: '↵', inlineClassName: 'cb-miss-enter' } },
      };
    }
    return {
      range: rangeForCell(cell),
      options: { inlineClassName: 'cb-miss' },
    };
  }

  function cursorDecoration(cell: CharCell): monaco.editor.IModelDeltaDecoration {
    if (cell.isEnter) {
      const pos = model!.getPositionAt(cell.offset);
      return {
        range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
        options: { isWholeLine: true, className: 'cb-cursor-eol' },
      };
    }
    return {
      range: rangeForCell(cell),
      options: { inlineClassName: 'cb-cursor' },
    };
  }

  function applyDecorations(): void {
    if (revealedOffset >= codeLength) {
      ghostDecorations.set([]);
    } else {
      const start = model!.getPositionAt(revealedOffset);
      const end = model!.getPositionAt(codeLength);
      ghostDecorations.set([
        {
          range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
          options: { inlineClassName: 'cb-ghost' },
        },
      ]);
    }

    missDecorations.set(missedCells.map(missDecoration));

    cursorDecorations.set(cursorCell === null ? [] : [cursorDecoration(cursorCell)]);

    squashDecorations.set(
      [...squashCells.values()].map(({ cell }) => ({
        range: rangeForCell(cell),
        options: { inlineClassName: 'cb-squash' },
      })),
    );
  }

  function flush(): void {
    rafHandle = null;
    if (dirty) {
      dirty = false;
      applyDecorations();
    }
  }

  function scheduleUpdate(): void {
    if (disposed) return;
    dirty = true;
    if (rafHandle !== null) return;
    rafHandle = requestAnimationFrame(flush);
  }

  function sameFit(a: Fit, b: Fit): boolean {
    return (
      a.fontSize === b.fontSize &&
      a.lineHeight === b.lineHeight &&
      a.letterSpacing === b.letterSpacing &&
      a.paddingTop === b.paddingTop &&
      a.paddingBottom === b.paddingBottom
    );
  }

  function computeAndApplyFit(): Fit | null {
    if (fitTarget === null) return null;
    const fontInfo = editor.getOption(monaco.editor.EditorOption.fontInfo);
    const currentFontSize = editor.getOption(monaco.editor.EditorOption.fontSize);
    // typicalHalfwidthCharacterWidth includes the active letter spacing;
    // subtract it so the ratio describes the bare glyph advance. If Monaco
    // ever stopped including it the ratio would come out slightly small,
    // which errs toward a smaller font — the safe direction for no-scroll.
    const bareAdvance = fontInfo.typicalHalfwidthCharacterWidth - fontInfo.letterSpacing;
    const charWidthRatio = currentFontSize > 0 ? bareAdvance / currentFontSize : 0;

    const fit = fitFont({
      containerWidth: container.clientWidth,
      containerHeight: container.clientHeight,
      contentLeft: editor.getLayoutInfo().contentLeft,
      maxCols: fitTarget.dims.maxCols,
      lineCount: fitTarget.dims.lineCount,
      charWidthRatio,
      fontCap: fitTarget.fontCap,
    });

    if (appliedFit !== null && sameFit(fit, appliedFit)) return fit;
    appliedFit = fit;
    editor.updateOptions({
      fontSize: fit.fontSize,
      lineHeight: fit.lineHeight,
      letterSpacing: fit.letterSpacing,
      padding: { top: fit.paddingTop, bottom: fit.paddingBottom },
    });
    return fit;
  }

  // Re-fit on every relayout: container resizes and browser zoom both arrive
  // here (automaticLayout). The sameFit guard breaks the update->layout loop.
  const layoutSub = editor.onDidLayoutChange(() => {
    if (disposed) return;
    computeAndApplyFit();
  });

  function centerLinesNow(startLine: number, lineCount: number): void {
    const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
    const viewHeight = editor.getLayoutInfo().height;
    const top = editor.getTopForLineNumber(startLine + 1);
    if (appliedFit?.windowed) {
      // Windowed: glide the block's first line to the page target line
      // (endless block seams land at judgment boundaries — the glide covers
      // the transition instead of a dry cut).
      const target = Math.max(0, top - viewHeight * PAGE_TARGET_FRACTION);
      animateScrollTo(target);
      return;
    }
    const blockHeight = lineCount * lineHeight;
    const target = Math.max(0, top - Math.max(0, (viewHeight - blockHeight) / 2));
    editor.setScrollTop(target, monaco.editor.ScrollType.Immediate);
  }

  // Establish the initial ghost-text state (everything ghosted) without
  // requiring the caller to make a redundant first call.
  scheduleUpdate();

  const linesProbe = (): number => model.getLineCount();
  window.__cbEditorLines = linesProbe;

  return {
    editor,
    appendCode(code: string): AppendedBlock {
      if (disposed || code.length === 0) {
        return { startLine: 0, lineCount: 0, maxCols: 0 };
      }
      const leading = /^\n*/.exec(code)![0].length;
      const content = code.slice(leading);
      const contentLines = content.split('\n');
      // 0-based first content line: last existing line index + leading newlines.
      const startLine = model.getLineCount() - 1 + leading;

      const end = model.getFullModelRange().getEndPosition();
      model.applyEdits([
        {
          range: new monaco.Range(end.lineNumber, end.column, end.lineNumber, end.column),
          text: code,
        },
      ]);
      codeLength = model.getValueLength();
      scheduleUpdate();

      let maxCols = 0;
      for (const line of contentLines) {
        if (line.length > maxCols) maxCols = line.length;
      }
      return { startLine, lineCount: contentLines.length, maxCols };
    },
    revealUpTo(offsetExclusive: number): void {
      if (disposed) return;
      revealedOffset = offsetExclusive;
      scheduleUpdate();
    },
    markMiss(cell: CharCell): void {
      if (disposed) return;
      missedCells.push(cell);
      scheduleUpdate();
    },
    setCursor(cell: CharCell | null): void {
      if (disposed) return;
      cursorCell = cell;
      if (cell !== null) maybePageTurn(cell.line);
      scheduleUpdate();
    },
    squash(cell: CharCell): void {
      if (disposed || cell.isEnter) return;
      const existing = squashCells.get(cell.index);
      if (existing !== undefined) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        squashCells.delete(cell.index);
        scheduleUpdate();
      }, 160);
      squashCells.set(cell.index, { cell, timer });
      scheduleUpdate();
    },
    fitToBlock(dims: BlockDims, fontCap: number | null = null): Fit {
      if (disposed) {
        throw new Error('fitToBlock called on a disposed editor');
      }
      fitTarget = { dims, fontCap };
      appliedFit = null; // force re-apply for the new target
      const fit = computeAndApplyFit();
      // fitTarget is non-null, so computeAndApplyFit always returns a Fit.
      return fit!;
    },
    centerLines(startLine: number, lineCount: number): void {
      if (disposed) return;
      centerLinesNow(startLine, lineCount);
    },
    setScrollBeatSec(sec: number): void {
      if (Number.isFinite(sec) && sec > 0) scrollBeatSec = sec;
    },
    setUserScrollEnabled(enabled: boolean): void {
      if (disposed) return;
      editor.updateOptions({ scrollbar: { handleMouseWheel: enabled } });
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      // StrictMode double-mount: only remove the probe if it is still ours.
      if (window.__cbEditorLines === linesProbe) delete window.__cbEditorLines;
      layoutSub.dispose();
      cancelScrollAnim();
      for (const { timer } of squashCells.values()) clearTimeout(timer);
      squashCells.clear();
      if (rafHandle !== null) {
        cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
      dirty = false;
      editor.dispose();
    },
  };
}
