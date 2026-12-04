// Brazilian CEP (postal code) connector.
// Primary: BrasilAPI v2 (address + OpenStreetMap geolocation + IBGE codes).
// Fallback: ViaCEP when BrasilAPI fails or cannot resolve the CEP.
// All endpoints are public, read-only, and require no authentication.
import {
  normalizeCep,
  type ConnectorContext,
  type ConnectorOutput,
  type GeoCepInput,
  type HttpClient,
  type MarketConnector,
} from '../types.ts';

const BRASILAPI_CEP_URL = 'https://brasilapi.com.br/api/cep/v2';
const VIACEP_URL = 'https://viacep.com.br/ws';

interface BrasilApiCep {
  cep?: unknown;
  state?: unknown;
  city?: unknown;
  neighborhood?: unknown;
  street?: unknown;
  timezoneName?: unknown;
  location?: {
    coordinates?: {
      longitude?: unknown;
      latitude?: unknown;
    } | null;
  } | null;
  ibge?: {
    city?: unknown;
    state?: unknown;
  } | null;
  name?: unknown;
  type?: unknown;
}

interface ViaCepResponse {
  erro?: unknown;
  cep?: unknown;
  uf?: unknown;
  localidade?: unknown;
  bairro?: unknown;
  logradouro?: unknown;
  ibge?: unknown;
}

interface Fetched<T> {
  data: T | null;
  status: number;
  error: string | null;
}

async function fetchJson<T>(http: HttpClient, url: string): Promise<Fetched<T>> {
  try {
    const res = await http.getJson<T>(url, { timeoutMs: 20_000, maxRetries: 1 });
    if (res.data === null) {
      return { data: null, status: res.status, error: res.ok ? 'invalid_json' : `http_${res.status}` };
    }
    return { data: res.data, status: res.status, error: null };
  } catch (e) {
    return { data: null, status: 0, error: e instanceof Error ? e.message : 'request_failed' };
  }
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asCoordinate(value: unknown, min: number, max: number): number | null {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < min || numeric > max) return null;
  return numeric;
}

function isBrasilApiCep(value: BrasilApiCep | null): value is BrasilApiCep {
  if (!value || typeof value !== 'object') return false;
  // Error payloads carry name/type/message; successful addresses carry state/city.
  if (typeof value.type === 'string' && typeof value.name === 'string') return false;
  return asTrimmedString(value.state) !== null && asTrimmedString(value.city) !== null;
}

function isViaCepErro(value: ViaCepResponse): boolean {
  return value.erro === true || value.erro === 'true';
}

function fromBrasilApi(cep: string, data: BrasilApiCep): GeoCepInput | null {
  const uf = asTrimmedString(data.state);
  const municipality = asTrimmedString(data.city);
  if (!uf || !municipality) return null;
  const ibgeCity = asTrimmedString(data.ibge?.city);
  const coordinates = data.location?.coordinates;
  const extra: Record<string, unknown> = { provider: 'brasilapi' };
  const timezone = asTrimmedString(data.timezoneName);
  if (timezone) extra['timezoneName'] = timezone;
  return {
    cep,
    uf: uf.toUpperCase(),
    municipality,
    ibgeCode: ibgeCity && /^\d{7}$/.test(ibgeCity) ? ibgeCity : null,
    neighborhood: asTrimmedString(data.neighborhood),
    street: asTrimmedString(data.street),
    lat: asCoordinate(coordinates?.latitude, -90, 90),
    lng: asCoordinate(coordinates?.longitude, -180, 180),
    source: 'brasilapi_cep',
    extra,
  };
}

function fromViaCep(cep: string, data: ViaCepResponse): GeoCepInput | null {
  if (isViaCepErro(data)) return null;
  const uf = asTrimmedString(data.uf);
  const municipality = asTrimmedString(data.localidade);
  if (!uf || !municipality) return null;
  const ibgeCode = asTrimmedString(data.ibge);
  return {
    cep,
    uf: uf.toUpperCase(),
    municipality,
    ibgeCode: ibgeCode && /^\d{7}$/.test(ibgeCode) ? ibgeCode : null,
    neighborhood: asTrimmedString(data.bairro),
    street: asTrimmedString(data.logradouro),
    lat: null,
    lng: null,
    source: 'brasilapi_cep',
    extra: { provider: 'viacep' },
  };
}

export const brasilApiCepConnector: MarketConnector = {
  id: 'brasilapi_cep',
  label: 'BrasilAPI CEP v2 (ViaCEP fallback)',
  tier: 'official_api',
  defaultEnabled: true,

  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const ceps = [...new Set(ctx.ceps.map(normalizeCep).filter((cep): cep is string => cep !== null))];
    const rows: GeoCepInput[] = [];
    const failures: string[] = [];
    let viaBrasilApi = 0;
    let viaFallback = 0;
    let lastHttpStatus = 0;

    for (const cep of ceps) {
      const primary = await fetchJson<BrasilApiCep>(ctx.http, `${BRASILAPI_CEP_URL}/${cep}`);
      lastHttpStatus = primary.status || lastHttpStatus;
      if (isBrasilApiCep(primary.data)) {
        const row = fromBrasilApi(cep, primary.data);
        if (row) {
          rows.push(row);
          viaBrasilApi++;
          continue;
        }
      }

      // BrasilAPI aggregates several providers itself; when it errors, go straight to ViaCEP.
      const fallback = await fetchJson<ViaCepResponse>(ctx.http, `${VIACEP_URL}/${cep}/json/`);
      lastHttpStatus = fallback.status || lastHttpStatus;
      const row = fallback.data ? fromViaCep(cep, fallback.data) : null;
      if (row) {
        rows.push(row);
        viaFallback++;
        continue;
      }

      failures.push(`${cep}:${fallback.error ?? primary.error ?? 'not_found'}`);
    }

    const status: ConnectorOutput['status'] =
      failures.length === 0 ? 'ok' : rows.length > 0 ? 'partial' : 'blocked';

    return {
      status,
      reason: failures.length ? `cep_lookup_failed:${failures.join(';')}` : undefined,
      httpStatus: lastHttpStatus || undefined,
      ceps: rows,
      meta: {
        requested: ceps.length,
        resolved: rows.length,
        viaBrasilApi,
        viaViaCep: viaFallback,
        failedCeps: failures,
      },
    };
  },
};
