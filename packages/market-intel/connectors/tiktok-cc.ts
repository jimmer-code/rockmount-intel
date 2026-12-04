// TikTok Creative Center (Brazil) connector.
// Public entry points probed live (2026-12):
//   - hashtag API:  https://ads.tiktok.com/creative_radar_api/v1/popular_trend/hashtag/list
//       -> HTTP 200 {"code":40101,"msg":"no permission"} without the web client's signature headers.
//   - top ads API:  https://ads.tiktok.com/creative_radar_api/v1/top_ads/v2/list -> same gate.
//   - public page:  https://ads.tiktok.com/business/creativecenter/inspiration/popular/hashtag/pc/en
//       -> 301 to /creative/creativeCenter/trends; SSR shell may embed __NEXT_DATA__/__MODERN_ROUTER_DATA__.
// We never solve signatures, CAPTCHAs or login walls: a signature gate is reported as `blocked`,
// while any genuinely public SSR rows are still surfaced as `partial`.
import { detectBlock } from '../http.ts';
import type {
  ConnectorContext,
  ConnectorOutput,
  MarketConnector,
  MarketItemInput,
  MarketSignalInput,
} from '../types.ts';

const HASHTAG_API = 'https://ads.tiktok.com/creative_radar_api/v1/popular_trend/hashtag/list';
const TOP_ADS_API = 'https://ads.tiktok.com/creative_radar_api/v1/top_ads/v2/list';
const PUBLIC_PAGE =
  'https://ads.tiktok.com/business/creativecenter/inspiration/popular/hashtag/pc/en?countryCode=BR';
