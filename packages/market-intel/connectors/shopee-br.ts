// Shopee Brazil public-web connector.
// Uses only unauthenticated public JSON endpoints and never solves or bypasses CAPTCHA/anti-bot challenges.
import { detectBlock } from '../http.ts';
import {
  normalizeName,
  type ConnectorContext,
  type HttpRequestOptions,
  type MarketConnector,
  type MarketItemInput,
  type MarketSignalInput,
} from '../types.ts';

const SOURCE = 'shopee_br';
const BASE_URL = 'https://shopee.com.br';
const CATEGORY_TREE_URL = `${BASE_URL}/api/v4/pages/get_category_tree`;
const MAX_KEYWORDS = 5;
const MAX_SEARCH_ITEMS_PAGE = 60;

type JsonObject = Record<string, unknown>;

interface EndpointProbe {
  name: string;
  url: string;
  status: number;
  ok: boolean;
  data: unknown | null;
  text: string;
  headers: Record<string, string>;
  finalUrl: string;
  blockReason: string | null;
  networkError?: string;
}

export interface ShopeeCategory {
  catid: number;
  parentCatid: number | null;
  name: string;
  displayName: string;
  level: number | null;
}

function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function asNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function firstNumber(...values: unknown[]): number | null {
  for (const v of values) {
    const n = asNumber(v);
    if (n !== null) return n;
  }
  return null;
}

function parseJsonObject(v: unknown): JsonObject | null {
  if (isObject(v)) return v;
  if (typeof v !== 'string' || !v.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(v);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function numericIds(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v.map(asNumber).filter((n): n is number => n !== null && n > 0);
}

function searchUrl(keyword: string): string {
  return `${BASE_URL}/search?keyword=${encodeURIComponent(keyword)}`;
}

function searchHintUrl(keyword: string): string {
  const params = new URLSearchParams({ keyword });
  return `${BASE_URL}/api/v4/search/search_hint?${params.toString()}`;
}

function searchSuggestionUrl(keyword: string): string {
  const params = new URLSearchParams({ keyword });
  return `${BASE_URL}/api/v4/search/search_suggestion?${params.toString()}`;
}

function searchItemsUrl(keyword: string, limit: number): string {
  const params = new URLSearchParams({
    by: 'relevancy',
    keyword,
    limit: String(Math.max(1, Math.min(MAX_SEARCH_ITEMS_PAGE, Math.floor(limit)))),
    newest: '0',
    order: 'desc',
    page_type: 'search',
    scenario: 'PAGE_GLOBAL_SEARCH',
    version: '2',
  });
  return `${BASE_URL}/api/v4/search/search_items?${params.toString()}`;
}

export function detectShopeeBlock(
  status: number,
  body: string,
  headers: Record<string, string> = {},
  data: unknown = undefined,
  finalUrl = '',
): string | null {
  const obj = parseJsonObject(data) ?? parseJsonObject(body);
  if (obj) {
    const rawError = obj['error'];
    const errorCode = firstNumber(rawError);
    if (errorCode === 90309999) return 'shopee_antibot_90309999';
    const actionType = firstNumber(obj['action_type']);
    if (obj['redirect_to_error_page'] === true && actionType === 2) return 'shopee_antibot_challenge';
    if (typeof rawError === 'string' && /captcha|verify|forbidden|denied/i.test(rawError)) {
      return `shopee_api_${rawError}`;
    }
  }
  if (/\/buyer\/login|\/verify(?:\/|$)|anti[-_]crawler/i.test(finalUrl)) return 'login_or_verification_redirect';
  const base = detectBlock(status, body, headers);
  return base.blocked ? (base.reason ?? 'blocked') : null;
}

export function parseCategoryTree(data: unknown): ShopeeCategory[] {
  const root = isObject(data) ? data : null;
  const container = isObject(root?.['data']) ? root['data'] as JsonObject : root;
  if (!container) return [];
  const out: ShopeeCategory[] = [];
  const seen = new Set<number>();

  function visit(nodes: unknown): void {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!isObject(node)) continue;
      const catid = firstNumber(node['catid'], node['cat_id'], node['id']);
      const displayName = asString(node['display_name']) ?? asString(node['name']);
      if (catid !== null && displayName && !seen.has(catid)) {
        seen.add(catid);
        out.push({
          catid,
          parentCatid: firstNumber(node['parent_catid'], node['parent_cat_id']),
          name: asString(node['name']) ?? displayName,
          displayName,
          level: firstNumber(node['level']),
        });
      }
      visit(node['children']);
    }
  }

  visit(container['category_list']);
  return out;
}

