/**
 * Shared CNY/BRL cross-rate resolution for the public macro snapshot and the
 * briefing evidence pack. A CNY/BRL rate is derived from USD/BRL and USD/CNY,
 * then sanity-checked so a corrupt or stale input cannot leak into the public
 * bundle as a plausible-looking number.
 */

export const FX_IMPLIED_USD_CNY_MIN = 5.0;
export const FX_IMPLIED_USD_CNY_MAX = 9.5;
export const FX_ALIGNED_MAX_GAP_DAYS = 3;
export const FX_DEGRADED_MAX_GAP_DAYS = 7;
export const FX_SOURCE_WARN_DIFF_PCT = 5;
export const FX_SOURCE_INVALID_DIFF_PCT = 15;

export const FX_SOURCE_BCB_CROSS = 'bcb_cross_rate';
export const FX_SOURCE_ECB_CROSS = 'frankfurter_ecb_cross';
export const FX_SOURCE_ECB_FALLBACK = 'frankfurter_ecb_fallback';

export type CnyBrlStatus = 'ok' | 'degraded' | 'invalid';

export interface FxRatePoint {
  period: string;
  value: number;
  source?: string;
  extra?: Record<string, unknown>;
}

export interface CnyBrlCrossRateInput {
  usdBrlSeries: readonly FxRatePoint[];
  usdCnySeries: readonly FxRatePoint[];
  directCnySeries?: readonly FxRatePoint[];
}

export interface CnyBrlCrossRateResult {
  cnyBrlEstimate: number | null;
  cnyBrlDate: string | null;
  cnyBrlSource: string | null;
  cnyBrlStatus: CnyBrlStatus;
  cnyBrlWarning: string | null;
  impliedUsdCny: number | null;
  usdCny: number | null;
  fxDateGapDays: number | null;
}

const MS_PER_DAY = 86_400_000;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function isUsablePoint(point: FxRatePoint): boolean {
  return Number.isFinite(point.value) && point.value > 0;
}

/** Latest usable point by period; ties keep the first entry so callers can order real series before estimates. */
function latestPoint(series: readonly FxRatePoint[] | undefined): FxRatePoint | null {
  let best: FxRatePoint | null = null;
  for (const point of series ?? []) {
    if (!isUsablePoint(point)) continue;
    if (!best || point.period > best.period) best = point;
  }
  return best;
}

function utcDay(isoDate: string): number | null {
  const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
  return Number.isFinite(ms) ? Math.round(ms / MS_PER_DAY) : null;
}

function daysBetween(a: string, b: string): number | null {
  const dayA = utcDay(a);
  const dayB = utcDay(b);
  if (dayA === null || dayB === null) return null;
  return Math.abs(dayA - dayB);
}

interface AlignedPoint {
  point: FxRatePoint;
  gapDays: number | null;
}

/**
 * Exact date first, then the closest observation within the aligned window,
 * then the latest observation regardless of distance.
 */
function alignToDate(targetDate: string, series: readonly FxRatePoint[] | undefined): AlignedPoint | null {
  const usable = (series ?? []).filter(isUsablePoint);
  if (!usable.length) return null;
  const exact = usable.find(point => point.period === targetDate);
  if (exact) return { point: exact, gapDays: 0 };

  const targetDay = utcDay(targetDate);
  let closest: { point: FxRatePoint; gapDays: number; day: number } | null = null;
  if (targetDay !== null) {
    for (const point of usable) {
      const day = utcDay(point.period);
      if (day === null) continue;
      const gapDays = Math.abs(day - targetDay);
      if (gapDays > FX_ALIGNED_MAX_GAP_DAYS) continue;
      if (!closest || gapDays < closest.gapDays || (gapDays === closest.gapDays && day > closest.day)) {
        closest = { point, gapDays, day };
      }
    }
  }
  if (closest) return { point: closest.point, gapDays: closest.gapDays };

  const latest = latestPoint(usable);
  if (!latest) return null;
  return { point: latest, gapDays: daysBetween(targetDate, latest.period) };
}

function invalidResult(
  warning: string,
  impliedUsdCny: number | null,
  fxDateGapDays: number | null,
  cnyBrlDate: string | null,
  cnyBrlSource: string | null,
  usdCny: number | null,
): CnyBrlCrossRateResult {
  return {
    cnyBrlEstimate: null,
    cnyBrlDate,
    cnyBrlSource,
    cnyBrlStatus: 'invalid',
    cnyBrlWarning: warning,
    impliedUsdCny,
    usdCny,
    fxDateGapDays,
  };
}

function missingResult(): CnyBrlCrossRateResult {
  // Missing inputs degrade rather than invalidate: an edition with no FX coverage
  // should still publish, while the briefing flags the gap.
  return {
    cnyBrlEstimate: null,
    cnyBrlDate: null,
    cnyBrlSource: null,
    cnyBrlStatus: 'degraded',
    cnyBrlWarning: 'cny_brl_series_missing',
    impliedUsdCny: null,
    usdCny: null,
    fxDateGapDays: null,
  };
}

function impliedUsdCnyFor(usdBrl: number, cnyBrl: number): number {
  return round4(usdBrl / cnyBrl);
}

function impliedUsdCnyInBounds(implied: number | null): boolean {
  return implied !== null && Number.isFinite(implied) && implied >= FX_IMPLIED_USD_CNY_MIN && implied <= FX_IMPLIED_USD_CNY_MAX;
}

