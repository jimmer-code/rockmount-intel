// Meta Ad Library connector (Brazil).
// Two supported paths:
//   1. Official Graph API when META_AD_LIBRARY_TOKEN is set:
//        https://graph.facebook.com/v21.0/ads_archive?ad_reached_countries=["BR"]&search_terms=…
//      Requires an app access token with `ads_read` and access to the Ad Library API.
//   2. Public web page (no token):
//        https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=BR&q=…
//      Observed live (2026-12): HTTP 403 with a `__rd_verify` JavaScript challenge and no ads in
//      the HTML. We report that honestly and never solve the challenge or log in.
import { detectBlock } from '../http.ts';
import type {
  ConnectorContext,
  ConnectorOutput,
  MarketConnector,
  MarketItemInput,
  MarketSignalInput,
} from '../types.ts';

const GRAPH_VERSION = 'v21.0';
const TOKEN_ENV = 'META_AD_LIBRARY_TOKEN';
const WEB_BASE = 'https://www.facebook.com/ads/library/';
const GEO = 'BR';
const MAX_KEYWORD_QUERIES = 3;
const MAX_ROWS = 100;

type JsonRecord = Record<string, unknown>;

const SETUP_STEPS: string[] = [
  'Create/verify a Meta developer app with the Marketing API product enabled.',
  'Request the `ads_read` permission and confirm Ad Library API access in the app dashboard.',
  'Generate an app access token (or user token) and set META_AD_LIBRARY_TOKEN in the runtime environment.',
  'Docs: https://www.facebook.com/ads/library/api/ — the public web UI itself requires a Facebook session and serves an anti-bot challenge to plain HTTP clients.',
];

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(v => asString(v)).filter((v): v is string => v !== null);
}

function joinNonEmpty(values: string[], separator: string, maxLength: number): string | null {
  const text = values.filter(Boolean).join(separator).trim();
  return text ? text.slice(0, maxLength) : null;
}

interface AdRow {
  id: string;
  pageName: string | null;
  bodies: string[];
  titles: string[];
  captions: string[];
  startTime: string | null;
  stopTime: string | null;
  snapshotUrl: string | null;
  platforms: string[];
}

function sanitizeAdUrl(rawUrl: string | null, id: string): string {
  const canonical = `https://www.facebook.com/ads/library/?id=${encodeURIComponent(id)}`;
  if (!rawUrl) return canonical;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.includes('/ads/archive/render_ad')) return canonical;
    parsed.searchParams.delete('access_token');
    return parsed.toString();
  } catch {
    return canonical;
  }
}

function normalizeGraphRow(raw: JsonRecord): AdRow | null {
  const id = asString(raw['id']) ?? asString(raw['ad_archive_id']);
  if (!id) return null;
  return {
    id,
    pageName: asString(raw['page_name']),
    bodies: stringArray(raw['ad_creative_bodies']),
    titles: stringArray(raw['ad_creative_link_titles']),
    captions: stringArray(raw['ad_creative_link_captions']),
    startTime: asString(raw['ad_delivery_start_time']),
    stopTime: asString(raw['ad_delivery_stop_time']),
    snapshotUrl: sanitizeAdUrl(asString(raw['ad_snapshot_url']), id),
    platforms: stringArray(raw['publisher_platforms']),
  };
}

function normalizeWebRow(raw: JsonRecord): AdRow | null {
  const id = asString(raw['ad_archive_id']) ?? asString(raw['adArchiveID']) ?? asString(raw['id']);
  if (!id) return null;
  const snapshot = isRecord(raw['snapshot']) ? raw['snapshot'] : {};
  const body = isRecord(snapshot['body']) ? asString(snapshot['body']['text']) : asString(snapshot['body']);
  const title = asString(snapshot['title']);
  return {
    id,
    pageName: asString(raw['page_name']) ?? asString(snapshot['page_name']) ?? asString(raw['pageName']),
    bodies: body ? [body] : [],
    titles: title ? [title] : [],
    captions: stringArray(snapshot['caption']),
    startTime: asString(raw['start_date']) ?? asString(raw['startDate']),
    stopTime: asString(raw['end_date']) ?? asString(raw['endDate']),
    snapshotUrl: sanitizeAdUrl(asString(raw['snapshot_url']) ?? asString(raw['ad_snapshot_url']) ?? asString(snapshot['url']), id),
    platforms: stringArray(raw['publisher_platform']),
  };
}