function scoreForIndex(index: number): number {
  return Math.max(1, 100 - index);
}

function signalKeyPart(raw: string): string {
  return normalizeName(raw).replace(/\s+/g, '-');
}

export function parseSearchHintSignals(
  data: unknown,
  inputKeyword: string,
  categoryById: ReadonlyMap<number, string> = new Map(),
): MarketSignalInput[] {
  const root = isObject(data) ? data : null;
  const rows = Array.isArray(root?.['keywords']) ? root['keywords'] : [];
  const out: MarketSignalInput[] = [];
  rows.forEach((row, index) => {
    if (!isObject(row)) return;
    const keyword = asString(row['keyword']);
    if (!keyword) return;
    const catid = firstNumber(row['catid']);
    const searchInfo = parseJsonObject(row['search_info']);
    const modelRankScore = searchInfo ? firstNumber(searchInfo['rank_merged_score'], searchInfo['rank_score']) : null;
    const category = asString(row['cat_display_name']) ?? (catid !== null ? (categoryById.get(catid) ?? null) : null);
    out.push({
      source: SOURCE,
      signalType: 'rising_query',
      signalKey: `hint:${signalKeyPart(inputKeyword)}:${signalKeyPart(keyword)}`,
      title: keyword,
      category,
      score: scoreForIndex(index),
      url: searchUrl(keyword),
      summary: `Shopee Brazil autocomplete/search hint for “${inputKeyword}”.`,
      extra: {
        endpoint: 'search_hint',
        inputKeyword,
        position: firstNumber(row['position']),
        recordType: firstNumber(row['record_type']),
        catid,
        modelRankScore,
      },
    });
  });
  return out;
}

export function parseSearchSuggestionSignals(data: unknown, inputKeyword: string): MarketSignalInput[] {
  const root = isObject(data) ? data : null;
  const container = isObject(root?.['data']) ? root['data'] as JsonObject : null;
  const rows = Array.isArray(container?.['queries']) ? container['queries'] : [];
  const out: MarketSignalInput[] = [];
  rows.forEach((row, index) => {
    if (!isObject(row)) return;
    const text = asString(row['text']) ?? asString(row['hint']);
    if (!text) return;
    const searchInfo = parseJsonObject(row['search_info']) ?? parseJsonObject(row['tracking']);
    const modelRankScore = searchInfo ? firstNumber(searchInfo['rank_score'], searchInfo['rank_merged_score']) : null;
    out.push({
      source: SOURCE,
      signalType: 'rising_query',
      signalKey: `trending:${signalKeyPart(text)}`,
      title: text,
      score: scoreForIndex(index),
      url: searchUrl(text),
      summary: 'Shopee Brazil public search-guidance query suggestion; ranked exposure is used as a demand signal, not a measured time-series velocity.',
      extra: {
        endpoint: 'search_suggestion',
        inputKeyword,
        itemIds: numericIds(row['item_ids']),
        shopIds: numericIds(row['shop_ids']),
        modelRankScore,
        hotEventTag: asString(row['hot_event_tag']),
      },
    });
  });
  return out;
}

