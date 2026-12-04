// Offline unit tests for the Reclame Aqui, Comex Stat and ANVISA connectors.
// All network access is replaced by a deterministic fake HttpClient with realistic fixtures.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MarketIntelStore } from '../db.ts';
import { runCollectors } from '../runner.ts';
import type {
  ConnectorContext,
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
} from '../types.ts';
import { anvisaConnector } from './anvisa.ts';
import { comexStatConnector } from './comex-stat.ts';
import { reclameAquiConnector, scrubPii } from './reclame-aqui.ts';

interface FakeReply {
  status: number;
  text: string;
  headers?: Record<string, string>;
  bytes?: Uint8Array;
}

interface FakeRoute {
  match: (url: string, opts: HttpRequestOptions) => boolean;
  reply: FakeReply;
}

class FakeHttp implements HttpClient {
  readonly calls: Array<{ url: string; opts: HttpRequestOptions }> = [];
  readonly routes: FakeRoute[];

  constructor(routes: FakeRoute[]) {
    this.routes = routes;
  }

  async request(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    this.calls.push({ url, opts });
    const route = this.routes.find(r => r.match(url, opts));
    if (!route) throw new Error(`unrouted_request:${url}`);
    const response: HttpResponse = {
      url,
      status: route.reply.status,
      ok: route.reply.status >= 200 && route.reply.status < 300,
      headers: route.reply.headers ?? {},
      text: route.reply.text,
    };
    if (route.reply.bytes) Reflect.set(response, 'bytes', route.reply.bytes);
    return response;
  }

  async getText(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    return this.request(url, { ...opts, method: 'GET' });
  }

  async getJson<T = unknown>(
    url: string,
    opts: HttpRequestOptions = {},
  ): Promise<{ status: number; ok: boolean; data: T | null; text: string; headers: Record<string, string> }> {
    const res = await this.request(url, { ...opts, headers: { accept: 'application/json', ...opts.headers } });
    let data: T | null = null;
    if (res.text) {
      try {
        data = JSON.parse(res.text) as T;
      } catch {
        data = null;
      }
    }
    return { status: res.status, ok: res.ok && data !== null, data, text: res.text, headers: res.headers };
  }
}

const CF_CHALLENGE = '<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>';

const COMPANY_FIXTURE = JSON.stringify({
  id: 1234,
  name: 'Shopee',
  shortname: 'shopee',
  segment: 'E-commerce',
  reputation: { grade: 'GREAT', score: 8.6, reputationIndex: 86 },
  complains: { total: 152340, answered: 142000, solved: 131000, notAnswered: 10340, returned: 4200 },
});

const COMPLAINTS_FIXTURE = JSON.stringify({
  complainList: {
    items: [
      {
        id: 'cmp-1001',
        title: 'Pedido atrasado sem rastreio — João Silva joao@example.com CPF 123.456.789-01 tel (11) 98765-4321',
        category: 'Prazo de entrega',
        status: 'ANSWERED',
        creationDate: '2026-12-01T10:00:00Z',
        consumer: { name: 'João Silva', email: 'joao@example.com' },
        description: 'Meu CPF 123.456.789-01 vazou, entrem em contato joao@example.com',
      },
      {
        id: 'cmp-1002',
        title: 'Produto chegou danificado',
        problemType: 'Produto danificado',
        status: 'NOT_ANSWERED',
        creationDate: '30/11/2026 09:00:00',
      },
    ],
    totalCount: 2,
  },
});

