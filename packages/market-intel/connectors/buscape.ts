// Buscapé Brazil street-price connector (public_web).
// www.buscape.com.br server-renders its search results as Next.js pages; the product grid (shared with Zoom,
// both Mosaico properties) carries stable `data-testid="product-card::*"` hooks, product ids and BRL prices.
// We parse that SSR HTML directly. If Buscapé is WAF-gated we fall back to the same grid on www.zoom.com.br;
// if both refuse, we report status 'blocked' honestly. No CAPTCHA or challenge is ever solved.
import { detectBlock } from '../http.ts';
import type { ConnectorContext, ConnectorOutput, MarketConnector, MarketItemInput } from '../types.ts';

const BUSCAPE_ORIGIN = 'https://www.buscape.com.br';
const ZOOM_ORIGIN = 'https://www.zoom.com.br';

const DEFAULT_KEYWORDS = [
  'serum vitamina c',
  'protetor solar facial',
  'mascara capilar',
  'pasta de dente clareadora',
  'magnesio suplemento',
  'cortina led',
  'jogo de lencol',
  'extensor elastico',
  'fone bluetooth',
  'air fryer',
  'mochila impermeavel',
  'escova secadora',
];
const KIT_PATTERN = /\b(kit|combo|conjunto)\b|\b[2-9]\s*(?:un(?:id(?:ades?)?)?|pe[çc]as?|pcs?)\b/i;
const LEGACY_RUNNER_KEYWORDS = ['skincare', 'serum facial', 'protetor solar', 'air fryer', 'fone bluetooth'];

export interface BuscapeProduct {
  productId: string;
  title: string;
  priceBrl: number | null;
  url: string;
  merchant: string | null;
  category: string | null;
}

