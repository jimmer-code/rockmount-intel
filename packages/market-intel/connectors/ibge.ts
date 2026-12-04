// IBGE official public API connector: 27 states, ~5.5k municipalities, and
// Censo 2022 population / average household income per capita from SIDRA.
// Endpoints used (all public, no auth):
//   https://servicodados.ibge.gov.br/api/v1/localidades/estados
//   https://servicodados.ibge.gov.br/api/v1/localidades/municipios
//   https://apisidra.ibge.gov.br/values/t/4714/...   (population, variable 93)
//   https://apisidra.ibge.gov.br/values/t/10295/...  (avg income, variable 13431)
import type {
  ConnectorContext,
  ConnectorOutput,
  GeoRegionInput,
  HttpClient,
  IncomeTier,
  MarketConnector,
} from '../types.ts';

const LOCALIDADES_URL = 'https://servicodados.ibge.gov.br/api/v1/localidades';
const SIDRA_URL = 'https://apisidra.ibge.gov.br/values';
const SIDRA_YEAR = '2022';
const POPULATION_TABLE = '4714';
const POPULATION_VARIABLE = '93';
const INCOME_TABLE = '10295';
const INCOME_VARIABLE = '13431';
// Censo 2022 average nominal monthly household income per capita, in BRL.
// Calibrated to the empirical 2022 census distribution: Brazil's richest municipalities cluster
// around R$ 2.8k–R$ 4.3k per capita/month, so a minimum-wage multiple would make tier A empty.

interface IbgeRegion {
  id: number | string;
  sigla: string;
  nome: string;
}

interface IbgeState {
  id: number | string;
  sigla: string;
  nome: string;
  regiao?: IbgeRegion | null;
}

interface IbgeMunicipality {
  id: number | string;
  nome: string;
}

interface SidraRow {
  V?: string;
  D1C?: string;
}

interface Fetched<T> {
  data: T | null;
  status: number;
  error: string | null;
}

async function fetchJson<T>(http: HttpClient, url: string): Promise<Fetched<T>> {
  try {
    const res = await http.getJson<T>(url, { timeoutMs: 60_000, maxRetries: 1 });
    if (res.data === null) {
      return { data: null, status: res.status, error: res.ok ? 'invalid_json' : `http_${res.status}` };
    }
    return { data: res.data, status: res.status, error: null };
  } catch (e) {
    return { data: null, status: 0, error: e instanceof Error ? e.message : 'request_failed' };
  }
}

function sidraUrl(table: string, level: 3 | 6, variable: string): string {
  return `${SIDRA_URL}/t/${table}/n${level}/all/v/${variable}/p/${SIDRA_YEAR}`;
}

function parseSidraNumber(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '...' || trimmed === '..' || trimmed === 'X') return null;
  const normalized = trimmed.includes(',') ? trimmed.replaceAll('.', '').replace(',', '.') : trimmed;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function sidraMap(rows: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(rows)) return out;
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as SidraRow;
    const code = typeof row.D1C === 'string' ? row.D1C.trim() : '';
    const value = parseSidraNumber(row.V);
    if (code && value !== null) out.set(code, value);
  }
  return out;
}

function incomeTierFor(avgIncomeBrl: number): IncomeTier {
  if (avgIncomeBrl >= 2800) return 'A';
  if (avgIncomeBrl >= 2000) return 'B';
  if (avgIncomeBrl >= 1400) return 'C';
  if (avgIncomeBrl >= 900) return 'D';
  return 'E';
}

function isIbgeState(value: unknown): value is IbgeState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<IbgeState>;
  return typeof state.id === 'number' || typeof state.id === 'string';
}

function isIbgeMunicipality(value: unknown): value is IbgeMunicipality {
  if (!value || typeof value !== 'object') return false;
  const municipality = value as Partial<IbgeMunicipality>;
  return (typeof municipality.id === 'number' || typeof municipality.id === 'string') && typeof municipality.nome === 'string';
}

function mergeMaps(target: Map<string, number>, source: Map<string, number>): void {
  for (const [key, value] of source) target.set(key, value);
}

