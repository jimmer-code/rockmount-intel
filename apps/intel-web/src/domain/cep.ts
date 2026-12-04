// Live CEP scout: a browser-side lookup against public, CORS-enabled Brazilian CEP APIs
// (BrasilAPI v2 first, ViaCEP as fallback), joined locally to the 5,571-municipality index.
import type { BrazilIncomeTier, GeoMunicipalitiesCompact } from '../data/contract.ts';

export type Cep = string & { readonly __brand: 'Cep' };

export function parseCep(input: string): Cep | null {
  const digits = input.replace(/\D/g, '');
  if (digits.length !== 8 || /^0+$/.test(digits)) return null;
  return digits as Cep;
}

export function formatCep(cep: Cep): string {
  return `${cep.slice(0, 5)}-${cep.slice(5)}`;
}

export type CepProvider = 'brasilapi' | 'viacep';

export interface CepAddress {
  cep: Cep;
  uf: string;
  city: string;
  neighborhood: string | null;
  street: string | null;
  ibgeCode: string | null;
  provider: CepProvider;
}

export interface MunicipalityProfile {
  ibgeCode: string;
  uf: string;
  name: string;
  population: number;
  avgIncomeBrl: number | null;
  incomeTier: BrazilIncomeTier | null;
  incomePercentile: number | null;
}

export type CepLookupResult =
  | { kind: 'found'; address: CepAddress; municipality: MunicipalityProfile; attempts: CepAttempt[] }
  | { kind: 'unmatched'; address: CepAddress; attempts: CepAttempt[] }
  | { kind: 'not_found'; attempts: CepAttempt[] }
  | { kind: 'unavailable'; attempts: CepAttempt[] };

export interface CepAttempt {
  provider: CepProvider;
  outcome: 'ok' | 'not_found' | 'error';
  detail: string;
}

export interface HttpJson {
  status: number;
  body: unknown;
}

export type FetchJson = (url: string) => Promise<HttpJson>;

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function ibge7(value: unknown): string | null {
  const raw = typeof value === 'number' ? String(value) : text(value);
  return raw && /^\d{7}$/.test(raw) ? raw : null;
}

export function parseBrasilApiCep(cep: Cep, body: unknown): CepAddress | null {
  const json = record(body);
  if (!json) return null;
  const uf = text(json['state'])?.toUpperCase() ?? null;
  const city = text(json['city']);
  if (!uf || !city) return null;
  return {
    cep,
    uf,
    city,
    neighborhood: text(json['neighborhood']),
    street: text(json['street']),
    ibgeCode: ibge7(record(json['ibge'])?.['city']),
    provider: 'brasilapi',
  };
}

export function isViaCepMiss(body: unknown): boolean {
  const flag = record(body)?.['erro'];
  return flag === true || flag === 'true';
}

export function parseViaCep(cep: Cep, body: unknown): CepAddress | null {
  const json = record(body);
  if (!json || isViaCepMiss(json)) return null;
  const uf = text(json['uf'])?.toUpperCase() ?? null;
  const city = text(json['localidade']);
  if (!uf || !city) return null;
  return {
    cep,
    uf,
    city,
    neighborhood: text(json['bairro']),
    street: text(json['logradouro']),
    ibgeCode: ibge7(json['ibge']),
    provider: 'viacep',
  };
}

export function foldName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function municipalityProfile(index: GeoMunicipalitiesCompact, ibgeCode: string): MunicipalityProfile | null {
  const row = index.rows[ibgeCode];
  if (!row) return null;
  const [uf, name, population, avgIncomeBrl, tier, percentile] = row;
  return {
    ibgeCode,
    uf,
    name,
    population,
    avgIncomeBrl,
    incomeTier: (tier as BrazilIncomeTier | null) ?? null,
    incomePercentile: percentile,
  };
}

// BrasilAPI v2 does not always carry the IBGE code; fall back to (UF, folded city name),
// which is unique inside a state.
export function resolveMunicipality(index: GeoMunicipalitiesCompact, address: CepAddress): MunicipalityProfile | null {
  if (address.ibgeCode) {
    const byCode = municipalityProfile(index, address.ibgeCode);
    if (byCode) return byCode;
  }
  const wanted = foldName(address.city);
  for (const [code, [uf, name]] of Object.entries(index.rows)) {
    if (uf === address.uf && foldName(name) === wanted) return municipalityProfile(index, code);
  }
  return null;
}

export const BRASILAPI_CEP_URL = 'https://brasilapi.com.br/api/cep/v2/';
export const VIACEP_URL = 'https://viacep.com.br/ws/';

interface ProviderSpec {
  provider: CepProvider;
  url: (cep: Cep) => string;
  parse: (cep: Cep, body: unknown) => CepAddress | null;
}

const PROVIDERS: readonly ProviderSpec[] = [
  { provider: 'brasilapi', url: cep => `${BRASILAPI_CEP_URL}${cep}`, parse: parseBrasilApiCep },
  { provider: 'viacep', url: cep => `${VIACEP_URL}${cep}/json/`, parse: parseViaCep },
];

// Tries each provider in order until one yields an address that joins to the municipality index.
// A provider answering "not found" does not end the search: BrasilAPI often reports upstream
// outages as 404, so ViaCEP still gets a turn.
export async function lookupCep(
  cep: Cep,
  fetchJson: FetchJson,
  loadIndex: () => Promise<GeoMunicipalitiesCompact>,
): Promise<CepLookupResult> {
  const attempts: CepAttempt[] = [];
  let unmatched: CepAddress | null = null;
  for (const spec of PROVIDERS) {
    let response: HttpJson;
    try {
      response = await fetchJson(spec.url(cep));
    } catch (error) {
      attempts.push({ provider: spec.provider, outcome: 'error', detail: error instanceof Error ? error.message : 'network_error' });
      continue;
    }
    const address = response.status >= 200 && response.status < 300 ? spec.parse(cep, response.body) : null;
    if (!address) {
      const miss = response.status === 404 || (spec.provider === 'viacep' && isViaCepMiss(response.body));
      attempts.push({ provider: spec.provider, outcome: miss ? 'not_found' : 'error', detail: `HTTP ${response.status}` });
      continue;
    }
    attempts.push({ provider: spec.provider, outcome: 'ok', detail: `HTTP ${response.status}` });
    const municipality = resolveMunicipality(await loadIndex(), address);
    if (municipality) return { kind: 'found', address, municipality, attempts };
    unmatched ??= address;
  }
  if (unmatched) return { kind: 'unmatched', address: unmatched, attempts };
  // ViaCEP is asked last and answers a definite miss; BrasilAPI also returns 404 during upstream outages.
  return attempts.at(-1)?.outcome === 'not_found' ? { kind: 'not_found', attempts } : { kind: 'unavailable', attempts };
}
