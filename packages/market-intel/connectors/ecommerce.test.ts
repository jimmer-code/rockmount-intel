// Offline unit tests for the Brazilian e-commerce public_web connectors.
// Fixtures model the live SSR payloads observed on 2026-12-04 (Mercado Livre trends page, Amazon BR bestsellers,
// Buscapé/Zoom product grid), including the CAPTCHA/WAF shapes that must degrade to status 'blocked'.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AMAZON_BR_CATEGORIES, amazonBrConnector, parseAmazonBestSellers, parseBrlPrice as parseAmazonPrice } from './amazon-br.ts';
import { buscapeConnector, parseBuscapeSearchHtml, parseBrlPrice as parseBuscapePrice } from './buscape.ts';
import { mercadoLivreConnector, parseMercadoLivreTrends } from './mercadolivre.ts';
import type { ConnectorContext, HttpClient, HttpResponse } from '../types.ts';

interface Route {
  match: string;
  status?: number;
  body: string;
  headers?: Record<string, string>;
}

function fakeClient(routes: Route[]): HttpClient {
  const resolve = (url: string): Route => {
    const hit = routes.find(r => url.includes(r.match));
    if (hit) return hit;
    return { match: url, status: 404, body: 'not found' };
  };
  const client: HttpClient = {
    async request(url: string): Promise<HttpResponse> {
      const r = resolve(url);
      const status = r.status ?? 200;
      return { url, status, ok: status >= 200 && status < 300, headers: r.headers ?? {}, text: r.body };
    },
    async getText(url: string): Promise<HttpResponse> {
      return client.request(url);
    },
    async getJson<T = unknown>(url: string) {
      const res = await client.request(url);
      let data: T | null = null;
      try {
        data = JSON.parse(res.text) as T;
      } catch {
        data = null;
      }
      return { status: res.status, ok: res.ok && data !== null, data, text: res.text, headers: res.headers };
    },
  };
  return client;
}

function ctxWith(http: HttpClient, over: Partial<ConnectorContext> = {}): ConnectorContext {
  return {
    http,
    now: () => new Date('2026-12-04T12:00:00Z'),
    snapshotDate: '2026-12-04',
    limit: 10,
    keywords: ['air fryer', 'serum facial'],
    ceps: [],
    ...over,
  };
}

// ---------- Mercado Livre ----------

function mlHtml(pageProps: Record<string, unknown>): string {
  const payload = JSON.stringify({ appProps: { pageProps: { siteId: 'MLB', ...pageProps } } });
  return `<!DOCTYPE html><html><body><div id="root-app"></div>
<script id="__NORDIC_RENDERING_CTX__" nonce="abc">window._n.ctx.r=${payload};</script>
<script id="__NORDIC_CORE_CTX__">window._n.ctx.c={};</script></body></html>`;
}

const ML_TREND_FIXTURE = mlHtml({
  increasedSearchGrowthTrends: {
    trends: [
      { keyword: 'consola playstation 5 sony slim standard 1tb bueno', url: 'https://lista.mercadolivre.com.br/consola-playstation-5-sony-slim-standard-1tb-bueno', category_id: 'ROOT', site_id: 'MLB', filter_result: 284.79, trend_type: 'INCREASED_SEARCH_GROWTH' },
      { keyword: 'ofertas', url: 'https://lista.mercadolivre.com.br/ofertas', category_id: 'ROOT', site_id: 'MLB', filter_result: 1502.4, trend_type: 'INCREASED_SEARCH_GROWTH' },
    ],
  },
  higherRevenueTrends: {
    trends: [
      { keyword: 'starlink mini', url: 'https://lista.mercadolivre.com.br/starlink-mini', category_id: 'ROOT', site_id: 'MLB', filter_result: 427805.43, trend_type: 'HIGHER_REVENUE' },
      { keyword: 'ofertas', url: 'https://lista.mercadolivre.com.br/ofertas', category_id: 'ROOT', site_id: 'MLB', filter_result: 99, trend_type: 'HIGHER_REVENUE' },
    ],
  },
  shortTailTrends: {
    trends: [
      { keyword: 'notebook', url: 'https://lista.mercadolivre.com.br/notebook', category_id: 'MLB1652', site_id: 'MLB', filter_result: 2284925, trend_type: 'SHORT_TAIL' },
    ],
  },
  featuredTrends: { trends: [] },
});

