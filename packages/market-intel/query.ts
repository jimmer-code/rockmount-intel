// Typed read-only analytical queries for market-intel.db.
// Every predicate is parameterized; callers never concatenate SQL fragments into these queries.
import type { MarketIntelStore, TableCounts } from './db.ts';
import {
  normalizeCep,
  type FactorEntityType,
  type GeoLevel,
  type IncomeTier,
  type MarketItemType,
  type MarketSignalType,
  type RunStatus,
} from './types.ts';

export interface CepRegionLookup {
  cep: string;
  uf: string;
  municipality: string;
  ibgeCode: string | null;
  neighborhood: string | null;
  street: string | null;
  lat: number | null;
  lng: number | null;
  population: number | null;
  avgIncomeBrl: number | null;
  incomeTier: IncomeTier | null;
  regionName: string | null;
  regionLevel: GeoLevel | null;
}

export interface StateOverviewRow {
  uf: string;
  stateName: string;
  municipalityCount: number;
  totalPopulation: number;
  avgIncomeBrl: number | null;
}

export interface MacroRate {
  source: string;
  seriesKey: string;
  period: string;
  regionKey: string;
  value: number;
  unit: string;
  fetchedAt: number;
}

export interface MarketItemRow {
  source: string;
  itemType: MarketItemType;
  externalId: string;
  snapshotDate: string;
  title: string;
  category: string | null;
  brand: string | null;
  url: string | null;
  region: string;
  rank: number | null;
  priceBrl: number | null;
  metricValue: number | null;
  metricUnit: string | null;
  statusLabel: string | null;
  publishedAt: string | null;
  fetchedAt: number;
  extra: Record<string, unknown>;
}

export interface TopMarketItemsOptions {
  source?: string;
  itemType?: MarketItemType;
  category?: string;
  keyword?: string;
  minPriceBrl?: number;
  maxPriceBrl?: number;
  limit?: number;
}

export interface CrossSourcePriceRow {
  source: string;
  itemCount: number;
  minPriceBrl: number;
  avgPriceBrl: number;
  maxPriceBrl: number;
}

export interface MarketSignalRow {
  source: string;
  signalType: MarketSignalType;
  signalKey: string;
  snapshotDate: string;
  title: string;
  category: string | null;
  region: string;
  score: number | null;
  volume: number | null;
  url: string | null;
  summary: string | null;
  fetchedAt: number;
  extra: Record<string, unknown>;
}

export interface RecentSignalsOptions {
  source?: string;
  signalType?: MarketSignalType;
  sinceDate?: string;
  limit?: number;
}

export interface SourceHealthSummary {
  source: string;
  lastStatus: RunStatus;
  lastSnapshotDate: string;
  lastStartedAt: number;
  lastFinishedAt: number | null;
  lastItemsFetched: number;
  lastItemsUpserted: number;
  lastHttpStatus: number | null;
  lastErrorCode: string | null;
  lastErrorDetail: string | null;
}

export interface HealthReport {
  tableCounts: TableCounts;
  totalSources: number;
  statusCounts: Record<RunStatus, number>;
  lastStartedAt: number | null;
  sources: SourceHealthSummary[];
}

const BRAZIL_STATES: ReadonlyArray<readonly [string, string]> = [
  ['AC', 'Acre'],
  ['AL', 'Alagoas'],
  ['AP', 'Amapá'],
  ['AM', 'Amazonas'],
  ['BA', 'Bahia'],
  ['CE', 'Ceará'],
  ['DF', 'Distrito Federal'],
  ['ES', 'Espírito Santo'],
  ['GO', 'Goiás'],
  ['MA', 'Maranhão'],
  ['MT', 'Mato Grosso'],
  ['MS', 'Mato Grosso do Sul'],
  ['MG', 'Minas Gerais'],
  ['PA', 'Pará'],
  ['PB', 'Paraíba'],
  ['PR', 'Paraná'],
  ['PE', 'Pernambuco'],
  ['PI', 'Piauí'],
  ['RJ', 'Rio de Janeiro'],
  ['RN', 'Rio Grande do Norte'],
  ['RS', 'Rio Grande do Sul'],
  ['RO', 'Rondônia'],
  ['RR', 'Roraima'],
  ['SC', 'Santa Catarina'],
  ['SP', 'São Paulo'],
  ['SE', 'Sergipe'],
  ['TO', 'Tocantins'],
];

