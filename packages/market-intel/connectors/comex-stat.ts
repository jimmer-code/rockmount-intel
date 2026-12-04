// MDIC Comex Stat official API connector.
// POSTs to the public /general endpoint (no auth) for monthly Brazil imports from China,
// then aggregates FOB USD by NCM chapter so the store holds comparable macro series:
//   comex_import_usd_china_total, comex_import_usd_ncm_3304 (beauty/skincare),
//   comex_import_usd_ncm_8518 (headphones/audio).
// The endpoint returns per-NCM detail only when POSTed a single month at a time within a
// reasonable size/time budget, so we issue one request per recent month and merge the results.
import { detectBlock } from '../http.ts';
import {
  type ConnectorContext,
  type ConnectorOutput,
  type MarketConnector,
  type MacroSeriesInput,
  type MarketSignalInput,
} from '../types.ts';

const GENERAL_ENDPOINT = 'https://api-comexstat.mdic.gov.br/general';
const CHINA_COUNTRY_CODE = 160;
const SOURCE_URL = 'https://comexstat.mdic.gov.br/pt/geral';
const MONTHS_BACK = 3;

const NCM_CHAPTERS: ReadonlyArray<{ code: string; label: string; category: string }> = [
  { code: '3304', label: 'Perfumaria, cosméticos e cuidados com a pele', category: 'beauty' },
  { code: '8518', label: 'Fones de ouvido, alto-falantes e aparelhos de áudio', category: 'electronics' },
];

interface ComexRow {
  coNcm?: unknown;
  year?: unknown;
  monthNumber?: unknown;
  ncm?: unknown;
  metricFOB?: unknown;
}

interface ComexPayload {
  data?: { list?: unknown };
  success?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(base: Date, delta: number): Date {
  return new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + delta, 1));
}

