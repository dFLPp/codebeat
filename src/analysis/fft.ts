/**
 * In-place radix-2 Cooley-Tukey FFT.
 *
 * Transforms the complex signal held in parallel `re`/`im` arrays into its
 * frequency-domain representation, overwriting the inputs. Both arrays must be
 * the same length and that length must be a power of two.
 *
 * Ported from the validated reference DSP in `scripts/chart-assist.mjs`; the
 * butterfly ordering and twiddle recurrence are kept identical so the in-app
 * detector matches the reference bit-for-bit (modulo Float32 rounding).
 */
export function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  if (im.length !== n) {
    throw new Error(`fftInPlace: re and im must have equal length (got ${n} and ${im.length})`);
  }
  if (n < 1 || (n & (n - 1)) !== 0) {
    throw new Error(`fftInPlace: length must be a power of two, got ${n}`);
  }

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  // Danielson-Lanczos butterflies, doubling the transform length each pass.
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let k = 0; k < half; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + half] * cwr - im[i + k + half] * cwi;
        const vi = re[i + k + half] * cwi + im[i + k + half] * cwr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + half] = ur - vr;
        im[i + k + half] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
}