describe('mercadoLivreConnector', () => {
  it('parses the Nordic SSR trend payload and deduplicates repeated keywords', () => {
    const trends = parseMercadoLivreTrends(ML_TREND_FIXTURE);
    assert.deepEqual(trends.map(t => t.keyword), [
      'consola playstation 5 sony slim standard 1tb bueno',
      'ofertas',
      'starlink mini',
      'notebook',
    ]);
    assert.equal(trends[0]?.trendType, 'INCREASED_SEARCH_GROWTH');
    assert.equal(trends[2]?.filterResult, 427805.43);
    assert.equal(trends[3]?.categoryId, 'MLB1652');
  });

  it('emits ranked rising_query signals with the platform metric preserved', async () => {
    const out = await mercadoLivreConnector.collect(ctxWith(fakeClient([
      { match: 'tendencias.mercadolivre.com.br', body: ML_TREND_FIXTURE },
    ])));
    assert.equal(out.status, 'ok');
    assert.equal(out.httpStatus, 200);
    assert.equal(out.signals?.length, 4);
    const first = out.signals?.[0];
    assert.equal(first?.source, 'mercadolivre');
    assert.equal(first?.signalType, 'rising_query');
    assert.equal(first?.title, 'consola playstation 5 sony slim standard 1tb bueno');
    assert.equal(first?.score, 100);
    assert.equal(first?.volume, 284.79);
    assert.equal(first?.extra?.['trendType'], 'INCREASED_SEARCH_GROWTH');
    assert.equal(out.meta?.['returned'], 4);
  });

  it('respects the row limit', async () => {
    const out = await mercadoLivreConnector.collect(ctxWith(
      fakeClient([{ match: 'tendencias.mercadolivre.com.br', body: ML_TREND_FIXTURE }]),
      { limit: 2 },
    ));
    assert.equal(out.signals?.length, 2);
  });

  it('returns blocked on a Cloudflare challenge instead of parsing or bypassing it', async () => {
    const out = await mercadoLivreConnector.collect(ctxWith(fakeClient([
      { match: 'tendencias.mercadolivre.com.br', status: 403, body: '<html><title>Just a moment...</title><div class="cf-turnstile"></div></html>' },
    ])));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'cloudflare_challenge');
    assert.equal(out.httpStatus, 403);
  });

  it('returns partial when the HTML is served but the trend payload is missing', async () => {
    const out = await mercadoLivreConnector.collect(ctxWith(fakeClient([
      { match: 'tendencias.mercadolivre.com.br', body: '<html><body>maintenance</body></html>' },
    ])));
    assert.equal(out.status, 'partial');
    assert.equal(out.reason, 'trend_payload_not_found');
  });
});

// ---------- Amazon BR ----------

const AMAZON_FIXTURE = `<html><body><div id="gridItemRoot" class="a-column"><div id="p13n-asin-index-0" data-asin="B07H113TPQ">
<span class="zg-bdg-text">#1</span>
<div class="p13n-sc-uncoverable-faceout"><a href="/Paris-Extraordinario/dp/B07H113TPQ/ref=zg_bs_1"><img alt="L&#x27;Oréal" /></a>
<div class="_cDEzb_p13n-sc-css-line-clamp-3_g3dy1">L&#x27;Oréal Paris Elseve Óleo Extraordinário, 100ml</div>
<span class="_cDEzb_p13n-sc-price_3mJ9Z">R$&nbsp;35,90</span></div></div></div>
<div id="gridItemRoot" class="a-column"><div id="p13n-asin-index-1" data-asin="B08PPKQTFB">
<span class="zg-bdg-text">#2</span>
<div class="p13n-sc-uncoverable-faceout"><a href="/Danos-Vorazes/dp/B08PPKQTFB/ref=zg_bs_2"><img alt="Danos Vorazes" /></a>
<div class="_cDEzb_p13n-sc-css-line-clamp-3_g3dy1">Danos Vorazes Leave-in 200ml, Lola Cosmetics</div>
<span class="_cDEzb_p13n-sc-price_3mJ9Z">R$ 1.249,00</span></div></div></div>
<div id="gridItemRoot" class="a-column"><div data-asin="B07SBXMSGB"><span class="zg-bdg-text">#3</span>
<div class="_cDEzb_p13n-sc-css-line-clamp-3_g3dy1">Argan Óleo Reparador 50ml</div></div></div>
</body></html>`;

