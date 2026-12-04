import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GeoMunicipalitiesCompact } from '../data/contract.ts';
import { formatCep, lookupCep, parseBrasilApiCep, parseCep, parseViaCep, type Cep, type HttpJson } from './cep.ts';

const index: GeoMunicipalitiesCompact = {
  schemaVersion: '1.0',
  scope: 'public',
  market: 'BR',
  editionDate: '2026-12-04',
  fields: ['uf', 'name', 'pop', 'inc', 'tier', 'pct'],
  rows: {
    '3550308': ['SP', 'São Paulo', 11451999, 2713.36, 'B', 99.26],
    '2927408': ['BA', 'Salvador', 2417678, 1770.35, 'C', 87.38],
    '5300108': ['DF', 'Brasília', 2817381, 2999.18, 'A', 99.9],
  },
};

const loadIndex = async () => index;

function stub(responses: Record<string, HttpJson | Error>) {
  const calls: string[] = [];
  const fetchJson = async (url: string): Promise<HttpJson> => {
    calls.push(url);
    const hit = Object.entries(responses).find(([prefix]) => url.startsWith(prefix))?.[1];
    if (!hit) throw new Error(`unexpected request ${url}`);
    if (hit instanceof Error) throw hit;
    return hit;
  };
  return { fetchJson, calls };
}

const BRASILAPI = 'https://brasilapi.com.br/';
const VIACEP = 'https://viacep.com.br/';

describe('parseCep', () => {
  it('accepts 8 digits with or without the mask and rejects everything else', () => {
    assert.equal(parseCep('01310-100'), '01310100');
    assert.equal(parseCep(' 22041 001 '), '22041001');
    assert.equal(parseCep('0131010'), null);
    assert.equal(parseCep('013101000'), null);
    assert.equal(parseCep('00000-000'), null);
    assert.equal(parseCep('abc'), null);
    assert.equal(formatCep('40020000' as Cep), '40020-000');
  });
});

describe('provider payload parsing', () => {
  it('reads a BrasilAPI v2 address, with or without an IBGE block', () => {
    const cep = '01310100' as Cep;
    const parsed = parseBrasilApiCep(cep, { cep, state: 'SP', city: 'São Paulo', neighborhood: 'Bela Vista', street: 'Avenida Paulista' });
    assert.deepEqual(parsed, {
      cep, uf: 'SP', city: 'São Paulo', neighborhood: 'Bela Vista', street: 'Avenida Paulista', ibgeCode: null, provider: 'brasilapi',
    });
    assert.equal(parseBrasilApiCep(cep, { state: 'SP', city: 'São Paulo', ibge: { city: '3550308' } })?.ibgeCode, '3550308');
    assert.equal(parseBrasilApiCep(cep, { name: 'CepPromiseError', type: 'service_error' }), null);
  });

  it('reads ViaCEP and treats {"erro": "true"} as a miss', () => {
    const cep = '01310100' as Cep;
    assert.equal(parseViaCep(cep, { uf: 'SP', localidade: 'São Paulo', ibge: '3550308' })?.ibgeCode, '3550308');
    assert.equal(parseViaCep(cep, { erro: 'true' }), null);
    assert.equal(parseViaCep(cep, { erro: true }), null);
  });
});

describe('lookupCep', () => {
  it('joins a BrasilAPI address to the municipality index by state and accent-folded city name', async () => {
    const { fetchJson, calls } = stub({ [BRASILAPI]: { status: 200, body: { state: 'BA', city: 'SALVADOR', street: 'Rua Chile' } } });
    const result = await lookupCep('40020000' as Cep, fetchJson, loadIndex);
    assert.equal(result.kind, 'found');
    if (result.kind !== 'found') return;
    assert.equal(result.municipality.ibgeCode, '2927408');
    assert.equal(result.municipality.incomeTier, 'C');
    assert.equal(result.municipality.incomePercentile, 87.38);
    assert.equal(result.address.provider, 'brasilapi');
    assert.equal(calls.length, 1);
  });

  it('falls back to ViaCEP when BrasilAPI reports an upstream failure as 404', async () => {
    const { fetchJson, calls } = stub({
      [BRASILAPI]: { status: 404, body: { name: 'CepPromiseError', type: 'service_error' } },
      [VIACEP]: { status: 200, body: { uf: 'SP', localidade: 'São Paulo', ibge: '3550308', logradouro: 'Avenida Paulista' } },
    });
    const result = await lookupCep('01310100' as Cep, fetchJson, loadIndex);
    assert.equal(result.kind, 'found');
    if (result.kind !== 'found') return;
    assert.equal(result.address.provider, 'viacep');
    assert.equal(result.municipality.name, 'São Paulo');
    assert.equal(result.municipality.population, 11451999);
    assert.deepEqual(calls, ['https://brasilapi.com.br/api/cep/v2/01310100', 'https://viacep.com.br/ws/01310100/json/']);
    assert.deepEqual(result.attempts.map(a => [a.provider, a.outcome]), [['brasilapi', 'not_found'], ['viacep', 'ok']]);
  });

  it('falls back to ViaCEP when BrasilAPI is unreachable', async () => {
    const { fetchJson } = stub({
      [BRASILAPI]: new TypeError('Failed to fetch'),
      [VIACEP]: { status: 200, body: { uf: 'DF', localidade: 'Brasília', ibge: '5300108' } },
    });
    const result = await lookupCep('70040010' as Cep, fetchJson, loadIndex);
    assert.equal(result.kind, 'found');
  });

  it('reports not_found only when ViaCEP confirms the miss', async () => {
    const { fetchJson } = stub({ [BRASILAPI]: { status: 404, body: {} }, [VIACEP]: { status: 200, body: { erro: 'true' } } });
    assert.equal((await lookupCep('99999999' as Cep, fetchJson, loadIndex)).kind, 'not_found');
  });

  it('reports unavailable when no provider can answer', async () => {
    const { fetchJson } = stub({ [BRASILAPI]: { status: 404, body: {} }, [VIACEP]: new TypeError('offline') });
    assert.equal((await lookupCep('01310100' as Cep, fetchJson, loadIndex)).kind, 'unavailable');
  });

  it('returns the address as unmatched when its municipality is missing from the index', async () => {
    const { fetchJson } = stub({
      [BRASILAPI]: { status: 200, body: { state: 'AM', city: 'Manaus' } },
      [VIACEP]: { status: 200, body: { uf: 'AM', localidade: 'Manaus', ibge: '1302603' } },
    });
    const result = await lookupCep('69005010' as Cep, fetchJson, loadIndex);
    assert.equal(result.kind, 'unmatched');
    if (result.kind === 'unmatched') assert.equal(result.address.city, 'Manaus');
  });
});
