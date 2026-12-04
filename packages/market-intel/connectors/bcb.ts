// Banco Central do Brasil (BCB) SGS macro series connector.
// Public read-only JSON API, no auth:
//   https://api.bcb.gov.br/dados/serie/bcdata.sgs.{code}/dados/ultimos/{n}?formato=json
// Series: 1 = USD/BRL PTAX sell, 432 = Meta Selic (% a.a.), 433 = IPCA monthly (%).
import type { ConnectorContext, ConnectorOutput, MacroSeriesInput, HttpClient, MarketConnector } from '../types.ts';

const SGS_URL = 'https://api.bcb.gov.br/dados/serie/bcdata.sgs';
const FRANKFURTER_LATEST_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY,BRL';

interface BcbSeries {
  code: number;
  seriesKey: string;
  name: string;
  unit: string;
}

const BCB_SERIES: readonly BcbSeries[] = [
  { code: 1, seriesKey: 'usd_brl_ptax_sell', name: 'Dólar americano (PTAX venda)', unit: 'BRL' },
  { code: 432, seriesKey: 'meta_selic', name: 'Meta Selic definida pelo Copom', unit: '% a.a.' },
  { code: 433, seriesKey: 'ipca_monthly', name: 'IPCA - variação mensal', unit: '% a.m.' },
];

interface BcbRow {
  data?: string;
  valor?: string;
}

interface FrankfurterLatest {
  date?: unknown;
  rates?: { CNY?: unknown; BRL?: unknown };
}

interface Fetched<T> {
  data: T | null;
  status: number;
  error: string | null;
}

async function fetchJson<T>(http: HttpClient, url: string): Promise<Fetched<T>> {
  try {
    const res = await http.getJson<T>(url, { timeoutMs: 20_000, maxRetries: 1 });
    if (res.data === null) {
      return { data: null, status: res.status, error: res.ok ? 'invalid_json' : `http_${res.status}` };
    }
    return { data: res.data, status: res.status, error: null };
  } catch (e) {
    return { data: null, status: 0, error: e instanceof Error ? e.message : 'request_failed' };
  }
}

function toIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const [, day, month, year] = match;
  if (!day || !month || !year) return null;
  return `${year}-${month}-${day}`;
}

function parseValue(raw: unknown): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  if (!text) return null;
  const normalized = text.includes(',') ? text.replaceAll('.', '').replace(',', '.') : text;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

export const bcbMacroConnector: MarketConnector = {
  id: 'bcb_macro',
  label: 'BCB SGS macro series',
  tier: 'official_api',
  defaultEnabled: true,

  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const count = Math.max(1, Math.min(20, ctx.limit));
    const failures: string[] = [];
    const statuses: number[] = [];
    const seriesCounts: Record<string, number> = {};
    const macro: MacroSeriesInput[] = [];

    const results = await Promise.all(
      BCB_SERIES.map(async series => ({
        series,
        result: await fetchJson<BcbRow[]>(ctx.http, `${SGS_URL}.${series.code}/dados/ultimos/${count}?formato=json`),
      })),
    );

    const optionalFailures: string[] = [];
    const cnyResult = await fetchJson<FrankfurterLatest>(ctx.http, FRANKFURTER_LATEST_URL);

    for (const { series, result } of results) {
      statuses.push(result.status);
      if (!Array.isArray(result.data) || result.data.length === 0) {
        failures.push(`sgs_${series.code}:${result.error ?? 'empty'}`);
        seriesCounts[series.seriesKey] = 0;
        continue;
      }

      let added = 0;
      for (const raw of result.data) {
        if (!raw || typeof raw !== 'object') continue;
        const period = toIsoDate(raw.data);
        const value = parseValue(raw.valor);
        if (!period || value === null) continue;
        macro.push({
          source: 'bcb_macro',
          seriesKey: series.seriesKey,
          period,
          regionKey: 'BR',
          value,
          unit: series.unit,
          extra: { sgsCode: series.code, name: series.name },
        });
        added++;
      }
      seriesCounts[series.seriesKey] = added;
      if (added === 0) failures.push(`sgs_${series.code}:no_valid_rows`);
    }

    const cnyRate = cnyResult.data && typeof cnyResult.data === 'object'
      ? parseValue(cnyResult.data.rates?.CNY)
      : null;
    const cnyDate = cnyResult.data && typeof cnyResult.data.date === 'string' ? cnyResult.data.date : null;
    if (cnyRate !== null && cnyDate && /^\d{4}-\d{2}-\d{2}$/.test(cnyDate)) {
      macro.push({
        source: 'bcb_macro',
        seriesKey: 'usd_cny',
        period: cnyDate,
        regionKey: 'BR',
        value: cnyRate,
        unit: 'CNY',
        extra: {
          provider: 'frankfurter_ecb',
          base: 'USD',
          brlRate: parseValue(cnyResult.data?.rates?.BRL),
          name: 'USD/CNY cross rate (ECB reference data)',
        },
      });
    } else {
      optionalFailures.push(`usd_cny:${cnyResult.error ?? 'invalid_json'}`);
    }

    const coreMacroCount = macro.filter(row => row.seriesKey !== 'usd_cny').length;
    const status: ConnectorOutput['status'] = coreMacroCount === 0 ? 'blocked' : failures.length ? 'partial' : 'ok';
    const httpStatus = statuses.find(statusCode => statusCode !== 0 && statusCode !== 200) ?? statuses.find(s => s === 200) ?? 0;

    return {
      status,
      reason: failures.length ? `bcb_series_failed:${failures.join(',')}` : undefined,
      httpStatus: httpStatus || undefined,
      macro,
      meta: { requestedPerSeries: count, seriesCounts, failures, optionalFailures },
    };
  },
};
