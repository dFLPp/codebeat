import { describe, expect, it } from 'vitest';
import { fftInPlace } from './fft';

describe('fftInPlace', () => {
  it('transforms a unit impulse into a flat magnitude spectrum', () => {
    const n = 16;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    re[0] = 1;
    fftInPlace(re, im);
    for (let k = 0; k < n; k++) {
      expect(Math.hypot(re[k], im[k])).toBeCloseTo(1, 4);
    }
  });

  it('concentrates a real cosine at its bin (and mirror)', () => {
    const n = 64;
    const k = 5;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.cos((2 * Math.PI * k * i) / n);
    fftInPlace(re, im);
    const mag = Array.from(re, (r, idx) => Math.hypot(r, im[idx]));
    // A real cosine has energy at bin k and its conjugate mirror n-k, each ~n/2.
    expect(mag[k]).toBeCloseTo(n / 2, 2);
    expect(mag[n - k]).toBeCloseTo(n / 2, 2);
    for (let b = 0; b < n; b++) {
      if (b === k || b === n - k) continue;
      expect(mag[b]).toBeLessThan(1e-2);
    }
  });

  it('matches a naive DFT on random input', () => {
    const n = 32;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    // Deterministic pseudo-signal (no randomness): a small sum of sinusoids.
    for (let i = 0; i < n; i++) {
      re[i] = Math.sin((2 * Math.PI * 3 * i) / n) + 0.5 * Math.cos((2 * Math.PI * 7 * i) / n);
    }
    const refRe = Array.from(re);
    const refIm = Array.from(im);
    fftInPlace(re, im);
    for (let kk = 0; kk < n; kk++) {
      let sr = 0;
      let si = 0;
      for (let nn = 0; nn < n; nn++) {
        const ang = (-2 * Math.PI * kk * nn) / n;
        sr += refRe[nn] * Math.cos(ang) - refIm[nn] * Math.sin(ang);
        si += refRe[nn] * Math.sin(ang) + refIm[nn] * Math.cos(ang);
      }
      expect(re[kk]).toBeCloseTo(sr, 3);
      expect(im[kk]).toBeCloseTo(si, 3);
    }
  });

  it('throws when the length is not a power of two', () => {
    expect(() => fftInPlace(new Float32Array(3), new Float32Array(3))).toThrow();
    expect(() => fftInPlace(new Float32Array(6), new Float32Array(6))).toThrow();
    expect(() => fftInPlace(new Float32Array(100), new Float32Array(100))).toThrow();
  });

  it('throws when re and im lengths differ', () => {
    expect(() => fftInPlace(new Float32Array(8), new Float32Array(4))).toThrow();
  });
});
