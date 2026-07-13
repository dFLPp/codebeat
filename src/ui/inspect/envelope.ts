/**
 * RMS envelope for the chart inspector's timeline: fixed-width blocks over a
 * decoded channel, normalized to [0,1]. Pure and allocation-light so a 3-min
 * track computes in a few ms on the main thread.
 */
export function computeRmsEnvelope(
  samples: Float32Array,
  sampleRate: number,
  blockSec = 0.02,
): Float32Array {
  const blockLen = Math.max(1, Math.round(blockSec * sampleRate));
  const nBlocks = Math.max(1, Math.ceil(samples.length / blockLen));
  const out = new Float32Array(nBlocks);
  let peak = 0;
  for (let b = 0; b < nBlocks; b++) {
    const start = b * blockLen;
    const end = Math.min(samples.length, start + blockLen);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    out[b] = rms;
    if (rms > peak) peak = rms;
  }
  if (peak > 0) {
    for (let b = 0; b < nBlocks; b++) out[b] /= peak;
  }
  return out;
}

/** mm:ss.mmm timecode for marker exports and the readout. */
export function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const m = Math.floor(clamped / 60);
  const s = clamped - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