function rows(value: unknown): Array<Record<string, unknown>> {
  return value as Array<Record<string, unknown>>;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : String(v ?? '');
}

function nullableText(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function numberValue(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nullableNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function incomeTier(v: unknown): IncomeTier | null {
  return v === 'A' || v === 'B' || v === 'C' || v === 'D' || v === 'E' ? v : null;
}

function geoLevel(v: unknown): GeoLevel | null {
  return v === 'country' || v === 'region' || v === 'state' || v === 'municipality' ? v : null;
}

function extraJson(v: unknown): Record<string, unknown> {
  if (typeof v !== 'string' || !v) return {};
  try {
    const parsed: unknown = JSON.parse(v);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function boundedLimit(value: number | undefined, fallback: number, max = 500): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) throw new TypeError('limit_must_be_finite');
  return Math.max(1, Math.min(max, Math.floor(value)));
}

function assertFinite(name: string, value: number): void {
  if (!Number.isFinite(value)) throw new TypeError(`${name}_must_be_finite`);
}

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, ch => `\\${ch}`);
}

export function lookupCepWithRegion(store: MarketIntelStore, cep: string): CepRegionLookup | null {
  const normalized = normalizeCep(cep);
  if (!normalized) return null;
  const row = store.db
    .prepare(
      `SELECT
         c.cep, c.uf, c.municipality, c.ibge_code, c.neighborhood, c.street, c.lat, c.lng,
         r.name AS region_name, r.level AS region_level, r.population, r.avg_income_brl, r.income_tier
       FROM geo_cep_cache c
       LEFT JOIN geo_regions r ON r.ibge_code = c.ibge_code
       WHERE c.cep = ?`,
    )
    .get(normalized) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    cep: text(row['cep']),
    uf: text(row['uf']),
    municipality: text(row['municipality']),
    ibgeCode: nullableText(row['ibge_code']),
    neighborhood: nullableText(row['neighborhood']),
    street: nullableText(row['street']),
    lat: nullableNumber(row['lat']),
    lng: nullableNumber(row['lng']),
    population: nullableNumber(row['population']),
    avgIncomeBrl: nullableNumber(row['avg_income_brl']),
    incomeTier: incomeTier(row['income_tier']),
    regionName: nullableText(row['region_name']),
    regionLevel: geoLevel(row['region_level']),
  };
}

export function stateOverview(store: MarketIntelStore): StateOverviewRow[] {
  const aggregateRows = rows(store.db
    .prepare(
      `SELECT
         uf,
         COUNT(*) AS municipality_count,
         COALESCE(SUM(population), 0) AS total_population,
         CASE
           WHEN SUM(CASE WHEN population IS NOT NULL AND avg_income_brl IS NOT NULL THEN population ELSE 0 END) > 0
           THEN SUM(CASE WHEN population IS NOT NULL AND avg_income_brl IS NOT NULL THEN population * avg_income_brl ELSE 0 END) * 1.0
                / SUM(CASE WHEN population IS NOT NULL AND avg_income_brl IS NOT NULL THEN population ELSE 0 END)
           ELSE AVG(avg_income_brl)
         END AS avg_income_brl
       FROM geo_regions
       WHERE level = 'municipality' AND uf IS NOT NULL
       GROUP BY uf`,
    )
    .all());
  const byUf = new Map(aggregateRows.map(row => [text(row['uf']), row]));
  return BRAZIL_STATES.map(([uf, stateName]) => {
    const row = byUf.get(uf);
    const avgIncome = row ? nullableNumber(row['avg_income_brl']) : null;
    return {
      uf,
      stateName,
      municipalityCount: row ? numberValue(row['municipality_count']) : 0,
      totalPopulation: row ? numberValue(row['total_population']) : 0,
      avgIncomeBrl: avgIncome !== null ? round2(avgIncome) : null,
    };
  });
}

