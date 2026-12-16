import type {
  CgmAgpComputedReport,
  CgmAgpHourlyPercentile,
  CgmMetricsSummary,
  CgmReadingItem,
  CgmTimeframe,
} from '../api/types';

export const CGM_READINGS_BACKEND_LIMIT = 1000;

export function daysToCgmTimeframe(days: number): CgmTimeframe {
  if (days <= 1) return '24h';
  if (days <= 7) return '7d';
  if (days <= 14) return '14d';
  if (days <= 30) return '30d';
  return '90d';
}

/**
 * Splits cumulative below-target (<70) and above-target (>180) percentages into
 * mutually exclusive consensus bands for stacked bar rendering.
 */
export function computeExclusiveRangeBands(metrics: CgmMetricsSummary): {
  veryLow: number;
  low: number;
  inRange: number;
  high: number;
  veryHigh: number;
} {
  const veryLow = Math.max(0, metrics.veryLowRangePercent);
  const low = Math.max(0, Number((metrics.timeBelowRangePercent - veryLow).toFixed(1)));
  const inRange = Math.max(0, metrics.timeInRangePercent);
  const veryHigh = Math.max(0, metrics.veryHighRangePercent);
  const high = Math.max(0, Number((metrics.timeAboveRangePercent - veryHigh).toFixed(1)));
  return { veryLow, low, inRange, high, veryHigh };
}

function interpolatePercentile(sorted: number[], quantile: number): number {
  if (sorted.length === 1) return Math.round(sorted[0]);
  const index = (sorted.length - 1) * quantile;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return Math.round(sorted[lower]);
  const weight = index - lower;
  return Math.round(sorted[lower] * (1 - weight) + sorted[upper] * weight);
}

/**
 * Derives a 24-hour modal-day Ambulatory Glucose Profile strictly from valid
 * backend readings returned by GET /api/cgm/readings. Hours without samples
 * remain null rather than interpolating fabricated estimates.
 */
export function computeAgpHourlyProfile(
  readings: CgmReadingItem[],
  patientId: string,
  timeframe: CgmTimeframe,
): CgmAgpComputedReport {
  const hourlyBuckets: number[][] = Array.from({ length: 24 }, () => []);
  let totalValidReadings = 0;

  for (const reading of readings) {
    if (reading.quality !== 'VALID') continue;
    if (!Number.isFinite(reading.glucoseValueMgDl) || reading.glucoseValueMgDl <= 0) continue;
    const observed = new Date(reading.observedAt);
    if (Number.isNaN(observed.getTime())) continue;
    hourlyBuckets[observed.getHours()].push(reading.glucoseValueMgDl);
    totalValidReadings++;
  }

  const isTruncatedAtBackendLimit = readings.length >= CGM_READINGS_BACKEND_LIMIT;

  if (totalValidReadings === 0) {
    return {
      patientId,
      timeframe,
      totalValidReadings: 0,
      hoursCovered: 0,
      isTruncatedAtBackendLimit,
      hasDedicatedBackendEndpoint: false,
      hourlyPercentiles: [],
    };
  }

  let hoursCovered = 0;
  const hourlyPercentiles: CgmAgpHourlyPercentile[] = hourlyBuckets.map((bucket, hour) => {
    if (bucket.length === 0) {
      return {
        hour,
        sampleCount: 0,
        p10: null,
        p25: null,
        p50: null,
        p75: null,
        p90: null,
      };
    }

    hoursCovered++;
    const sorted = [...bucket].sort((a, b) => a - b);
    return {
      hour,
      sampleCount: sorted.length,
      p10: interpolatePercentile(sorted, 0.1),
      p25: interpolatePercentile(sorted, 0.25),
      p50: interpolatePercentile(sorted, 0.5),
      p75: interpolatePercentile(sorted, 0.75),
      p90: interpolatePercentile(sorted, 0.9),
    };
  });

  return {
    patientId,
    timeframe,
    totalValidReadings,
    hoursCovered,
    isTruncatedAtBackendLimit,
    hasDedicatedBackendEndpoint: false,
    hourlyPercentiles,
  };
}

