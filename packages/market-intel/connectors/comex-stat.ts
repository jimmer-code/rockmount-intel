// MDIC Comex Stat official API connector.
// POSTs to the public /general endpoint (no auth) for monthly Brazil imports from China,
// then aggregates FOB USD by NCM chapter so the store holds comparable macro series:
//   comex_import_usd_china_total, comex_import_usd_ncm_3304 (beauty/skincare),
//   comex_import_usd_ncm_8518 (headphones/audio).
// The endpoint returns per-NCM detail only when POSTed a single month at a time within a
// reasonable size/time budget, so we issue one request per recent month, then one YoY request
// for the newest month that actually returned rows, and merge the results.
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
  { code: '3305', label: 'Produtos para cabelo', category: 'hair_care' },
  { code: '3306', label: 'Produtos de higiene oral', category: 'oral_care' },
  { code: '3303', label: 'Perfumes e águas de colônia', category: 'fragrance_body' },
  { code: '2106', label: 'Preparações alimentícias e suplementos', category: 'supplements' },
  { code: '8518', label: 'Fones de ouvido, alto-falantes e aparelhos de áudio', category: 'electronics' },
  { code: '8517', label: 'Telefones e acessórios de comunicação', category: 'mobile_accessories' },
  { code: '8504', label: 'Carregadores, fontes e conversores elétricos', category: 'mobile_accessories' },
  { code: '9102', label: 'Relógios de pulso e smartwatches', category: 'mobile_accessories' },
  { code: '8516', label: 'Aparelhos eletrotérmicos domésticos e de beleza', category: 'hair_appliances' },
  { code: '8509', label: 'Aparelhos eletromecânicos de uso doméstico', category: 'kitchen_appliance' },
  { code: '8510', label: 'Aparelhos de barbear, cortar cabelo e depilar', category: 'hair_appliances' },
  { code: '9405', label: 'Luminárias e aparelhos de iluminação', category: 'home_lighting_decor' },
  { code: '6302', label: 'Roupas de cama, mesa, banho e cozinha', category: 'home_apparel' },
  { code: '3924', label: 'Artigos plásticos para uso doméstico', category: 'home_storage' },
  { code: '6109', label: 'Camisetas e malhas de algodão', category: 'womens_apparel' },
  { code: '6204', label: 'Vestuário feminino', category: 'womens_apparel' },
  { code: '4202', label: 'Bolsas, mochilas, malas e necessaires', category: 'bags_backpacks' },
  { code: '9506', label: 'Artigos e equipamentos de ginástica e esporte', category: 'home_fitness' },
  { code: '9503', label: 'Brinquedos', category: 'toys_leisure' },
  { code: '8512', label: 'Equipamentos elétricos de iluminação e sinalização automotiva', category: 'auto_accessories' },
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

function shiftPeriod(period: string, deltaMonths: number): string {
  const [yearRaw, monthRaw] = period.split('-');
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  if (!Number.isInteger(year) || !Number.isInteger(month)) return period;
  return monthKey(new Date(Date.UTC(year, month - 1 + deltaMonths, 1)));
}

