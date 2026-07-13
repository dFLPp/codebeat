import { describe, expect, it } from 'vitest';
import { parseSnippet } from './loader';

const VALID_CODE = Array.from({ length: 5 }, () => 'const value = 1234567890;').join('\n');

function validRaw(): Record<string, unknown> {
  return {
    id: 'js-example',
    lang: 'javascript',
    topics: ['basics'],
    difficulty: 2,
    title: 'Example',
    code: VALID_CODE,
  };
}

describe('parseSnippet', () => {
  it('parses every schema field', () => {
    expect(parseSnippet(validRaw())).toEqual(validRaw());
  });

  it.each([
    [null, 'Snippet must be a JSON object.'],
    [{ ...validRaw(), id: '' }, 'Snippet id must be a non-empty string.'],
    [{ ...validRaw(), lang: 3 }, 'Snippet lang must be a non-empty string.'],
    [{ ...validRaw(), topics: ['ok', ''] }, 'Snippet topics must be an array of non-empty strings.'],
    [
      { ...validRaw(), difficulty: 6 },
      'Snippet difficulty must be an integer from 1 to 5; got 6.',
    ],
    [{ ...validRaw(), title: '' }, 'Snippet title must be a non-empty string.'],
    [{ ...validRaw(), code: 42 }, 'Snippet code must be a string.'],
  ])('rejects an invalid field with a specific error', (raw, message) => {
    expect(() => parseSnippet(raw)).toThrowError(message);
  });

  it('rejects code outside the allowed ASCII bytes', () => {
    const code = `${VALID_CODE.slice(0, -1)}\u00e9`;
    expect(() => parseSnippet({ ...validRaw(), code })).toThrowError(
      'Snippet code contains an invalid character at index 128; only tab, LF, and printable ASCII are allowed.',
    );
  });

  it('rejects tilde with its own error', () => {
    const code = `${VALID_CODE.slice(0, -1)}~`;
    expect(() => parseSnippet({ ...validRaw(), code })).toThrowError(
      'Snippet code must not contain "~".',
    );
  });

  it('rejects lines longer than 80 characters', () => {
    const code = `${'a'.repeat(81)}\n${'b'.repeat(40)}`;
    expect(() => parseSnippet({ ...validRaw(), code })).toThrowError(
      'Snippet code line 1 exceeds 80 characters.',
    );
  });

  it.each([
    [59, 'Snippet code must be between 60 and 600 characters; got 59.'],
    [601, 'Snippet code must be between 60 and 600 characters; got 601.'],
  ])('rejects code length %i', (length, message) => {
    const code = Array.from({ length: Math.ceil(length / 60) }, () => 'a'.repeat(60))
      .join('\n')
      .slice(0, length);
    expect(() => parseSnippet({ ...validRaw(), code })).toThrowError(message);
  });
});
