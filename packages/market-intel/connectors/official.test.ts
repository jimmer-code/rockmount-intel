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
import { bcbMacroConnector } from './bcb.ts';
import { brasilApiCepConnector } from './brasilapi.ts';
import { ibgeConnector } from './ibge.ts';

interface MockResponse {
  status?: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
  throws?: boolean;
}

interface MockRoute {
  match: string;
  response: MockResponse;
}

class MockHttpClient implements HttpClient {
  readonly calls: string[] = [];
  private readonly routes: MockRoute[];

  constructor(routes: MockRoute[]) {
    this.routes = routes;
  }

  async request(url: string, _opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    this.calls.push(url);
    const route = this.routes.find(candidate => url.includes(candidate.match));
    if (!route) {
      return {
        url,
        status: 404,
        ok: false,
        headers: {},
        text: JSON.stringify({ name: 'NotFoundError', message: 'not found', type: 'service_error' }),
      };
    }
    if (route.response.throws) throw new Error('network_unreachable');
    const status = route.response.status ?? 200;
    return {
      url,
      status,
      ok: status >= 200 && status < 300,
      headers: route.response.headers ?? {},
      text: route.response.text ?? JSON.stringify(route.response.body ?? null),
    };
  }

  async getText(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    return this.request(url, { ...opts, method: 'GET' });
  }

  async getJson<T = unknown>(
    url: string,
    opts: HttpRequestOptions = {},
  ): Promise<{ status: number; ok: boolean; data: T | null; text: string; headers: Record<string, string> }> {
    const response = await this.request(url, opts);
    let data: T | null = null;
    try {
      data = JSON.parse(response.text) as T;
    } catch {
      data = null;
    }
    return {
      status: response.status,
      ok: response.ok && data !== null,
      data,
      text: response.text,
      headers: response.headers,
    };
  }
}

function context(http: HttpClient, ceps: string[] = []): ConnectorContext {
  return {
    http,
    now: () => new Date('2026-12-04T12:00:00Z'),
    snapshotDate: '2026-12-04',
    limit: 5,
    keywords: [],
    ceps,
  };
}

const sidraHeader = {
  NC: 'Nível Territorial (Código)',
  NN: 'Nível Territorial',
  MC: 'Unidade de Medida (Código)',
  MN: 'Unidade de Medida',
  V: 'Valor',
  D1C: 'Município (Código)',
  D1N: 'Município',
};

const ibgeStates = [
  { id: 35, sigla: 'SP', nome: 'São Paulo', regiao: { id: 3, sigla: 'SE', nome: 'Sudeste' } },
  { id: 33, sigla: 'RJ', nome: 'Rio de Janeiro', regiao: { id: 3, sigla: 'SE', nome: 'Sudeste' } },
];

const ibgeMunicipalities = [
  { id: 3550308, nome: 'São Paulo' },
  { id: 3509502, nome: 'Campinas' },
  { id: 3304557, nome: 'Rio de Janeiro' },
];

const populationStates = [
  sidraHeader,
  { NC: '3', D1C: '35', D1N: 'São Paulo', V: '44411238' },
  { NC: '3', D1C: '33', D1N: 'Rio de Janeiro', V: '16055174' },
];

const populationMunicipalities = [
  sidraHeader,
  { NC: '6', D1C: '3550308', D1N: 'São Paulo - SP', V: '11451999' },
  { NC: '6', D1C: '3509502', D1N: 'Campinas - SP', V: '1139047' },
  { NC: '6', D1C: '3304557', D1N: 'Rio de Janeiro - RJ', V: '6211423' },
];

const incomeStates = [
  sidraHeader,
  { NC: '3', D1C: '35', D1N: 'São Paulo', V: '2000.50' },
  { NC: '3', D1C: '33', D1N: 'Rio de Janeiro', V: '1800.00' },
];

const incomeMunicipalities = [
  sidraHeader,
  { NC: '6', D1C: '3550308', D1N: 'São Paulo - SP', V: '4299.91' },
  { NC: '6', D1C: '3509502', D1N: 'Campinas - SP', V: '1900.00' },
  { NC: '6', D1C: '3304557', D1N: 'Rio de Janeiro - RJ', V: '2100.00' },
];

