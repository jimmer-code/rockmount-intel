// Canonical domain types and connector contract for packages/market-intel.
// Connectors are pure data producers; persistence, transactions, and run auditing live in db.ts and runner.ts.

export type RunStatus = 'running' | 'ok' | 'partial' | 'blocked' | 'error';
export type ConnectorStatus = 'ok' | 'partial' | 'blocked';
export type ConnectorTier = 'official_api' | 'public_web' | 'ad_library' | 'sentiment';

export type GeoLevel = 'country' | 'region' | 'state' | 'municipality';
export type IncomeTier = 'A' | 'B' | 'C' | 'D' | 'E';

export type MarketItemType =
  | 'product'
  | 'ad'
  | 'hashtag'
  | 'keyword'
  | 'complaint'
  | 'brand_reputation'
  | 'regulation';

export type MarketSignalType =
  | 'rising_query'
  | 'viral_hashtag'
  | 'top_ad_hook'
  | 'complaint_theme'
  | 'price_move'
  | 'import_surge'
  | 'regulatory_note';

export type AliasEntityType = 'concept' | 'brand' | 'creator' | 'shop' | 'region';
export type AliasMatchRule = 'exact' | 'contains' | 'ncm_prefix' | 'category';
export type FactorEntityType = 'concept' | 'product' | 'brand' | 'creator' | 'shop' | 'region';

export interface EntityAliasInput {
  entityType: AliasEntityType;
  alias: string;
  entityKey: string;
  displayName: string;
  source?: string;
  matchRule: AliasMatchRule;
  confidence?: number;
  extra?: Record<string, unknown>;
}

export interface MarketFactorInput {
  entityType: FactorEntityType;
  entityKey: string;
  entityLabel: string;
  factorName: string;
  snapshotDate?: string;
  rawValue: number;
  zscore?: number | null;
  rankPct?: number | null;
  sampleSize?: number;
  direction?: -1 | 1;
  inputs?: Record<string, unknown>;
}

export interface GeoRegionInput {
  ibgeCode: string;
  level: GeoLevel;
  uf?: string | null;
  name: string;
  parentCode?: string | null;
  population?: number | null;
  gdpPerCapitaBrl?: number | null;
  avgIncomeBrl?: number | null;
  incomeTier?: IncomeTier | null;
  source: string;
  extra?: Record<string, unknown>;
}

export interface GeoCepInput {
  cep: string;
  uf: string;
  municipality: string;
  ibgeCode?: string | null;
  neighborhood?: string | null;
  street?: string | null;
  lat?: number | null;
  lng?: number | null;
  source: string;
  extra?: Record<string, unknown>;
}

export interface MacroSeriesInput {
  source: string;
  seriesKey: string;
  period: string;
  regionKey?: string;
  value: number;
  unit: string;
  extra?: Record<string, unknown>;
}

export interface MarketItemInput {
  source: string;
  itemType: MarketItemType;
  externalId: string;
  snapshotDate?: string;
  title: string;
  category?: string | null;
  brand?: string | null;
  url?: string | null;
  region?: string;
  rank?: number | null;
  priceBrl?: number | null;
  metricValue?: number | null;
  metricUnit?: string | null;
  statusLabel?: string | null;
  publishedAt?: string | null;
  extra?: Record<string, unknown>;
}

export interface MarketSignalInput {
  source: string;
  signalType: MarketSignalType;
  signalKey: string;
  snapshotDate?: string;
  title: string;
  category?: string | null;
  region?: string;
  score?: number | null;
  volume?: number | null;
  url?: string | null;
  summary?: string | null;
  extra?: Record<string, unknown>;
}

export interface ConnectorOutput {
  status: ConnectorStatus;
  reason?: string;
  httpStatus?: number;
  regions?: GeoRegionInput[];
  ceps?: GeoCepInput[];
  macro?: MacroSeriesInput[];
  items?: MarketItemInput[];
  signals?: MarketSignalInput[];
  meta?: Record<string, unknown>;
}

export interface HttpRequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface HttpResponse {
  url: string;
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  text: string;
  bytes?: Uint8Array;
}

export interface HttpClient {
  request(url: string, opts?: HttpRequestOptions): Promise<HttpResponse>;
  getJson<T = unknown>(url: string, opts?: HttpRequestOptions): Promise<{ status: number; ok: boolean; data: T | null; text: string; headers: Record<string, string> }>;
  getText(url: string, opts?: HttpRequestOptions): Promise<HttpResponse>;
}

export interface ConnectorContext {
  http: HttpClient;
  now: () => Date;
  snapshotDate: string;
  limit: number;
  keywords: string[];
  ceps: string[];
}

export interface MarketConnector {
  readonly id: string;
  readonly label: string;
  readonly tier: ConnectorTier;
  readonly defaultEnabled: boolean;
  collect(ctx: ConnectorContext): Promise<ConnectorOutput>;
}

export interface ConnectorRunSummary {
  runId: string;
  source: string;
  status: RunStatus;
  snapshotDate: string;
  itemsFetched: number;
  itemsUpserted: number;
  httpStatus?: number | null;
  errorCode?: string | null;
  errorDetail?: string | null;
  durationMs: number;
  meta?: Record<string, unknown>;
}

export function normalizeName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCep(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  return digits.length === 8 ? digits : null;
}

export function saoPauloDate(d: Date = new Date()): string {
  // America/Sao_Paulo is UTC-3 (Brazil abolished DST in 2019).
  return new Date(d.getTime() - 3 * 60 * 60_000).toISOString().slice(0, 10);
}