function buildOutput(rows: AdRow[], limit: number): { items: MarketItemInput[]; signals: MarketSignalInput[] } {
  const items: MarketItemInput[] = [];
  const signals: MarketSignalInput[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (items.length >= limit) break;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const primaryBody = joinNonEmpty(row.bodies, ' | ', 240);
    const linkTitle = joinNonEmpty(row.titles, ' | ', 120);
    const headline = primaryBody ?? linkTitle ?? row.pageName ?? `Ad ${row.id}`;
    const rank = items.length + 1;

    items.push({
      source: 'meta_ad_library',
      itemType: 'ad',
      externalId: `meta:${row.id}`,
      title: row.pageName ? `${row.pageName}: ${headline}`.slice(0, 500) : headline.slice(0, 500),
      brand: row.pageName,
      url: row.snapshotUrl,
      rank,
      statusLabel: row.stopTime ? 'inactive' : 'active',
      publishedAt: row.startTime,
      extra: {
        adArchiveId: row.id,
        pageName: row.pageName,
        bodies: row.bodies,
        linkTitles: row.titles,
        captions: row.captions,
        deliveryStart: row.startTime,
        deliveryStop: row.stopTime,
        platforms: row.platforms,
        country: GEO,
      },
    });

    signals.push({
      source: 'meta_ad_library',
      signalType: 'top_ad_hook',
      signalKey: `meta:${row.id}`,
      title: row.pageName ?? headline.slice(0, 200),
      url: row.snapshotUrl,
      summary: primaryBody ?? linkTitle,
      extra: {
        adArchiveId: row.id,
        pageName: row.pageName,
        platforms: row.platforms,
        deliveryStart: row.startTime,
        country: GEO,
      },
    });
  }
  return { items, signals };
}

// Extract JSON objects embedded in the public Ad Library HTML, only when they carry an ad id.
function extractEmbeddedAdObjects(html: string): JsonRecord[] {
  const marker = '"ad_archive_id"';
  const out: JsonRecord[] = [];
  if (!html.includes(marker)) return out;
  let cursor = 0;
  while (out.length < MAX_ROWS * 2) {
    const markerIndex = html.indexOf(marker, cursor);
    if (markerIndex === -1) break;
    // The ad object starts at the nearest object opening before the id field; brace-match it
    // with string awareness so nested snapshots do not truncate the object.
    const start = html.lastIndexOf('{"', markerIndex);
    if (start === -1) break;
    const parsed = parseBalancedObject(html, start);
    if (!parsed) {
      cursor = markerIndex + marker.length;
      continue;
    }
    out.push(parsed.value);
    cursor = parsed.end;
  }
  return out;
}