function periodKey(row: ComexRow): string | null {
  const year = typeof row.year === 'number' ? row.year : Number(row.year);
  const month = typeof row.monthNumber === 'number' ? row.monthNumber : Number(row.monthNumber);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function metricValue(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export const comexStatConnector: MarketConnector = {
  id: 'comex_stat',
  label: 'MDIC Comex Stat',
  tier: 'official_api',
  defaultEnabled: true,
  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const now = ctx.now();
    // Comex Stat publishes with roughly one month of lag; query the last three completed months.
    const months: string[] = [];
    for (let i = MONTHS_BACK; i >= 1; i--) months.push(monthKey(shiftMonth(now, -i)));

    const collected: Array<{ row: ComexRow; month: string }> = [];
    const failedMonths: string[] = [];
    let lastStatus: number | undefined;

    for (const month of months) {
      const body = JSON.stringify({
        flow: 'import',
        monthDetail: true,
        period: { from: month, to: month },
        filters: [{ filter: 'country', values: [CHINA_COUNTRY_CODE] }],
        details: ['ncm'],
        metrics: ['metricFOB'],
      });

      const res = await ctx.http.getJson<ComexPayload>(GENERAL_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body,
        timeoutMs: 45_000,
      });
      lastStatus = res.status;

      const block = detectBlock(res.status, res.text, res.headers);
      if (block.blocked) {
        return {
          status: 'blocked',
          reason: block.reason ?? 'comex_stat_blocked',
          httpStatus: res.status,
          meta: { month, monthsRequested: months, country: 'China', countryCode: CHINA_COUNTRY_CODE },
        };
      }
      if (!res.ok) {
        failedMonths.push(month);
        continue;
      }

      const payload = asRecord(res.data);
      const data = payload ? asRecord(payload['data']) : null;
      const list = data ? asArray(data['list']) : [];
      for (const raw of list) {
        const row = asRecord(raw) as ComexRow | null;
        if (row) collected.push({ row, month });
      }
    }

    const totals = new Map<string, number>();
    const chapterTotals = new Map<string, number>();
    let rowsScanned = 0;
    let rowsMatched = 0;

    for (const { row, month } of collected) {
      rowsScanned++;
      const period = periodKey(row);
      if (!period || period !== month) continue; // ignore rows outside the requested month
      const ncmCode = typeof row.coNcm === 'string' ? row.coNcm.replace(/\D/g, '') : '';
      if (ncmCode.length < 4) continue;
      const value = metricValue(row.metricFOB);
      if (value <= 0) continue;
      rowsMatched++;

      totals.set(period, (totals.get(period) ?? 0) + value);
      for (const chapter of NCM_CHAPTERS) {
        if (!ncmCode.startsWith(chapter.code)) continue;
        const key = `${chapter.code}|${period}`;
        chapterTotals.set(key, (chapterTotals.get(key) ?? 0) + value);
      }
    }

    if (totals.size === 0) {
      return {
        status: 'partial',
        reason: failedMonths.length === months.length ? 'comex_stat_http_error' : 'comex_stat_empty_response',
        httpStatus: lastStatus,
        meta: { monthsRequested: months, failedMonths, rowsScanned, country: 'China', countryCode: CHINA_COUNTRY_CODE },
      };
    }

    const periods = [...totals.keys()].sort();
    const macro: MacroSeriesInput[] = [];

    const pushSeries = (
      seriesKey: string,
      period: string,
      value: number,
      extra: Record<string, unknown>,
    ): void => {
      macro.push({
        source: 'comex_stat',
        seriesKey,
        period,
        regionKey: 'BR',
        value: Math.round(value * 100) / 100,
        unit: 'USD_FOB',
        extra,
      });
    };

    for (const period of periods) {
      pushSeries('comex_import_usd_china_total', period, totals.get(period) ?? 0, {
        country: 'China',
        countryCode: CHINA_COUNTRY_CODE,
        flow: 'import',
        metric: 'metricFOB',
      });
      for (const chapter of NCM_CHAPTERS) {
        const value = chapterTotals.get(`${chapter.code}|${period}`);
        if (value === undefined) continue;
        pushSeries(`comex_import_usd_ncm_${chapter.code}`, period, value, {
          country: 'China',
          countryCode: CHINA_COUNTRY_CODE,
          flow: 'import',
          metric: 'metricFOB',
          ncmChapter: chapter.code,
          ncmChapterLabel: chapter.label,
          category: chapter.category,
        });
      }
    }

    // Transparent MoM import_surge signal for chapters (and the China total) when the newest
    // month grows at least 15% over the previous month.
    const signals: MarketSignalInput[] = [];
    const latest = periods.at(-1);
    const previous = periods.at(-2);
    if (latest && previous) {
      const candidates: Array<{ seriesKey: string; seriesLabel: string; category: string | null }> = [
        { seriesKey: 'comex_import_usd_china_total', seriesLabel: 'importações totais da China', category: null },
        ...NCM_CHAPTERS.map(chapter => ({
          seriesKey: `comex_import_usd_ncm_${chapter.code}`,
          seriesLabel: `${chapter.code} — ${chapter.label}`,
          category: chapter.category,
        })),
      ];
      for (const candidate of candidates) {
        const isTotal = candidate.seriesKey === 'comex_import_usd_china_total';
        const chapterCode = candidate.seriesKey.slice(-4);
        const latestValue = isTotal ? totals.get(latest) : chapterTotals.get(`${chapterCode}|${latest}`);
        const previousValue = isTotal ? totals.get(previous) : chapterTotals.get(`${chapterCode}|${previous}`);
        if (latestValue === undefined || previousValue === undefined || previousValue <= 0) continue;
        const pct = (latestValue / previousValue - 1) * 100;
        if (pct < 15) continue;
        signals.push({
          source: 'comex_stat',
          signalType: 'import_surge',
          signalKey: `${candidate.seriesKey}_mom_${latest}`,
          title: `Importações da China em ${candidate.seriesLabel} sobem ${pct.toFixed(1)}% em ${latest}`,
          category: candidate.category,
          score: Math.round(pct * 10) / 10,
          volume: Math.round(latestValue),
          url: SOURCE_URL,
          summary: `US$ ${latestValue.toLocaleString('pt-BR')} em ${latest} contra US$ ${previousValue.toLocaleString('pt-BR')} em ${previous} (FOB).`,
          extra: { seriesKey: candidate.seriesKey, previousPeriod: previous, latestPeriod: latest },
        });
      }
    }

    return {
      status: failedMonths.length > 0 ? 'partial' : 'ok',
      reason: failedMonths.length > 0 ? 'comex_stat_partial_months' : undefined,
      httpStatus: lastStatus,
      macro,
      signals,
      meta: {
        monthsRequested: months,
        monthsWithData: periods,
        failedMonths,
        country: 'China',
        countryCode: CHINA_COUNTRY_CODE,
        ncmChapters: NCM_CHAPTERS.map(c => c.code),
        rowsScanned,
        rowsMatched,
      },
    };
  },
};
