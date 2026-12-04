// Google Trends Brazil connector: public daily trending searches RSS feed.
// Feed shape (observed live, 2026-12): https://trends.google.com/trending/rss?geo=BR
//   <item><title>query</title><ht:approx_traffic>200+</ht:approx_traffic>
//     <pubDate>…</pubDate><ht:news_item><ht:news_item_title/><ht:news_item_url/>…
// No API key, no CAPTCHA: plain public RSS. A .com.br mirror is used as fallback.
import { detectBlock } from '../http.ts';
import type {
  ConnectorContext,
  ConnectorOutput,
  MarketConnector,
  MarketItemInput,
  MarketSignalInput,
} from '../types.ts';

const PRIMARY_URL = 'https://trends.google.com/trending/rss?geo=BR';
const FALLBACK_URL = 'https://trends.google.com.br/trending/rss?geo=BR';
const MAX_SIGNALS = 50;

export interface TrendNewsItem {
  title: string;
  url: string | null;
  source: string | null;
  snippet: string | null;
}

export interface TrendEntry {
  query: string;
  approxTrafficRaw: string | null;
  approxTraffic: number | null;
  pubDate: string | null;
  link: string | null;
  picture: string | null;
  news: TrendNewsItem[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeXml(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (match: string, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/&#(\d+);/g, (match: string, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tagText(block: string, tag: string): string | null {
  const name = escapeRegExp(tag);
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  if (!match) return null;
  const value = decodeXml(match[1] ?? '').trim();
  return value.length ? value : null;
}

function tagBlocks(block: string, tag: string): string[] {
  const name = escapeRegExp(tag);
  return block.match(new RegExp(`<${name}(?:\\s[^>]*)?>[\\s\\S]*?</${name}>`, 'gi')) ?? [];
}

// Google encodes approximate traffic as "200+", "1,000+", "20K+", "1M+".
export function parseApproxTraffic(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[,\s]/g, '').replace(/\+/g, '').toUpperCase();
  const match = /^(\d+(?:\.\d+)?)([KMB])?$/.exec(cleaned);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = match[2];
  const multiplier = suffix === 'B' ? 1_000_000_000 : suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1;
  return Math.round(base * multiplier);
}

function toIsoDate(raw: string | null): string | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function parseTrendsRss(xml: string): TrendEntry[] {
  const items = tagBlocks(xml, 'item');
  const entries: TrendEntry[] = [];
  for (const block of items) {
    const query = tagText(block, 'title');
    if (!query) continue;
    const trafficRaw = tagText(block, 'ht:approx_traffic');
    const news: TrendNewsItem[] = [];
    for (const newsBlock of tagBlocks(block, 'ht:news_item')) {
      const title = tagText(newsBlock, 'ht:news_item_title');
      if (!title) continue;
      news.push({
        title,
        url: tagText(newsBlock, 'ht:news_item_url'),
        source: tagText(newsBlock, 'ht:news_item_source'),
        snippet: tagText(newsBlock, 'ht:news_item_snippet'),
      });
    }
    entries.push({
      query,
      approxTrafficRaw: trafficRaw,
      approxTraffic: parseApproxTraffic(trafficRaw),
      pubDate: tagText(block, 'pubDate'),
      link: tagText(block, 'link'),
      picture: tagText(block, 'ht:picture'),
      news,
    });
  }
  return entries;
}

function slugify(raw: string): string {
  const slug = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'trend';
}

function feedTitle(xml: string): string | null {
  const channel = /<channel(?:\s[^>]*)?>([\s\S]*?)<\/channel>/i.exec(xml);
  return channel ? tagText(channel[1] ?? '', 'title') : null;
}

interface BuildResult {
  signals: MarketSignalInput[];
  items: MarketItemInput[];
}

function buildOutput(entries: TrendEntry[], limit: number): BuildResult {
  const signals: MarketSignalInput[] = [];
  const items: MarketItemInput[] = [];
  const seen = new Map<string, number>();

  for (const entry of entries) {
    if (signals.length >= limit) break;
    const base = slugify(entry.query);
    const duplicateCount = (seen.get(base) ?? 0) + 1;
    seen.set(base, duplicateCount);
    const stableKey = duplicateCount === 1 ? base : `${base}-${duplicateCount}`;
    const key = `gt:${stableKey}`;
    const rank = signals.length + 1;
    const topNews = entry.news[0] ?? null;
    const publishedAt = toIsoDate(entry.pubDate);
    const summaryParts: string[] = [];
    if (entry.approxTrafficRaw) summaryParts.push(`${entry.approxTrafficRaw} approx. searches`);
    if (topNews) summaryParts.push(topNews.title);
    const extra: Record<string, unknown> = {
      query: entry.query,
      approxTrafficRaw: entry.approxTrafficRaw,
      newsCount: entry.news.length,
      pubDate: entry.pubDate,
    };
    if (topNews) {
      extra['newsTitle'] = topNews.title;
      extra['newsUrl'] = topNews.url;
      extra['newsSource'] = topNews.source;
    }
    if (entry.picture) extra['picture'] = entry.picture;

    signals.push({
      source: 'google_trends_br',
      signalType: 'rising_query',
      signalKey: key,
      title: entry.query,
      score: entry.approxTraffic,
      volume: entry.approxTraffic,
      url: topNews?.url ?? entry.link,
      summary: summaryParts.length ? summaryParts.join(' · ') : null,
      extra,
    });

    items.push({
      source: 'google_trends_br',
      itemType: 'keyword',
      externalId: key,
      title: entry.query,
      url: topNews?.url ?? entry.link,
      rank,
      metricValue: entry.approxTraffic,
      metricUnit: entry.approxTraffic === null ? null : 'approx_searches',
      statusLabel: entry.approxTrafficRaw,
      publishedAt,
      extra: { ...extra, rank },
    });
  }
  return { signals, items };
}

export const googleTrendsBrConnector: MarketConnector = {
  id: 'google_trends_br',
  label: 'Google Trends Brazil (daily trending searches)',
  tier: 'public_web',
  defaultEnabled: true,

  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const endpoints = [PRIMARY_URL, FALLBACK_URL];
    let usedUrl: string | null = null;
    let status = 0;
    let body = '';
    let headers: Record<string, string> = {};
    let blockReason: string | undefined;

    for (const url of endpoints) {
      const res = await ctx.http.getText(url, {
        headers: { accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5' },
      });
      status = res.status;
      body = res.text;
      headers = res.headers;
      usedUrl = res.url || url;
      const block = detectBlock(res.status, res.text, res.headers);
      if (block.blocked) {
        blockReason = block.reason;
        break;
      }
      if (res.ok) break;
    }

    if (blockReason !== undefined) {
      return {
        status: 'blocked',
        reason: blockReason,
        httpStatus: status,
        meta: { endpoint: usedUrl, geo: 'BR', format: 'rss', mode: 'public_rss' },
      };
    }
    if (status < 200 || status >= 300) {
      return {
        status: 'blocked',
        reason: `http_${status}`,
        httpStatus: status,
        meta: { endpoint: usedUrl, geo: 'BR', format: 'rss', mode: 'public_rss', bodyPreview: body.slice(0, 200) },
      };
    }

    const entries = parseTrendsRss(body);
    const limit = Math.max(1, Math.min(MAX_SIGNALS, ctx.limit));
    const { signals, items } = buildOutput(entries, limit);
    const meta: Record<string, unknown> = {
      endpoint: usedUrl,
      geo: 'BR',
      format: 'rss',
      mode: 'public_rss',
      feedTitle: feedTitle(body),
      parsedEntries: entries.length,
      emittedSignals: signals.length,
    };

    if (!signals.length) {
      return { status: 'partial', reason: 'no_trending_queries', httpStatus: status, meta };
    }
    return { status: 'ok', httpStatus: status, signals, items, meta };
  },
};