function parseBalancedObject(source: string, start: number): { value: JsonRecord; end: number } | null {
  if (source[start] !== '{') return null;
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
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const slice = source.slice(start, i + 1);
        try {
          const parsed: unknown = JSON.parse(slice);
          return isRecord(parsed) ? { value: parsed, end: i + 1 } : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function graphBlockedReason(error: JsonRecord): string {
  const code = typeof error['code'] === 'number' ? error['code'] : Number(error['code']);
  if (code === 190) return 'meta_token_invalid';
  if (code === 10 || code === 200 || code === 273) return 'meta_permission_required';
  if (code === 4 || code === 17 || code === 32 || code === 613) return 'meta_rate_limited';
  if (code === 100) return 'meta_invalid_request';
  return Number.isFinite(code) ? `meta_graph_error_${code}` : 'meta_graph_error';
}

function webUrl(keyword: string): string {
  const url = new URL(WEB_BASE);
  url.searchParams.set('active_status', 'active');
  url.searchParams.set('ad_type', 'all');
  url.searchParams.set('country', GEO);
  url.searchParams.set('q', keyword);
  url.searchParams.set('search_type', 'keyword_unordered');
  url.searchParams.set('media_type', 'all');
  return url.toString();
}

function searchKeywords(ctx: ConnectorContext): string[] {
  const wanted = ctx.keywords.map(k => k.trim()).filter(Boolean).slice(0, MAX_KEYWORD_QUERIES);
  return wanted.length ? wanted : ['skincare'];
}

async function collectViaGraph(ctx: ConnectorContext, token: string): Promise<ConnectorOutput> {
  const limit = Math.max(1, Math.min(MAX_ROWS, ctx.limit));
  const perQuery = Math.max(1, Math.ceil(limit / searchKeywords(ctx).length));
  const queries: string[] = [];
  const rows: AdRow[] = [];
  let lastStatus = 0;
  let lastBlock: { reason?: string } = {};

  for (const keyword of searchKeywords(ctx)) {
    const url = new URL(`https://graph.facebook.com/${GRAPH_VERSION}/ads_archive`);
    url.searchParams.set('ad_reached_countries', JSON.stringify([GEO]));
    url.searchParams.set('ad_type', 'ALL');
    url.searchParams.set('search_terms', keyword);
    url.searchParams.set('limit', String(Math.min(100, perQuery)));
    url.searchParams.set(
      'fields',
      'id,page_id,page_name,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_captions,ad_delivery_start_time,ad_delivery_stop_time,ad_snapshot_url,publisher_platforms',
    );
    url.searchParams.set('access_token', token);
    queries.push(keyword);

    const res = await ctx.http.getJson<unknown>(url.toString(), {
      headers: { accept: 'application/json' },
      maxRetries: 1,
    });
    lastStatus = res.status;
    const block = detectBlock(res.status, res.text, res.headers);
    if (block.blocked) {
      lastBlock = block;
      break;
    }
    const data = res.data;
    if (isRecord(data) && isRecord(data['error'])) {
      const error = data['error'];
      return {
        status: 'blocked',
        reason: graphBlockedReason(error),
        httpStatus: res.status,
        meta: {
          mode: 'graph_api',
          apiVersion: GRAPH_VERSION,
          tokenConfigured: true,
          queries,
          graphErrorCode: error['code'] ?? null,
          graphErrorMessage: asString(error['message']),
          graphErrorType: asString(error['type']),
          setup: SETUP_STEPS,
        },
      };
    }
    if (!res.ok || !isRecord(data)) {
      return {
        status: 'blocked',
        reason: `http_${res.status}`,
        httpStatus: res.status,
        meta: { mode: 'graph_api', apiVersion: GRAPH_VERSION, tokenConfigured: true, queries },
      };
    }
    const list = Array.isArray(data['data']) ? data['data'] : [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const row = normalizeGraphRow(item);
      if (row) rows.push(row);
    }
    if (rows.length >= limit) break;
  }

  if (lastBlock.reason) {
    return {
      status: 'blocked',
      reason: lastBlock.reason,
      httpStatus: lastStatus,
      meta: { mode: 'graph_api', apiVersion: GRAPH_VERSION, tokenConfigured: true, queries },
    };
  }

  const out = buildOutput(rows, limit);
  const meta: Record<string, unknown> = {
    mode: 'graph_api',
    apiVersion: GRAPH_VERSION,
    tokenConfigured: true,
    queries,
    matchedRows: rows.length,
  };
  if (!out.items.length) {
    return { status: 'partial', reason: 'no_ads_found', httpStatus: lastStatus, meta };
  }
  return { status: 'ok', httpStatus: lastStatus, items: out.items, signals: out.signals, meta };
}

async function collectViaPublicWeb(ctx: ConnectorContext): Promise<ConnectorOutput> {
  const keyword = searchKeywords(ctx)[0] ?? 'skincare';
  const url = webUrl(keyword);
  const res = await ctx.http.getText(url, {
    headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
  });
  const body = res.text;
  const detected = detectBlock(res.status, body, res.headers);
  const challengeDetected =
    /__rd_verify|executeChallenge|checkpoint\/blame|cookie_consent_required/i.test(body.slice(0, 20_000));
  const loginDetected = /\/login\/?\?next=|"login_form"|log in to continue/i.test(body.slice(0, 20_000));

  if (!detected.blocked && !challengeDetected && !loginDetected && res.ok) {
    const embedded = extractEmbeddedAdObjects(body);
    const rows = embedded.map(normalizeWebRow).filter((r): r is AdRow => r !== null);
    const limit = Math.max(1, Math.min(MAX_ROWS, ctx.limit));
    const out = buildOutput(rows, limit);
    if (out.items.length) {
      return {
        status: 'ok',
        httpStatus: res.status,
        items: out.items,
        signals: out.signals,
        meta: { mode: 'public_web', endpoint: url, keyword, tokenConfigured: false, matchedRows: rows.length },
      };
    }
    return {
      status: 'blocked',
      reason: 'meta_token_or_login_required',
      httpStatus: res.status,
      meta: {
        mode: 'public_web',
        endpoint: url,
        keyword,
        tokenConfigured: false,
        observed: 'public_html_without_structured_ads',
        setup: SETUP_STEPS,
      },
    };
  }

  const observed = challengeDetected
    ? 'rd_challenge'
    : loginDetected
      ? 'login_wall'
      : detected.reason ?? `http_${res.status}`;
  const meta: Record<string, unknown> = {
    mode: 'public_web',
    endpoint: url,
    keyword,
    tokenConfigured: false,
    observed,
    detectedReason: detected.reason ?? null,
    bodyPreview: body.slice(0, 160),
    setup: SETUP_STEPS,
  };
  return { status: 'blocked', reason: 'meta_token_or_login_required', httpStatus: res.status, meta };
}

export const metaAdLibraryConnector: MarketConnector = {
  id: 'meta_ad_library',
  label: 'Meta Ad Library Brazil (Graph API or public web)',
  tier: 'ad_library',
  defaultEnabled: false,

  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const token = (process.env[TOKEN_ENV] ?? '').trim();
    if (token) return collectViaGraph(ctx, token);
    return collectViaPublicWeb(ctx);
  },
};