function amazonAllCategoryRoutes(body = AMAZON_FIXTURE): Route[] {
  return AMAZON_BR_CATEGORIES.map(category => ({ match: `/bestsellers/${category.key}`, body }));
}

function countBy<T>(values: T[], keyOf: (value: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(keyOf(value), (counts.get(keyOf(value)) ?? 0) + 1);
  return counts;
}

describe('amazonBrConnector', () => {
  it('parses ASIN, rank badge, entities, NBSP prices and canonical URLs', () => {
    const products = parseAmazonBestSellers(AMAZON_FIXTURE, 10);
    assert.equal(products.length, 3);
    assert.deepEqual(products[0], {
      asin: 'B07H113TPQ',
      title: "L'Oréal Paris Elseve Óleo Extraordinário, 100ml",
      priceBrl: 35.9,
      rank: 1,
      url: 'https://www.amazon.com.br/dp/B07H113TPQ',
    });
    assert.equal(products[1]?.priceBrl, 1249);
    assert.equal(products[2]?.priceBrl, null);
  });

  it('parses Brazilian price formats', () => {
    assert.equal(parseAmazonPrice('R$ 1.299,00'), 1299);
    assert.equal(parseAmazonPrice('R$\u00a035,90'), 35.9);
    assert.equal(parseAmazonPrice('sem preço'), null);
  });

  it('spreads limit 10 evenly across all core Amazon BR categories', async () => {
    const http = fakeClient(amazonAllCategoryRoutes());
    const out = await amazonBrConnector.collect(ctxWith(http, { limit: 10 }));
    assert.equal(out.status, 'ok');
    assert.equal(out.items?.length, 10);
    assert.equal(out.httpStatus, 200);
    assert.equal(out.items?.[0]?.source, 'amazon_br');
    assert.equal(out.items?.[0]?.itemType, 'product');
    assert.equal(out.items?.[0]?.category, 'Beleza');
    assert.equal(out.items?.[0]?.priceBrl, 35.9);

    const counts = countBy(out.items ?? [], item => String(item.extra?.['categoryKey']));
    assert.deepEqual([...counts.keys()].sort(), [...AMAZON_BR_CATEGORIES.map(c => c.key)].sort());
    assert.equal(counts.get('beauty'), 2);
    for (const key of ['kitchen', 'electronics', 'home', 'hpc', 'fashion', 'sports', 'automotive', 'toys']) {
      assert.equal(counts.get(key), 1, `${key} receives one row`);
    }
  });

  it('keeps limit 25 balanced instead of saturating the first category', async () => {
    const http = fakeClient(amazonAllCategoryRoutes());
    const out = await amazonBrConnector.collect(ctxWith(http, { limit: 25 }));
    assert.equal(out.status, 'ok');
    assert.equal(out.items?.length, 25);
    const counts = countBy(out.items ?? [], item => String(item.extra?.['categoryKey']));
    assert.equal(counts.size, 9);
    const values = [...counts.values()];
    assert.ok(Math.max(...values) - Math.min(...values) <= 1);
    assert.equal(counts.get('beauty'), 3);
    assert.equal(counts.get('toys'), 2);
  });

  it('returns blocked when every category shows the Amazon CAPTCHA page', async () => {
    const captcha = '<html><body>Enter the characters you see below</body></html>';
    const http = fakeClient([
      { match: '/bestsellers/beauty', body: captcha },
      { match: '/bestsellers/kitchen', body: captcha },
      { match: '/bestsellers/electronics', body: captcha },
    ]);
    const out = await amazonBrConnector.collect(ctxWith(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'amazon_captcha');
  });

  it('returns partial when one category is degraded but others return rows', async () => {
    const http = fakeClient([
      { match: '/bestsellers/kitchen', status: 503, body: 'Service Unavailable' },
      ...AMAZON_BR_CATEGORIES.filter(category => category.key !== 'kitchen').map(category => ({ match: `/bestsellers/${category.key}`, body: AMAZON_FIXTURE })),
    ]);
    const out = await amazonBrConnector.collect(ctxWith(http, { limit: 6 }));
    assert.equal(out.status, 'partial');
    assert.ok((out.items?.length ?? 0) >= 3);
    assert.match(out.reason ?? '', /http_503|partial/);
  });
});

// ---------- Buscapé / Zoom ----------

const BUSCAPE_FIXTURE = `<html><body><div class="Hits_Wrapper__iA3rM" data-testid="hits">
<div class="Hits_ProductCard__Bonl_" id="12552109"><article data-testid="product-card">
<a class="ClickableArea_OrqProductCard_ClickableArea__jkrb3" href="/fritadeira/fritadeira-eletrica-air-fryer-digital-6-5-litros-1700w-lumi?_lc=88&amp;searchterm=air%20fryer" data-testid="product-card::card">
<div class="BestOfferMerchant_OrqProductCard_BestOfferMerchant__GByb1" aria-label="Menor preço"><span>Via Magazine Luiza</span></div>
<div data-testid="product-card::price" class="Price_OrqProductCard_Price__TNBZB"><strong>R$ 519,00</strong></div>
<h2 id="product-card-12552109::name" data-testid="product-card::name">Fritadeira Eletrica Air Fryer Digital 6.5 Litros 1700w Lumi</h2>
</a></article></div>
<div class="Hits_ProductCard__Bonl_" id="13993517"><article data-testid="product-card">
<a class="ClickableArea_OrqProductCard_ClickableArea__jkrb3" href="/fritadeira/philco-oven-air-fryer?_lc=88" data-testid="product-card::card">
<div class="BestOfferMerchant_OrqProductCard_BestOfferMerchant__GByb1"><span>Via Casas Bahia</span></div>
<div data-testid="product-card::price"><strong>R$ 1.299,00</strong></div>
<h2 id="product-card-13993517::name" data-testid="product-card::name">Fritadeira Elétrica Sem óleo Oven Air Fryer Philco</h2>
</a></article></div>
</div></body></html>`;

function buscapeFixtureFor(keyword: string, startId: number, count = 5): string {
  const cards = Array.from({ length: count }, (_, index) => {
    const id = startId + index;
    const title = index === 0 ? `Kit 2 unidades ${keyword}` : `${keyword} produto ${index + 1}`;
    return `<div class="Hits_ProductCard__Bonl_" id="${id}"><article data-testid="product-card">
<a href="/oferta/${keyword.replace(/\s+/g, '-')}-${id}" data-testid="product-card::card">
<div class="BestOfferMerchant_OrqProductCard_BestOfferMerchant__GByb1"><span>Via Loja ${index + 1}</span></div>
<div data-testid="product-card::price"><strong>R$ ${100 + index},00</strong></div>
<h2 id="product-card-${id}::name" data-testid="product-card::name">${title}</h2>
</a></article></div>`;
  });
  return `<html><body><div class="Hits_Wrapper__iA3rM">${cards.join('\n')}</div></body></html>`;
}

function buscapeDynamicHttp(): HttpClient {
  const respond = async (url: string): Promise<HttpResponse> => {
    const keyword = new URL(url).searchParams.get('q') ?? 'sem palavra';
    let hash = 0;
    for (const ch of keyword) hash = (hash * 31 + ch.charCodeAt(0)) % 40_000;
    return { url, status: 200, ok: true, headers: {}, text: buscapeFixtureFor(keyword, 100_000 + hash * 10) };
  };
  const client: HttpClient = {
    async request(url: string) { return respond(url); },
    async getText(url: string) { return respond(url); },
    async getJson<T = unknown>(url: string) {
      const res = await respond(url);
      return { status: res.status, ok: false, data: null as T | null, text: res.text, headers: res.headers };
    },
  };
  return client;
}

describe('buscapeConnector', () => {
  it('parses product id, title, price, merchant, category and absolute URL', () => {
    const products = parseBuscapeSearchHtml(BUSCAPE_FIXTURE, 'https://www.buscape.com.br', 'air fryer', 10);
    assert.equal(products.length, 2);
    assert.deepEqual(products[0], {
      productId: '12552109',
      title: 'Fritadeira Eletrica Air Fryer Digital 6.5 Litros 1700w Lumi',
      priceBrl: 519,
      url: 'https://www.buscape.com.br/fritadeira/fritadeira-eletrica-air-fryer-digital-6-5-litros-1700w-lumi?_lc=88&searchterm=air%20fryer',
      merchant: 'Magazine Luiza',
      category: 'fritadeira',
    });
    assert.equal(products[1]?.priceBrl, 1299);
    assert.equal(products[1]?.merchant, 'Casas Bahia');
  });

  it('parses Brazilian price formats', () => {
    assert.equal(parseBuscapePrice('R$ 1.299,00'), 1299);
    assert.equal(parseBuscapePrice('R$ 519,00'), 519);
    assert.equal(parseBuscapePrice('Consulte'), null);
  });

  it('collects street-price rows from Buscapé search pages', async () => {
    const http = fakeClient([{ match: 'buscape.com.br/search', body: BUSCAPE_FIXTURE }]);
    const out = await buscapeConnector.collect(ctxWith(http, { limit: 4 }));
    assert.equal(out.status, 'ok');
    assert.equal(out.httpStatus, 200);
    assert.equal(out.items?.length, 2);
    assert.equal(out.items?.[0]?.source, 'buscape');
    assert.equal(out.items?.[0]?.priceBrl, 519);
    assert.equal(out.items?.[0]?.extra?.['merchant'], 'Magazine Luiza');
    assert.equal(out.meta?.['fallbackUsed'], null);
  });

  it('spreads the default multi-vertical keywords evenly and tags kits', async () => {
    const out = await buscapeConnector.collect(ctxWith(buscapeDynamicHttp(), {
      limit: 25,
      keywords: ['skincare', 'serum facial', 'protetor solar', 'air fryer', 'fone bluetooth'],
    }));
    assert.equal(out.status, 'ok');
    assert.equal(out.items?.length, 25);
    const counts = countBy(out.items ?? [], item => String(item.extra?.['keyword']));
    const expectedKeywords = [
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
    assert.deepEqual([...counts.keys()].sort(), expectedKeywords.sort());
    const values = [...counts.values()];
    assert.ok(Math.max(...values) - Math.min(...values) <= 1);
    assert.equal(counts.get('serum vitamina c'), 3);
    assert.equal(counts.get('escova secadora'), 2);

    assert.equal((out.items ?? []).find(item => item.extra?.['keyword'] === 'air fryer')?.extra?.['isKit'], true);
    assert.equal((out.items ?? []).find(item => item.extra?.['keyword'] === 'mochila impermeavel')?.extra?.['isKit'], true);
  });

  it('honors an explicit keyword override with a per-keyword quota', async () => {
    const out = await buscapeConnector.collect(ctxWith(buscapeDynamicHttp(), { limit: 6, keywords: ['air fryer', 'serum facial'] }));
    assert.equal(out.status, 'ok');
    assert.equal(out.items?.length, 6);
    const counts = countBy(out.items ?? [], item => String(item.extra?.['keyword']));
    assert.equal(counts.get('air fryer'), 3);
    assert.equal(counts.get('serum facial'), 3);
  });

  it('marks multi-packs but not single items as kits', async () => {
    const html = buscapeFixtureFor('agua termica', 910000, 2)
      .replace('agua termica produto 2', 'Garrafa térmica individual 750ml');
    const products = parseBuscapeSearchHtml(html, 'https://www.buscape.com.br', 'agua termica', 2);
    const out = await buscapeConnector.collect(ctxWith(fakeClient([{ match: 'buscape.com.br/search', body: html }]), {
      limit: 2,
      keywords: ['agua termica'],
    }));
    assert.equal(products.length, 2);
    assert.equal(out.items?.[0]?.extra?.['isKit'], true);
    assert.equal(out.items?.[1]?.extra?.['isKit'], false);
  });

  it('falls back to Zoom when Buscapé is WAF-gated', async () => {
    const http = fakeClient([
      { match: 'buscape.com.br/search', status: 403, body: '<html>Access denied. Reference #18</html>' },
      { match: 'zoom.com.br/search', body: BUSCAPE_FIXTURE },
    ]);
    const out = await buscapeConnector.collect(ctxWith(http));
    assert.equal(out.status, 'partial');
    assert.match(out.reason ?? '', /buscape_blocked:waf_access_denied;zoom_fallback/);
    assert.equal(out.meta?.['fallbackUsed'], 'zoom');
    assert.equal(out.items?.length, 2);
  });

  it('returns blocked when both Buscapé and Zoom are gated', async () => {
    const http = fakeClient([
      { match: 'buscape.com.br/search', status: 403, body: 'Access denied. Reference #18' },
      { match: 'zoom.com.br/search', status: 429, body: 'Too Many Requests' },
    ]);
    const out = await buscapeConnector.collect(ctxWith(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'waf_access_denied');
    assert.equal(out.httpStatus, 403);
  });
});