export function latestMacroRates(store: MarketIntelStore): MacroRate[] {
  return rows(store.db
    .prepare(
      `SELECT source, series_key, period, region_key, value, unit, fetched_at
       FROM (
         SELECT
           source, series_key, period, region_key, value, unit, fetched_at,
           ROW_NUMBER() OVER (
             PARTITION BY series_key
             ORDER BY period DESC, fetched_at DESC, source ASC
           ) AS row_num
         FROM macro_series
       )
       WHERE row_num = 1
       ORDER BY series_key ASC`,
    )
    .all())
    .map(row => ({
      source: text(row['source']),
      seriesKey: text(row['series_key']),
      period: text(row['period']),
      regionKey: text(row['region_key']),
      value: numberValue(row['value']),
      unit: text(row['unit']),
      fetchedAt: numberValue(row['fetched_at']),
    }));
}

function mapMarketItem(row: Record<string, unknown>): MarketItemRow {
  return {
    source: text(row['source']),
    itemType: text(row['item_type']) as MarketItemType,
    externalId: text(row['external_id']),
    snapshotDate: text(row['snapshot_date']),
    title: text(row['title']),
    category: nullableText(row['category']),
    brand: nullableText(row['brand']),
    url: nullableText(row['url']),
    region: text(row['region']),
    rank: nullableNumber(row['rank']),
    priceBrl: nullableNumber(row['price_brl']),
    metricValue: nullableNumber(row['metric_value']),
    metricUnit: nullableText(row['metric_unit']),
    statusLabel: nullableText(row['status_label']),
    publishedAt: nullableText(row['published_at']),
    fetchedAt: numberValue(row['fetched_at']),
    extra: extraJson(row['extra_json']),
  };
}