/**
 * Resolve the published CNY/BRL rate. An aligned USD/CNY series wins. When it
 * carries a same-source ECB USD/BRL rate, the published cross uses that single
 * ECB request and the BCB PTAX cross becomes a divergence check. A direct
 * CNY/BRL series is only a fallback when no USD/CNY series is usable.
 */
export function resolveCnyBrlCrossRate(input: CnyBrlCrossRateInput): CnyBrlCrossRateResult {
  const usdBrl = latestPoint(input.usdBrlSeries);
  const latestUsdCny = latestPoint(input.usdCnySeries);
  const usdCnySeriesUsable = latestUsdCny !== null;

  if (usdBrl && usdCnySeriesUsable) {
    const aligned = alignToDate(usdBrl.period, input.usdCnySeries);
    if (aligned) {
      const usdCny = aligned.point;
      const fxDateGapDays = aligned.gapDays;
      const ecbBrlRate = readPositiveNumber(usdCny.extra, 'brlRate');
      const crossSource = ecbBrlRate === null ? FX_SOURCE_BCB_CROSS : FX_SOURCE_ECB_CROSS;
      if (!impliedUsdCnyInBounds(usdCny.value)) {
        return invalidResult('cny_brl_implied_usd_cny_out_of_range', round4(usdCny.value), fxDateGapDays, usdCny.period, crossSource, usdCny.value);
      }

      const bcbCross = round6(usdBrl.value / usdCny.value);
      const ecbCross = ecbBrlRate === null ? null : round6(ecbBrlRate / usdCny.value);
      const gapDays = fxDateGapDays ?? 0;

      let candidate = bcbCross;
      let source = FX_SOURCE_BCB_CROSS;
      let status: CnyBrlStatus = 'ok';
      let warning: string | null = null;

      if (ecbCross !== null) {
        candidate = ecbCross;
        source = FX_SOURCE_ECB_CROSS;
        const diffPct = Math.abs((bcbCross - ecbCross) / ecbCross) * 100;
        if (diffPct > FX_SOURCE_INVALID_DIFF_PCT) {
          return invalidResult('cny_brl_source_divergence_extreme', impliedUsdCnyFor(usdBrl.value, candidate), fxDateGapDays, usdCny.period, source, usdCny.value);
        }
        if (gapDays > FX_DEGRADED_MAX_GAP_DAYS) {
          source = FX_SOURCE_ECB_FALLBACK;
          status = 'degraded';
          warning = 'cny_brl_date_mismatch_fallback';
        } else if (diffPct > FX_SOURCE_WARN_DIFF_PCT) {
          status = 'degraded';
          warning = 'cny_brl_source_divergence';
        } else if (gapDays > FX_ALIGNED_MAX_GAP_DAYS) {
          status = 'degraded';
          warning = 'cny_brl_date_lag';
        }
      } else if (gapDays > FX_DEGRADED_MAX_GAP_DAYS) {
        status = 'degraded';
        warning = 'cny_brl_date_mismatch';
      } else if (gapDays > FX_ALIGNED_MAX_GAP_DAYS) {
        status = 'degraded';
        warning = 'cny_brl_date_lag';
      }

      const impliedUsdCny = impliedUsdCnyFor(usdBrl.value, candidate);
      if (!impliedUsdCnyInBounds(impliedUsdCny)) {
        return invalidResult('cny_brl_implied_usd_cny_out_of_range', impliedUsdCny, fxDateGapDays, usdCny.period, source, usdCny.value);
      }

      return {
        cnyBrlEstimate: candidate,
        cnyBrlDate: usdCny.period,
        cnyBrlSource: source,
        cnyBrlStatus: status,
        cnyBrlWarning: warning,
        impliedUsdCny,
        usdCny: usdCny.value,
        fxDateGapDays,
      };
    }
  }

  if (!usdBrl && latestUsdCny) {
    const ecbBrlRate = readPositiveNumber(latestUsdCny.extra, 'brlRate');
    if (ecbBrlRate !== null) {
      if (!impliedUsdCnyInBounds(latestUsdCny.value)) {
        return invalidResult('cny_brl_implied_usd_cny_out_of_range', round4(latestUsdCny.value), null, latestUsdCny.period, FX_SOURCE_ECB_CROSS, latestUsdCny.value);
      }
      return {
        cnyBrlEstimate: round6(ecbBrlRate / latestUsdCny.value),
        cnyBrlDate: latestUsdCny.period,
        cnyBrlSource: FX_SOURCE_ECB_CROSS,
        cnyBrlStatus: 'ok',
        cnyBrlWarning: null,
        impliedUsdCny: round4(latestUsdCny.value),
        usdCny: latestUsdCny.value,
        fxDateGapDays: null,
      };
    }
  }

  if (!usdCnySeriesUsable) {
    const direct = latestPoint(input.directCnySeries);
    if (direct) {
      const implied = usdBrl ? impliedUsdCnyFor(usdBrl.value, direct.value) : null;
      if (implied !== null && !impliedUsdCnyInBounds(implied)) {
        return invalidResult('cny_brl_implied_usd_cny_out_of_range', implied, null, direct.period, direct.source ?? 'direct_cny_brl', null);
      }
      return {
        cnyBrlEstimate: direct.value,
        cnyBrlDate: direct.period,
        cnyBrlSource: direct.source ?? 'direct_cny_brl',
        cnyBrlStatus: 'ok',
        cnyBrlWarning: null,
        impliedUsdCny: implied,
        usdCny: null,
        fxDateGapDays: null,
      };
    }
  }

  return missingResult();
}

function readPositiveNumber(extra: Record<string, unknown> | undefined, key: string): number | null {
  const raw = extra?.[key];
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return raw;
}
