// Amazon Brazil bestsellers connector (public_web).
// Reads the server-rendered /gp/bestsellers/<category> grid. Each product cell carries data-asin, a #rank badge,
// a line-clamped title and a BRL price, so no browser, cookie, or auth is needed.
// If Amazon answers with a CAPTCHA / robot wall, we report status 'blocked' and never attempt to solve it.
import { detectBlock } from '../http.ts';
import type { ConnectorContext, ConnectorOutput, MarketConnector, MarketItemInput } from '../types.ts';

const ORIGIN = 'https://www.amazon.com.br';

export interface AmazonBestsellerCategory {
  key: string;
  label: string;
}

export const AMAZON_BR_CATEGORIES: readonly AmazonBestsellerCategory[] = [
  { key: 'beauty', label: 'Beleza' },
  { key: 'kitchen', label: 'Casa e Cozinha' },
  { key: 'electronics', label: 'Eletrônicos' },
  { key: 'home', label: 'Casa' },
  { key: 'hpc', label: 'Saúde e Cuidados Pessoais' },
  { key: 'fashion', label: 'Moda' },
  { key: 'sports', label: 'Esportes' },
  { key: 'automotive', label: 'Automotivo' },
  { key: 'toys', label: 'Brinquedos' },
];

export interface AmazonProduct {
  asin: string;
  title: string;
  priceBrl: number | null;
  rank: number;
  url: string;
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

// "R$ 1.299,00" / "R$ 35,90" / "R$\u00a035,90" -> number. Brazilian grouping: '.' thousands, ',' decimals.
export function parseBrlPrice(raw: string): number | null {
  const normalized = raw.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
  const match = /R\$\s*([\d.]+)(?:,(\d{1,2}))?/.exec(normalized);
  if (!match) return null;
  const whole = (match[1] ?? '').replace(/\./g, '');
  const cents = match[2] ?? '00';
  const value = Number(`${whole}.${cents}`);
  return Number.isFinite(value) ? value : null;
}

// Splits the grid by product cell so rank/title/price cannot leak across neighbouring cards.
export function parseAmazonBestSellers(html: string, limit: number): AmazonProduct[] {
  const cells = html.split('<div id="gridItemRoot"').slice(1);
  const products: AmazonProduct[] = [];
  for (const cell of cells) {
    if (products.length >= limit) break;
    const asin = /data-asin="([A-Z0-9]{10})"/.exec(cell)?.[1] ?? null;
    if (!asin) continue;
    const titleMatch = /class="[^"]*p13n-sc-css-line-clamp-\d[^"]*">([\s\S]*?)<\/div>/.exec(cell);
    const altMatch = /alt="([^"]+)"/.exec(cell);
    const title = textOf(titleMatch?.[1] ?? altMatch?.[1] ?? '');
    if (!title) continue;
    const rankBadge = /class="zg-bdg-text">#(\d+)</.exec(cell)?.[1];
    const rank = rankBadge ? Number(rankBadge) : products.length + 1;
    const priceMatch = /class="[^"]*p13n-sc-price[^"]*">([\s\S]*?)<\/(?:span|div)>/.exec(cell);
    const priceBrl = priceMatch ? parseBrlPrice(textOf(priceMatch[1] ?? '')) : null;
    products.push({
      asin,
      title,
      priceBrl,
      rank: Number.isFinite(rank) && rank > 0 ? rank : products.length + 1,
      url: `${ORIGIN}/dp/${asin}`,
    });
  }
  return products;
}

interface CategoryFetch {
  key: string;
  label: string;
  httpStatus: number;
  blockedReason?: string;
  found: number;
  error?: string;
}

export const amazonBrConnector: MarketConnector = {
  id: 'amazon_br',
  label: 'Amazon Brasil (mais vendidos)',
  tier: 'public_web',
  defaultEnabled: true,
  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const items: MarketItemInput[] = [];
    const fetches: CategoryFetch[] = [];
    let firstHttpStatus: number | undefined;
    let blockedReason: string | undefined;
    let blockedHttpStatus: number | undefined;

    const baseQuota = Math.floor(ctx.limit / AMAZON_BR_CATEGORIES.length);
    const quotaRemainder = ctx.limit % AMAZON_BR_CATEGORIES.length;

    for (const [categoryIndex, category] of AMAZON_BR_CATEGORIES.entries()) {
      if (items.length >= ctx.limit) break;
      const categoryQuota = baseQuota + (categoryIndex < quotaRemainder ? 1 : 0);
      if (categoryQuota <= 0) continue;
      const url = `${ORIGIN}/gp/bestsellers/${category.key}`;
      const res = await ctx.http.getText(url, { headers: { accept: 'text/html,application/xhtml+xml' } });
      firstHttpStatus ??= res.status;

      const blocked = detectBlock(res.status, res.text, res.headers);
      if (blocked.blocked) {
        blockedReason ??= blocked.reason ?? 'blocked';
        blockedHttpStatus ??= res.status;
        fetches.push({ key: category.key, label: category.label, httpStatus: res.status, blockedReason: blocked.reason, found: 0 });
        continue;
      }
      if (!res.ok) {
        fetches.push({ key: category.key, label: category.label, httpStatus: res.status, found: 0, error: `http_${res.status}` });
        continue;
      }

      const remaining = Math.min(categoryQuota, ctx.limit - items.length);
      const products = parseAmazonBestSellers(res.text, remaining);
      for (const [position, product] of products.entries()) {
        items.push({
          source: 'amazon_br',
          itemType: 'product',
          externalId: product.asin,
          title: product.title,
          category: category.label,
          url: product.url,
          region: 'BR',
          rank: product.rank,
          priceBrl: product.priceBrl,
          extra: { categoryKey: category.key, position: position + 1 },
        });
      }
      fetches.push({ key: category.key, label: category.label, httpStatus: res.status, found: products.length });
    }

    if (items.length === 0) {
      if (blockedReason) {
        return {
          status: 'blocked',
          reason: blockedReason,
          httpStatus: blockedHttpStatus ?? firstHttpStatus,
          meta: { endpoint: `${ORIGIN}/gp/bestsellers`, fetches },
        };
      }
      return {
        status: 'partial',
        reason: 'no_products_parsed',
        httpStatus: firstHttpStatus,
        meta: { endpoint: `${ORIGIN}/gp/bestsellers`, fetches },
      };
    }

    const degraded = fetches.some(f => f.blockedReason || f.error);
    return {
      status: degraded ? 'partial' : 'ok',
      reason: blockedReason ? `partial_block:${blockedReason}` : degraded ? 'partial_categories_failed' : undefined,
      httpStatus: firstHttpStatus,
      items,
      meta: {
        endpoint: `${ORIGIN}/gp/bestsellers`,
        returned: items.length,
        fetches,
      },
    };
  },
};