const COMEX_FIXTURE = JSON.stringify({
  data: {
    list: [
      { coNcm: '33049910', year: '2026', monthNumber: '09', ncm: 'Cremes de beleza', metricFOB: '1000000' },
      { coNcm: '33049990', year: '2026', monthNumber: '09', ncm: 'Outros cosméticos', metricFOB: '500000' },
      { coNcm: '85183000', year: '2026', monthNumber: '09', ncm: 'Fones de ouvido', metricFOB: '2000000' },
      { coNcm: '61091000', year: '2026', monthNumber: '09', ncm: 'Camisetas de malha', metricFOB: '350000' },
      { coNcm: '33049910', year: '2026', monthNumber: '10', ncm: 'Cremes de beleza', metricFOB: '2000000' },
      { coNcm: '85183000', year: '2026', monthNumber: '10', ncm: 'Fones de ouvido', metricFOB: '1500000' },
      { coNcm: '61091000', year: '2026', monthNumber: '10', ncm: 'Camisetas de malha', metricFOB: '700000' },
      { coNcm: '99999999', year: '2026', monthNumber: '10', ncm: 'Outros produtos', metricFOB: '3000000' },
      { coNcm: '12345678', year: '2026', monthNumber: '11', ncm: 'Sem valor', metricFOB: '0' },
      { coNcm: '33049910', year: '2025', monthNumber: '10', ncm: 'Cremes de beleza', metricFOB: '800000' },
      { coNcm: '85183000', year: '2025', monthNumber: '10', ncm: 'Fones de ouvido', metricFOB: '2500000' },
      { coNcm: '61091000', year: '2025', monthNumber: '10', ncm: 'Camisetas de malha', metricFOB: '500000' },
      { coNcm: '99999999', year: '2025', monthNumber: '10', ncm: 'Outros produtos', metricFOB: '2000000' },
    ],
  },
  success: true,
});

const ANVISA_CSV = [
  'NU_PROCESSO;NO_PRODUTO;NU_CNPJ_EMPRESA;NO_RAZAO_SOCIAL_EMPRESA;DT_VENCIMENTO;ST_SITUACAO_PRODUTO;NU_REGISTRO;DS_TIPO_PETICAO;ST_REGISTRADO;DT_ATUALIZACAO',
  '"25351256097201113";"LOÇÃO PROTETOR SOLAR FÍSICO FPS 50";"01218329000196";"INDÚSTRIA DE COSMÉTICOS LTDA.";"13/06/2030 00:00:00";"S";"255590029";"Registro";1;"02/12/2026 00:00:00"',
  '"25351256106202310";"SERUM FACIAL VITAMINA C";"08110617000171";"WEPINK COSMETICOS LTDA.";"21/08/2033 00:00:00";"S";"247820014";"Notificação";0;"02/12/2026 00:00:00"',
  '"25351256109201145";"SHAMPOO ANTICASPA 400ML";"08110617000171";"OUTRA EMPRESA LTDA.";"29/11/2030 00:00:00";"S";"255590023";"Registro";0;"01/12/2026 00:00:00"',
  '"25351256109201146";"PROTETOR SOLAR BASTÃO FPS 30";"01218329000196";"INDÚSTRIA DE COSMÉTICOS LTDA.";"29/11/2020 00:00:00";"S";"255590024";"Registro";1;"01/12/2026 00:00:00"',
].join('\n') + '\n';

function encodeLatin1(text: string): Uint8Array {
  return Uint8Array.from([...text].map(ch => ch.charCodeAt(0) & 0xff));
}

function makeCtx(http: HttpClient, overrides: Partial<ConnectorContext> = {}): ConnectorContext {
  return {
    http,
    now: () => new Date('2026-12-04T12:00:00Z'),
    snapshotDate: '2026-12-04',
    limit: 50,
    keywords: ['serum', 'protetor solar', 'air fryer'],
    ceps: [],
    ...overrides,
  };
}

