import { buildQueue } from './queue';

const OPENING_DELIMITERS = new Set(['{', '(', '[']);
const CLOSING_DELIMITERS = new Set(['}', ')', ']']);

export function computeDifficulty(code: string): number {
  const nonSpaceCharacters = [...code].filter((character) => !/\s/.test(character));
  const symbolCount = nonSpaceCharacters.filter(
    (character) => !/[A-Za-z0-9]/.test(character),
  ).length;
  const symbolDensity =
    nonSpaceCharacters.length === 0 ? 0 : symbolCount / nonSpaceCharacters.length;

  const cells = buildQueue(code).cells;
  const shiftedCellCount = cells.filter((cell) => cell.needsShift).length;
  const shiftRatio = cells.length === 0 ? 0 : shiftedCellCount / cells.length;

  let depth = 0;
  let nestingDepth = 0;
  for (const character of code) {
    if (OPENING_DELIMITERS.has(character)) {
      depth++;
      nestingDepth = Math.max(nestingDepth, depth);
    } else if (CLOSING_DELIMITERS.has(character)) {
      depth = Math.max(0, depth - 1);
    }
  }

  return (
    0.4 * symbolDensity +
    0.4 * shiftRatio +
    0.2 * Math.min(nestingDepth / 6, 1)
  );
}
