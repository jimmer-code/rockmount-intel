import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConnectorContext, HttpClient, HttpRequestOptions, HttpResponse } from '../types.ts';
import {
  detectShopeeBlock,
  parseCategoryTree,
  parseSearchHintSignals,
  parseSearchItems,
  shopeeBrConnector,
} from './shopee-br.ts';

interface MockReply {
  status?: number;
  body: string;
  headers?: Record<string, string>;
  finalUrl?: string;
}

class MockHttpClient implements HttpClient {
  readonly requestedUrls: string[] = [];
  private readonly responder: (url: string) => MockReply;

  constructor(responder: (url: string) => MockReply) {
    this.responder = responder;
  }

  async request(url: string, _opts?: HttpRequestOptions): Promise<HttpResponse> {
    this.requestedUrls.push(url);
    const reply = this.responder(url);
    const status = reply.status ?? 200;
    return {
      url: reply.finalUrl ?? url,
      status,
      ok: status >= 200 && status < 300,
      headers: reply.headers ?? { 'content-type': 'application/json' },
      text: reply.body,
    };
  }

  async getJson<T = unknown>(url: string, opts?: HttpRequestOptions): Promise<{ status: number; ok: boolean; data: T | null; text: string; headers: Record<string, string> }> {
    const res = await this.request(url, opts);
    let data: T | null = null;
    try {
      data = JSON.parse(res.text) as T;
    } catch {
      data = null;
    }
    return { status: res.status, ok: res.ok && data !== null, data, text: res.text, headers: res.headers };
  }

  async getText(url: string, opts?: HttpRequestOptions): Promise<HttpResponse> {
    return this.request(url, opts);
  }
}

const CATEGORY_TREE = {
  data: {
    category_list: [
      {
        catid: 100,
        parent_catid: 0,
        name: 'Beauty',
        display_name: 'Beleza',
        level: 1,
        children: [
          { catid: 101, parent_catid: 100, name: 'Skincare', display_name: 'Cuidados com a Pele', level: 2, children: null },
        ],
      },
    ],
  },
};

const SEARCH_HINT = {
  keywords: [
    {
      keyword: 'skin care',
      position: 1,
      catid: 101,
      cat_display_name: '',
      record_type: 0,
      search_info: JSON.stringify({ rank_merged_score: 0.6864 }),
    },
    { keyword: 'skin care kit completo', position: 2, catid: 0, cat_display_name: '', record_type: 0 },
  ],
};

const SEARCH_SUGGESTION = {
  data: {
    queries: [
      {
        text: 'Fone Sem Fio Bluetooth Original',
        item_ids: [58270714391],
        shop_ids: [1625647300],
        search_info: JSON.stringify({ rank_score: 0.0051 }),
      },
    ],
  },
};

const SEARCH_ITEMS = {
  items: [
    {
      item_basic: {
        itemid: 987654321,
        shopid: 555777,
        name: 'Sérum Facial Vitamina C 30ml',
        catid: 101,
        price_min: 5_990_000,
        historical_sold: 128,
        image: 'br-image',
      },
    },
  ],
};

function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

function successResponder(url: string): MockReply {
  if (url.includes('get_category_tree')) return { body: jsonBody(CATEGORY_TREE) };
  if (url.includes('search_hint')) return { body: jsonBody(SEARCH_HINT) };
  if (url.includes('search_suggestion')) return { body: jsonBody(SEARCH_SUGGESTION) };
  if (url.includes('search_items')) return { body: jsonBody(SEARCH_ITEMS) };
  throw new Error(`unexpected_url:${url}`);
}

function ctx(http: HttpClient, overrides: Partial<ConnectorContext> = {}): ConnectorContext {
  return {
    http,
    now: () => new Date('2026-12-04T12:00:00Z'),
    snapshotDate: '2026-12-04',
    limit: 10,
    keywords: ['skincare'],
    ceps: [],
    ...overrides,
  };
}