describe('reclame_aqui connector', () => {
  it('maps reputation, complaint items and themes while stripping buyer PII', async () => {
    const http = new FakeHttp([
      {
        match: url => url.includes('/company/shortname/'),
        reply: { status: 200, text: COMPANY_FIXTURE },
      },
      {
        match: url => url.includes('/companyComplains/'),
        reply: { status: 200, text: COMPLAINTS_FIXTURE },
      },
    ]);

    const out = await reclameAquiConnector.collect(makeCtx(http));

    assert.equal(out.status, 'ok');
    assert.equal(out.httpStatus, 200);
    const items = out.items ?? [];
    const signals = out.signals ?? [];

    const shopeeRep = items.find(i => i.itemType === 'brand_reputation' && i.externalId === 'shopee');
    assert.ok(shopeeRep);
    assert.equal(shopeeRep.brand, 'Shopee');
    assert.equal(shopeeRep.metricValue, 8.6);
    assert.equal(shopeeRep.metricUnit, 'RA_score_0_10');
    assert.equal(shopeeRep.statusLabel, 'GREAT');
    assert.equal(shopeeRep.extra?.['complaintTotal'], 152340);
    assert.equal(shopeeRep.extra?.['solved'], 131000);

    const complaints = items.filter(i => i.itemType === 'complaint');
    const shopeeComplaints = complaints.filter(c => (c.externalId ?? '').startsWith('shopee:'));
    assert.equal(shopeeComplaints.length, 2);
    const first = shopeeComplaints.find(c => c.externalId === 'shopee:cmp-1001');
    assert.ok(first);
    assert.equal(first.publishedAt, '2026-12-01');
    assert.equal(first.category, 'Prazo de entrega');
    assert.equal(first.title, 'Shopee: Prazo de entrega');
    assert.doesNotMatch(first.title, /João/);
    assert.doesNotMatch(first.title, /joao@example\.com/);
    assert.doesNotMatch(first.title, /123\.456\.789-01/);
    assert.doesNotMatch(first.title, /98765-4321/);

    assert.equal(shopeeComplaints.filter(c => c.externalId === 'shopee:cmp-1002')[0]?.publishedAt, '2026-11-30');
    assert.ok(signals.some(s => s.signalType === 'complaint_theme' && s.signalKey === 'shopee:Prazo de entrega'));

    const serialized = JSON.stringify(out);
    assert.doesNotMatch(serialized, /joao@example\.com/);
    assert.doesNotMatch(serialized, /123\.456\.789-01/);
    assert.doesNotMatch(serialized, /João Silva/);
    assert.doesNotMatch(serialized, /98765-4321/);
	});

  it('returns blocked with the detected WAF reason when Cloudflare challenges the API', async () => {
    const http = new FakeHttp([
      {
        match: url => url.includes('/company/shortname/'),
        reply: { status: 403, text: CF_CHALLENGE, headers: { 'cf-mitigated': 'challenge' } },
      },
    ]);

    const out = await reclameAquiConnector.collect(makeCtx(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'cloudflare_challenge');
    assert.equal(out.httpStatus, 403);
    assert.equal(out.items, undefined);
  });
});

describe('comex_stat connector', () => {
  it('aggregates China imports into chapter macro series and emits import_surge', async () => {
    const http = new FakeHttp([
      {
        match: (url, opts) => url === 'https://api-comexstat.mdic.gov.br/general' && opts.method === 'POST',
        reply: { status: 200, text: COMEX_FIXTURE },
      },
    ]);

    const out = await comexStatConnector.collect(makeCtx(http));

    assert.equal(out.status, 'ok');
    assert.equal(out.httpStatus, 200);
    const macro = out.macro ?? [];
    const value = (key: string, period: string): number | undefined =>
      macro.find(m => m.seriesKey === key && m.period === period)?.value;

    assert.equal(value('comex_import_usd_china_total', '2026-09'), 3_850_000);
    assert.equal(value('comex_import_usd_china_total', '2026-10'), 7_200_000);
    assert.equal(value('comex_import_usd_china_total', '2025-10'), 5_800_000);
    assert.equal(value('comex_import_usd_ncm_3304', '2026-09'), 1_500_000);
    assert.equal(value('comex_import_usd_ncm_3304', '2026-10'), 2_000_000);
    assert.equal(value('comex_import_usd_ncm_8518', '2026-09'), 2_000_000);
    assert.equal(value('comex_import_usd_ncm_8518', '2026-10'), 1_500_000);
    assert.equal(value('comex_import_usd_ncm_6109', '2026-10'), 700_000);
    assert.equal(value('comex_import_usd_ncm_6109', '2025-10'), 500_000);
    assert.equal(macro.filter(m => m.period === '2026-11').length, 0);
    assert.equal(macro.find(m => m.seriesKey === 'comex_import_usd_ncm_3304')?.unit, 'USD_FOB');

    const body = JSON.parse(http.calls[0]?.opts.body ?? '{}') as Record<string, unknown>;
    const filters = body['filters'] as Array<{ filter: string; values: number[] }>;
    assert.equal(filters[0]?.filter, 'country');
    assert.deepEqual(filters[0]?.values, [160]);
    assert.deepEqual(body['details'], ['ncm']);
    assert.deepEqual(body['metrics'], ['metricFOB']);
    assert.equal(body['flow'], 'import');
    assert.deepEqual(body['period'], { from: '2026-09', to: '2026-09' });
    assert.deepEqual(
      http.calls.map(c => (JSON.parse(c.opts.body ?? '{}') as Record<string, unknown>)['period']),
      [
        { from: '2026-09', to: '2026-09' },
        { from: '2026-10', to: '2026-10' },
        { from: '2026-11', to: '2026-11' },
        { from: '2025-10', to: '2025-10' },
      ],
    );

    const signals = out.signals ?? [];
    const ncm3304Signal = signals.find(s => s.signalType === 'import_surge' && s.signalKey.startsWith('comex_import_usd_ncm_3304'));
    assert.ok(ncm3304Signal);
    assert.equal(ncm3304Signal.extra?.['momPct'], 33.3);
    assert.equal(ncm3304Signal.extra?.['yoyPct'], 150);
    assert.equal(ncm3304Signal.extra?.['surgeBasis'], 'structural_growth_yoy_confirmed');
    assert.ok(signals.some(s => s.signalType === 'import_surge' && s.signalKey.startsWith('comex_import_usd_china_total')));
    assert.ok(signals.some(s => s.signalType === 'import_surge' && s.signalKey.startsWith('comex_import_usd_ncm_6109')));
    assert.ok(!signals.some(s => s.signalKey.startsWith('comex_import_usd_ncm_8518')));

    const ncm3304Oct = macro.find(m => m.seriesKey === 'comex_import_usd_ncm_3304' && m.period === '2026-10');
    assert.equal(ncm3304Oct?.extra?.['momPct'], 33.3);
    assert.equal(ncm3304Oct?.extra?.['yoyPct'], 150);
    assert.equal((out.meta?.['ncmChapters'] as string[]).length, 21);
    assert.ok((out.meta?.['ncmChapters'] as string[]).includes('8512'));
  });

  it('returns blocked on a 403 WAF response', async () => {
    const http = new FakeHttp([
      {
        match: () => true,
        reply: { status: 403, text: 'Access Denied' },
      },
    ]);
    const out = await comexStatConnector.collect(makeCtx(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'http_403_blocked');
    assert.equal(out.httpStatus, 403);
  });
});

describe('anvisa connector', () => {
  it('parses the range-limited cosmetics CSV and keeps only keyword matches', async () => {
    const http = new FakeHttp([
      {
        match: url => url.includes('TA_CONSULTA_COSMETICOS.CSV'),
        reply: {
          status: 206,
          text: '',
          bytes: encodeLatin1(ANVISA_CSV),
          headers: { 'content-range': 'bytes 0-2097151/231518998' },
        },
      },
    ]);

    const out = await anvisaConnector.collect(makeCtx(http, { keywords: ['serum', 'protetor solar'] }));

    assert.equal(out.status, 'ok');
    assert.equal(out.httpStatus, 206);
    assert.equal(out.meta?.['truncated'], true);
    const items = out.items ?? [];
    assert.equal(items.length, 3);
    const first = items.find(i => i.externalId === 'anvisa:255590029');
    assert.ok(first);
    assert.equal(first.itemType, 'regulation');
    assert.equal(first.title, 'LOÇÃO PROTETOR SOLAR FÍSICO FPS 50');
    assert.equal(first.brand, 'INDÚSTRIA DE COSMÉTICOS LTDA.');
    assert.equal(first.statusLabel, 'registro_ativo');
    assert.equal(first.extra?.['isExpired'], false);
    assert.equal(first.extra?.['complianceBarrier'], 'grau_2_register');
    assert.equal(first.publishedAt, '2026-12-02');
    assert.equal(first.extra?.['processNumber'], '25351256097201113');
    assert.equal(first.extra?.['registered'], true);
    const serum = items.find(i => i.title === 'SERUM FACIAL VITAMINA C');
    assert.ok(serum);
    assert.equal(serum.extra?.['complianceBarrier'], 'grau_1_notify');
    const expired = items.find(i => i.title === 'PROTETOR SOLAR BASTÃO FPS 30');
    assert.ok(expired);
    assert.equal(expired.statusLabel, 'vencido');
    assert.equal(expired.extra?.['isExpired'], true);
    assert.equal(expired.extra?.['complianceBarrier'], 'grau_2_register');
    assert.ok(!items.some(i => i.title.startsWith('SHAMPOO')));

    assert.equal(http.calls[0]?.opts.headers?.['range'], `bytes=0-${524_288 - 1}`);
    const serialized = JSON.stringify(out);
    assert.doesNotMatch(serialized, /01218329000196/);
    assert.doesNotMatch(serialized, /08110617000171/);
  });

  it('returns blocked when the dataset host serves a challenge page', async () => {
    const http = new FakeHttp([
      {
        match: () => true,
        reply: { status: 403, text: '<html>Attention required! | Cloudflare</html>' },
      },
    ]);
    const out = await anvisaConnector.collect(makeCtx(http));
    assert.equal(out.status, 'blocked');
    assert.equal(out.reason, 'cloudflare_challenge');
    assert.equal(out.httpStatus, 403);
  });
});

describe('scrubPii', () => {
  it('redacts e-mail, CPF, CNPJ and phone patterns', () => {
    const cleaned = scrubPii('Fulano fulano@example.com CPF 123.456.789-01 CNPJ 12.345.678/0001-90 tel 11 98765-4321');
    assert.doesNotMatch(cleaned, /fulano@example\.com/);
    assert.doesNotMatch(cleaned, /123\.456\.789-01/);
    assert.doesNotMatch(cleaned, /12\.345\.678\/0001-90/);
    assert.doesNotMatch(cleaned, /98765-4321/);
  });
});

describe('sentiment + macro connectors end to end', () => {
  it('runs all three connectors through runCollectors into SQLite', async () => {
    const http = new FakeHttp([
      { match: url => url.includes('/company/shortname/'), reply: { status: 200, text: COMPANY_FIXTURE } },
      { match: url => url.includes('/companyComplains/'), reply: { status: 200, text: COMPLAINTS_FIXTURE } },
      { match: url => url.includes('api-comexstat.mdic.gov.br'), reply: { status: 200, text: COMEX_FIXTURE } },
      { match: url => url.includes('TA_CONSULTA_COSMETICOS.CSV'), reply: { status: 206, text: '', bytes: encodeLatin1(ANVISA_CSV) } },
    ]);
    const store = new MarketIntelStore(':memory:');
    try {
      const runs = await runCollectors(store, {
        connectors: [reclameAquiConnector, comexStatConnector, anvisaConnector],
        http,
        now: () => new Date('2026-12-04T12:00:00Z'),
        snapshotDate: '2026-12-04',
        keywords: ['protetor solar', 'serum'],
        limit: 20,
        concurrency: 1,
      });

      assert.deepEqual(
        runs.map(r => [r.source, r.status]),
        [
          ['reclame_aqui', 'ok'],
          ['comex_stat', 'ok'],
          ['anvisa', 'ok'],
        ],
      );
      const counts = store.counts();
      assert.equal(counts.macro_series, 12);
      assert.ok(counts.market_items >= 3);
      assert.ok(counts.market_signals >= 1);

      const latest = store.latestItems({ limit: 200 });
      const serialized = JSON.stringify(latest);
      assert.doesNotMatch(serialized, /joao@example\.com/);
      assert.doesNotMatch(serialized, /123\.456\.789-01/);
      assert.doesNotMatch(serialized, /01218329000196/);

      const health = store.sourceHealth();
      assert.equal(health.length, 3);
      assert.ok(health.every(h => h.last_status === 'ok'));
    } finally {
      store.close();
    }
  });
});