export function parseSearchItems(
  data: unknown,
  inputKeyword: string,
  categoryById: ReadonlyMap<number, string> = new Map(),
  rankOffset = 0,
): MarketItemInput[] {
  const root = isObject(data) ? data : null;
  const nested = isObject(root?.['data']) ? root['data'] as JsonObject : null;
  const rows = Array.isArray(root?.['items'])
    ? root['items']
    : Array.isArray(nested?.['items'])
      ? nested['items']
      : [];
  const out: MarketItemInput[] = [];
  let rank = rankOffset;

  for (const row of rows) {
    if (!isObject(row)) continue;
    const item = isObject(row['item_basic']) ? row['item_basic'] as JsonObject : row;
    const itemId = firstNumber(item['itemid'], item['item_id'], item['id']);
    const title = asString(item['name']) ?? asString(item['title']);
    if (itemId === null || !title) continue;
    rank += 1;
    const shopId = firstNumber(item['shopid'], item['shop_id']);
    const catid = firstNumber(item['catid'], item['cat_id']);
    const rawPrice = firstNumber(item['price_min'], item['price'], item['price_max']);
    const sold = firstNumber(item['historical_sold'], item['sold'], item['monthly_sales']);
    out.push({
      source: SOURCE,
      itemType: 'product',
      externalId: String(Math.trunc(itemId)),
      title,
      category: catid !== null ? (categoryById.get(catid) ?? null) : null,
      url: shopId !== null && shopId > 0 ? `${BASE_URL}/product/${Math.trunc(shopId)}/${Math.trunc(itemId)}` : null,
      rank,
      priceBrl: rawPrice !== null ? Math.round((rawPrice / 100_000) * 100) / 100 : null,
      metricValue: sold,
      metricUnit: sold !== null ? 'sold' : null,
      extra: {
        endpoint: 'search_items',
        inputKeyword,
        shopId,
        catid,
        image: asString(item['image']),
        rawPrice,
      },
    });
  }
  return out;
}

async function probeJson(ctx: ConnectorContext, name: string, url: string): Promise<EndpointProbe> {
  const opts: HttpRequestOptions = {
    timeoutMs: 15_000,
    maxRetries: 1,
    headers: { accept: 'application/json, */*;q=0.5' },
  };
  try {
    const res = await ctx.http.request(url, opts);
    let data: unknown | null = null;
    try {
      data = res.text ? JSON.parse(res.text) : null;
    } catch {
      data = null;
    }
    const blockReason = detectShopeeBlock(res.status, res.text, res.headers, data, res.url);
    return {
      name,
      url,
      status: res.status,
      ok: res.ok && data !== null,
      data,
      text: res.text,
      headers: res.headers,
      finalUrl: res.url,
      blockReason,
    };
  } catch (e) {
    return {
      name,
      url,
      status: 0,
      ok: false,
      data: null,
      text: '',
      headers: {},
      finalUrl: url,
      blockReason: null,
      networkError: e instanceof Error ? e.message : String(e),
    };
  }
}

function dedupeSignals(rows: MarketSignalInput[]): MarketSignalInput[] {
  const seen = new Set<string>();
  const out: MarketSignalInput[] = [];
  for (const row of rows) {
    if (seen.has(row.signalKey)) continue;
    seen.add(row.signalKey);
    out.push(row);
  }
  return out;
}

function dedupeItems(rows: MarketItemInput[]): MarketItemInput[] {
  const seen = new Set<string>();
  const out: MarketItemInput[] = [];
  for (const row of rows) {
    if (seen.has(row.externalId)) continue;
    seen.add(row.externalId);
    out.push(row);
  }
  return out;
}

