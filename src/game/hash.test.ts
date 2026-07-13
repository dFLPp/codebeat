import { describe, expect, it } from 'vitest';
import { sha256Hex } from './hash';

describe('sha256Hex', () => {
  it('hashes the known SHA-256 vector for abc', async () => {
    const data = new TextEncoder().encode('abc');

    await expect(sha256Hex(data.buffer)).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
