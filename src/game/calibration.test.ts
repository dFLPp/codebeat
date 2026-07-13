import { describe, expect, it } from 'vitest';
import {
  CALIBRATION_BPM,
  CALIBRATION_DISCARD,
  CALIBRATION_TAPS,
  OUTLIER_MS,
  computeCalibration,
  type CalibrationSample,
} from './calibration';

function samplesForErrors(errorsMs: number[]): CalibrationSample[] {
  return errorsMs.map((errorMs, index) => {
    const beatTime = index * 0.5;
    return { beatTime, tapSongTime: beatTime + errorMs / 1_000 };
  });
}

describe('computeCalibration', () => {
  it('exposes the fixed calibration constants', () => {
    expect(CALIBRATION_BPM).toBe(120);
    expect(CALIBRATION_TAPS).toBe(16);
    expect(CALIBRATION_DISCARD).toBe(4);
    expect(OUTLIER_MS).toBe(75);
  });

  it('negates the median for clean taps that are 60ms late', () => {
    const result = computeCalibration(
      samplesForErrors([60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60]),
    );

    expect(result).toEqual({
      userOffsetMs: -60,
      medianErrorMs: 60,
      usedSamples: 12,
      discardedOutliers: 0,
    });
  });

  it('discards two errors more than 75ms from the initial median', () => {
    const result = computeCalibration(
      samplesForErrors([0, 0, 0, 0, 18, 19, 20, 20, 22, 22, 23, 24, 25, 26, 200, -100]),
    );

    expect(result).toEqual({
      userOffsetMs: -22,
      medianErrorMs: 22,
      usedSamples: 10,
      discardedOutliers: 2,
    });
  });

  it('returns a positive stored offset for early taps', () => {
    const result = computeCalibration(
      samplesForErrors([
        -35, -35, -35, -35, -35, -35, -35, -35, -35, -35, -35, -35, -35, -35, -35,
        -35,
      ]),
    );

    expect(result).toEqual({
      userOffsetMs: 35,
      medianErrorMs: -35,
      usedSamples: 12,
      discardedOutliers: 0,
    });
  });

  it('accepts exactly eight usable samples', () => {
    const result = computeCalibration(
      samplesForErrors([999, -999, 500, -500, 20, 20, 20, 20, 20, 20, 20, 20]),
    );

    expect(result).toEqual({
      userOffsetMs: -20,
      medianErrorMs: 20,
      usedSamples: 8,
      discardedOutliers: 0,
    });
  });

  it('throws when only seven usable samples remain', () => {
    const samples = samplesForErrors([999, -999, 500, -500, 20, 20, 20, 20, 20, 20, 20]);

    expect(() => computeCalibration(samples)).toThrowError('not enough samples');
  });

  // Hits the SECOND guard specifically: 12 post-discard errors pass the first
  // length check, but only the 7-strong cluster survives the +-75ms outlier
  // filter around the initial median (which lands inside the cluster).
  it('throws via outlier rejection when fewer than 8 samples survive filtering', () => {
    const samples = samplesForErrors([
      0, 0, 0, 0, 20, 20, 20, 20, 20, 20, 20, 400, 400, 400, 400, 400,
    ]);

    expect(() => computeCalibration(samples)).toThrowError('not enough samples');
  });

  // Control for the test above: one more cluster member -> 8 usable survive,
  // the same 5 outliers are discarded, and calibration succeeds.
  it('succeeds with 8 usable samples while discarding 5 outliers', () => {
    const samples = samplesForErrors([
      0, 0, 0, 0, 20, 20, 20, 20, 20, 20, 20, 20, 400, 400, 400, 400, 400,
    ]);

    expect(computeCalibration(samples)).toEqual({
      userOffsetMs: -20,
      medianErrorMs: 20,
      usedSamples: 8,
      discardedOutliers: 5,
    });
  });

  it('averages the two middle errors for an even sample count', () => {
    const result = computeCalibration(
      samplesForErrors([999, -999, 500, -500, 0, 0, 0, 0, 50, 50, 50, 50]),
    );

    expect(result).toEqual({
      userOffsetMs: -25,
      medianErrorMs: 25,
      usedSamples: 8,
      discardedOutliers: 0,
    });
  });

  it('drops the first four samples before calculating errors or outliers', () => {
    const result = computeCalibration(
      samplesForErrors([
        10_000, -10_000, 5_000, -5_000, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
      ]),
    );

    expect(result).toEqual({
      userOffsetMs: -30,
      medianErrorMs: 30,
      usedSamples: 12,
      discardedOutliers: 0,
    });
  });
});