function ibgeRoutes(): MockRoute[] {
  return [
    { match: '/localidades/estados', response: { body: ibgeStates } },
    { match: '/localidades/municipios', response: { body: ibgeMunicipalities } },
    { match: '/values/t/4714/n3/all', response: { body: populationStates } },
    { match: '/values/t/4714/n6/all', response: { body: populationMunicipalities } },
    { match: '/values/t/10295/n3/all', response: { body: incomeStates } },
    { match: '/values/t/10295/n6/all', response: { body: incomeMunicipalities } },
  ];
}

const brasilApiPaulista = {
  cep: '01310100',
  state: 'SP',
  city: 'São Paulo',
  neighborhood: 'Bela Vista',
  street: 'Avenida Paulista',
  timezoneName: 'America/Sao_Paulo',
  location: { type: 'Point', coordinates: { longitude: '-46.6558', latitude: '-23.5640' } },
  ibge: { city: '3550308', state: '35' },
};

const viaCepAssembleia = {
  cep: '20041-001',
  logradouro: 'Rua da Assembleia',
  complemento: 'de 1 ao fim - lado ímpar',
  bairro: 'Centro',
  localidade: 'Rio de Janeiro',
  uf: 'RJ',
  ibge: '3304557',
};

function cepRoutes(): MockRoute[] {
  return [
    { match: 'cep/v2/01310100', response: { body: brasilApiPaulista } },
    { match: 'cep/v2/20041001', response: { status: 404, body: { name: 'CepPromiseError', type: 'service_error' } } },
    { match: 'viacep.com.br/ws/20041001', response: { body: viaCepAssembleia } },
    { match: 'cep/v2/99999999', response: { status: 404, body: { name: 'CepPromiseError', type: 'service_error' } } },
    { match: 'viacep.com.br/ws/99999999', response: { body: { erro: true } } },
  ];
}

function bcbRoutes(): MockRoute[] {
  return [
    {
      match: 'bcdata.sgs.1/dados',
      response: {
        body: [
          { data: '02/12/2026', valor: '5.5912' },
          { data: '03/12/2026', valor: '5.6065' },
        ],
      },
    },
    {
      match: 'bcdata.sgs.432/dados',
      response: {
        body: [
          { data: '08/12/2026', valor: '13.75' },
          { data: '09/12/2026', valor: '13.75' },
        ],
      },
    },
    {
      match: 'bcdata.sgs.433/dados',
      response: {
        body: [
          { data: '01/09/2026', valor: '0.82' },
          { data: '01/10/2026', valor: '0.14' },
        ],
      },
    },
    {
      match: 'api.frankfurter.dev/v1/latest',
      response: {
        body: { amount: 1, base: 'USD', date: '2026-12-03', rates: { CNY: 7.09, BRL: 5.6065 } },
      },
    },
  ];
}

describe('IBGE official connector', () => {
  it('merges states, municipalities, population, and income from live-shaped SIDRA rows', async () => {
    const http = new MockHttpClient(ibgeRoutes());
    const out = await ibgeConnector.collect(context(http));

    assert.equal(out.status, 'ok');
    assert.equal(out.regions?.length, 5);
    assert.equal(out.meta?.['states'], 2);
    assert.equal(out.meta?.['municipalities'], 3);

    const stateSp = out.regions?.find(region => region.ibgeCode === '35');
    assert.equal(stateSp?.level, 'state');
    assert.equal(stateSp?.uf, 'SP');
    assert.equal(stateSp?.name, 'São Paulo');
    assert.equal(stateSp?.population, 44411238);
    assert.equal(stateSp?.avgIncomeBrl, 2000.5);
    assert.equal(stateSp?.incomeTier, 'B');
    assert.equal(stateSp?.parentCode, '3');

    const citySp = out.regions?.find(region => region.ibgeCode === '3550308');
    assert.equal(citySp?.level, 'municipality');
    assert.equal(citySp?.uf, 'SP');
    assert.equal(citySp?.name, 'São Paulo');
    assert.equal(citySp?.parentCode, '35');
    assert.equal(citySp?.population, 11451999);
    assert.equal(citySp?.incomeTier, 'A');
    assert.equal(out.regions?.find(region => region.ibgeCode === '3509502')?.incomeTier, 'C');
    assert.equal(out.regions?.find(region => region.ibgeCode === '3304557')?.incomeTier, 'B');
    assert.equal(citySp?.extra?.['referenceYear'], 2022);
  });

  it('returns partial regions when SIDRA income tables fail but localidades succeed', async () => {
    const routes = ibgeRoutes().map(route =>
      route.match.includes('10295') ? { ...route, response: { status: 503, body: { error: 'unavailable' } } } : route,
    );
    const http = new MockHttpClient(routes);
    const out = await ibgeConnector.collect(context(http));

    assert.equal(out.status, 'partial');
    assert.match(out.reason ?? '', /sidra_income_states/);
    assert.equal(out.regions?.length, 5);
    assert.equal(out.regions?.find(region => region.ibgeCode === '35')?.population, 44411238);
    assert.equal(out.regions?.find(region => region.ibgeCode === '35')?.avgIncomeBrl, null);
    assert.equal(out.meta?.['incomeRows'], 0);
  });

  it('returns blocked when both localidades endpoints fail', async () => {
    const routes = ibgeRoutes().map(route =>
      route.match.includes('/localidades/') ? { ...route, response: { status: 500, body: { error: 'down' } } } : route,
    );
    const http = new MockHttpClient(routes);
    const out = await ibgeConnector.collect(context(http));

    assert.equal(out.status, 'blocked');
    assert.match(out.reason ?? '', /ibge_localidades_unavailable/);
    assert.equal(out.regions?.length ?? 0, 0);
    assert.equal(out.httpStatus, 500);
  });
});

