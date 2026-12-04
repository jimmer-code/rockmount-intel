import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fastmossConnector, loadFastmossEnv } from './fastmoss.ts';
import type { ConnectorContext, HttpClient, HttpRequestOptions, HttpResponse } from '../types.ts';

const ENV_KEYS = ['FASTMOSS_COOKIE', 'FASTMOSS_TOKEN', 'FASTMOSS_ACCOUNT', 'FASTMOSS_PASSWORD', 'RM_FASTMOSS_ENV', 'RM_SECRETS_DIR'];
const savedEnv = new Map<string, string | undefined>(ENV_KEYS.map(key => [key, process.env[key]]));

function clearFastmossEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

afterEach(() => {
  clearFastmossEnv();
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value !== undefined) process.env[key] = value;
  }
});

function ctx(http: HttpClient): ConnectorContext {
  return {
    http,
    now: () => new Date('2026-12-05T12:00:00Z'),
    snapshotDate: '2026-12-05',
    limit: 5,
    keywords: [],
    ceps: [],
  };
}

function response(url: string, status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return {
    url,
    status,
    ok: status >= 200 && status < 300,
    headers,
    text: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

function mockHttp(handler: (url: string, opts: HttpRequestOptions) => HttpResponse): HttpClient {
  return {
    async request(url: string, opts: HttpRequestOptions = {}) {
      return handler(url, opts);
    },
    async getJson(url: string, opts: HttpRequestOptions = {}) {
      const res = await this.request(url, opts);
      return { status: res.status, ok: res.ok, data: null, text: res.text, headers: res.headers };
    },
    async getText(url: string, opts: HttpRequestOptions = {}) {
      return this.request(url, opts);
    },
  };
}

describe('fastmoss connector', () => {
  it('returns a clean credentials-missing block without throwing', async () => {
    clearFastmossEnv();
    process.env['RM_FASTMOSS_ENV'] = path.join(os.tmpdir(), 'definitely-missing-fastmoss.env');
    const out = await fastmossConnector.collect(ctx(mockHttp(() => response('unused', 500, {}))));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'fastmoss_credentials_missing');
  });

  it('loads cookie credentials from a dotenv-style file without exposing values', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'rm-fastmoss-env-'));
    try {
      const file = path.join(dir, 'fastmoss.env');
      writeFileSync(file, 'FASTMOSS_COOKIE="fd_tk=unit-test-cookie; other=1"\nFASTMOSS_ACCOUNT=unused@example.invalid\n', { mode: 0o600 });
      const creds = loadFastmossEnv({ RM_FASTMOSS_ENV: file });
      assert.equal(creds?.source, 'file');
      assert.equal(creds?.cookie, 'fd_tk=unit-test-cookie; other=1');
      assert.equal(creds?.filePath, file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs in with email/password, signs API requests, and maps BR products plus video/creator signals', async () => {
    clearFastmossEnv();
    process.env['FASTMOSS_ACCOUNT'] = 'fixture@example.invalid';
    process.env['FASTMOSS_PASSWORD'] = 'unit-test-not-a-real-password';
    process.env['RM_FASTMOSS_ENV'] = path.join(os.tmpdir(), 'definitely-missing-fastmoss.env');
    const seen: Array<{ url: string; method?: string; headers: Record<string, string>; body?: string }> = [];
    const http = mockHttp((url, opts) => {
      seen.push({ url, method: opts.method, headers: opts.headers ?? {}, ...(opts.body ? { body: opts.body } : {}) });
      const pathname = new URL(url).pathname;
      if (pathname === '/api/user/login') {
        return response(url, 200, { code: 200, msg: 'success', data: { user_info: { nickname: 'Fixture User' }, token: 'unit-test-token' } }, { 'set-cookie': 'fd_tk=unit-test-cookie; Path=/; HttpOnly' });
      }
      if (pathname === '/api/goods/saleRank') {
        return response(url, 200, {
          code: 200,
          data: {
            list: [{
              product_id: 'FM-P-1',
              title: 'Garrafa térmica 1L',
              real_price: 79.9,
              sold_count: 1234,
              sale_amount: 98666.6,
              region: 'BR',
              category_name: 'Casa e cozinha',
              shop_info: { name: 'Fixture Shop' },
            }],
          },
        });
      }
      if (pathname === '/api/goods/newProduct' || pathname === '/api/goods/popRank' || pathname === '/api/video/hotGoodsVideoGroupByProduct') {
        return response(url, 200, { code: 200, data: { list: [] } });
      }
      if (pathname === '/api/video/V2/aiVideoRank') {
        return response(url, 200, {
          code: 200,
          data: { list: [{ video_id: 'FM-V-1', title: 'Hook de demonstração', play_count: 500000, digg_count: 25000 }] },
        });
      }
      if (pathname === '/api/ecommerce/rank') {
        return response(url, 200, {
          code: 200,
          data: { list: [{ author_id: 'FM-C-1', nickname: 'Creator Fixture', last_sold_count: 900, follower_count: 120000, unique_id: 'creatorfixture' }] },
        });
      }
      if (pathname === '/api/author/search' || pathname === '/api/shop/v3/shopList') {
        return response(url, 200, { code: 200, data: { list: [] } });
      }
      if (pathname === '/api/shop/v3/search') {
        return response(url, 200, {
          code: 200,
          data: {
            list: [{
              shop_info: { seller_id: 'FM-S-1', name: 'Loja Fixture', region: 'BR', category_list: ['Beleza'] },
              last_sold_count: 400,
              last_sale_amount: 12000,
            }],
          },
        });
      }
      return response(url, 404, { code: 404, msg: 'not found' });
    });

    const out = await fastmossConnector.collect(ctx(http));
    assert.equal(out.status, 'ok');
    assert.equal(out.items?.length, 1);
    assert.equal(out.items?.[0]?.itemType, 'product');
    assert.equal(out.items?.[0]?.externalId, 'FM-P-1');
    assert.equal(out.items?.[0]?.priceBrl, 79.9);
    assert.equal(out.items?.[0]?.metricValue, 1234);
    assert.equal(out.items?.[0]?.region, 'BR');
    assert.equal(out.signals?.length, 3);
    assert.deepEqual(out.signals?.map(s => s.signalKey).sort(), ['creator:FM-C-1', 'shop:FM-S-1', 'video:FM-V-1']);
    assert.equal(out.signals?.every(s => s.signalType === 'top_ad_hook'), true);
    const creator = out.signals?.find(s => s.signalKey === 'creator:FM-C-1');
    assert.equal(creator?.volume, 900);
    assert.equal(creator?.extra?.['followers'], 120000);
    assert.equal(creator?.extra?.['uniqueId'], 'creatorfixture');
    assert.equal(creator?.extra?.['handle'], '@creatorfixture');

    const login = seen.find(r => new URL(r.url).pathname === '/api/user/login');
    assert.ok(login);
    assert.equal(login.method, 'POST');
    assert.match(login.body ?? '', /"type":"3"/);
    assert.match(login.body ?? '', /"action":1/);

    const apiRequests = seen.filter(r => new URL(r.url).pathname !== '/api/user/login');
    assert.equal(apiRequests.length, 9);
    for (const req of apiRequests) {
      const parsed = new URL(req.url);
      assert.equal(parsed.searchParams.get('region'), 'BR');
      assert.ok(parsed.searchParams.get('_time'));
      assert.ok(parsed.searchParams.get('cnonce'));
      assert.equal(req.headers['region'], 'BR');
      assert.equal(req.headers['lang'], 'PT_BR');
      assert.match(req.headers['fm-sign'] ?? '', /^[0-9a-f]{32}$/);
      assert.match(req.headers['fm-sig'] ?? '', /^[0-9a-z]{64}$/);
      assert.equal(req.headers['cookie'], 'fd_tk=unit-test-cookie');
      assert.equal('authorization' in req.headers, false);
    }
    assert.equal(seen.some(r => (r.headers['cookie'] ?? '').includes('unit-test-not-a-real-password')), false);

    const byPath = new Map(apiRequests.map(r => [new URL(r.url).pathname, new URL(r.url).searchParams]));
    assert.equal(byPath.get('/api/video/V2/aiVideoRank')?.get('rank_type'), '2');
    assert.equal(byPath.get('/api/video/V2/aiVideoRank')?.get('da_type'), null);
    assert.equal(byPath.get('/api/ecommerce/rank')?.get('date_type'), '1');
    assert.equal(byPath.get('/api/ecommerce/rank')?.get('last_date_type'), null);
    assert.equal(byPath.get('/api/author/search')?.get('last_date_type'), '28');
    assert.equal(byPath.get('/api/author/search')?.get('shop_window'), '1');
    assert.ok(byPath.get('/api/author/search')?.get('df'));
    assert.equal(byPath.get('/api/shop/v3/search')?.get('date_type'), null);
    assert.equal(byPath.get('/api/shop/v3/shopList')?.get('date_type'), '1');
  });

  it('treats MSG_SAFE_0001 as a captcha/WAF endpoint block while preserving non-gated data', async () => {
    clearFastmossEnv();
    process.env['FASTMOSS_COOKIE'] = 'fd_tk=unit-test-cookie';
    process.env['RM_FASTMOSS_ENV'] = path.join(os.tmpdir(), 'definitely-missing-fastmoss.env');
    const http = mockHttp(url => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/video/V2/aiVideoRank') {
        return response(url, 200, {
          code: 200,
          data: { list: [{ video_id: 'FM-V-SAFE', title: 'Vídeo fixture', play_count: 1000 }] },
        });
      }
      return response(url, 200, { code: 'MSG_SAFE_0001', msg: 'unsafe traffic', data: { id: 123 } });
    });
    const out = await fastmossConnector.collect(ctx(http));
    assert.equal(out.status, 'partial');
    assert.equal(out.reason, 'fastmoss_some_endpoints_failed');
    assert.equal(out.signals?.length, 1);
    assert.equal(out.signals?.[0]?.signalKey, 'video:FM-V-SAFE');
    const statuses = out.meta?.['endpointStatuses'] as Record<string, string | number>;
    assert.equal(statuses['/api/goods/saleRank'], 'MSG_SAFE_0001');
    assert.equal(statuses['/api/video/V2/aiVideoRank'], 200);
  });

  it('detects CAPTCHA during password login and returns the required blocked reason', async () => {
    clearFastmossEnv();
    process.env['FASTMOSS_ACCOUNT'] = 'fixture@example.invalid';
    process.env['FASTMOSS_PASSWORD'] = 'unit-test-not-a-real-password';
    process.env['RM_FASTMOSS_ENV'] = path.join(os.tmpdir(), 'definitely-missing-fastmoss.env');
    const http = mockHttp(url => response(url, 200, { code: 400001, msg: 'captcha verification required' }));
    const out = await fastmossConnector.collect(ctx(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'fastmoss_login_captcha_required');
    assert.match(String(out.meta?.['hint']), /FASTMOSS_COOKIE/);
  });

  it('uses FASTMOSS_COOKIE directly and reports partial when some endpoints fail', async () => {
    clearFastmossEnv();
    process.env['FASTMOSS_COOKIE'] = 'fd_tk=unit-test-cookie';
    process.env['RM_FASTMOSS_ENV'] = path.join(os.tmpdir(), 'definitely-missing-fastmoss.env');
    const http = mockHttp(url => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/goods/saleRank') {
        return response(url, 200, { code: 200, data: [{ product_id: 'FM-P-2', title: 'Produto fixture', real_price: '29.90', sale_amount_show: '1.2K' }] });
      }
      return response(url, 200, { code: 403, msg: 'permission denied' });
    });
    const out = await fastmossConnector.collect(ctx(http));
    assert.equal(out.status, 'partial');
    assert.equal(out.reason, 'fastmoss_some_endpoints_failed');
    assert.equal(out.items?.length, 1);
    assert.equal(out.items?.[0]?.priceBrl, 29.9);
    assert.equal(out.signals?.length, 0);
  });

  it('keeps creator volume null when sales are missing and preserves followers plus handle separately', async () => {
    clearFastmossEnv();
    process.env['FASTMOSS_COOKIE'] = 'fd_tk=unit-test-cookie';
    process.env['RM_FASTMOSS_ENV'] = path.join(os.tmpdir(), 'definitely-missing-fastmoss.env');
    const http = mockHttp(url => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/ecommerce/rank') {
        return response(url, 200, {
          code: 200,
          data: {
            list: [
              { author_id: 'FM-C-NO-SALES', nickname: 'No Sales Creator', follower_count: 642100, unique_id: '@nosalescreator' },
              { author_id: 'FM-C-COMPACT', nickname: 'Compact Creator', follower_count_show: '642,1 mil', unique_id: 'compactcreator' },
              { author_id: 'FM-C-MILLION', nickname: 'Million Creator', follower_count_show: '1,2 mi', unique_id: 'millioncreator' },
            ],
          },
        });
      }
      return response(url, 200, { code: 200, data: { list: [] } });
    });

    const out = await fastmossConnector.collect(ctx(http));
    assert.equal(out.status, 'ok');
    const noSales = out.signals?.find(s => s.signalKey === 'creator:FM-C-NO-SALES');
    assert.equal(noSales?.volume, null);
    assert.equal(noSales?.extra?.['followers'], 642100);
    assert.equal(noSales?.extra?.['uniqueId'], '@nosalescreator');
    assert.equal(noSales?.extra?.['handle'], '@nosalescreator');

    const compact = out.signals?.find(s => s.signalKey === 'creator:FM-C-COMPACT');
    assert.equal(compact?.volume, null);
    assert.equal(compact?.extra?.['followers'], 642100);
    assert.notEqual(compact?.extra?.['followers'], 642100000);
    assert.equal(compact?.extra?.['handle'], '@compactcreator');

    const million = out.signals?.find(s => s.signalKey === 'creator:FM-C-MILLION');
    assert.equal(million?.extra?.['followers'], 1200000);
  });
});