function decodeHtml(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function textOf(html: string): string {
  return decodeHtml(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// "R$ 1.299,00" / "R$ 519,00" / "R$ 1.299" -> number.
export function parseBrlPrice(raw: string): number | null {
  const normalized = raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
  const match = /R\$\s*([\d.]+)(?:,(\d{1,2}))?/.exec(normalized);
  if (!match) return null;
  const whole = (match[1] ?? '').replace(/\./g, '');
  const cents = match[2] ?? '00';
  const value = Number(`${whole}.${cents}`);
  return Number.isFinite(value) ? value : null;
}

function categoryFromHref(href: string): string | null {
  try {
    const path = href.startsWith('http') ? new URL(href).pathname : href;
    const first = path.split('?')[0]?.split('#')[0]?.split('/').filter(Boolean)[0];
    if (!first || first === 'search' || first === 'busca') return null;
    return first;
  } catch {
    return null;
  }
}

// Buscapé and Zoom share the same Orq product-card markup; one parser serves both origins.
export function parseBuscapeSearchHtml(
  html: string,
  origin: string,
  keyword: string,
  limit: number,
): BuscapeProduct[] {
  const markers = [...html.matchAll(/<div class="Hits_ProductCard[^"]*" id="(\d+)">/g)];
  const products: BuscapeProduct[] = [];
  for (let i = 0; i < markers.length && products.length < limit; i++) {
    const marker = markers[i];
    const productId = marker?.[1];
    if (!marker || !productId) continue;
    const bodyStart = (marker.index ?? 0) + marker[0].length;
    const bodyEnd = markers[i + 1]?.index ?? html.length;
    const body = html.slice(bodyStart, bodyEnd).slice(0, 8_000);

    const titleMatch = new RegExp(`id="product-card-${productId}::name"[^>]*>([\\s\\S]*?)</h2>`).exec(body)
      ?? /data-testid="product-card::name"[^>]*>([\s\S]*?)<\/h2>/.exec(body);
    const title = textOf(titleMatch?.[1] ?? '');
    if (!title) continue;

    const priceMatch = /data-testid="product-card::price"[^>]*>([\s\S]*?)<\/div>/.exec(body);
    const priceBrl = priceMatch ? parseBrlPrice(textOf(priceMatch[1] ?? '')) : null;

    const href = /href="([^"]+)"/.exec(body)?.[1] ?? null;
    if (!href) continue;
    const decodedHref = decodeHtml(href);
    const url = decodedHref.startsWith('http') ? decodedHref : `${origin}${decodedHref}`;

    const merchant = textOf(/BestOfferMerchant_[^"]*"[^>]*>\s*<span>([\s\S]*?)<\/span>/.exec(body)?.[1] ?? '')
      .replace(/^Via\s+/i, '')
      .trim();

    products.push({
      productId,
      title,
      priceBrl,
      url,
      merchant: merchant || null,
      category: categoryFromHref(decodedHref) ?? keyword,
    });
  }
  return products;
}

interface KeywordFetch {
  keyword: string;
  endpoint: string;
  httpStatus: number;
  blockedReason?: string;
  error?: string;
  found: number;
}

interface OriginAttempt {
  origin: string;
  items: MarketItemInput[];
  fetches: KeywordFetch[];
  httpStatus: number | undefined;
  blockedReason: string | undefined;
}

async function attemptOrigin(origin: string, ctx: ConnectorContext, keywordBudget: string[]): Promise<OriginAttempt> {
  const items: MarketItemInput[] = [];
  const seen = new Set<string>();
  const fetches: KeywordFetch[] = [];
  let httpStatus: number | undefined;
  let blockedReason: string | undefined;

  const baseQuota = Math.floor(ctx.limit / keywordBudget.length);
  const quotaRemainder = ctx.limit % keywordBudget.length;

  for (const [keywordIndex, keyword] of keywordBudget.entries()) {
    if (items.length >= ctx.limit) break;
    const keywordQuota = baseQuota + (keywordIndex < quotaRemainder ? 1 : 0);
    if (keywordQuota <= 0) continue;
    const endpoint = `${origin}/search?q=${encodeURIComponent(keyword)}`;
    const res = await ctx.http.getText(endpoint, { headers: { accept: 'text/html,application/xhtml+xml' } });
    httpStatus ??= res.status;

    const blocked = detectBlock(res.status, res.text, res.headers);
    if (blocked.blocked) {
      blockedReason ??= blocked.reason ?? 'blocked';
      fetches.push({ keyword, endpoint, httpStatus: res.status, blockedReason: blocked.reason, found: 0 });
      // The block is host-wide (CloudFront/WAF), so do not hammer the remaining keywords.
      if (items.length === 0) break;
      continue;
    }
    if (!res.ok) {
      fetches.push({ keyword, endpoint, httpStatus: res.status, found: 0, error: `http_${res.status}` });
      continue;
    }

    const remaining = Math.min(keywordQuota, ctx.limit - items.length);
    const products = parseBuscapeSearchHtml(res.text, origin, keyword, remaining);
    let added = 0;
    for (const [idx, product] of products.entries()) {
      if (seen.has(product.productId)) continue;
      seen.add(product.productId);
      items.push({
        source: 'buscape',
        itemType: 'product',
        externalId: product.productId,
        title: product.title,
        category: product.category,
        url: product.url,
        region: 'BR',
        rank: idx + 1,
        priceBrl: product.priceBrl,
        extra: { keyword, merchant: product.merchant, origin, isKit: KIT_PATTERN.test(product.title) },
      });
      added++;
    }
    fetches.push({ keyword, endpoint, httpStatus: res.status, found: added });
  }

  return { origin, items, fetches, httpStatus, blockedReason };
}

export const buscapeConnector: MarketConnector = {
  id: 'buscape',
  label: 'Buscapé / Zoom (preços de rua)',
  tier: 'public_web',
  defaultEnabled: true,
  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    // runner.ts still injects the old narrow list when the caller did not choose keywords; do not
    // mistake that inherited legacy default for an explicit merchant override.
    const isLegacyRunnerDefault = ctx.keywords.length === LEGACY_RUNNER_KEYWORDS.length
      && ctx.keywords.every((keyword, index) => keyword === LEGACY_RUNNER_KEYWORDS[index]);
    const keywordSource = ctx.keywords.length === 0 || isLegacyRunnerDefault ? DEFAULT_KEYWORDS : ctx.keywords;
    const keywords = keywordSource.slice(0, DEFAULT_KEYWORDS.length);
    const primary = await attemptOrigin(BUSCAPE_ORIGIN, ctx, keywords);

    if (primary.items.length > 0) {
      const degraded = primary.fetches.some(f => f.blockedReason || f.error);
      return {
        status: degraded ? 'partial' : 'ok',
        reason: primary.blockedReason ? `partial_block:${primary.blockedReason}` : undefined,
        httpStatus: primary.httpStatus,
        items: primary.items,
        meta: {
          endpoint: `${BUSCAPE_ORIGIN}/search?q=`,
          fallbackUsed: null,
          returned: primary.items.length,
          fetches: primary.fetches,
        },
      };
    }

    const fallback = await attemptOrigin(ZOOM_ORIGIN, ctx, keywords);
    if (fallback.items.length > 0) {
      return {
        status: 'partial',
        reason: primary.blockedReason
          ? `buscape_blocked:${primary.blockedReason};zoom_fallback`
          : 'buscape_empty;zoom_fallback',
        httpStatus: fallback.httpStatus,
        items: fallback.items,
        meta: {
          endpoint: `${ZOOM_ORIGIN}/search?q=`,
          fallbackUsed: 'zoom',
          returned: fallback.items.length,
          primaryFetches: primary.fetches,
          fetches: fallback.fetches,
        },
      };
    }

    if (primary.blockedReason || fallback.blockedReason) {
      return {
        status: 'blocked',
        reason: primary.blockedReason ?? fallback.blockedReason ?? 'blocked',
        httpStatus: primary.httpStatus ?? fallback.httpStatus,
        meta: {
          endpoint: `${BUSCAPE_ORIGIN}/search?q=`,
          fallbackUsed: 'zoom',
          primaryFetches: primary.fetches,
          fetches: fallback.fetches,
        },
      };
    }

    return {
      status: 'partial',
      reason: 'no_products_parsed',
      httpStatus: primary.httpStatus ?? fallback.httpStatus,
      meta: {
        endpoint: `${BUSCAPE_ORIGIN}/search?q=`,
        fallbackUsed: 'zoom',
        primaryFetches: primary.fetches,
        fetches: fallback.fetches,
      },
    };
  },
};