describe('BrasilAPI CEP connector', () => {
  it('uses BrasilAPI v2 when available and normalizes geolocation + IBGE code', async () => {
    const http = new MockHttpClient(cepRoutes());
    const out = await brasilApiCepConnector.collect(context(http, ['01310-100']));

    assert.equal(out.status, 'ok');
    const row = out.ceps?.[0];
    assert.equal(row?.cep, '01310100');
    assert.equal(row?.uf, 'SP');
    assert.equal(row?.municipality, 'São Paulo');
    assert.equal(row?.neighborhood, 'Bela Vista');
    assert.equal(row?.street, 'Avenida Paulista');
    assert.equal(row?.ibgeCode, '3550308');
    assert.equal(row?.lat, -23.564);
    assert.equal(row?.lng, -46.6558);
    assert.equal(row?.extra?.['provider'], 'brasilapi');
    assert.ok(http.calls.every(url => !url.includes('viacep.com.br')));
  });

  it('falls back to ViaCEP when BrasilAPI v2 fails', async () => {
    const http = new MockHttpClient(cepRoutes());
    const out = await brasilApiCepConnector.collect(context(http, ['20041001']));

    assert.equal(out.status, 'ok');
    assert.equal(out.meta?.['viaViaCep'], 1);
    const row = out.ceps?.[0];
    assert.equal(row?.cep, '20041001');
    assert.equal(row?.uf, 'RJ');
    assert.equal(row?.municipality, 'Rio de Janeiro');
    assert.equal(row?.neighborhood, 'Centro');
    assert.equal(row?.street, 'Rua da Assembleia');
    assert.equal(row?.ibgeCode, '3304557');
    assert.equal(row?.extra?.['provider'], 'viacep');
    assert.ok(http.calls.some(url => url.includes('brasilapi.com.br')));
    assert.ok(http.calls.some(url => url.includes('viacep.com.br')));
  });

  it('reports partial results when one CEP fails both providers', async () => {
    const http = new MockHttpClient(cepRoutes());
    const out = await brasilApiCepConnector.collect(context(http, ['01310100', '99999999']));

    assert.equal(out.status, 'partial');
    assert.equal(out.ceps?.length, 1);
    assert.match(out.reason ?? '', /cep_lookup_failed:99999999/);
    assert.equal(Array.isArray(out.meta?.['failedCeps']) ? out.meta['failedCeps'].length : -1, 1);
  });

  it('returns blocked when every CEP fails', async () => {
    const http = new MockHttpClient(cepRoutes());
    const out = await brasilApiCepConnector.collect(context(http, ['99999999']));

    assert.equal(out.status, 'blocked');
    assert.equal(out.ceps?.length ?? 0, 0);
  });
});

