# CodeBeat Phase 0 — Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A deployed-ready Vite+TS+React SPA where Monaco renders a hardcoded snippet as ghost text and keydown reveals characters sequentially — you can "type through" a snippet in the browser.

**Architecture:** React is chrome only; the editor wrapper, char-queue preprocessing, and the type-through controller are plain TS modules. Monaco runs `readOnly` as the renderer — never as input. The char queue is a pure function from source code to an ordered list of `CharCell`s that exactly partition the code (this invariant is tested). Phase 1 will replace the type-through controller with clock/scheduler/judge; everything else here is permanent.

**Tech Stack:** Vite (latest), TypeScript (strict), React 19, monaco-editor (npm, ESM API), Vitest, Playwright (smoke e2e), pnpm.

## Global Constraints

- Monaco is always `readOnly: true` + `domReadOnly: true`; it never receives keyboard input. Input is captured on `window`.
- Match `event.key` (produced character), never `event.code`.
- Ignore `event.repeat` and `event.isComposing` in key handlers.
- React only for chrome; no React in the game hot path (editor/queue/controller are plain TS in `src/ui/`, `src/game/`, `src/core/`).
- Monaco decoration updates are batched: at most one decoration flush per animation frame, never one per keystroke.
- Editor visual rules: VSCode dark theme (`vs-dark`), minimap off, font ligatures off, monospace font.
- Snippet corpus is ASCII-only.
- Queue invariant: cells partition the normalized code exactly — `cells[0].offset === 0`, `cells[i].offset === cells[i-1].endOffset`, `cells[last].endOffset === code.length`.
- Whitespace rules: leading indentation collapses to one Tab cell per indent level; interior runs of 2+ spaces collapse to one Space cell; single interior spaces and line breaks are real cells. Never require typing runs of alignment spaces.
- TypeScript `strict: true`; `pnpm typecheck`, `pnpm test`, `pnpm build` must all pass at every commit.
- Package manager is pnpm. Node 22.

---

### Task 1: Project scaffold and toolchain

**Files:**
- Create: `package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/main.tsx`, `src/ui/screens/App.tsx`, `src/style.css`, `src/core/sanity.test.ts`

**Interfaces:**
- Consumes: nothing (first task)
- Produces: working `pnpm dev` / `pnpm build` / `pnpm test` / `pnpm typecheck` scripts; `App.tsx` renders a `#editor-root` div that Task 3 mounts Monaco into.

- [ ] **Step 1: Scaffold with Vite**

Run in the repository root:
```bash
pnpm create vite@latest . --template react-ts
```
If it complains the directory is non-empty, choose/flag "ignore existing files and continue" (`pnpm create vite@latest . --template react-ts -- --overwrite ignore` on new create-vite; otherwise scaffold into a temp dir and move files in, never overwriting PLAN.md, CLAUDE.md, AGENTS.md, docs/, .git, .gitignore).

Then remove scaffold cruft we don't use: `src/App.css`, `src/assets/`, `public/vite.svg`, `src/index.css`, `src/App.tsx` (we create our own under `src/ui/screens/`), and any ESLint config the template added (delete `eslint.config.js` and remove its devDependencies — linting is not part of this project's gates).

- [ ] **Step 2: Install dependencies**

```bash
pnpm add monaco-editor
pnpm add -D vitest @types/node
```

- [ ] **Step 3: Write configs**

`package.json` scripts (merge into existing):
```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest"
  }
}
```

`tsconfig.json` — single flat config (replace the template's `tsconfig.app.json`/`tsconfig.node.json` split with one file; delete those two if the template made them):
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "noEmit": true,
    "types": ["vite/client"]
  },
  "include": ["src", "vite.config.ts"]
}
```

`vite.config.ts`:
```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { chunkSizeWarningLimit: 4000 },
  test: {
    environment: 'node',
  },
});
```
Note: `test` config in `vite.config.ts` needs the vitest types — add `/// <reference types="vitest/config" />` at the top of the file.

