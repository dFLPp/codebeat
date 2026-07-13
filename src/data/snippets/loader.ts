import type { Snippet } from '../../core/types';

// Short enough that short music has fitting problems (the coverage contract
// forbids pairing a chart with fewer notes than the problem has keys).
const MIN_CODE_LENGTH = 60;
const MAX_CODE_LENGTH = 600;
const MAX_LINE_LENGTH = 80;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isSnippetDifficulty(value: unknown): value is Snippet['difficulty'] {
  return Number.isInteger(value) && typeof value === 'number' && value >= 1 && value <= 5;
}

export function parseSnippet(raw: unknown): Snippet {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Snippet must be a JSON object.');
  }

  const obj = raw as Record<string, unknown>;
  if (!isNonEmptyString(obj.id)) {
    throw new Error('Snippet id must be a non-empty string.');
  }
  if (!isNonEmptyString(obj.lang)) {
    throw new Error('Snippet lang must be a non-empty string.');
  }
  if (!Array.isArray(obj.topics) || !obj.topics.every(isNonEmptyString)) {
    throw new Error('Snippet topics must be an array of non-empty strings.');
  }
  if (!isSnippetDifficulty(obj.difficulty)) {
    throw new Error(
      `Snippet difficulty must be an integer from 1 to 5; got ${JSON.stringify(obj.difficulty)}.`,
    );
  }
  if (!isNonEmptyString(obj.title)) {
    throw new Error('Snippet title must be a non-empty string.');
  }
  if (typeof obj.code !== 'string') {
    throw new Error('Snippet code must be a string.');
  }

  const code = obj.code;
  if (code.length < MIN_CODE_LENGTH || code.length > MAX_CODE_LENGTH) {
    throw new Error(
      `Snippet code must be between ${MIN_CODE_LENGTH} and ${MAX_CODE_LENGTH} characters; got ${code.length}.`,
    );
  }

  for (let index = 0; index < code.length; index++) {
    const byte = code.charCodeAt(index);
    if (byte !== 0x09 && byte !== 0x0a && (byte < 0x20 || byte > 0x7e)) {
      throw new Error(
        `Snippet code contains an invalid character at index ${index}; only tab, LF, and printable ASCII are allowed.`,
      );
    }
  }
  if (code.includes('~')) {
    throw new Error('Snippet code must not contain "~".');
  }

  const lines = code.split('\n');
  const longLineIndex = lines.findIndex((line) => line.length > MAX_LINE_LENGTH);
  if (longLineIndex !== -1) {
    throw new Error(`Snippet code line ${longLineIndex + 1} exceeds ${MAX_LINE_LENGTH} characters.`);
  }

  return {
    id: obj.id,
    lang: obj.lang,
    topics: obj.topics,
    difficulty: obj.difficulty,
    title: obj.title,
    code,
  };
}