describe('BCB macro connector', () => {
  it('maps SGS dd/mm/yyyy dates into ISO periods and adds optional usd_cny', async () => {
    const http = new MockHttpClient(bcbRoutes());
    const out = await bcbMacroConnector.collect(context(http));

    assert.equal(out.status, 'ok');
    assert.equal(out.macro?.length, 7);
    const usd = out.macro?.find(row => row.seriesKey === 'usd_brl_ptax_sell' && row.period === '2026-12-03');
    assert.equal(usd?.value, 5.6065);
    assert.equal(usd?.unit, 'BRL');
    assert.equal(usd?.regionKey, 'BR');
    assert.equal(usd?.source, 'bcb_macro');
    assert.deepEqual(usd?.extra, { sgsCode: 1, name: 'Dólar americano (PTAX venda)' });

    const selic = out.macro?.find(row => row.seriesKey === 'meta_selic');
    assert.equal(selic?.period, '2026-12-08');
    assert.equal(selic?.unit, '% a.a.');

    const ipca = out.macro?.find(row => row.seriesKey === 'ipca_monthly' && row.period === '2026-10-01');
    assert.equal(ipca?.value, 0.14);
    assert.equal(ipca?.unit, '% a.m.');

    const cny = out.macro?.find(row => row.seriesKey === 'usd_cny');
    assert.equal(cny?.period, '2026-12-03');
    assert.equal(cny?.value, 7.09);
    assert.equal(cny?.unit, 'CNY');
    assert.equal(cny?.extra?.['provider'], 'frankfurter_ecb');
  });

  it('caps each SGS request at the API maximum of 20 rows even when the caller asks for more', async () => {
    const http = new MockHttpClient(bcbRoutes());
    const out = await bcbMacroConnector.collect({ ...context(http), limit: 25 });

    assert.equal(out.status, 'ok');
    assert.equal(http.calls.length, 4);
    assert.ok(http.calls.filter(url => url.includes('bcdata.sgs')).every(url => url.includes('/dados/ultimos/20?')));
    assert.equal(out.meta?.['requestedPerSeries'], 20);
  });

  it('keeps other series when one SGS series fails', async () => {
    const routes = bcbRoutes().map(route =>
      route.match.includes('sgs.433') ? { ...route, response: { status: 500, body: { error: 'down' } } } : route,
    );
    const http = new MockHttpClient(routes);
    const out = await bcbMacroConnector.collect(context(http));

    assert.equal(out.status, 'partial');
    assert.equal(out.macro?.length, 5);
    assert.equal(out.macro?.some(row => row.seriesKey === 'ipca_monthly'), false);
    assert.match(out.reason ?? '', /sgs_433/);
  });

  it('keeps core BCB series ok when the optional usd_cny cross rate fails', async () => {
    const routes = bcbRoutes().map(route =>
      route.match.includes('frankfurter') ? { ...route, response: { status: 500, body: { error: 'down' } } } : route,
    );
    const http = new MockHttpClient(routes);
    const out = await bcbMacroConnector.collect(context(http));

    assert.equal(out.status, 'ok');
    assert.equal(out.macro?.length, 6);
    assert.equal(out.macro?.some(row => row.seriesKey === 'usd_cny'), false);
    assert.deepEqual(out.meta?.['optionalFailures'], ['usd_cny:invalid_json']);
  });

  it('returns blocked when every SGS series fails', async () => {
    const http = new MockHttpClient(
      bcbRoutes().map(route => ({ ...route, response: { status: 403, body: { error: 'denied' } } })),
    );
    const out = await bcbMacroConnector.collect(context(http));

    assert.equal(out.status, 'blocked');
    assert.equal(out.macro?.length ?? 0, 0);
  });
});

describe('official connectors through the runner', () => {
  it('upserts all three sources idempotently into SQLite', async () => {
    const http = new MockHttpClient([...ibgeRoutes(), ...cepRoutes(), ...bcbRoutes()]);
    const store = new MarketIntelStore(':memory:');
    try {
      const connectors = [ibgeConnector, brasilApiCepConnector, bcbMacroConnector];
      const first = await runCollectors(store, {
        connectors,
        http,
        snapshotDate: '2026-12-04',
        ceps: ['01310100', '20041001'],
      });
      assert.deepEqual(
        first.map(run => run.status),
        ['ok', 'ok', 'ok'],
      );
      const firstCounts = store.counts();
      assert.equal(firstCounts.geo_regions, 5);
      assert.equal(firstCounts.geo_cep_cache, 2);
      assert.equal(firstCounts.macro_series, 7);

      const second = await runCollectors(store, {
        connectors,
        http,
        snapshotDate: '2026-12-04',
        ceps: ['01310100', '20041001'],
      });
      assert.deepEqual(
        second.map(run => run.status),
        ['ok', 'ok', 'ok'],
      );
      const secondCounts = store.counts();
      assert.equal(secondCounts.geo_regions, firstCounts.geo_regions);
      assert.equal(secondCounts.geo_cep_cache, firstCounts.geo_cep_cache);
      assert.equal(secondCounts.macro_series, firstCounts.macro_series);
    } finally {
      store.close();
    }
  });
});