`index.html` (project root):
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>CodeBeat</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`src/style.css`:
```css
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body, #root { height: 100%; }
body {
  background: #1e1e1e;
  color: #d4d4d4;
  font-family: system-ui, sans-serif;
  overflow: hidden;
}
.app { display: flex; flex-direction: column; height: 100%; }
.app-header {
  padding: 8px 16px;
  font-size: 13px;
  color: #9d9d9d;
  border-bottom: 1px solid #333;
  flex: none;
}
#editor-root { flex: 1; min-height: 0; }
```

`src/main.tsx`:
```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/screens/App';
import './style.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

`src/ui/screens/App.tsx` (placeholder — Task 4 fills in the editor wiring):
```tsx
export function App() {
  return (
    <div className="app">
      <header className="app-header">CodeBeat — Phase 0</header>
      <div id="editor-root" />
    </div>
  );
}
```

- [ ] **Step 4: Write a sanity test**

`src/core/sanity.test.ts`:
```ts
import { describe, expect, it } from 'vitest';

describe('toolchain sanity', () => {
  it('runs TypeScript tests', () => {
    const n: number = 2 + 2;
    expect(n).toBe(4);
  });
});
```

- [ ] **Step 5: Verify all gates pass**

Run: `pnpm typecheck && pnpm test && pnpm build`
Expected: typecheck silent, vitest reports `1 passed`, vite build emits `dist/` without errors.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: scaffold Vite + React + TS + Vitest project"
```

---

### Task 2: Char queue preprocessing (`core/types.ts` + `game/queue.ts`)

**Files:**
- Create: `src/core/types.ts`, `src/game/queue.ts`
- Test: `src/game/queue.test.ts`

**Interfaces:**
- Consumes: nothing
- Produces (used by Tasks 3–4 and every later phase):

```ts
// src/core/types.ts
/** One unit of typing work: a keypress that reveals a slice of the snippet. */
export interface CharCell {
  /** Position of this cell in the queue (0-based). */
  index: number;
  /** Exact substring of the normalized code this cell reveals. */
  text: string;
  /** Expected KeyboardEvent.key value: 'a', '{', ' ', 'Enter', 'Tab'. */
  key: string;
  /** Requires Shift on a US layout (visual marker only — matching is by event.key). */
  needsShift: boolean;
  isSpace: boolean;
  isEnter: boolean;
  isTab: boolean;
  /** Start offset of `text` in the normalized code (inclusive). */
  offset: number;
  /** End offset (exclusive). Invariant: contiguous across the queue. */
  endOffset: number;
  /** 0-based line of `offset` in the normalized code. */
  line: number;
  /** 0-based column of `offset` in its line. */
  col: number;
}

export interface CharQueue {
  /** Normalized code (LF endings, no trailing whitespace, no trailing blank lines). */
  code: string;
  cells: CharCell[];
}
```

```ts
// src/game/queue.ts
export function buildQueue(rawCode: string): CharQueue;
```

**Behavior spec (implement exactly):**