function pctChange(current: number, baseline: number | undefined): number | null {
  if (baseline === undefined || baseline <= 0) return null;
  return Math.round((current / baseline - 1) * 1_000) / 10;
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

    const requestMonth = async (month: string): Promise<{ blocked: false } | { blocked: true; status: number; reason: string }> => {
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
      if (block.blocked) return { blocked: true, status: res.status, reason: block.reason ?? 'comex_stat_blocked' };
      if (!res.ok) {
        failedMonths.push(month);
        return { blocked: false };
      }

      const payload = asRecord(res.data);
      const data = payload ? asRecord(payload['data']) : null;
      const list = data ? asArray(data['list']) : [];
      for (const raw of list) {
        const row = asRecord(raw) as ComexRow | null;
        if (row) collected.push({ row, month });
      }
      return { blocked: false };
    };

    for (const month of [...months]) {
      const outcome = await requestMonth(month);
      if (outcome.blocked) {
        return {
          status: 'blocked',
          reason: outcome.reason,
          httpStatus: outcome.status,
          meta: { month, monthsRequested: months, country: 'China', countryCode: CHINA_COUNTRY_CODE },
        };
      }
    }

    const monthsWithPositiveRows = [...new Set(
      collected
        .filter(({ row, month }) => periodKey(row) === month && metricValue(row.metricFOB) > 0)
        .map(({ month }) => month),
    )].sort();
    const latestDataMonth = monthsWithPositiveRows.at(-1);
    if (latestDataMonth) {
      const yoyBaselineMonth = shiftPeriod(latestDataMonth, -12);
      if (!months.includes(yoyBaselineMonth)) {
        months.push(yoyBaselineMonth);
        const outcome = await requestMonth(yoyBaselineMonth);
        if (outcome.blocked) {
          return {
            status: 'blocked',
            reason: outcome.reason,
            httpStatus: outcome.status,
            meta: { month: yoyBaselineMonth, monthsRequested: months, country: 'China', countryCode: CHINA_COUNTRY_CODE },
          };
        }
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

    const valueForSeries = (seriesKey: string, period: string): number | undefined =>
      seriesKey === 'comex_import_usd_china_total'
        ? totals.get(period)
        : chapterTotals.get(`${seriesKey.slice(-4)}|${period}`);
    const comparisonExtra = (seriesKey: string, period: string, value: number): Record<string, unknown> => ({
      momPct: pctChange(value, valueForSeries(seriesKey, shiftPeriod(period, -1))),
      yoyPct: pctChange(value, valueForSeries(seriesKey, shiftPeriod(period, -12))),
    });

    for (const period of periods) {
      const totalValue = totals.get(period) ?? 0;
      pushSeries('comex_import_usd_china_total', period, totalValue, {
        country: 'China',
        countryCode: CHINA_COUNTRY_CODE,
        flow: 'import',
        metric: 'metricFOB',
        ...comparisonExtra('comex_import_usd_china_total', period, totalValue),
      });
      for (const chapter of NCM_CHAPTERS) {
        const value = chapterTotals.get(`${chapter.code}|${period}`);
        if (value === undefined) continue;
        const seriesKey = `comex_import_usd_ncm_${chapter.code}`;
        pushSeries(seriesKey, period, value, {
          country: 'China',
          countryCode: CHINA_COUNTRY_CODE,
          flow: 'import',
          metric: 'metricFOB',
          ncmChapter: chapter.code,
          ncmChapterLabel: chapter.label,
          category: chapter.category,
          ...comparisonExtra(seriesKey, period, value),
        });
      }
    }

    // Transparent MoM import_surge signal for chapters (and the China total) when the newest
    // month grows at least 15% over the previous month.
    const signals: MarketSignalInput[] = [];
    const latest = periods.at(-1);
    const previous = latest ? shiftPeriod(latest, -1) : undefined;
    const yearAgo = latest ? shiftPeriod(latest, -12) : undefined;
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
        const yoyValue = yearAgo
          ? (isTotal ? totals.get(yearAgo) : chapterTotals.get(`${chapterCode}|${yearAgo}`))
          : undefined;
        const yoyPct = pctChange(latestValue, yoyValue);
        const surgeBasis = yoyPct !== null && yoyPct >= 15
          ? 'structural_growth_yoy_confirmed'
          : yoyPct !== null && yoyPct < 0
            ? 'seasonal_rebound_or_declining_base'
            : 'seasonal_or_uncorroborated';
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
          extra: {
            seriesKey: candidate.seriesKey,
            previousPeriod: previous,
            latestPeriod: latest,
            yoyPeriod: yearAgo,
            momPct: Math.round(pct * 10) / 10,
            yoyPct,
            surgeBasis,
          },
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
