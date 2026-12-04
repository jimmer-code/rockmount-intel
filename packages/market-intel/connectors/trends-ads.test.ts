import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { googleTrendsBrConnector, parseApproxTraffic, parseTrendsRss } from './google-trends.ts';
import { metaAdLibraryConnector } from './meta-ads.ts';
import { tiktokCreativeCenterConnector } from './tiktok-cc.ts';
import type {
  ConnectorContext,
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../types.ts';

interface FakeResponse {
  match: (url: string) => boolean;
  status: number;
  text: string;
  headers?: Record<string, string>;
}

class FakeHttpClient implements HttpClient {
  readonly calls: string[] = [];
  private readonly responses: FakeResponse[];

  constructor(responses: FakeResponse[]) {
    this.responses = responses;
  }

  private resolve(url: string): FakeResponse {
    const hit = this.responses.find(r => r.match(url));
    if (!hit) throw new Error(`unexpected_request:${url}`);
    return hit;
  }

  async request(url: string, _opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    this.calls.push(url);
    const hit = this.resolve(url);
    return {
      url,
      status: hit.status,
      ok: hit.status >= 200 && hit.status < 300,
      headers: hit.headers ?? { 'content-type': 'text/plain' },
      text: hit.text,
    };
  }

  async getText(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    return this.request(url, opts);
  }

  async getJson<T = unknown>(
    url: string,
    opts: HttpRequestOptions = {},
  ): Promise<{ status: number; ok: boolean; data: T | null; text: string; headers: Record<string, string> }> {
    const res = await this.request(url, opts);
    let data: T | null = null;
    try {
      data = JSON.parse(res.text) as T;
    } catch {
      data = null;
    }
    return { status: res.status, ok: res.ok && data !== null, data, text: res.text, headers: res.headers };
  }
}

function makeCtx(http: HttpClient, overrides: Partial<ConnectorContext> = {}): ConnectorContext {
  return {
    http,
    now: () => new Date('2026-12-04T15:00:00.000Z'),
    snapshotDate: '2026-12-04',
    limit: 20,
    keywords: ['skincare'],
    ceps: [],
    ...overrides,
  };
}

const GOOGLE_TRENDS_RSS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<rss xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ht="https://trends.google.com/trending/rss" version="2.0">
  <channel>
    <title>Daily Search Trends</title>
    <description>Recent searches</description>
    <link>https://trends.google.com/trending/rss?geo=BR</link>
    <item>
      <title>chicago bulls</title>
      <ht:approx_traffic>200+</ht:approx_traffic>
      <description/>
      <link>https://trends.google.com/trending/rss?geo=BR</link>
      <pubDate>Thu, 3 Dec 2026 17:40:00 -0800</pubDate>
      <ht:news_item>
        <ht:news_item_title>Cleveland Cavaliers vs. Chicago Bulls &amp; live updates</ht:news_item_title>
        <ht:news_item_snippet/>
        <ht:news_item_url>https://bleacherreport.com/liveblogs/25541093</ht:news_item_url>
        <ht:news_item_source>Bleacher Report</ht:news_item_source>
      </ht:news_item>
      <ht:news_item>
        <ht:news_item_title>BULLS PREGAME: Can the Bulls make it 5 straight?</ht:news_item_title>
        <ht:news_item_url>https://bvmsports.com/bulls-pregame</ht:news_item_url>
        <ht:news_item_source>BVM Sports</ht:news_item_source>
      </ht:news_item>
    </item>
    <item>
      <title>economia do mundo</title>
      <ht:approx_traffic>1,000+</ht:approx_traffic>
      <link>https://trends.google.com/trending/rss?geo=BR</link>
      <pubDate>Thu, 3 Dec 2026 17:30:00 -0800</pubDate>
      <ht:news_item>
        <ht:news_item_title>Dólar fecha em alta &amp; Ibovespa cai</ht:news_item_title>
        <ht:news_item_url>https://g1.globo.com/economia/noticia/2026/12/03/dolar.ghtml</ht:news_item_url>
        <ht:news_item_source>G1</ht:news_item_source>
      </ht:news_item>
    </item>
    <item>
      <title>kaio cesar vasco</title>
      <ht:approx_traffic>500+</ht:approx_traffic>
      <link>https://trends.google.com/trending/rss?geo=BR</link>
      <pubDate>Thu, 3 Dec 2026 17:20:00 -0800</pubDate>
    </item>
  </channel>
</rss>`;

const TIKTOK_HASHTAG_OK = JSON.stringify({
  code: 0,
  msg: 'success',
  request_id: 'req-hashtag-1',
  data: {
    list: [
      { hashtag_id: '7341', hashtag_name: 'skincareroutine', publish_cnt: 1450000, video_views: 9800000000, rank: 1, is_new: false },
      { hashtag_id: '7342', hashtag_name: 'protetorsolar', publish_cnt: 820000, video_views: 4100000000, rank: 2, is_new: true },
    ],
    pagination: { page: 1, limit: 20, total_count: 200 },
  },
});

const TIKTOK_TOP_ADS_OK = JSON.stringify({
  code: 0,
  msg: 'success',
  data: {
    list: [
      {
        ad_id: 'ad-9001',
        ad_title: 'Protetor solar FPS 70 com cor',
        brand_name: 'Beleza Brasil',
        ctr: 0.0412,
        landing_page: 'https://example.com/sunscreen',
      },
    ],
  },
});

const TIKTOK_GATE = JSON.stringify({
  code: 40101,
  msg: 'no permission',
  request_id: '20261204095927BBFB618E88E8B0592343',
});

const TIKTOK_SSR_SHELL = `<!doctype html><html><head><title>TikTok One Creative Suite</title></head><body>
<script type="application/json" id="__MODERN_ROUTER_DATA__">{"loaderData":{"creativeCenter/trends/page":null}}</script>
</body></html>`;

const TIKTOK_SSR_WITH_DATA = `<!doctype html><html><body>
<script type="application/json" id="__NEXT_DATA__">${JSON.stringify({
  props: {
    pageProps: {
      hashtagList: [
        { hashtag_id: '7400', hashtag_name: 'maquiagem', publish_cnt: 500000, video_views: 1200000000, rank: 1 },
      ],
    },
  },
})}</script>
</body></html>`;

const META_WEB_CHALLENGE = `<!DOCTYPE html>
<html><head><title>Ad Library</title></head><body>
<script>
(function() {
  function executeChallenge() {
    fetch('/__rd_verify_Q_6hBQSkr9?challenge=3', { method: 'POST' }).finally(() => window.location.reload());
  }
})();
</script></body></html>`;

const META_GRAPH_OK = JSON.stringify({
  data: [
    {
      id: '1234567890',
      page_id: '987',
      page_name: 'Beleza Brasil',
      ad_creative_bodies: ['Protetor solar FPS 70 com cor, proteção diária.'],
      ad_creative_link_titles: ['Compre agora'],
      ad_creative_link_captions: ['beleza.com.br'],
      ad_delivery_start_time: '2026-11-01',
      ad_delivery_stop_time: '2026-12-01',
      ad_snapshot_url: 'https://www.facebook.com/ads/archive/render_ad/?id=1234567890&access_token=test-token',
      publisher_platforms: ['facebook', 'instagram'],
    },
  ],
  paging: { cursors: { before: 'a', after: 'b' } },
});

const META_GRAPH_TOKEN_ERROR = JSON.stringify({
  error: {
    message: 'Invalid OAuth access token.',
    type: 'OAuthException',
    code: 190,
    fbtrace_id: 'AbCdEf',
  },
});

describe('googleTrendsBrConnector', () => {
  it('maps live-shaped RSS to rising_query signals and keyword items', async () => {
    const http = new FakeHttpClient([
      { match: u => u.includes('trends.google.com/trending/rss'), status: 200, text: GOOGLE_TRENDS_RSS, headers: { 'content-type': 'application/rss+xml' } },
    ]);
    const out = await googleTrendsBrConnector.collect(makeCtx(http, { limit: 10 }));

    assert.equal(out.status, 'ok');
    assert.equal(out.httpStatus, 200);
    assert.equal(out.signals?.length, 3);
    assert.equal(out.items?.length, 3);
    assert.equal(http.calls.length, 1);

    const first = out.signals?.[0];
    assert.equal(first?.signalType, 'rising_query');
    assert.equal(first?.title, 'chicago bulls');
    assert.equal(first?.signalKey, 'gt:chicago-bulls');
    assert.equal(first?.score, 200);
    assert.equal(first?.volume, 200);
    assert.equal(first?.url, 'https://bleacherreport.com/liveblogs/25541093');
    assert.match(first?.summary ?? '', /200\+ approx\. searches/);
    assert.match(first?.summary ?? '', /Chicago Bulls & live updates/);

    const firstItem = out.items?.[0];
    assert.equal(firstItem?.itemType, 'keyword');
    assert.equal(firstItem?.rank, 1);
    assert.equal(firstItem?.metricValue, 200);
    assert.equal(firstItem?.metricUnit, 'approx_searches');
    assert.equal(firstItem?.statusLabel, '200+');
    assert.equal(firstItem?.publishedAt, '2026-12-04T01:40:00.000Z');
    assert.equal((firstItem?.extra as Record<string, unknown>)['newsCount'], 2);

    const second = out.items?.[1];
    assert.equal(second?.metricValue, 1_000);
    assert.equal((second?.extra as Record<string, unknown>)['newsSource'], 'G1');

    assert.equal((out.meta as Record<string, unknown>)['parsedEntries'], 3);
    assert.equal((out.meta as Record<string, unknown>)['feedTitle'], 'Daily Search Trends');
  });

  it('honours the limit and falls back to the .com.br mirror when the primary fails', async () => {
    const http = new FakeHttpClient([
      { match: u => u.includes('trends.google.com/trending/rss'), status: 404, text: '<html><title>404</title></html>' },
      { match: u => u.includes('trends.google.com.br/trending/rss'), status: 200, text: GOOGLE_TRENDS_RSS },
    ]);
    const out = await googleTrendsBrConnector.collect(makeCtx(http, { limit: 2 }));

    assert.equal(out.status, 'ok');
    assert.equal(out.items?.length, 2);
    assert.equal(http.calls.length, 2);
    assert.match(String((out.meta as Record<string, unknown>)['endpoint']), /google\.com\.br/);
  });

  it('reports a Cloudflare challenge as blocked instead of parsing HTML', async () => {
    const http = new FakeHttpClient([
      {
        match: u => u.includes('trends.google.com'),
        status: 403,
        text: '<html><head><title>Just a moment...</title></head><body>challenges.cloudflare.com</body></html>',
        headers: { 'cf-mitigated': 'challenge' },
      },
    ]);
    const out = await googleTrendsBrConnector.collect(makeCtx(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'cloudflare_challenge');
    assert.equal(out.httpStatus, 403);
    assert.equal(out.signals, undefined);
  });

  it('returns partial when the feed is valid but empty', async () => {
    const http = new FakeHttpClient([
      { match: u => u.includes('trending/rss'), status: 200, text: '<rss><channel><title>Daily Search Trends</title></channel></rss>' },
    ]);
    const out = await googleTrendsBrConnector.collect(makeCtx(http));
    assert.equal(out.status, 'partial');
    assert.equal(out.reason, 'no_trending_queries');
  });

  it('parses approximate traffic suffixes and entity-encoded text', () => {
    assert.equal(parseApproxTraffic('200+'), 200);
    assert.equal(parseApproxTraffic('1,000+'), 1000);
    assert.equal(parseApproxTraffic('20K+'), 20_000);
    assert.equal(parseApproxTraffic('1.5M+'), 1_500_000);
    assert.equal(parseApproxTraffic('2B+'), 2_000_000_000);
    assert.equal(parseApproxTraffic(''), null);
    assert.equal(parseApproxTraffic('unknown'), null);

    const parsed = parseTrendsRss(GOOGLE_TRENDS_RSS);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0]?.news[0]?.title, 'Cleveland Cavaliers vs. Chicago Bulls & live updates');
    assert.equal(parsed[1]?.news[0]?.title, 'Dólar fecha em alta & Ibovespa cai');
  });
});

describe('tiktokCreativeCenterConnector', () => {
  it('maps hashtag + top-ad payloads to hashtag/ad rows and viral signals', async () => {
    const http = new FakeHttpClient([
      { match: u => u.includes('/popular_trend/hashtag/list'), status: 200, text: TIKTOK_HASHTAG_OK },
      { match: u => u.includes('/top_ads/v2/list'), status: 200, text: TIKTOK_TOP_ADS_OK },
    ]);
    const out = await tiktokCreativeCenterConnector.collect(makeCtx(http, { limit: 10 }));

    assert.equal(out.status, 'ok');
    assert.equal(out.httpStatus, 200);
    const hashtags = out.items?.filter(i => i.itemType === 'hashtag') ?? [];
    const ads = out.items?.filter(i => i.itemType === 'ad') ?? [];
    assert.equal(hashtags.length, 2);
    assert.equal(ads.length, 1);

    const first = hashtags[0];
    assert.equal(first?.title, '#skincareroutine');
    assert.equal(first?.externalId, 'cc:7341');
    assert.equal(first?.metricValue, 9_800_000_000);
    assert.equal(first?.metricUnit, 'video_views');
    assert.equal(first?.url, 'https://www.tiktok.com/tag/skincareroutine');
    assert.equal(first?.rank, 1);

    const viral = out.signals?.find(s => s.signalType === 'viral_hashtag');
    assert.equal(viral?.signalKey, 'cc:skincareroutine');
    assert.equal(viral?.score, 9_800_000_000);
    assert.equal(viral?.volume, 1_450_000);

    const ad = ads[0];
    assert.equal(ad?.brand, 'Beleza Brasil');
    assert.equal(ad?.metricUnit, 'ctr');
    assert.equal(out.signals?.some(s => s.signalType === 'top_ad_hook'), true);
  });

  it('reports the signature gate as blocked when SSR carries no rows', async () => {
    const http = new FakeHttpClient([
      { match: u => u.includes('/popular_trend/hashtag/list'), status: 200, text: TIKTOK_GATE },
      { match: u => u.includes('creativecenter/inspiration/popular/hashtag'), status: 200, text: TIKTOK_SSR_SHELL },
    ]);
    const out = await tiktokCreativeCenterConnector.collect(makeCtx(http));

    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'tiktok_api_signature_required');
    assert.equal(out.httpStatus, 200);
    assert.equal(out.items, undefined);
    assert.equal((out.meta as Record<string, unknown>)['apiCode'], 40101);
    assert.equal((out.meta as Record<string, unknown>)['apiMessage'], 'no permission');
  });

  it('keeps publicly rendered SSR rows as partial data when the API is gated', async () => {
    const http = new FakeHttpClient([
      { match: u => u.includes('/popular_trend/hashtag/list'), status: 200, text: TIKTOK_GATE },
      { match: u => u.includes('creativecenter/inspiration/popular/hashtag'), status: 200, text: TIKTOK_SSR_WITH_DATA },
    ]);
    const out = await tiktokCreativeCenterConnector.collect(makeCtx(http));

    assert.equal(out.status, 'partial');
    assert.equal(out.reason, 'tiktok_api_signature_required');
    assert.equal(out.items?.length, 1);
    assert.equal(out.items?.[0]?.title, '#maquiagem');
    assert.equal(out.signals?.[0]?.signalType, 'viral_hashtag');
    assert.equal((out.meta as Record<string, unknown>)['mode'], 'public_ssr');
  });

  it('treats a CAPTCHA body on the API as blocked without parsing it', async () => {
    const http = new FakeHttpClient([
      {
        match: u => u.includes('/popular_trend/hashtag/list'),
        status: 403,
        text: '<html><body><div class="g-recaptcha" data-sitekey="x"></div></body></html>',
      },
      { match: u => u.includes('creativecenter/inspiration/popular/hashtag'), status: 200, text: TIKTOK_SSR_SHELL },
    ]);
    const out = await tiktokCreativeCenterConnector.collect(makeCtx(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'captcha_challenge');
  });
});

describe('metaAdLibraryConnector', () => {
  it('without a token, reports the public login/challenge wall cleanly with setup steps', async () => {
    const previous = process.env['META_AD_LIBRARY_TOKEN'];
    delete process.env['META_AD_LIBRARY_TOKEN'];
    try {
      const http = new FakeHttpClient([
        { match: u => u.includes('facebook.com/ads/library'), status: 403, text: META_WEB_CHALLENGE, headers: { 'content-type': 'text/html' } },
      ]);
      const out = await metaAdLibraryConnector.collect(makeCtx(http));

      assert.equal(out.status, 'blocked');
      assert.equal(out.reason, 'meta_token_or_login_required');
      assert.equal(out.httpStatus, 403);
      assert.equal((out.meta as Record<string, unknown>)['observed'], 'rd_challenge');
      assert.equal((out.meta as Record<string, unknown>)['tokenConfigured'], false);
      const setup = (out.meta as Record<string, unknown>)['setup'];
      assert.ok(Array.isArray(setup) && setup.length >= 3);
      assert.match(String((setup as string[])[0]), /Marketing API/);
      // No bypass attempt: exactly one plain GET, no POST/challenge follow-up.
      assert.equal(http.calls.length, 1);
      assert.match(http.calls[0] ?? '', /country=BR/);
    } finally {
      if (previous === undefined) delete process.env['META_AD_LIBRARY_TOKEN'];
      else process.env['META_AD_LIBRARY_TOKEN'] = previous;
    }
  });

  it('with a token, queries the Graph API ads_archive endpoint and maps ads', async () => {
    const previous = process.env['META_AD_LIBRARY_TOKEN'];
    process.env['META_AD_LIBRARY_TOKEN'] = 'test-token';
    try {
      const http = new FakeHttpClient([
        { match: u => u.includes('graph.facebook.com/v21.0/ads_archive'), status: 200, text: META_GRAPH_OK },
      ]);
      const out = await metaAdLibraryConnector.collect(makeCtx(http, { keywords: ['protetor solar'] }));

      assert.equal(out.status, 'ok');
      assert.equal(out.httpStatus, 200);
      assert.equal(out.items?.length, 1);
      assert.equal(out.items?.[0]?.itemType, 'ad');
      assert.match(out.items?.[0]?.title ?? '', /^Beleza Brasil: /);
      assert.equal(out.items?.[0]?.brand, 'Beleza Brasil');
      assert.equal(out.items?.[0]?.publishedAt, '2026-11-01');
      assert.equal(out.items?.[0]?.url, 'https://www.facebook.com/ads/library/?id=1234567890');
      assert.equal(out.signals?.[0]?.url, 'https://www.facebook.com/ads/library/?id=1234567890');
      assert.doesNotMatch(out.items?.[0]?.url ?? '', /access_token|test-token/);
      assert.doesNotMatch(out.signals?.[0]?.url ?? '', /access_token|test-token/);
      assert.equal(out.signals?.[0]?.signalType, 'top_ad_hook');
      assert.deepEqual((out.items?.[0]?.extra as Record<string, unknown>)['platforms'], ['facebook', 'instagram']);

      const called = new URL(http.calls[0] ?? '');
      assert.equal(called.searchParams.get('ad_reached_countries'), '["BR"]');
      assert.equal(called.searchParams.get('search_terms'), 'protetor solar');
      assert.equal(called.searchParams.get('access_token'), 'test-token');
      assert.match(called.searchParams.get('fields') ?? '', /ad_creative_bodies/);
      assert.equal((out.meta as Record<string, unknown>)['mode'], 'graph_api');
    } finally {
      if (previous === undefined) delete process.env['META_AD_LIBRARY_TOKEN'];
      else process.env['META_AD_LIBRARY_TOKEN'] = previous;
    }
  });

  it('maps an invalid-token Graph error to a blocked run', async () => {
    const previous = process.env['META_AD_LIBRARY_TOKEN'];
    process.env['META_AD_LIBRARY_TOKEN'] = 'expired-token';
    try {
      const http = new FakeHttpClient([
        { match: u => u.includes('graph.facebook.com'), status: 400, text: META_GRAPH_TOKEN_ERROR },
      ]);
      const out = await metaAdLibraryConnector.collect(makeCtx(http));
      assert.equal(out.status, 'blocked');
      assert.equal(out.reason, 'meta_token_invalid');
      assert.equal(out.httpStatus, 400);
      assert.equal((out.meta as Record<string, unknown>)['graphErrorCode'], 190);
    } finally {
      if (previous === undefined) delete process.env['META_AD_LIBRARY_TOKEN'];
      else process.env['META_AD_LIBRARY_TOKEN'] = previous;
    }
  });

  it('parses embedded ad objects when the public page is served without a challenge', async () => {
    const previous = process.env['META_AD_LIBRARY_TOKEN'];
    delete process.env['META_AD_LIBRARY_TOKEN'];
    try {
      const embedded = JSON.stringify({
        ad_archive_id: '555',
        page_name: 'Loja Verde',
        snapshot: {
          body: { text: 'Kit skincare completo com 30% off' },
          title: 'Oferta de verão',
          url: 'https://facebook.com/ads/archive/render_ad/?id=555',
        },
        start_date: '2026-11-20',
        is_active: true,
      });
      const html = `<html><body><script>var x = {"payload":[${embedded}]};</script></body></html>`;
      const http = new FakeHttpClient([
        { match: u => u.includes('facebook.com/ads/library'), status: 200, text: html },
      ]);
      const out = await metaAdLibraryConnector.collect(makeCtx(http));
      assert.equal(out.status, 'ok');
      assert.equal(out.items?.length, 1);
      assert.equal(out.items?.[0]?.brand, 'Loja Verde');
      assert.match(out.items?.[0]?.title ?? '', /Kit skincare/);
      assert.equal((out.meta as Record<string, unknown>)['mode'], 'public_web');
    } finally {
      if (previous === undefined) delete process.env['META_AD_LIBRARY_TOKEN'];
      else process.env['META_AD_LIBRARY_TOKEN'] = previous;
    }
  });
});