export function topMarketItems(store: MarketIntelStore, opts: TopMarketItemsOptions = {}): MarketItemRow[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (opts.source?.trim()) {
    clauses.push('source = ?');
    params.push(opts.source.trim());
  }
  if (opts.itemType) {
    clauses.push('item_type = ?');
    params.push(opts.itemType);
  }
  if (opts.category?.trim()) {
    clauses.push('category = ?');
    params.push(opts.category.trim());
  }
  if (opts.keyword?.trim()) {
    clauses.push("title LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(opts.keyword.trim())}%`);
  }
  if (opts.minPriceBrl !== undefined) {
    assertFinite('minPriceBrl', opts.minPriceBrl);
    clauses.push('price_brl >= ?');
    params.push(opts.minPriceBrl);
  }
  if (opts.maxPriceBrl !== undefined) {
    assertFinite('maxPriceBrl', opts.maxPriceBrl);
    clauses.push('price_brl <= ?');
    params.push(opts.maxPriceBrl);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = boundedLimit(opts.limit, 50);
  params.push(limit);

  return rows(store.db
    .prepare(
      `SELECT
         source, item_type, external_id, snapshot_date, title, category, brand, url, region, rank,
         price_brl, metric_value, metric_unit, status_label, published_at, fetched_at, extra_json
       FROM v_latest_market_items
       ${where}
       ORDER BY snapshot_date DESC, COALESCE(rank, 999999), source, external_id
       LIMIT ?`,
    )
    .all(...params))
    .map(mapMarketItem);
}

export function crossSourcePriceComparison(store: MarketIntelStore, keyword: string): CrossSourcePriceRow[] {
  const trimmed = keyword.trim();
  if (!trimmed) throw new TypeError('keyword_required');
  return rows(store.db
    .prepare(
      `SELECT
         source,
         COUNT(*) AS item_count,
         MIN(price_brl) AS min_price_brl,
         AVG(price_brl) AS avg_price_brl,
         MAX(price_brl) AS max_price_brl
       FROM v_latest_market_items
       WHERE price_brl IS NOT NULL
         AND title LIKE ? ESCAPE '\\'
       GROUP BY source
       ORDER BY avg_price_brl ASC, source ASC`,
    )
    .all(`%${escapeLike(trimmed)}%`))
    .map(row => ({
      source: text(row['source']),
      itemCount: numberValue(row['item_count']),
      minPriceBrl: numberValue(row['min_price_brl']),
      avgPriceBrl: round2(numberValue(row['avg_price_brl'])),
      maxPriceBrl: numberValue(row['max_price_brl']),
    }));
}

function mapMarketSignal(row: Record<string, unknown>): MarketSignalRow {
  return {
    source: text(row['source']),
    signalType: text(row['signal_type']) as MarketSignalType,
    signalKey: text(row['signal_key']),
    snapshotDate: text(row['snapshot_date']),
    title: text(row['title']),
    category: nullableText(row['category']),
    region: text(row['region']),
    score: nullableNumber(row['score']),
    volume: nullableNumber(row['volume']),
    url: nullableText(row['url']),
    summary: nullableText(row['summary']),
    fetchedAt: numberValue(row['fetched_at']),
    extra: extraJson(row['extra_json']),
  };
}

export function recentSignals(store: MarketIntelStore, opts: RecentSignalsOptions = {}): MarketSignalRow[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (opts.source?.trim()) {
    clauses.push('source = ?');
    params.push(opts.source.trim());
  }
  if (opts.signalType) {
    clauses.push('signal_type = ?');
    params.push(opts.signalType);
  }
  if (opts.sinceDate?.trim()) {
    clauses.push('snapshot_date >= ?');
    params.push(opts.sinceDate.trim());
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = boundedLimit(opts.limit, 100);
  params.push(limit);

  return rows(store.db
    .prepare(
      `SELECT
         source, signal_type, signal_key, snapshot_date, title, category, region,
         score, volume, url, summary, fetched_at, extra_json
       FROM market_signals
       ${where}
       ORDER BY snapshot_date DESC, COALESCE(score, -999999999) DESC, source, signal_key
       LIMIT ?`,
    )
    .all(...params))
    .map(mapMarketSignal);
}


export interface MarketFactorRow {
  entityType: FactorEntityType;
  entityKey: string;
  entityLabel: string;
  factorName: string;
  snapshotDate: string;
  rawValue: number;
  zscore: number | null;
  rankPct: number | null;
  sampleSize: number;
  direction: -1 | 1;
  inputs: Record<string, unknown>;
  computedAt: number;
}

export interface OpportunityBoardRow {
  entityType: FactorEntityType;
  entityKey: string;
  entityLabel: string;
  snapshotDate: string;
  compositeScore: number;
  zscore: number | null;
  rankPct: number | null;
  sampleSize: number;
  inputs: Record<string, unknown>;
  computedAt: number;
}

export interface TopFactorsOptions {
  entityType?: FactorEntityType;
  factorName?: string;
  snapshotDate?: string;
  limit?: number;
}

function factorDirection(v: unknown): -1 | 1 {
  return v === -1 || v === '-1' ? -1 : 1;
}

function mapMarketFactor(row: Record<string, unknown>): MarketFactorRow {
  return {
    entityType: text(row['entity_type']) as FactorEntityType,
    entityKey: text(row['entity_key']),
    entityLabel: text(row['entity_label']),
    factorName: text(row['factor_name']),
    snapshotDate: text(row['snapshot_date']),
    rawValue: numberValue(row['raw_value']),
    zscore: nullableNumber(row['zscore']),
    rankPct: nullableNumber(row['rank_pct']),
    sampleSize: numberValue(row['sample_size']),
    direction: factorDirection(row['direction']),
    inputs: extraJson(row['inputs_json']),
    computedAt: numberValue(row['computed_at']),
  };
}

export function topFactors(store: MarketIntelStore, opts: TopFactorsOptions = {}): MarketFactorRow[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (opts.entityType) {
    clauses.push('entity_type = ?');
    params.push(opts.entityType);
  }
  if (opts.factorName?.trim()) {
    clauses.push('factor_name = ?');
    params.push(opts.factorName.trim());
  }
  if (opts.snapshotDate?.trim()) {
    clauses.push('snapshot_date = ?');
    params.push(opts.snapshotDate.trim());
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const table = opts.snapshotDate?.trim() ? 'market_factors' : 'v_latest_factors';
  const limit = boundedLimit(opts.limit, 50);
  params.push(limit);
  return rows(store.db
    .prepare(
      `SELECT
         entity_type, entity_key, entity_label, factor_name, snapshot_date,
         raw_value, zscore, rank_pct, sample_size, direction, inputs_json, computed_at
       FROM ${table}
       ${where}
       ORDER BY snapshot_date DESC, COALESCE(rank_pct, -1) DESC, raw_value DESC, entity_key ASC
       LIMIT ?`,
    )
    .all(...params))
    .map(mapMarketFactor);
}

export function opportunityBoard(store: MarketIntelStore, limit?: number): OpportunityBoardRow[] {
  const bounded = boundedLimit(limit, 50);
  return rows(store.db
    .prepare(
      `SELECT
         entity_type, entity_key, entity_label, snapshot_date, composite_score,
         zscore, rank_pct, sample_size, inputs_json, computed_at
       FROM v_latest_opportunity_board
       ORDER BY composite_score DESC, entity_key ASC
       LIMIT ?`,
    )
    .all(bounded))
    .map(row => ({
      entityType: text(row['entity_type']) as FactorEntityType,
      entityKey: text(row['entity_key']),
      entityLabel: text(row['entity_label']),
      snapshotDate: text(row['snapshot_date']),
      compositeScore: numberValue(row['composite_score']),
      zscore: nullableNumber(row['zscore']),
      rankPct: nullableNumber(row['rank_pct']),
      sampleSize: numberValue(row['sample_size']),
      inputs: extraJson(row['inputs_json']),
      computedAt: numberValue(row['computed_at']),
    }));
}

export function entityScorecard(
  store: MarketIntelStore,
  entityType: FactorEntityType,
  entityKey: string,
  snapshotDate?: string,
): MarketFactorRow[] {
  const key = entityKey.trim();
  if (!key) throw new TypeError('entity_key_required');
  const params: Array<string | number> = [entityType, key];
  const clauses = ['entity_type = ?', 'entity_key = ?'];
  if (snapshotDate?.trim()) {
    clauses.push('snapshot_date = ?');
    params.push(snapshotDate.trim());
  }
  const table = snapshotDate?.trim() ? 'market_factors' : 'v_latest_factors';
  return rows(store.db
    .prepare(
      `SELECT
         entity_type, entity_key, entity_label, factor_name, snapshot_date,
         raw_value, zscore, rank_pct, sample_size, direction, inputs_json, computed_at
       FROM ${table}
       WHERE ${clauses.join(' AND ')}
       ORDER BY factor_name ASC, snapshot_date DESC`,
    )
    .all(...params))
    .map(mapMarketFactor);
}

export function factorHistory(
  store: MarketIntelStore,
  entityType: FactorEntityType,
  entityKey: string,
  factorName: string,
  limit?: number,
): MarketFactorRow[] {
  const key = entityKey.trim();
  const factor = factorName.trim();
  if (!key) throw new TypeError('entity_key_required');
  if (!factor) throw new TypeError('factor_name_required');
  const bounded = boundedLimit(limit, 100);
  return rows(store.db
    .prepare(
      `SELECT
         entity_type, entity_key, entity_label, factor_name, snapshot_date,
         raw_value, zscore, rank_pct, sample_size, direction, inputs_json, computed_at
       FROM market_factors
       WHERE entity_type = ? AND entity_key = ? AND factor_name = ?
       ORDER BY snapshot_date DESC, computed_at DESC
       LIMIT ?`,
    )
    .all(entityType, key, factor, bounded))
    .map(mapMarketFactor);
}

export function healthReport(store: MarketIntelStore): HealthReport {
  const sources = store.sourceHealth().map(row => ({
    source: row.source,
    lastStatus: row.last_status,
    lastSnapshotDate: row.last_snapshot_date,
    lastStartedAt: row.last_started_at,
    lastFinishedAt: row.last_finished_at,
    lastItemsFetched: row.last_items_fetched,
    lastItemsUpserted: row.last_items_upserted,
    lastHttpStatus: row.last_http_status,
    lastErrorCode: row.last_error_code,
    lastErrorDetail: row.last_error_detail,
  }));
  const statusCounts: Record<RunStatus, number> = { running: 0, ok: 0, partial: 0, blocked: 0, error: 0 };
  let lastStartedAt: number | null = null;
  for (const source of sources) {
    statusCounts[source.lastStatus] += 1;
    lastStartedAt = lastStartedAt === null ? source.lastStartedAt : Math.max(lastStartedAt, source.lastStartedAt);
  }
  return {
    tableCounts: store.counts(),
    totalSources: sources.length,
    statusCounts,
    lastStartedAt,
    sources,
  };
}