function uniqueKeywords(rows: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rows) {
    const keyword = raw.trim();
    const key = normalizeName(keyword);
    if (!keyword || seen.has(key)) continue;
    seen.add(key);
    out.push(keyword);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

function endpointMeta(probe: EndpointProbe): Record<string, unknown> {
  return {
    name: probe.name,
    status: probe.status,
    ok: probe.ok,
    blockReason: probe.blockReason,
    networkError: probe.networkError ?? null,
  };
}

export const shopeeBrConnector: MarketConnector = {
  id: SOURCE,
  label: 'Shopee Brazil',
  tier: 'public_web',
  defaultEnabled: true,

  async collect(ctx) {
    const keywords = uniqueKeywords(ctx.keywords);
    const probes: EndpointProbe[] = [];
    const partialReasons: string[] = [];
    const signals: MarketSignalInput[] = [];
    const items: MarketItemInput[] = [];
    const categoryById = new Map<number, string>();

    const finish = (status: 'ok' | 'partial' | 'blocked', reason?: string, httpStatus?: number) => ({
      status,
      reason,
      httpStatus,
      items: dedupeItems(items).slice(0, ctx.limit),
      signals: dedupeSignals(signals).slice(0, ctx.limit),
      meta: {
        strategy: 'unauthenticated_public_json',
        antiBotBypass: false,
        keywordsUsed: keywords,
        endpoints: probes.map(endpointMeta),
      },
    });

    const categoryProbe = await probeJson(ctx, 'category_tree', CATEGORY_TREE_URL);
    probes.push(categoryProbe);
    if (categoryProbe.blockReason) {
      return finish('blocked', categoryProbe.blockReason, categoryProbe.status || undefined);
    }
    if (!categoryProbe.ok) {
      partialReasons.push(categoryProbe.networkError ? `category_tree_network:${categoryProbe.networkError}` : `category_tree_http_${categoryProbe.status}`);
    } else {
      for (const cat of parseCategoryTree(categoryProbe.data)) categoryById.set(cat.catid, cat.displayName);
    }

    if (!keywords.length) {
      return finish('partial', 'no_keywords_supplied');
    }

    const hintTarget = Math.max(1, Math.ceil(ctx.limit * 0.6));
    const hintPerKeyword = Math.max(1, Math.ceil(hintTarget / keywords.length));
    for (const keyword of keywords) {
      if (signals.length >= hintTarget) break;
      const probe = await probeJson(ctx, 'search_hint', searchHintUrl(keyword));
      probes.push(probe);
      if (probe.blockReason) return finish('blocked', probe.blockReason, probe.status || undefined);
      if (!probe.ok) {
        partialReasons.push(probe.networkError ? `search_hint_network:${probe.networkError}` : `search_hint_http_${probe.status}`);
        continue;
      }
      signals.push(...parseSearchHintSignals(probe.data, keyword, categoryById).slice(0, hintPerKeyword));
    }

    if (dedupeSignals(signals).length < ctx.limit) {
      const probe = await probeJson(ctx, 'search_suggestion', searchSuggestionUrl(keywords[0] ?? ''));
      probes.push(probe);
      if (probe.blockReason) return finish('blocked', probe.blockReason, probe.status || undefined);
      if (!probe.ok) {
        partialReasons.push(probe.networkError ? `search_suggestion_network:${probe.networkError}` : `search_suggestion_http_${probe.status}`);
      } else {
        const remaining = Math.max(0, ctx.limit - dedupeSignals(signals).length);
        signals.push(...parseSearchSuggestionSignals(probe.data, keywords[0] ?? '').slice(0, remaining));
      }
    }

    let sawSearchItemsSuccess = false;
    for (const keyword of keywords) {
      if (items.length >= ctx.limit) break;
      const probe = await probeJson(ctx, 'search_items', searchItemsUrl(keyword, ctx.limit - items.length));
      probes.push(probe);
      if (probe.blockReason) return finish('blocked', probe.blockReason, probe.status || undefined);
      if (!probe.ok) {
        partialReasons.push(probe.networkError ? `search_items_network:${probe.networkError}` : `search_items_http_${probe.status}`);
        break;
      }
      sawSearchItemsSuccess = true;
      items.push(...parseSearchItems(probe.data, keyword, categoryById, items.length));
    }
    if (sawSearchItemsSuccess && items.length === 0) partialReasons.push('search_items_returned_no_items');

    if (partialReasons.length) return finish('partial', partialReasons.join(';'));
    if (!items.length && !signals.length) return finish('partial', 'no_public_data');
    return finish('ok');
  },
};