export const ibgeConnector: MarketConnector = {
  id: 'ibge',
  label: 'IBGE Localidades + Censo 2022',
  tier: 'official_api',
  defaultEnabled: true,

  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const failures: string[] = [];
    const [statesRes, municipalitiesRes] = await Promise.all([
      fetchJson<IbgeState[]>(ctx.http, `${LOCALIDADES_URL}/estados`),
      fetchJson<IbgeMunicipality[]>(ctx.http, `${LOCALIDADES_URL}/municipios`),
    ]);

    const states = (Array.isArray(statesRes.data) ? statesRes.data : []).filter(isIbgeState);
    const municipalities = (Array.isArray(municipalitiesRes.data) ? municipalitiesRes.data : []).filter(
      isIbgeMunicipality,
    );
    if (!states.length) failures.push(`estados:${statesRes.error ?? 'empty'}`);
    if (!municipalities.length) failures.push(`municipios:${municipalitiesRes.error ?? 'empty'}`);

    const localidadeStatuses = [statesRes.status, municipalitiesRes.status];
    if (!states.length && !municipalities.length) {
      return {
        status: 'blocked',
        reason: `ibge_localidades_unavailable:${failures.join(';')}`,
        httpStatus: localidadeStatuses.find(s => s !== 0 && s !== 200) ?? localidadeStatuses.find(s => s === 200) ?? 0,
        meta: { failures },
      };
    }

    // Population and income are independent SIDRA tables; each level is fetched separately
    // so one slow/failing aggregate does not discard the localidades payload above.
    const [populationStatesRes, populationMunicipalitiesRes, incomeStatesRes, incomeMunicipalitiesRes] =
      await Promise.all([
        fetchJson<SidraRow[]>(ctx.http, sidraUrl(POPULATION_TABLE, 3, POPULATION_VARIABLE)),
        fetchJson<SidraRow[]>(ctx.http, sidraUrl(POPULATION_TABLE, 6, POPULATION_VARIABLE)),
        fetchJson<SidraRow[]>(ctx.http, sidraUrl(INCOME_TABLE, 3, INCOME_VARIABLE)),
        fetchJson<SidraRow[]>(ctx.http, sidraUrl(INCOME_TABLE, 6, INCOME_VARIABLE)),
      ]);

    const population = new Map<string, number>();
    mergeMaps(population, sidraMap(populationStatesRes.data));
    mergeMaps(population, sidraMap(populationMunicipalitiesRes.data));

    const income = new Map<string, number>();
    mergeMaps(income, sidraMap(incomeStatesRes.data));
    mergeMaps(income, sidraMap(incomeMunicipalitiesRes.data));

    const sidraFailures: Array<[string, Fetched<unknown>]> = [
      ['sidra_population_states', populationStatesRes],
      ['sidra_population_municipalities', populationMunicipalitiesRes],
      ['sidra_income_states', incomeStatesRes],
      ['sidra_income_municipalities', incomeMunicipalitiesRes],
    ];
    for (const [code, result] of sidraFailures) {
      if (!Array.isArray(result.data) || result.data.length < 2) {
        failures.push(`${code}:${result.error ?? 'empty'}`);
      }
    }

    const stateSigla = new Map<string, string>();
    for (const state of states) {
      const code = String(state.id);
      if (/^\d{2}$/.test(code) && typeof state.sigla === 'string') stateSigla.set(code, state.sigla.toUpperCase());
    }

    const regions: GeoRegionInput[] = [];
    for (const state of states) {
      const code = String(state.id);
      if (!/^\d{2}$/.test(code) || typeof state.nome !== 'string' || !state.nome) continue;
      const statePopulation = population.get(code);
      const stateIncome = income.get(code);
      regions.push({
        ibgeCode: code,
        level: 'state',
        uf: state.sigla ? state.sigla.toUpperCase() : null,
        name: state.nome,
        parentCode: state.regiao ? String(state.regiao.id) : null,
        population: statePopulation === undefined ? null : Math.round(statePopulation),
        avgIncomeBrl: stateIncome ?? null,
        incomeTier: stateIncome === undefined ? null : incomeTierFor(stateIncome),
        source: 'ibge',
        extra: state.regiao
          ? { regionSigla: state.regiao.sigla, regionName: state.regiao.nome, referenceYear: Number(SIDRA_YEAR) }
          : { referenceYear: Number(SIDRA_YEAR) },
      });
    }

    for (const municipality of municipalities) {
      const code = String(municipality.id);
      if (!/^\d{7}$/.test(code) || !municipality.nome) continue;
      const ufCode = code.slice(0, 2);
      const municipalityPopulation = population.get(code);
      const municipalityIncome = income.get(code);
      regions.push({
        ibgeCode: code,
        level: 'municipality',
        uf: stateSigla.get(ufCode) ?? null,
        name: municipality.nome,
        parentCode: ufCode,
        population: municipalityPopulation === undefined ? null : Math.round(municipalityPopulation),
        avgIncomeBrl: municipalityIncome ?? null,
        incomeTier: municipalityIncome === undefined ? null : incomeTierFor(municipalityIncome),
        source: 'ibge',
        extra: { referenceYear: Number(SIDRA_YEAR) },
      });
    }

    const statuses = [
      ...localidadeStatuses,
      populationStatesRes.status,
      populationMunicipalitiesRes.status,
      incomeStatesRes.status,
      incomeMunicipalitiesRes.status,
    ];
    const httpStatus = statuses.find(s => s !== 0 && s !== 200) ?? statuses.find(s => s === 200) ?? 0;
    const status: ConnectorOutput['status'] = failures.length === 0 ? 'ok' : 'partial';

    return {
      status,
      reason: failures.length ? failures.join('; ') : undefined,
      httpStatus: httpStatus || undefined,
      regions,
      meta: {
        referenceYear: Number(SIDRA_YEAR),
        states: states.length,
        municipalities: municipalities.length,
        populationRows: population.size,
        incomeRows: income.size,
        incomeTierRule: 'brl_per_capita_month_2022_census_empirical_A2800_B2000_C1400_D900',
        failures,
      },
    };
  },
};
