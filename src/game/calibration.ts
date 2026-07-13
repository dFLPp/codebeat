export const CALIBRATION_BPM = 120;
export const CALIBRATION_TAPS = 16;
export const CALIBRATION_DISCARD = 4;
export const OUTLIER_MS = 75;

export interface CalibrationSample {
  tapSongTime: number;
  beatTime: number;
}

export interface CalibrationResult {
  /** Value to store in settings (already negated): userOffsetMs = -medianError. */
  userOffsetMs: number;
  medianErrorMs: number;
  usedSamples: number;
  discardedOutliers: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }

  return sorted[middle];
}

/** Throws Error('not enough samples') when fewer than 8 usable samples remain. */
export function computeCalibration(samples: CalibrationSample[]): CalibrationResult {
  const errors = samples
    .slice(CALIBRATION_DISCARD)
    .map(({ tapSongTime, beatTime }) => (tapSongTime - beatTime) * 1_000);

  if (errors.length < 8) {
    throw new Error('not enough samples');
  }

  const initialMedian = median(errors);
  const usableErrors = errors.filter(
    (error) => Math.abs(error - initialMedian) <= OUTLIER_MS,
  );

  if (usableErrors.length < 8) {
    throw new Error('not enough samples');
  }

  const medianErrorMs = Math.round(median(usableErrors));

  return {
    userOffsetMs: -medianErrorMs,
    medianErrorMs,
    usedSamples: usableErrors.length,
    discardedOutliers: errors.length - usableErrors.length,
  };
}
