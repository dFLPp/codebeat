import type { CharCell, CharQueue } from '../core/types';

const US_SHIFTED = new Set('~!@#$%^&*()_+{}|:"<>?'.split(''));

/**
 * Shifted glyph -> its unshifted counterpart on the same physical US key. Keys
 * mirror the US_SHIFTED set exactly; together with letter-case folding this
 * gives a base ("which physical key") identity for a produced character.
 */
const US_SHIFTED_TO_BASE: Readonly<Record<string, string>> = {
  '~': '`',
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  _: '-',
  '+': '=',
  '{': '[',
  '}': ']',
  '|': '\\',
  ':': ';',
  '"': "'",
  '<': ',',
  '>': '.',
  '?': '/',
};

function needsShift(key: string): boolean {
  return key.length === 1 && (/[A-Z]/.test(key) || US_SHIFTED.has(key));
}

/**
 * The modifier-independent identity of a produced character: an uppercase
 * letter folds to lowercase and a US shifted symbol folds to its unshifted
 * counterpart, so `{`->`[`, `A`->`a`. Non-single-char keys pass through.
 */
export function baseKey(key: string): string {
  if (key.length !== 1) return key;
  if (key >= 'A' && key <= 'Z') return key.toLowerCase();
  return US_SHIFTED_TO_BASE[key] ?? key;
}

/**
 * True when two produced characters ride the same physical key regardless of
 * the Shift/CapsLock state at each event — so a hold pressed as `{` still
 * matches a release keyup of `[` after Shift is lifted (and `A` matches `a`).
 */
export function sameBaseKey(a: string, b: string): boolean {
  return a === b || baseKey(a) === baseKey(b);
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