describe('shopeeBrConnector offline parsing', () => {
  it('parses category trees recursively and maps hint categories', () => {
    const categories = parseCategoryTree(CATEGORY_TREE);
    assert.equal(categories.length, 2);
    assert.equal(categories[1]?.displayName, 'Cuidados com a Pele');

    const byId = new Map(categories.map(c => [c.catid, c.displayName]));
    const signals = parseSearchHintSignals(SEARCH_HINT, 'skincare', byId);
    assert.equal(signals.length, 2);
    assert.equal(signals[0]?.source, 'shopee_br');
    assert.equal(signals[0]?.signalType, 'rising_query');
    assert.equal(signals[0]?.category, 'Cuidados com a Pele');
    assert.equal(signals[0]?.score, 100);
    assert.equal(signals[0]?.extra?.['modelRankScore'], 0.6864);
  });

  it('parses clean public search_items product rows with Shopee price scaling', () => {
    const categories = parseCategoryTree(CATEGORY_TREE);
    const byId = new Map(categories.map(c => [c.catid, c.displayName]));
    const items = parseSearchItems(SEARCH_ITEMS, 'skincare', byId);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.itemType, 'product');
    assert.equal(items[0]?.externalId, '987654321');
    assert.equal(items[0]?.priceBrl, 59.9);
    assert.equal(items[0]?.category, 'Cuidados com a Pele');
    assert.equal(items[0]?.url, 'https://shopee.com.br/product/555777/987654321');
    assert.equal(items[0]?.metricValue, 128);
    assert.equal(items[0]?.rank, 1);
  });

  it('collects hints, trending suggestions, and products when public endpoints return clean JSON', async () => {
    const http = new MockHttpClient(successResponder);
    const out = await shopeeBrConnector.collect(ctx(http));

    assert.equal(out.status, 'ok');
    assert.equal(out.items?.length, 1);
    assert.equal(out.items?.[0]?.priceBrl, 59.9);
    assert.ok((out.signals?.length ?? 0) >= 3);
    assert.ok(out.signals?.some(s => s.signalKey.startsWith('hint:skincare:skin-care')));
    assert.ok(out.signals?.some(s => s.signalKey.startsWith('trending:fone-sem-fio-bluetooth-original')));
    assert.ok(http.requestedUrls.some(u => u.includes('/api/v4/search/search_items?')));
    assert.ok(!http.requestedUrls.some(u => u.includes('af-ac-enc') || u.includes('captcha')));
  });

  it('returns blocked cleanly on Shopee anti-bot error 90309999 without hiding collected public signals', async () => {
    const http = new MockHttpClient(url => {
      if (url.includes('search_items')) {
        return {
          status: 403,
          body: jsonBody({ is_login: false, action_type: 2, error: 90309999, redirect_to_error_page: true }),
        };
      }
      return successResponder(url);
    });
    const out = await shopeeBrConnector.collect(ctx(http));

    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'shopee_antibot_90309999');
    assert.equal(out.httpStatus, 403);
    assert.equal(out.items?.length, 0);
    assert.ok((out.signals?.length ?? 0) > 0);
    const endpoints = out.meta?.['endpoints'];
    assert.ok(Array.isArray(endpoints));
    assert.ok(endpoints.some(e => typeof e === 'object' && e !== null && (e as Record<string, unknown>)['blockReason'] === 'shopee_antibot_90309999'));
  });

  it('detects CAPTCHA/WAF pages and login redirects without bypass attempts', () => {
    assert.equal(
      detectShopeeBlock(403, '<html>cf-turnstile Just a moment...</html>', { 'cf-mitigated': 'challenge' }),
      'cloudflare_challenge',
    );
    assert.equal(
      detectShopeeBlock(200, '<html>verification</html>', {}, null, 'https://shopee.com.br/verify/traffic?x=1'),
      'login_or_verification_redirect',
    );
    assert.equal(detectShopeeBlock(200, '{"keywords":[]}'), null);
  });

  it('returns partial rather than throwing when a non-core endpoint is malformed', async () => {
    const http = new MockHttpClient(url => {
      if (url.includes('search_suggestion')) return { body: '<html>not json</html>' };
      return successResponder(url);
    });
    const out = await shopeeBrConnector.collect(ctx(http));
    assert.equal(out.status, 'partial');
    assert.match(out.reason ?? '', /search_suggestion/);
    assert.equal(out.items?.length, 1);
  });
});