const GEO = 'BR';
const MAX_ROWS = 100;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(/[,\s]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function hashtagFromRecord(raw: JsonRecord): { id: string; name: string; videos: number | null; views: number | null; rank: number | null } | null {
  const name =
    asString(raw['hashtag_name']) ?? asString(raw['hashtagName']) ?? asString(raw['name']) ?? asString(raw['tag']);
  if (!name) return null;
  const id = asString(raw['hashtag_id']) ?? asString(raw['hashtagId']) ?? asString(raw['id']) ?? name;
  return {
    id,
    name: name.replace(/^#+/, ''),
    videos: asNumber(raw['publish_cnt']) ?? asNumber(raw['video_cnt']) ?? asNumber(raw['publishCnt']),
    views: asNumber(raw['video_views']) ?? asNumber(raw['view_cnt']) ?? asNumber(raw['videoViews']),
    rank: asNumber(raw['rank']),
  };
}

function adFromRecord(raw: JsonRecord): { id: string; title: string; brand: string | null; ctr: number | null; url: string | null } | null {
  const id =
    asString(raw['ad_id']) ?? asString(raw['adId']) ?? asString(raw['id']) ?? asString(raw['material_id']);
  const title =
    asString(raw['ad_title']) ?? asString(raw['adTitle']) ?? asString(raw['title']) ?? asString(raw['desc']);
  if (!id || !title) return null;
  return {
    id,
    title,
    brand: asString(raw['brand_name']) ?? asString(raw['brandName']) ?? asString(raw['brand']),
    ctr: asNumber(raw['ctr']) ?? asNumber(raw['click_through_rate']),
    url: asString(raw['landing_page']) ?? asString(raw['landingPage']) ?? asString(raw['ad_url']),
  };
}

function listFromEnvelope(envelope: unknown): JsonRecord[] {
  if (!isRecord(envelope)) return [];
  const data = envelope['data'];
  if (Array.isArray(data)) return data.filter(isRecord);
  if (!isRecord(data)) return [];
  for (const key of ['list', 'items', 'hashtag_list', 'ads']) {
    const candidate = data[key];
    if (Array.isArray(candidate)) return candidate.filter(isRecord);
  }
  return [];
}

function envelopeCode(envelope: unknown): number | null {
  if (!isRecord(envelope)) return null;
  return asNumber(envelope['code']);
}

function envelopeMessage(envelope: unknown): string | null {
  if (!isRecord(envelope)) return null;
  return asString(envelope['msg']) ?? asString(envelope['message']);
}

function envelopeRequestId(envelope: unknown): string | null {
  if (!isRecord(envelope)) return null;
  return asString(envelope['request_id']) ?? asString(envelope['requestId']);
}

// SSR payloads embed JSON in <script type="application/json" id="…">. We only read those
// script tags, never execute page JavaScript.
function extractJsonScripts(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script[^>]*type=["']application\/(?:ld\+)?json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const body = (match[1] ?? '').trim();
    if (!body) continue;
    try {
      out.push(JSON.parse(body) as unknown);
    } catch {
      // Ignore malformed embedded JSON.
    }
  }
  return out;
}

function collectHashtagRows(node: unknown, out: JsonRecord[], depth = 0): void {
  if (depth > 16 || out.length > MAX_ROWS * 4) return;
  if (Array.isArray(node)) {
    for (const child of node) collectHashtagRows(child, out, depth + 1);
    return;
  }
  if (!isRecord(node)) return;
  const mapped = hashtagFromRecord(node);
  if (mapped && (asNumber(node['publish_cnt']) !== null || asNumber(node['video_views']) !== null || asNumber(node['video_cnt']) !== null)) {
    out.push(node);
  }
  for (const value of Object.values(node)) collectHashtagRows(value, out, depth + 1);
}

function ssrHashtagRecords(html: string): JsonRecord[] {
  const found: JsonRecord[] = [];
  for (const payload of extractJsonScripts(html)) collectHashtagRows(payload, found);
  const seen = new Set<string>();
  const unique: JsonRecord[] = [];
  for (const row of found) {
    const mapped = hashtagFromRecord(row);
    if (!mapped) continue;
    const key = mapped.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

interface BuildResult {
  items: MarketItemInput[];
  signals: MarketSignalInput[];
}

function buildHashtagOutput(rows: JsonRecord[], limit: number): BuildResult {
  const items: MarketItemInput[] = [];
  const signals: MarketSignalInput[] = [];
  for (const [index, row] of rows.entries()) {
    if (items.length >= limit) break;
    const mapped = hashtagFromRecord(row);
    if (!mapped) continue;
    const rank = mapped.rank ?? index + 1;
    const url = `https://www.tiktok.com/tag/${encodeURIComponent(mapped.name)}`;
    const externalId = `cc:${mapped.id}`;
    const metricValue = mapped.views ?? mapped.videos;
    const metricUnit = mapped.views !== null ? 'video_views' : mapped.videos !== null ? 'videos' : null;
    const summaryParts: string[] = [];
    if (mapped.videos !== null) summaryParts.push(`${mapped.videos.toLocaleString('en-US')} videos`);
    if (mapped.views !== null) summaryParts.push(`${mapped.views.toLocaleString('en-US')} views`);

    items.push({
      source: 'tiktok_creative_center',
      itemType: 'hashtag',
      externalId,
      title: `#${mapped.name}`,
      url,
      rank,
      metricValue,
      metricUnit,
      statusLabel: 'popular',
      extra: {
        hashtagId: mapped.id,
        publishCount: mapped.videos,
        videoViews: mapped.views,
        countryCode: GEO,
        channel: 'creative_center_popular_hashtag',
      },
    });

    signals.push({
      source: 'tiktok_creative_center',
      signalType: 'viral_hashtag',
      signalKey: `cc:${mapped.name.toLowerCase()}`,
      title: `#${mapped.name}`,
      score: mapped.views ?? mapped.videos,
      volume: mapped.videos,
      url,
      summary: summaryParts.length ? summaryParts.join(' · ') : null,
      extra: {
        hashtagId: mapped.id,
        publishCount: mapped.videos,
        videoViews: mapped.views,
        rank,
        countryCode: GEO,
      },
    });
  }
  return { items, signals };
}

function buildTopAdsOutput(rows: JsonRecord[], limit: number): BuildResult {
  const items: MarketItemInput[] = [];
  const signals: MarketSignalInput[] = [];
  for (const [index, row] of rows.entries()) {
    if (items.length >= limit) break;
    const mapped = adFromRecord(row);
    if (!mapped) continue;
    const rank = index + 1;
    items.push({
      source: 'tiktok_creative_center',
      itemType: 'ad',
      externalId: `cc-ad:${mapped.id}`,
      title: mapped.title,
      brand: mapped.brand,
      url: mapped.url,
      rank,
      metricValue: mapped.ctr,
      metricUnit: mapped.ctr === null ? null : 'ctr',
      statusLabel: 'top_ad',
      extra: { adId: mapped.id, countryCode: GEO, channel: 'creative_center_top_ads' },
    });
    signals.push({
      source: 'tiktok_creative_center',
      signalType: 'top_ad_hook',
      signalKey: `cc-ad:${mapped.id}`,
      title: mapped.title,
      score: mapped.ctr,
      url: mapped.url,
      summary: mapped.brand ? `${mapped.brand} · CTR ${mapped.ctr ?? 'n/a'}` : null,
      extra: { adId: mapped.id, brand: mapped.brand, ctr: mapped.ctr, rank, countryCode: GEO },
    });
  }
  return { items, signals };
}

function buildApiUrl(base: string, limit: number): string {
  const url = new URL(base);
  url.searchParams.set('period', '7');
  url.searchParams.set('page', '1');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('order_by', 'popular');
  url.searchParams.set('country_code', GEO);
  return url.toString();
}

function authReason(code: number | null, message: string | null): string {
  const normalized = (message ?? '').toLowerCase();
  if (code === 40101 || normalized.includes('no permission')) return 'tiktok_api_signature_required';
  if (code === 40102 || code === 40103 || normalized.includes('login')) return 'tiktok_api_auth_required';
  return code !== null ? `tiktok_api_error_${code}` : 'tiktok_api_gate';
}

export const tiktokCreativeCenterConnector: MarketConnector = {
  id: 'tiktok_creative_center',
  label: 'TikTok Creative Center Brazil (popular hashtags & top ads)',
  tier: 'ad_library',
  defaultEnabled: true,

  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const limit = Math.max(1, Math.min(MAX_ROWS, ctx.limit));
    const apiUrl = buildApiUrl(HASHTAG_API, limit);
    const api = await ctx.http.getJson<unknown>(apiUrl, {
      headers: {
        accept: 'application/json, text/plain, */*',
        referer: 'https://ads.tiktok.com/business/creativecenter/inspiration/popular/hashtag/pc/en?countryCode=BR',
        origin: 'https://ads.tiktok.com',
      },
    });

    const apiBlock = detectBlock(api.status, api.text, api.headers);
    const rows = listFromEnvelope(api.data);
    const code = envelopeCode(api.data);
    const message = envelopeMessage(api.data);
    const requestId = envelopeRequestId(api.data);
    const gated = code !== null && code !== 0;

    if (!apiBlock.blocked && !gated && api.ok && rows.length) {
      const hashtagOut = buildHashtagOutput(rows, limit);

      // Top ads is a secondary public surface; only attempted once the hashtag API answered.
      let adOut: BuildResult = { items: [], signals: [] };
      try {
        const adUrl = new URL(TOP_ADS_API);
        adUrl.searchParams.set('period', '30');
        adUrl.searchParams.set('page', '1');
        adUrl.searchParams.set('limit', String(limit));
        adUrl.searchParams.set('order_by', 'ctr');
        adUrl.searchParams.set('country_code', GEO);
        const adRes = await ctx.http.getJson<unknown>(adUrl.toString(), {
          headers: {
            accept: 'application/json, text/plain, */*',
            referer: 'https://ads.tiktok.com/business/creativecenter/inspiration/topads/pc/en?countryCode=BR',
          },
        });
        const adCode = envelopeCode(adRes.data);
        if (!detectBlock(adRes.status, adRes.text, adRes.headers).blocked && (adCode === null || adCode === 0)) {
          adOut = buildTopAdsOutput(listFromEnvelope(adRes.data), limit);
        }
      } catch {
        // Top ads is additive; a failure must not discard hashtag data.
      }

      return {
        status: 'ok',
        httpStatus: api.status,
        items: [...hashtagOut.items, ...adOut.items],
        signals: [...hashtagOut.signals, ...adOut.signals],
        meta: {
          endpoint: apiUrl,
          countryCode: GEO,
          mode: 'public_api',
          hashtagRows: rows.length,
          topAdRows: adOut.items.length,
          apiCode: code,
          requestId,
        },
      };
    }

    // API gated or empty: keep any genuinely public SSR rows instead of guessing.
    let pageStatus = 0;
    let ssrRows: JsonRecord[] = [];
    let ssrParsed = false;
    try {
      const page = await ctx.http.getText(PUBLIC_PAGE, {
        headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
      });
      pageStatus = page.status;
      ssrRows = ssrHashtagRecords(page.text);
      ssrParsed = true;
    } catch {
      ssrParsed = false;
    }

    if (ssrRows.length) {
      const out = buildHashtagOutput(ssrRows, limit);
      return {
        status: 'partial',
        reason: apiBlock.reason ?? authReason(code, message),
        httpStatus: api.status,
        items: out.items,
        signals: out.signals,
        meta: {
          endpoint: apiUrl,
          pageUrl: PUBLIC_PAGE,
          pageStatus,
          countryCode: GEO,
          mode: 'public_ssr',
          apiCode: code,
          apiMessage: message,
          requestId,
          ssrRows: ssrRows.length,
          note: 'Hashtag API is signature-gated; rows come from the public SSR payload.',
        },
      };
    }

    const reason = apiBlock.blocked
      ? apiBlock.reason
      : gated
        ? authReason(code, message)
        : !api.ok
          ? `http_${api.status}`
          : 'no_hashtags_returned';

    return {
      status: 'blocked',
      reason,
      httpStatus: api.status,
      meta: {
        endpoint: apiUrl,
        pageUrl: PUBLIC_PAGE,
        pageStatus,
        countryCode: GEO,
        mode: 'public_api',
        apiCode: code,
        apiMessage: message,
        requestId,
        ssrParsed,
        ssrRows: ssrRows.length,
        note: 'No CAPTCHA/signature/login bypass is attempted.',
      },
    };
  },
};