1. **Normalize** `rawCode`: convert `\r\n` and `\r` to `\n`; strip trailing whitespace from every line; drop trailing blank lines (the normalized code does NOT end with `\n`). The returned `CharQueue.code` is this normalized string; all offsets index into it.
2. **Indent unit detection:** if any line's leading whitespace contains a tab, the unit is one `\t` character. Otherwise the unit is the minimum nonzero leading-space count across all lines (default 4 when no line is indented).
3. **Per line, emit cells in document order:**
   - *Indent cells:* the leading whitespace collapses to `floor(leading / unit)` Tab cells (`key: 'Tab'`, `isTab: true`, `needsShift: false`). Each covers one unit's worth of characters; any remainder (`leading % unit`) is folded into the LAST indent cell's `text`/`endOffset` so alignment spaces are never typed. If `leading > 0` but `floor(leading/unit) === 0` (impossible with rule 2, defensive) emit one Tab cell covering all of it.
   - *Content cells:* for the rest of the line, each character is one cell (`key` = the character itself), EXCEPT runs of 2+ consecutive spaces, which collapse to ONE cell with `key: ' '`, `isSpace: true`, `text` = the whole run. A single interior space is a normal cell with `isSpace: true`.
   - *Enter cell:* if the line is not the last line, emit one cell for the `\n` (`key: 'Enter'`, `isEnter: true`, `text: '\n'`, `col` = the line's length).
   - Empty lines emit only their Enter cell.
4. **needsShift:** true iff `key` is a single char matching `/[A-Z]/` or contained in `~!@#$%^&*()_+{}|:"<>?` (US layout shifted symbols).
5. **Invariant:** cells exactly partition `code` — `cells[0].offset === 0`, each `cells[i].offset === cells[i-1].endOffset`, `cells.at(-1).endOffset === code.length`. Empty input (`''` after normalization) returns `{ code: '', cells: [] }`.

- [ ] **Step 1: Write the failing tests**

`src/game/queue.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { buildQueue } from './queue';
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/game/queue.test.ts`
Expected: FAIL — cannot resolve `./queue`.

- [ ] **Step 3: Implement `src/core/types.ts` and `src/game/queue.ts`**

`src/core/types.ts`: exactly the `CharCell` / `CharQueue` interfaces from the Produces block above.

`src/game/queue.ts`:
```ts
import type { CharCell, CharQueue } from '../core/types';

const US_SHIFTED = new Set('~!@#$%^&*()_+{}|:"<>?'.split(''));

function needsShift(key: string): boolean {
  return key.length === 1 && (/[A-Z]/.test(key) || US_SHIFTED.has(key));
}

function normalize(rawCode: string): string {
  const lines = rawCode
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

function detectIndentUnit(lines: string[]): string {
  let minSpaces = Infinity;
  for (const line of lines) {
    const leading = line.match(/^[ \t]*/)![0];
    if (leading.includes('\t')) return '\t';
    if (leading.length > 0 && line.length > leading.length) {
      minSpaces = Math.min(minSpaces, leading.length);
    }
  }
  return ' '.repeat(minSpaces === Infinity ? 4 : minSpaces);
}

export function buildQueue(rawCode: string): CharQueue {
  const code = normalize(rawCode);
  if (code === '') return { code: '', cells: [] };

  const lines = code.split('\n');
  const unit = detectIndentUnit(lines);
  const cells: CharCell[] = [];
  let offset = 0;

  const push = (partial: Omit<CharCell, 'index' | 'endOffset' | 'offset'>) => {
    cells.push({
      ...partial,
      index: cells.length,
      offset,
      endOffset: offset + partial.text.length,
    });
    offset += partial.text.length;
  };

  for (let line = 0; line < lines.length; line++) {
    const content = lines[line];
    const leading = content.match(/^[ \t]*/)![0];
    let col = 0;

    if (leading.length > 0) {
      const levels = Math.max(1, Math.floor(leading.length / unit.length));
      for (let lv = 0; lv < levels; lv++) {
        const isLast = lv === levels - 1;
        const end = isLast ? leading.length : (lv + 1) * unit.length;
        const text = leading.slice(lv * unit.length, end);
        push({
          text,
          key: 'Tab',
          needsShift: false,
          isSpace: false,
          isEnter: false,
          isTab: true,
          line,
          col,
        });
        col += text.length;
      }
    }

    let i = leading.length;
    while (i < content.length) {
      const ch = content[i];
      let text = ch;
      if (ch === ' ') {
        let j = i;
        while (j < content.length && content[j] === ' ') j++;
        text = content.slice(i, j);
      }
      push({
        text,
        key: ch === ' ' ? ' ' : ch,
        needsShift: needsShift(ch),
        isSpace: ch === ' ',
        isEnter: false,
        isTab: false,
        line,
        col,
      });
      col += text.length;
      i += text.length;
    }

    if (line < lines.length - 1) {
      push({
        text: '\n',
        key: 'Enter',
        needsShift: false,
        isSpace: false,
        isEnter: true,
        isTab: false,
        line,
        col: content.length,
      });
    }
  }

  return { code, cells };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run src/game/queue.test.ts`
Expected: all tests PASS. Then run the full suite: `pnpm test` — all pass, no warnings.

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts src/game/queue.ts src/game/queue.test.ts
git commit -m "feat: char queue preprocessing with indent collapsing and shift tagging"
```

---

### Task 3: Monaco editor wrapper (`ui/editor.ts`)

**Files:**
- Create: `src/ui/editor.ts`, `src/ui/editor.css`

**Interfaces:**
- Consumes: `CharCell` from `src/core/types.ts` (Task 2)
- Produces (used by Task 4 and later phases):

```ts
// src/ui/editor.ts
export interface EditorHandle {
  /** Chars at offset < n show in full color; chars at offset >= n render as ghost text. */
  revealUpTo(offsetExclusive: number): void;
  /** Persistent red mark + squiggly on the cell's range (miss). */
  markMiss(cell: CharCell): void;
  /** Highlight the next expected cell (game cursor). null clears it. */
  setCursor(cell: CharCell | null): void;
  /** The Monaco editor instance (later phases need scroll/font info for the overlay). */
  readonly editor: import('monaco-editor/esm/vs/editor/editor.api').editor.IStandaloneCodeEditor;
  dispose(): void;
}

export function createEditor(
  container: HTMLElement,
  snippet: { code: string; lang: string },
): EditorHandle;
```

**Implementation requirements:**

1. **Monaco ESM wiring** — import the slim API, not the full package entry (bundle size):
```ts
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution';
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution';
import 'monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};
```
(basic-languages Monarch tokenizers give syntax colors; no language services needed.)

2. **Editor creation options:** `value: snippet.code`, `language: snippet.lang`, `theme: 'vs-dark'`, `readOnly: true`, `domReadOnly: true`, `minimap: { enabled: false }`, `fontLigatures: false`, `lineNumbers: 'on'`, `scrollBeyondLastLine: false`, `contextmenu: false`, `links: false`, `matchBrackets: 'never'`, `occurrencesHighlight: 'off'`, `selectionHighlight: false`, `renderLineHighlight: 'none'`, `guides: { indentation: false }`, `automaticLayout: true`, `wordWrap: 'off'`, `tabSize: 4`. Hide Monaco's own cursor with CSS (`.monaco-editor .cursors-layer { display: none; }` in `editor.css`) — the game cursor is a decoration.

3. **Ghost text:** one decoration with `inlineClassName: 'cb-ghost'` spanning `[revealedOffset, code.length)`. `revealUpTo(n)` stores `n` and marks decorations dirty. When `n >= code.length`, the ghost decoration is removed entirely.

4. **Miss marks:** each `markMiss(cell)` adds a persistent decoration over `[cell.offset, cell.endOffset)` with `inlineClassName: 'cb-miss'`. For Enter cells (`endOffset` on a line break), decorate the full-line instead: use `isWholeLine: true` with `className: 'cb-miss-line'`.

5. **Cursor:** one decoration with `inlineClassName: 'cb-cursor'` over the cell's range; for Enter cells use the position at end of line with a `className: 'cb-cursor-eol'` whole-line decoration. `setCursor(null)` clears it.

6. **Frame batching (Global Constraint):** `revealUpTo`/`markMiss`/`setCursor` only mutate internal state and set a dirty flag; a single `requestAnimationFrame` callback (scheduled at most once per frame) applies ALL pending decoration changes via ONE `deltaDecorations`-equivalent update per collection (`editor.createDecorationsCollection` / `collection.set`). `dispose()` cancels any pending frame and disposes the editor.

7. **Offset→position mapping:** use `model.getPositionAt(offset)` — no manual math.

8. `src/ui/editor.css`:
```css
.cb-ghost { opacity: 0.3; }
.cb-miss {
  color: #f14c4c !important;
  text-decoration: underline wavy #f14c4c;
}
.cb-miss-line { background: rgba(241, 76, 76, 0.12); }
.cb-cursor {
  background: rgba(255, 255, 255, 0.22);
  outline: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: 2px;
}
.cb-cursor-eol { background: rgba(255, 255, 255, 0.08); }
.monaco-editor .cursors-layer { display: none; }
```
Import `./editor.css` from `editor.ts`.

**Testing note:** Monaco requires a real browser layout engine; this module gets no vitest coverage (jsdom cannot run it) — it is covered by the Playwright smoke test in Task 5. Keep all logic that CAN be pure (there should be almost none — offset mapping is Monaco's) out of this file.

- [ ] **Step 1: Implement `src/ui/editor.ts` + `src/ui/editor.css` per the requirements above**

- [ ] **Step 2: Verify typecheck and build**

Run: `pnpm typecheck && pnpm build`
Expected: clean. The build must emit a worker chunk for the editor worker (look for an `assets/editor.worker-*.js` or similarly named chunk in the vite output listing — its presence confirms the `?worker` wiring).

- [ ] **Step 3: Commit**

```bash
git add src/ui/editor.ts src/ui/editor.css
git commit -m "feat: Monaco readOnly editor wrapper with ghost text, miss marks, cursor"
```

---

### Task 4: Type-through controller and app wiring

**Files:**
- Create: `src/game/typethrough.ts`, `src/data/snippets/phase0.ts`
- Modify: `src/ui/screens/App.tsx`
- Test: `src/game/typethrough.test.ts`

**Interfaces:**
- Consumes: `buildQueue` (Task 2), `EditorHandle`, `createEditor` (Task 3)
- Produces:

```ts
// src/game/typethrough.ts
export interface TypeThroughTarget {
  revealUpTo(offsetExclusive: number): void;
  setCursor(cell: CharCell | null): void;
}

export interface TypeThroughSession {
  /** Feed one key. Returns 'advance' | 'ignored' | 'complete'. */
  handleKey(key: string): 'advance' | 'ignored' | 'complete';
  readonly done: boolean;
  /** Attach window keydown listener; returns detach function. */
  attach(): () => void;
}

export function createTypeThrough(queue: CharQueue, target: TypeThroughTarget): TypeThroughSession;
```

**Behavior spec:**

1. On creation, call `target.revealUpTo(0)` and `target.setCursor(queue.cells[0] ?? null)`.
2. `handleKey(key)`: if already done → `'complete'`. If `key === cells[current].key` → reveal up to `cells[current].endOffset`, advance, set cursor to next cell (or `null` when finished), return `'advance'` (`'complete'` when this key finished the queue). Any other key → `'ignored'` (Phase 0 has no timing, so no miss policy — wrong keys do nothing; Phase 1's judge replaces this module).
3. `attach()` adds a `window` `keydown` listener and returns a function that removes it. The listener:
   - returns immediately on `event.repeat` or `event.isComposing`;
   - returns immediately if `event.ctrlKey || event.metaKey || event.altKey` (never swallow browser/OS shortcuts);
   - only handles keys where `event.key.length === 1 || event.key === 'Enter' || event.key === 'Tab'`; everything else (F5, Shift alone, Escape…) passes through;
   - calls `event.preventDefault()` on every key it handles (stops Tab focus-move, space scroll, `/` quick-find, `'` quick-find);
   - passes `event.key` to `handleKey`.
4. Keep `handleKey` pure of DOM concerns — the listener is the only DOM code, so `handleKey` is fully unit-testable with a fake target.

`src/data/snippets/phase0.ts` — the hardcoded Phase 0 snippet:
```ts
export const PHASE0_SNIPPET = {
  id: 'js-binary-search',
  lang: 'javascript',
  title: 'Binary search',
  code: [
    'function binarySearch(arr, target) {',
    '    let lo = 0;',
    '    let hi = arr.length - 1;',
    '    while (lo <= hi) {',
    '        const mid = (lo + hi) >> 1;',
    '        if (arr[mid] === target) return mid;',
    '        if (arr[mid] < target) lo = mid + 1;',
    '        else hi = mid - 1;',
    '    }',
    '    return -1;',
    '}',
  ].join('\n'),
};
```

`src/ui/screens/App.tsx` (replace):
```tsx
import { useEffect, useRef } from 'react';
import { createEditor } from '../editor';
import { buildQueue } from '../../game/queue';
import { createTypeThrough } from '../../game/typethrough';
import { PHASE0_SNIPPET } from '../../data/snippets/phase0';

export function App() {
  const editorRootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = editorRootRef.current;
    if (!root) return;
    const queue = buildQueue(PHASE0_SNIPPET.code);
    const editor = createEditor(root, { code: queue.code, lang: PHASE0_SNIPPET.lang });
    const session = createTypeThrough(queue, editor);
    const detach = session.attach();
    return () => {
      detach();
      editor.dispose();
    };
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        CodeBeat — Phase 0 · type the snippet ({PHASE0_SNIPPET.title})
      </header>
      <div id="editor-root" ref={editorRootRef} />
    </div>
  );
}
```
(Note: under React StrictMode the effect runs twice in dev — mount/unmount must be idempotent, which the cleanup above provides. Don't disable StrictMode.)

- [ ] **Step 1: Write the failing tests**

`src/game/typethrough.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { buildQueue } from './queue';
import { createTypeThrough, type TypeThroughTarget } from './typethrough';
import type { CharCell } from '../core/types';

function fakeTarget() {
  const calls: { revealed: number[]; cursors: (CharCell | null)[] } = {
    revealed: [],
    cursors: [],
  };
  const target: TypeThroughTarget = {
    revealUpTo: (n) => calls.revealed.push(n),
    setCursor: (c) => calls.cursors.push(c),
  };
  return { target, calls };
}

describe('createTypeThrough', () => {
  it('initializes with reveal 0 and cursor on first cell', () => {
    const q = buildQueue('ab');
    const { target, calls } = fakeTarget();
    createTypeThrough(q, target);
    expect(calls.revealed).toEqual([0]);
    expect(calls.cursors[0]?.key).toBe('a');
  });

  it('advances on correct key and reveals through the cell', () => {
    const q = buildQueue('a   b');
    const { target, calls } = fakeTarget();
    const s = createTypeThrough(q, target);
    expect(s.handleKey('a')).toBe('advance');
    expect(calls.revealed).toEqual([0, 1]);
    expect(s.handleKey(' ')).toBe('advance');
    expect(calls.revealed).toEqual([0, 1, 4]); // space run collapsed
    expect(calls.cursors.at(-1)?.key).toBe('b');
  });

  it('ignores wrong keys without advancing', () => {
    const q = buildQueue('ab');
    const { target, calls } = fakeTarget();
    const s = createTypeThrough(q, target);
    expect(s.handleKey('x')).toBe('ignored');
    expect(calls.revealed).toEqual([0]);
    expect(s.handleKey('a')).toBe('advance');
  });

  it('handles Enter and Tab cells', () => {
    const q = buildQueue('a\n    b');
    const { target } = fakeTarget();
    const s = createTypeThrough(q, target);
    expect(s.handleKey('a')).toBe('advance');
    expect(s.handleKey('Enter')).toBe('advance');
    expect(s.handleKey('Tab')).toBe('advance');
    expect(s.handleKey('b')).toBe('complete');
    expect(s.done).toBe(true);
  });

  it('returns complete on the finishing key, then for all keys after', () => {
    const q = buildQueue('a');
    const { target, calls } = fakeTarget();
    const s = createTypeThrough(q, target);
    expect(s.handleKey('a')).toBe('complete');
    expect(calls.cursors.at(-1)).toBeNull();
    expect(s.handleKey('a')).toBe('complete');
    expect(calls.revealed).toEqual([0, 1]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/game/typethrough.test.ts`
Expected: FAIL — cannot resolve `./typethrough`.

- [ ] **Step 3: Implement `src/game/typethrough.ts` and `src/data/snippets/phase0.ts`, update `App.tsx`**

Implement per the behavior spec. Note `EditorHandle` structurally satisfies `TypeThroughTarget` — no adapter needed.

- [ ] **Step 4: Run tests and gates**

Run: `pnpm test && pnpm typecheck && pnpm build`
Expected: all tests pass, build clean.

- [ ] **Step 5: Commit**

```bash
git add src/game/typethrough.ts src/game/typethrough.test.ts src/data/snippets/phase0.ts src/ui/screens/App.tsx
git commit -m "feat: type-through controller wired to Monaco ghost text"
```

---

### Task 5: Playwright smoke test

**Files:**
- Create: `playwright.config.ts`, `e2e/typethrough.spec.ts`
- Modify: `package.json` (add `test:e2e` script), `.gitignore` (add `playwright-report/`, `test-results/`)

**Interfaces:**
- Consumes: the running app (Task 4); `PHASE0_SNIPPET` text content
- Produces: `pnpm test:e2e` — the regression net that proves Monaco worker wiring, ghost text, and key handling work in a real browser.

- [ ] **Step 1: Install Playwright**

```bash
pnpm add -D @playwright/test
pnpm exec playwright install chromium
```
(Chromium download is ~170MB; network is available.)

- [ ] **Step 2: Write `playwright.config.ts`**

```ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: 'http://localhost:4173' },
  webServer: {
    command: 'pnpm build && pnpm preview',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
```

- [ ] **Step 3: Write `e2e/typethrough.spec.ts`**

```ts
import { expect, test } from '@playwright/test';

test('editor renders the snippet and typing reveals characters', async ({ page }) => {
  await page.goto('/');

  // Monaco rendered the snippet text (ghost text is still DOM text).
  const editor = page.locator('.monaco-editor');
  await expect(editor).toBeVisible();
  await expect(page.locator('.view-lines')).toContainText('binarySearch', {
    timeout: 15_000,
  });

  // Initially everything is ghost.
  const ghostCount = await page.locator('.cb-ghost').count();
  expect(ghostCount).toBeGreaterThan(0);

  // Type the first word: 'function' — 8 correct keys.
  await page.keyboard.type('function');

  // The cursor decoration should now sit past the typed prefix,
  // and the ghost region should have shrunk (revealed prefix is un-ghosted).
  await expect(page.locator('.cb-cursor')).toHaveCount(1);
  await expect
    .poll(async () => {
      const ghost = await page.locator('.cb-ghost').first().textContent();
      return ghost ?? '';
    })
    .not.toContain('function');

  // Wrong key does not advance: cursor target stays the same.
  const before = await page.locator('.cb-cursor').textContent();
  await page.keyboard.press('z'); // next expected is ' '
  const after = await page.locator('.cb-cursor').textContent();
  expect(after).toBe(before);

  // Space advances again.
  await page.keyboard.press(' ');
  const afterSpace = await page.locator('.cb-cursor').textContent();
  expect(afterSpace).not.toBe(before);
});
```
Note: decoration flushes are rAF-batched, so assertions after typing may need `expect.poll`/auto-retrying `expect` (used above). If `.cb-cursor` matches multiple elements because Monaco splits spans, loosen to `.first()` — adjust assertions rather than the app.

- [ ] **Step 4: Add script to `package.json`**

```json
"test:e2e": "playwright test"
```

- [ ] **Step 5: Run the smoke test**

Run: `pnpm test:e2e`
Expected: 1 passed. If Monaco fails to boot (worker error in console), fix the `MonacoEnvironment` wiring in `src/ui/editor.ts` — that is exactly what this test exists to catch.

- [ ] **Step 6: Commit**

```bash
git add playwright.config.ts e2e/typethrough.spec.ts package.json pnpm-lock.yaml .gitignore
git commit -m "test: Playwright smoke test for editor rendering and type-through"
```

---

### Task 6: Deploy config, CI, README

**Files:**
- Create: `vercel.json`, `.github/workflows/ci.yml`, `README.md`

**Interfaces:**
- Consumes: the `pnpm typecheck` / `pnpm test` / `pnpm build` scripts (Task 1) and `pnpm test:e2e` (Task 5)
- Produces: CI green on push; `vercel` CLI or GitHub-import deploy works with zero config changes.

- [ ] **Step 1: Write `vercel.json`**

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "buildCommand": "pnpm build",
  "outputDirectory": "dist",
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]
}
```

- [ ] **Step 2: Write `.github/workflows/ci.yml`**

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
jobs:
  ci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 10
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
      - run: pnpm test
      - run: pnpm build
      - run: pnpm exec playwright install chromium --with-deps
      - run: pnpm test:e2e
        env:
          CI: 'true'
```

- [ ] **Step 3: Write `README.md`**

Contents (write real prose, not this outline verbatim):
- Project name + one-paragraph pitch (from PLAN.md's opening: browser rhythm-typing game; music generates the beatmap, code snippet is the key sequence, played inside a VSCode-look editor).
- Status: Phase 0 (skeleton) — link to `PLAN.md` for the roadmap.
- Privacy note: "your audio never leaves your device" (all analysis is client-side).
- Dev setup: `pnpm install`, `pnpm dev`, `pnpm test`, `pnpm test:e2e`.
- Deploy: import the repo into Vercel (zero config, `vercel.json` included) or `npx vercel`.

- [ ] **Step 4: Verify the full gate locally**

Run: `pnpm typecheck && pnpm test && pnpm build`
Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add vercel.json .github/workflows/ci.yml README.md
git commit -m "chore: Vercel config, GitHub Actions CI, README"
```
