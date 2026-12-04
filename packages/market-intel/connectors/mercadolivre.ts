// Mercado Livre Brazil connector (public_web).
// The legacy api.mercadolibre.com search/trends endpoints return HTTP 403 (PA_UNAUTHORIZED_RESULT_FROM_POLICIES)
// for unauthenticated clients, and product listing pages redirect to an account-verification wall.
// The public SEO trends page (tendencias.mercadolivre.com.br) still server-renders the trend payload inside
// <script id="__NORDIC_RENDERING_CTX__">, so we read those ranked rising queries instead of guessing.
// No CAPTCHA, login, or auth gate is bypassed anywhere in this file.
import { detectBlock } from '../http.ts';
import type { ConnectorContext, ConnectorOutput, MarketConnector, MarketSignalInput } from '../types.ts';

const TRENDS_URL = 'https://tendencias.mercadolivre.com.br/';

export type MercadoLivreTrendType =
  | 'INCREASED_SEARCH_GROWTH'
  | 'HIGHER_REVENUE'
  | 'SHORT_TAIL'
  | 'FEATURED';

export interface MercadoLivreTrend {
  keyword: string;
  url: string | null;
  categoryId: string | null;
  filterResult: number | null;
  trendType: MercadoLivreTrendType;
  previousCategoryId: string | null;
}

const TREND_GROUPS: ReadonlyArray<{ key: string; type: MercadoLivreTrendType }> = [
  { key: 'increasedSearchGrowthTrends', type: 'INCREASED_SEARCH_GROWTH' },
  { key: 'higherRevenueTrends', type: 'HIGHER_REVENUE' },
  { key: 'shortTailTrends', type: 'SHORT_TAIL' },
  { key: 'featuredTrends', type: 'FEATURED' },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// Returns the balanced JSON object literal starting at `start`, respecting strings and escapes.
function sliceBalancedJson(source: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

// Extracts and parses `window._n.ctx.r = {...}` from the Nordic SSR script tag.
export function extractNordicRenderingCtx(html: string): unknown | null {
  const marker = html.indexOf('__NORDIC_RENDERING_CTX__');
  if (marker < 0) return null;
  const tagEnd = html.indexOf('>', marker);
  if (tagEnd < 0) return null;
  const scriptEnd = html.indexOf('</script>', tagEnd);
  if (scriptEnd < 0) return null;
  const body = html.slice(tagEnd + 1, scriptEnd);
  const braceStart = body.indexOf('{');
  if (braceStart < 0) return null;
  const jsonText = sliceBalancedJson(body, braceStart);
  if (!jsonText) return null;
  try {
    return JSON.parse(jsonText) as unknown;
  } catch {
    return null;
  }
}

export function parseMercadoLivreTrends(html: string): MercadoLivreTrend[] {
  const root = asRecord(extractNordicRenderingCtx(html));
  const appProps = asRecord(root?.['appProps']);
  const pageProps = asRecord(appProps?.['pageProps']);
  if (!pageProps) return [];

  const byKeyword = new Map<string, MercadoLivreTrend>();
  for (const group of TREND_GROUPS) {
    const groupRecord = asRecord(pageProps[group.key]);
    const list = groupRecord?.['trends'];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const row = asRecord(entry);
      const keyword = asString(row?.['keyword']);
      if (!row || !keyword) continue;
      const dedupeKey = keyword.toLowerCase();
      if (byKeyword.has(dedupeKey)) continue;
      const trend: MercadoLivreTrend = {
        keyword,
        url: asString(row['url']),
        categoryId: asString(row['category_id']),
        filterResult: asNumber(row['filter_result']),
        trendType: group.type,
        previousCategoryId: asString(row['previous_category_id']),
      };
      byKeyword.set(dedupeKey, trend);
    }
  }
  return [...byKeyword.values()];
}

function trendSummary(trend: MercadoLivreTrend): string {
  switch (trend.trendType) {
    case 'INCREASED_SEARCH_GROWTH':
      return 'Busca em maior crescimento na última semana no Mercado Livre Brasil';
    case 'HIGHER_REVENUE':
      return 'Busca com maior receita estimada na última semana no Mercado Livre Brasil';
    case 'SHORT_TAIL':
      return 'Busca de cauda curta com maior volume no Mercado Livre Brasil';
    case 'FEATURED':
      return 'Busca em destaque no Mercado Livre Brasil';
  }
}

function toSignal(trend: MercadoLivreTrend, position: number): MarketSignalInput {
  return {
    source: 'mercadolivre',
    signalType: 'rising_query',
    signalKey: trend.keyword.toLowerCase(),
    title: trend.keyword,
    category: trend.categoryId,
    region: 'BR',
    score: Math.max(1, 100 - position * 2),
    volume: trend.filterResult,
    url: trend.url,
    summary: trendSummary(trend),
    extra: {
      trendType: trend.trendType,
      position: position + 1,
      filterResult: trend.filterResult,
      previousCategoryId: trend.previousCategoryId,
      siteId: 'MLB',
    },
  };
}

export const mercadoLivreConnector: MarketConnector = {
  id: 'mercadolivre',
  label: 'Mercado Livre Brasil (tendências públicas)',
  tier: 'public_web',
  defaultEnabled: true,
  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const res = await ctx.http.getText(TRENDS_URL, {
      headers: { accept: 'text/html,application/xhtml+xml' },
    });

    const block = detectBlock(res.status, res.text, res.headers);
    if (block.blocked) {
      return {
        status: 'blocked',
        reason: block.reason ?? 'blocked',
        httpStatus: res.status,
        meta: { endpoint: TRENDS_URL },
      };
    }
    if (!res.ok) {
      return {
        status: 'partial',
        reason: `http_${res.status}`,
        httpStatus: res.status,
        meta: { endpoint: TRENDS_URL },
      };
    }

    const trends = parseMercadoLivreTrends(res.text);
    if (trends.length === 0) {
      return {
        status: 'partial',
        reason: 'trend_payload_not_found',
        httpStatus: res.status,
        meta: { endpoint: TRENDS_URL },
      };
    }

    const limited = trends.slice(0, ctx.limit);
    const signals = limited.map(toSignal);
    const counts = limited.reduce<Record<string, number>>((acc, t) => {
      acc[t.trendType] = (acc[t.trendType] ?? 0) + 1;
      return acc;
    }, {});

    return {
      status: 'ok',
      httpStatus: res.status,
      signals,
      meta: {
        endpoint: TRENDS_URL,
        siteId: 'MLB',
        trendCount: trends.length,
        returned: signals.length,
        countsByTrendType: counts,
      },
    };
  },
};
