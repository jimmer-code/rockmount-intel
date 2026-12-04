import type { PriceBandStats } from '../data/contract.ts';

const KNOTS: ReadonlyArray<[keyof PriceBandStats, number]> = [
  ['minBrl', 0],
  ['p25Brl', 25],
  ['medianBrl', 50],
  ['p75Brl', 75],
  ['maxBrl', 100],
];

// Where a price lands inside a published band, interpolating linearly between the five
// published quantiles. Clamped to 0–100; a single-price band reads 0 / 50 / 100.
export function percentileInBand(band: PriceBandStats, price: number): number {
  if (price < band.minBrl) return 0;
  if (price > band.maxBrl) return 100;
  if (band.maxBrl === band.minBrl) return 50;
  for (let i = 1; i < KNOTS.length; i++) {
    const [loKey, loPct] = KNOTS[i - 1]!;
    const [hiKey, hiPct] = KNOTS[i]!;
    const lo = band[loKey];
    const hi = band[hiKey];
    if (price <= hi) {
      if (hi === lo) return (loPct + hiPct) / 2;
      return loPct + ((price - lo) / (hi - lo)) * (hiPct - loPct);
    }
  }
  return 100;
}

export interface LogScale {
  (value: number): number;
  domain: [number, number];
  ticks: number[];
}

// Prices span two orders of magnitude (R$10 to R$750), so bands share a log axis.
export function logScale(values: number[], range: [number, number]): LogScale {
  const positive = values.filter(v => Number.isFinite(v) && v > 0);
  const lo = Math.max(1, Math.min(...positive) * 0.85);
  const hi = Math.max(lo * 2, Math.max(...positive) * 1.15);
  const [r0, r1] = range;
  const l0 = Math.log10(lo);
  const l1 = Math.log10(hi);
  const scale = ((value: number) => r0 + ((Math.log10(Math.max(value, lo)) - l0) / (l1 - l0)) * (r1 - r0)) as LogScale;
  scale.domain = [lo, hi];
  scale.ticks = [5, 10, 20, 50, 100, 200, 500, 1000, 2000].filter(t => t >= lo && t <= hi);
  return scale;
}
