import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { CONNECTORS } from '../connectors/index.ts';
import type { MarketIntelStore } from '../db.ts';
import { DEFAULT_CONCEPT_ALIASES, resolveConcepts } from '../factors.ts';
import { opportunityBoard, topFactors, type MarketFactorRow } from '../query.ts';
import { normalizeName, saoPauloDate, type EntityAliasInput } from '../types.ts';
import { buildBrazilReferenceSnapshot } from './brazil-reference.ts';
import { buildBriefingEvidencePack, generateDeterministicBriefing, generateLlmBriefing, type LlmBriefingOptions } from './briefing.ts';
import { resolveCnyBrlCrossRate } from './fx-cross.ts';
import {
  PUBLIC_DATA_FILES,
  PUBLIC_SCHEMA_VERSION,
  type AnvisaSample,
  type BrazilIncomeTier,
  type BrazilMacroRegion,
  type CatalogCreator,
  type CatalogProduct,
  type CatalogShop,
  type CatalogSnapshot,
  type CategoryPriceBand,
  type ComexImportPoint,
  type ComexNcmSeries,
  type ConnectorHealthEntry,
  type ConnectorHealthStatus,
  type DailyBriefingSnapshot,
  type EditionArchiveSnapshot,
  type FactorCrossSectionRow,
  type FactorDefinition,
  type FactorHistorySeries,
  type FactorsSnapshot,
  type GeoMunicipalitiesCompact,
  type GeoMunicipalityCompactRow,
  type GeoMunicipalitySummary,
  type GeoStateRow,
  type GeoStatesSnapshot,
  type HealthSnapshot,
  type IntelFactorEntityType,
  type MacroSeriesPoint,
  type MacroSnapshot,
  type OpportunityBoardEntry,
  type OpportunityFactorBreakdown,
  type PriceBandStats,
  type PublicEditionIndexEntry,
  type PublicFileEntry,
  type PublicManifest,
  type PublicSnapshotBundle,
  type RisingQuery,
  type RisingQueryKind,
  type ViralVideoSignal,
} from './contract.ts';
import { validatePublicBundle, type PublicBundleValidationResult } from './fact-gate.ts';

export interface ExportPublicSnapshotOptions {
  outDir: string;
  editionDate?: string;
  now?: () => Date;
  existingEditionsDir?: string;
  useLlm?: boolean;
  llm?: LlmBriefingOptions;
  dryRun?: boolean;
  precompress?: boolean;
  extraForbiddenTerms?: readonly string[];
}

export interface ExportPublicSnapshotResult {
  bundle: PublicSnapshotBundle;
  serializedFiles: Record<string, string>;
  validation: PublicBundleValidationResult;
  writtenFiles: string[];
  dryRun: boolean;
}

interface MacroDbRow {
  seriesKey: string;
  period: string;
  value: number;
  unit: string;
  source: string;
  extra: Record<string, unknown>;
}

interface ProductRow extends CatalogProduct {
  extra: Record<string, unknown>;
}

interface SignalRow {
  source: string;
  signalType: string;
  signalKey: string;
  snapshotDate: string;
  title: string;
  category: string | null;
  region: string;
  score: number | null;
  volume: number | null;
  url: string | null;
  summary: string | null;
  extra: Record<string, unknown>;
}

interface GeoRegionRow {
  ibgeCode: string;
  level: string;
  uf: string | null;
  name: string;
  population: number | null;
  avgIncomeBrl: number | null;
  incomeTier: BrazilIncomeTier | null;
}

const FACTOR_DEFINITIONS: FactorDefinition[] = [
  { factorName: 'F_tiktok_velocity', titleZh: 'TikTok 需求速度', category: 'demand', direction: 1, weight: 0.35, descriptionZh: 'FastMoss 商品与视频信号的估算销量、榜单覆盖和播放量合成需求速度。' },
  { factorName: 'F_cross_platform_gap', titleZh: '跨平台供给缺口', category: 'demand', direction: 1, weight: 0.25, descriptionZh: 'TikTok 热度与传统货架电商覆盖之间的差值，用于发现先发机会。' },
  { factorName: 'F_import_supply_wave', titleZh: '进口供给波', category: 'supply', direction: 1, weight: 0.2, descriptionZh: 'Comex Stat 中国至巴西 NCM 月度 FOB 进口额环比变化。' },
  { factorName: 'F_price_premium', titleZh: '价格溢价锚点', category: 'price', direction: 1, weight: 0.1, descriptionZh: 'FastMoss 均价相对 Amazon BR 与 Buscapé 基准均价的倍数。' },
  { factorName: 'F_anvisa_compliance_density', titleZh: 'ANVISA 合规门槛', category: 'compliance', direction: -1, weight: 0, descriptionZh: '概念匹配的 ANVISA 有效化妆品登记密度，作为合规门槛提示（不计入综合加分）。' },
  { factorName: 'F_reclame_risk', titleZh: '消费者投诉风险', category: 'risk', direction: -1, weight: -0.15, descriptionZh: 'Reclame Aqui 投诉、投诉主题与品牌声誉合成的反向风险因子。' },
  { factorName: 'F_geo_income_index', titleZh: '地域收入指数', category: 'geo', direction: 1, weight: null, descriptionZh: 'IBGE 市镇人口加权后的州均月收入 BRL。' },
  { factorName: 'F_geo_addressable_pool', titleZh: '地域可触达消费池', category: 'geo', direction: 1, weight: null, descriptionZh: '州人口与人口加权收入乘积的 log10 规模指标。' },
  { factorName: 'F_creator_efficiency', titleZh: '达人效率', category: 'creator', direction: 1, weight: null, descriptionZh: 'FastMoss 达人销量与 GMV 信号合成效率（缺销量时留空，不用粉丝数替代）。' },
  { factorName: 'F_shop_momentum', titleZh: '店铺动量', category: 'shop', direction: 1, weight: null, descriptionZh: 'FastMoss 店铺销量与 GMV 信号合成的动量。' },
  { factorName: 'F_composite_opportunity', titleZh: '综合机会分', category: 'composite', direction: 1, weight: null, descriptionZh: '按在场正交因子 zscore 加权并重新归一化的概念级机会分。' },
];

const CONCEPT_LABELS_ZH: Record<string, string> = {
  womens_apparel: '女装',
  auto_accessories: '汽车配件',
  home_fitness: '居家健身',
  bags_backpacks: '箱包与背包',
  home_storage: '家居收纳',
  mobile_accessories: '手机配件',
  hair_appliances: '美发电器',
  fragrance_body: '香氛与身体护理',
  toys_leisure: '玩具与休闲',
  oral_care: '口腔护理',
  smart_kitchen: '智能厨房',
  skincare_serum: '护肤精华',
  sunscreen: '防晒护理',
  haircare: '护发护理',
  supplements: '营养保健',
  audio_earbuds: '音频与耳机',
  home_lighting_decor: '照明与家居装饰',
  home_apparel: '家居服饰',
  skincare: '护肤美妆',
  hair_care: '护发造型',
  beauty_tools: '美妆工具',
  kitchen_appliance: '厨房小家电',
  uncategorized: '未归类',
};

const CONNECTOR_LABELS_ZH: Record<string, string> = {
  ibge: 'IBGE 地理与人口收入',
  brasilapi_cep: 'BrasilAPI CEP 查询',
  bcb_macro: '巴西央行宏观序列',
  comex_stat: 'Comex Stat 中国进口',
  anvisa: 'ANVISA 化妆品合规',
  mercadolivre: 'Mercado Livre 热搜',
  amazon_br: 'Amazon 巴西畅销榜',
  buscape: 'Buscapé 价格锚点',
  shopee_br: 'Shopee 巴西趋势',
  fastmoss: 'FastMoss 巴西电商',
  google_trends_br: 'Google Trends 巴西',
  tiktok_creative_center: 'TikTok Creative Center',
  meta_ad_library: 'Meta 广告库',
  reclame_aqui: 'Reclame Aqui 消费者反馈',
};

const BRAZIL_STATES: ReadonlyArray<{ stateCode: string; stateName: string; macroRegion: BrazilMacroRegion }> = [
  { stateCode: 'AC', stateName: 'Acre', macroRegion: 'Norte' },
  { stateCode: 'AL', stateName: 'Alagoas', macroRegion: 'Nordeste' },
  { stateCode: 'AP', stateName: 'Amapá', macroRegion: 'Norte' },
  { stateCode: 'AM', stateName: 'Amazonas', macroRegion: 'Norte' },
  { stateCode: 'BA', stateName: 'Bahia', macroRegion: 'Nordeste' },
  { stateCode: 'CE', stateName: 'Ceará', macroRegion: 'Nordeste' },
  { stateCode: 'DF', stateName: 'Distrito Federal', macroRegion: 'Centro-Oeste' },
  { stateCode: 'ES', stateName: 'Espírito Santo', macroRegion: 'Sudeste' },
  { stateCode: 'GO', stateName: 'Goiás', macroRegion: 'Centro-Oeste' },
  { stateCode: 'MA', stateName: 'Maranhão', macroRegion: 'Nordeste' },
  { stateCode: 'MT', stateName: 'Mato Grosso', macroRegion: 'Centro-Oeste' },
  { stateCode: 'MS', stateName: 'Mato Grosso do Sul', macroRegion: 'Centro-Oeste' },
  { stateCode: 'MG', stateName: 'Minas Gerais', macroRegion: 'Sudeste' },
  { stateCode: 'PA', stateName: 'Pará', macroRegion: 'Norte' },
  { stateCode: 'PB', stateName: 'Paraíba', macroRegion: 'Nordeste' },
  { stateCode: 'PR', stateName: 'Paraná', macroRegion: 'Sul' },
  { stateCode: 'PE', stateName: 'Pernambuco', macroRegion: 'Nordeste' },
  { stateCode: 'PI', stateName: 'Piauí', macroRegion: 'Nordeste' },
  { stateCode: 'RJ', stateName: 'Rio de Janeiro', macroRegion: 'Sudeste' },
  { stateCode: 'RN', stateName: 'Rio Grande do Norte', macroRegion: 'Nordeste' },
  { stateCode: 'RS', stateName: 'Rio Grande do Sul', macroRegion: 'Sul' },
  { stateCode: 'RO', stateName: 'Rondônia', macroRegion: 'Norte' },
  { stateCode: 'RR', stateName: 'Roraima', macroRegion: 'Norte' },
  { stateCode: 'SC', stateName: 'Santa Catarina', macroRegion: 'Sul' },
  { stateCode: 'SP', stateName: 'São Paulo', macroRegion: 'Sudeste' },
  { stateCode: 'SE', stateName: 'Sergipe', macroRegion: 'Nordeste' },
  { stateCode: 'TO', stateName: 'Tocantins', macroRegion: 'Norte' },
];

function rows(value: unknown): Array<Record<string, unknown>> {
  return value as Array<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '');
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function publicBase(editionDate: string, generatedAt: string) {
  return {
    schemaVersion: PUBLIC_SCHEMA_VERSION,
    scope: 'public' as const,
    market: 'BR' as const,
    editionDate,
    generatedAt,
  };
}

function compactJson(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.slice(0, 240);
  if (typeof value === 'number') return Number.isFinite(value) ? round6(value) : null;
  if (value === null || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return depth >= 4 ? [] : value.slice(0, 20).map(item => compactJson(item, depth + 1));
  if (isRecord(value)) {
    if (depth >= 4) return {};
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = compactJson(value[key], depth + 1);
    return out;
  }
  return null;
}

function compactInputs(inputs: Record<string, unknown>): Record<string, unknown> {
  return compactJson(inputs) as Record<string, unknown>;
}

function conceptLabelZh(conceptKey: string | null, fallback = ''): string {
  if (!conceptKey) return fallback || '未归类';
  return CONCEPT_LABELS_ZH[conceptKey] ?? (fallback || conceptKey);
}

function loadMacroRows(store: MarketIntelStore, editionDate: string): MacroDbRow[] {
  return rows(store.db
    .prepare(
      `SELECT series_key, period, value, unit, source, extra_json
       FROM macro_series
       WHERE period <= ?
       ORDER BY series_key ASC, period ASC`,
    )
    .all(editionDate))
    .map(row => ({
      seriesKey: text(row['series_key']),
      period: text(row['period']),
      value: numberOrNull(row['value']) ?? 0,
      unit: text(row['unit']),
      source: text(row['source']),
      extra: jsonObject(row['extra_json']),
    }));
}

function groupMacro(rowsInput: MacroDbRow[]): Map<string, MacroDbRow[]> {
  const out = new Map<string, MacroDbRow[]>();
  for (const row of rowsInput) {
    const existing = out.get(row.seriesKey);
    if (existing) existing.push(row);
    else out.set(row.seriesKey, [row]);
  }
  return out;
}

function macroPoints(series: MacroDbRow[] | undefined, limit = 180): MacroSeriesPoint[] {
  return (series ?? []).slice(-limit).map(row => ({ period: row.period, value: round6(row.value), unit: row.unit }));
}

function latestMacro(series: MacroDbRow[] | undefined): MacroDbRow | null {
  return series?.at(-1) ?? null;
}

function pctChange(points: Array<{ value?: number; valueUsdFob?: number }>, index: number): number | null {
  const current = points[index];
  const previous = points[index - 1];
  const currentValue = current?.value ?? current?.valueUsdFob;
  const previousValue = previous?.value ?? previous?.valueUsdFob;
  if (currentValue === undefined || previousValue === undefined || previousValue === 0) return null;
  return round4(((currentValue - previousValue) / previousValue) * 100);
}

function priorMonthPeriod(period: string): string | null {
  const match = /^(\d{4})-(\d{2})/.exec(period);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const priorYear = month === 1 ? year - 1 : year;
  const priorMonth = month === 1 ? 12 : month - 1;
  return `${priorYear}-${String(priorMonth).padStart(2, '0')}`;
}

function priorYearPeriod(period: string): string | null {
  const match = /^(\d{4})-(\d{2})/.exec(period);
  if (!match) return null;
  return `${Number(match[1]) - 1}-${match[2]}`;
}

function comexPoints(series: MacroDbRow[] | undefined): ComexImportPoint[] {
  const points = (series ?? []).map(row => ({ period: row.period, valueUsdFob: round2(row.value), momPct: null as number | null, yoyPct: null as number | null }));
  const byPeriod = new Map(points.map(point => [point.period, point]));
  return points.map(point => {
    const priorMonth = priorMonthPeriod(point.period);
    const previousMonth = priorMonth ? byPeriod.get(priorMonth) : undefined;
    const momPct = previousMonth && previousMonth.valueUsdFob !== 0
      ? round4(((point.valueUsdFob - previousMonth.valueUsdFob) / previousMonth.valueUsdFob) * 100)
      : null;
    const priorPeriod = priorYearPeriod(point.period);
    const prior = priorPeriod ? byPeriod.get(priorPeriod) : undefined;
    const yoyPct = prior && prior.valueUsdFob !== 0
      ? round4(((point.valueUsdFob - prior.valueUsdFob) / prior.valueUsdFob) * 100)
      : null;
    return { ...point, momPct, yoyPct };
  });
}

function usdBrl30dVolatilityPct(series: MacroDbRow[] | undefined): number | null {
  const latest = latestMacro(series);
  if (!latest) return null;
  const latestTime = Date.parse(`${latest.period}T00:00:00.000Z`);
  if (!Number.isFinite(latestTime)) return null;
  const windowStart = latestTime - 30 * 24 * 60 * 60_000;
  const values = (series ?? [])
    .filter(row => {
      const time = Date.parse(`${row.period}T00:00:00.000Z`);
      return Number.isFinite(time) && time >= windowStart && time <= latestTime;
    })
    .map(row => row.value)
    .filter(value => Number.isFinite(value) && value > 0);
  if (values.length < 2) return null;
  const high = Math.max(...values);
  const low = Math.min(...values);
  if (low === 0) return null;
  return round4(((high - low) / low) * 100);
}

function conceptKeyForNcm(ncmCode: string): string | null {
  return primaryConceptKey(DEFAULT_CONCEPT_ALIASES, '', ncmCode);
}

function buildMacroSnapshot(store: MarketIntelStore, editionDate: string, generatedAt: string): MacroSnapshot {
  const grouped = groupMacro(loadMacroRows(store, editionDate));
  const usdSeries = grouped.get('usd_brl_ptax_sell');
  const selicSeries = grouped.get('meta_selic');
  const ipcaSeries = grouped.get('ipca_monthly');
  const chinaSeries = grouped.get('comex_import_usd_china_total');
  const usdLatest = latestMacro(usdSeries);
  const usdPoints = macroPoints(usdSeries);
  const chinaPoints = comexPoints(chinaSeries);
  const chinaLatest = chinaPoints.at(-1) ?? null;
  const cnyCross = resolveCnyBrlCrossRate({
    usdBrlSeries: usdSeries ?? [],
    usdCnySeries: grouped.get('usd_cny') ?? [],
    directCnySeries: [...(grouped.get('cny_brl') ?? []), ...(grouped.get('cny_brl_estimate') ?? [])],
  });

  const ncmImports: ComexNcmSeries[] = [...grouped.entries()]
    .filter(([seriesKey]) => seriesKey.startsWith('comex_import_usd_ncm_'))
    .map(([seriesKey, series]) => {
      const ncmCode = seriesKey.slice('comex_import_usd_ncm_'.length);
      const label = nullableText(series.at(-1)?.extra['ncmChapterLabel']) ?? `NCM ${ncmCode}`;
      return {
        seriesKey,
        ncmCode,
        conceptKey: conceptKeyForNcm(ncmCode),
        label,
        points: comexPoints(series),
      };
    })
    .sort((a, b) => a.ncmCode.localeCompare(b.ncmCode));

  return {
    ...publicBase(editionDate, generatedAt),
    latest: {
      usdBrl: usdLatest?.value ?? null,
      usdBrlDate: usdLatest?.period ?? null,
      usdBrlDeltaPct: usdPoints.length > 1 ? pctChange(usdPoints, usdPoints.length - 1) : null,
      cnyBrlEstimate: cnyCross.cnyBrlEstimate,
      cnyBrlDate: cnyCross.cnyBrlDate,
      cnyBrlSource: cnyCross.cnyBrlSource,
      cnyBrlStatus: cnyCross.cnyBrlStatus,
      cnyBrlWarning: cnyCross.cnyBrlWarning,
      impliedUsdCny: cnyCross.impliedUsdCny,
      usdCny: cnyCross.usdCny,
      fxDateGapDays: cnyCross.fxDateGapDays,
      selicPct: latestMacro(selicSeries)?.value ?? null,
      selicDate: latestMacro(selicSeries)?.period ?? null,
      ipcaMonthlyPct: latestMacro(ipcaSeries)?.value ?? null,
      ipcaDate: latestMacro(ipcaSeries)?.period ?? null,
      chinaImportTotalUsd: chinaLatest?.valueUsdFob ?? null,
      chinaImportPeriod: chinaLatest?.period ?? null,
      chinaImportMomPct: chinaLatest?.momPct ?? null,
      usdBrl30dVolatilityPct: usdBrl30dVolatilityPct(usdSeries),
    },
    series: {
      usdBrl: usdPoints,
      selic: macroPoints(selicSeries),
      ipcaMonthly: macroPoints(ipcaSeries),
      chinaImportTotal: chinaPoints,
      ncmImports,
    },
  };
}

function parseBreakdown(value: unknown): Record<string, OpportunityFactorBreakdown> {
  if (!isRecord(value)) return {};
  const out: Record<string, OpportunityFactorBreakdown> = {};
  for (const [factorName, raw] of Object.entries(value)) {
    if (!isRecord(raw)) continue;
    out[factorName] = {
      present: raw['present'] === true,
      weight: numberOrNull(raw['weight']),
      zscore: numberOrNull(raw['zscore']),
      contribution: numberOrNull(raw['contribution']),
      rawValue: numberOrNull(raw['rawValue']),
      rankPct: numberOrNull(raw['rankPct']),
    };
  }
  return out;
}

function buildOpportunityBoard(store: MarketIntelStore): OpportunityBoardEntry[] {
  return opportunityBoard(store, 100)
    .filter(row => row.entityType === 'concept')
    .map(row => ({
      conceptKey: row.entityKey,
      label: row.entityLabel,
      labelZh: conceptLabelZh(row.entityKey, row.entityLabel),
      compositeScore: round6(row.compositeScore),
      zscore: row.zscore,
      rankPct: row.rankPct,
      presentFactorCount: numberOrNull(row.inputs['presentFactorCount']) ?? 0,
      confidenceTier:
        row.inputs['confidenceTier'] === 'high' || row.inputs['confidenceTier'] === 'low'
          ? row.inputs['confidenceTier']
          : (numberOrNull(row.inputs['presentFactorCount']) ?? 0) >= 3
            ? ('high' as const)
            : ('low' as const),
      breakdown: parseBreakdown(row.inputs['breakdown']),
    }));
}

function mapCrossSection(row: MarketFactorRow): FactorCrossSectionRow {
  return {
    entityType: row.entityType,
    entityKey: row.entityKey,
    entityLabel: row.entityLabel,
    snapshotDate: row.snapshotDate,
    rawValue: round6(row.rawValue),
    zscore: row.zscore,
    rankPct: row.rankPct,
    sampleSize: row.sampleSize,
    inputs: compactInputs(row.inputs),
  };
}

function buildFactorHistory(store: MarketIntelStore): FactorHistorySeries[] {
  const seriesKeys = rows(store.db
    .prepare(
      `SELECT entity_type, entity_key, entity_label, factor_name, COUNT(*) AS c
       FROM market_factors
       GROUP BY entity_type, entity_key, factor_name
       HAVING COUNT(*) > 1
       ORDER BY c DESC, entity_type ASC, entity_key ASC, factor_name ASC
       LIMIT 100`,
    )
    .all());
  const out: FactorHistorySeries[] = [];
  const stmt = store.db.prepare(
    `SELECT snapshot_date, raw_value, zscore, rank_pct
     FROM market_factors
     WHERE entity_type = ? AND entity_key = ? AND factor_name = ?
     ORDER BY snapshot_date ASC
     LIMIT 120`,
  );
  for (const key of seriesKeys) {
    const points = rows(stmt.all(text(key['entity_type']), text(key['entity_key']), text(key['factor_name'])))
      .map(row => ({
        date: text(row['snapshot_date']),
        rawValue: round6(numberOrNull(row['raw_value']) ?? 0),
        zscore: numberOrNull(row['zscore']),
        rankPct: numberOrNull(row['rank_pct']),
      }));
    out.push({
      entityType: text(key['entity_type']) as IntelFactorEntityType,
      entityKey: text(key['entity_key']),
      entityLabel: text(key['entity_label']),
      factorName: text(key['factor_name']),
      points,
    });
  }
  return out;
}

function buildFactorsSnapshot(store: MarketIntelStore, editionDate: string, generatedAt: string): FactorsSnapshot {
  const crossSections: Record<string, FactorCrossSectionRow[]> = {};
  for (const definition of FACTOR_DEFINITIONS) {
    if (definition.factorName === 'F_composite_opportunity') continue;
    const rowsForFactor = topFactors(store, { factorName: definition.factorName, limit: 20 }).map(mapCrossSection);
    if (rowsForFactor.length) crossSections[definition.factorName] = rowsForFactor;
  }
  return {
    ...publicBase(editionDate, generatedAt),
    factorDefinitions: FACTOR_DEFINITIONS,
    opportunityBoard: buildOpportunityBoard(store),
    crossSections,
    history: buildFactorHistory(store),
  };
}

function loadAliases(store: MarketIntelStore): EntityAliasInput[] {
  const aliases = rows(store.db
    .prepare('SELECT entity_type, alias_norm, entity_key, display_name, source, match_rule, confidence, extra_json FROM entity_aliases')
    .all())
    .map(row => ({
      entityType: text(row['entity_type']) as EntityAliasInput['entityType'],
      alias: text(row['alias_norm']),
      entityKey: text(row['entity_key']),
      displayName: text(row['display_name']),
      source: text(row['source']),
      matchRule: text(row['match_rule']) as EntityAliasInput['matchRule'],
      confidence: numberOrNull(row['confidence']) ?? 1,
      extra: jsonObject(row['extra_json']),
    }));
  return aliases.length ? aliases : [...DEFAULT_CONCEPT_ALIASES];
}

function extractNcmCode(extra: Record<string, unknown>): string | null {
  for (const key of ['ncm', 'ncmCode', 'ncm_code', 'coNcm']) {
    const value = extra[key];
    if ((typeof value === 'string' || typeof value === 'number') && String(value).replace(/\D/g, '').length >= 4) return String(value).replace(/\D/g, '');
  }
  return null;
}

interface ConceptScore {
  entityKey: string;
  score: number;
  matchCount: number;
  firstAliasIndex: number;
}

function aliasMatchesConcept(alias: EntityAliasInput, normalizedText: string, normalizedNcm: string): { matched: boolean; baseScore: number; needleLength: number } {
  const needle = normalizeName(alias.alias);
  if (!needle) return { matched: false, baseScore: 0, needleLength: 0 };
  if (alias.matchRule === 'exact') {
    return { matched: normalizedText === needle, baseScore: 280, needleLength: needle.length };
  }
  if (alias.matchRule === 'contains') {
    return { matched: normalizedText.includes(needle), baseScore: 180, needleLength: needle.length };
  }
  if (alias.matchRule === 'category') {
    return { matched: normalizedText.includes(needle), baseScore: 80, needleLength: needle.length };
  }
  const prefix = needle.replace(/\D/g, '');
  return {
    matched: Boolean(prefix && normalizedNcm && normalizedNcm.startsWith(prefix)),
    baseScore: 100 + prefix.length * 20,
    needleLength: prefix.length,
  };
}

function primaryConceptKey(aliases: readonly EntityAliasInput[], textValue: string, ncmCode?: string | null): string | null {
  const normalizedText = normalizeName(textValue);
  const normalizedNcm = (ncmCode ?? '').replace(/\D/g, '');
  const resolved = new Set(resolveConcepts(aliases, textValue, ncmCode).map(match => match.entityKey));
  if (!resolved.size) return null;
  const scores = new Map<string, ConceptScore>();
  aliases.forEach((alias, aliasIndex) => {
    if (alias.entityType !== 'concept' || !resolved.has(alias.entityKey)) return;
    const match = aliasMatchesConcept(alias, normalizedText, normalizedNcm);
    if (!match.matched) return;
    const score = match.baseScore + Math.min(80, match.needleLength * 4) + (alias.confidence ?? 1) * 10;
    const existing = scores.get(alias.entityKey);
    if (existing) {
      existing.score = Math.max(existing.score, score);
      existing.matchCount += 1;
      existing.firstAliasIndex = Math.min(existing.firstAliasIndex, aliasIndex);
    } else {
      scores.set(alias.entityKey, { entityKey: alias.entityKey, score, matchCount: 1, firstAliasIndex: aliasIndex });
    }
  });
  return [...scores.values()].sort((a, b) =>
    b.score - a.score
    || b.matchCount - a.matchCount
    || a.firstAliasIndex - b.firstAliasIndex
    || a.entityKey.localeCompare(b.entityKey)
  )[0]?.entityKey ?? null;
}

function loadLatestProducts(store: MarketIntelStore, aliasesInput?: readonly EntityAliasInput[]): ProductRow[] {
  const aliases = aliasesInput ?? loadAliases(store);
  return rows(store.db
    .prepare(
      `SELECT source, item_type, external_id, snapshot_date, title, category, brand, url, rank,
              price_brl, metric_value, metric_unit, extra_json
       FROM v_latest_market_items
       WHERE item_type = 'product'
       ORDER BY snapshot_date DESC, COALESCE(rank, 999999), source, external_id
       LIMIT 500`,
    )
    .all())
    .map(row => {
      const extra = jsonObject(row['extra_json']);
      const title = text(row['title']);
      const category = nullableText(row['category']);
      const brand = nullableText(row['brand']);
      const matches = resolveConcepts(aliases, `${title} ${category ?? ''} ${brand ?? ''}`, extractNcmCode(extra));
      const source = text(row['source']);
      const externalId = text(row['external_id']);
      return {
        productKey: `product:${source}:${externalId}`,
        source,
        externalId,
        title,
        conceptKey: primaryConceptKey(aliases, `${title} ${category ?? ''} ${brand ?? ''}`, extractNcmCode(extra)) ?? matches[0]?.entityKey ?? null,
        category,
        brand,
        priceBrl: numberOrNull(row['price_brl']),
        rank: numberOrNull(row['rank']),
        metricValue: numberOrNull(row['metric_value']),
        metricUnit: nullableText(row['metric_unit']),
        url: nullableText(row['url']),
        snapshotDate: text(row['snapshot_date']),
        extra,
      };
    });
}

function percentile(sorted: readonly number[], p: number): number {
  const first = sorted[0];
  if (first === undefined) return 0;
  if (sorted.length === 1) return round2(first);
  const pos = (sorted.length - 1) * p;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  const lowerValue = sorted[lower] ?? first;
  const upperValue = sorted[upper] ?? lowerValue;
  return round2(lowerValue + (upperValue - lowerValue) * (pos - lower));
}

function priceStats(values: readonly number[]): PriceBandStats | null {
  const sorted = values.filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return {
    sampleCount: sorted.length,
    minBrl: round2(sorted[0] ?? 0),
    p25Brl: percentile(sorted, 0.25),
    medianBrl: percentile(sorted, 0.5),
    p75Brl: percentile(sorted, 0.75),
    maxBrl: round2(sorted.at(-1) ?? 0),
  };
}

function buildPriceBands(products: readonly ProductRow[]): CategoryPriceBand[] {
  const overall = priceStats(products.map(product => product.priceBrl).filter((value): value is number => value !== null));
  const out: CategoryPriceBand[] = [];
  if (overall) {
    const bySource: Record<string, PriceBandStats> = {};
    for (const source of [...new Set(products.map(product => product.source))].sort()) {
      const stats = priceStats(products.filter(product => product.source === source).map(product => product.priceBrl).filter((value): value is number => value !== null));
      if (stats) bySource[source] = stats;
    }
    out.push({ conceptKey: 'overall', labelZh: '全品类', ...overall, bySource });
  }

  const groups = new Map<string, ProductRow[]>();
  for (const product of products) {
    const key = product.conceptKey ?? 'uncategorized';
    const existing = groups.get(key);
    if (existing) existing.push(product);
    else groups.set(key, [product]);
  }
  for (const conceptKey of [...groups.keys()].sort()) {
    const group = groups.get(conceptKey) ?? [];
    const stats = priceStats(group.map(product => product.priceBrl).filter((value): value is number => value !== null));
    if (!stats) continue;
    const bySource: Record<string, PriceBandStats> = {};
    for (const source of [...new Set(group.map(product => product.source))].sort()) {
      const sourceStats = priceStats(group.filter(product => product.source === source).map(product => product.priceBrl).filter((value): value is number => value !== null));
      if (sourceStats) bySource[source] = sourceStats;
    }
    out.push({ conceptKey, labelZh: conceptLabelZh(conceptKey), ...stats, bySource });
  }
  return out;
}

function latestSignals(store: MarketIntelStore, whereClause: string, limit: number): SignalRow[] {
  return rows(store.db
    .prepare(
      `SELECT source, signal_type, signal_key, snapshot_date, title, category, region, score, volume, url, summary, extra_json
       FROM (
         SELECT source, signal_type, signal_key, snapshot_date, title, category, region, score, volume, url, summary, extra_json, fetched_at,
                ROW_NUMBER() OVER (PARTITION BY source, signal_type, signal_key ORDER BY snapshot_date DESC, fetched_at DESC) AS rn
         FROM market_signals
       )
       WHERE rn = 1 AND ${whereClause}
       ORDER BY snapshot_date DESC, COALESCE(score, -999999999) DESC, source, signal_key
       LIMIT ?`,
    )
    .all(limit))
    .map(row => ({
      source: text(row['source']),
      signalType: text(row['signal_type']),
      signalKey: text(row['signal_key']),
      snapshotDate: text(row['snapshot_date']),
      title: text(row['title']),
      category: nullableText(row['category']),
      region: text(row['region']),
      score: numberOrNull(row['score']),
      volume: numberOrNull(row['volume']),
      url: nullableText(row['url']),
      summary: nullableText(row['summary']),
      extra: jsonObject(row['extra_json']),
    }));
}

const COMPACT_SUFFIX_MULTIPLIERS: ReadonlyArray<readonly [string, number]> = [
  ['bilhões', 1_000_000_000],
  ['bilhoes', 1_000_000_000],
  ['milhões', 1_000_000],
  ['milhoes', 1_000_000],
  ['mil', 1_000],
  ['bi', 1_000_000_000],
  ['mi', 1_000_000],
  ['m', 1_000_000],
  ['b', 1_000_000_000],
  ['k', 1_000],
  ['x', 1],
];

function normalizeCompactSuffix(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function parseLocalizedCompactNumber(raw: string, hasSuffix: boolean): number | null {
  const cleaned = raw.replace(/\s+/g, '').replace(/[.,]+$/, '');
  if (!cleaned) return null;
  const commaIndex = cleaned.lastIndexOf(',');
  const dotIndex = cleaned.lastIndexOf('.');
  let normalized = cleaned;
  if (commaIndex >= 0 && dotIndex >= 0) {
    const decimalSeparator = commaIndex > dotIndex ? ',' : '.';
    const thousandsSeparator = decimalSeparator === ',' ? '.' : ',';
    normalized = cleaned.replaceAll(thousandsSeparator, '').replace(decimalSeparator, '.');
  } else if (commaIndex >= 0) {
    if ((cleaned.match(/,/g) ?? []).length > 1) return null;
    normalized = cleaned.replace(',', '.');
  } else if (dotIndex >= 0) {
    const parts = cleaned.split('.');
    if (parts.length > 2) {
      normalized = parts.join('');
    } else {
      const decimals = parts[1] ?? '';
      normalized = decimals.length === 3 && !hasSuffix ? cleaned.replace('.', '') : cleaned;
    }
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function compactNumber(value: unknown): number | null {
  if (typeof value !== 'string') return numberOrNull(value);
  const input = value.trim();
  if (!input) return null;
  const match = /^([+-]?\d[\d.,\s]*?)\s*([A-Za-zÀ-ÿ]+)?$/u.exec(input);
  if (!match) return null;
  const suffixRaw = match[2] ?? '';
  const suffix = normalizeCompactSuffix(suffixRaw);
  const suffixEntry = COMPACT_SUFFIX_MULTIPLIERS.find(([token]) => normalizeCompactSuffix(token) === suffix);
  if (suffix && !suffixEntry) return null;
  const base = parseLocalizedCompactNumber(match[1] ?? '', Boolean(suffixEntry));
  if (base === null) return null;
  return base * (suffixEntry?.[1] ?? 1);
}

function stripPiiLikeText(value: string | null): string | null {
  if (!value) return null;
  const cleaned = value
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '')
    .replace(/\b\d{11}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || null;
}

function factorMap(store: MarketIntelStore, factorName: string): Map<string, MarketFactorRow> {
  return new Map(topFactors(store, { factorName, limit: 500 }).map(row => [row.entityKey, row]));
}

function firstCompactNumber(extra: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const parsed = compactNumber(extra[key]);
    if (parsed !== null) return parsed;
  }
  return null;
}

function compactDisplayStep(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const match = /^([+-]?\d[\d.,\s]*?)\s*([A-Za-zÀ-ÿ]+)?$/u.exec(value.trim());
  if (!match) return 0;
  const suffix = normalizeCompactSuffix(match[2] ?? '');
  const suffixEntry = COMPACT_SUFFIX_MULTIPLIERS.find(([token]) => normalizeCompactSuffix(token) === suffix);
  const multiplier = suffixEntry?.[1] ?? 1;
  const numericPart = (match[1] ?? '').replace(/\s+/g, '').replace(/[.,]+$/, '');
  const commaIndex = numericPart.lastIndexOf(',');
  const dotIndex = numericPart.lastIndexOf('.');
  let decimalIndex = -1;
  if (commaIndex >= 0 && dotIndex >= 0) decimalIndex = Math.max(commaIndex, dotIndex);
  else if (commaIndex >= 0) decimalIndex = commaIndex;
  else if (dotIndex >= 0) decimalIndex = dotIndex;
  const decimals = decimalIndex >= 0 ? numericPart.length - decimalIndex - 1 : 0;
  return multiplier * 10 ** -decimals;
}

function volumeMatchesFollowerDisplay(signal: SignalRow, followers: number | null): boolean {
  if (signal.volume === null || followers === null) return false;
  if (signal.volume === followers) return true;
  const step = compactDisplayStep(signal.extra['followerCountShow']);
  return step > 0 && Math.abs(signal.volume - followers) <= step + 1e-9;
}

function creatorSoldCount(signal: SignalRow, followers: number | null): number | null {
  const explicit = firstCompactNumber(signal.extra, ['soldCount', 'total_sold_count', 'sold_count', 'soldCountShow', 'orderCount', 'order_count', 'totalOrders', 'total_orders']);
  if (explicit !== null) return explicit;
  const volumeBasis = nullableText(signal.extra['volumeBasis'])?.toLowerCase() ?? null;
  if (volumeBasis === 'followers' || signal.volume === null || signal.volume === followers) return null;
  if (!volumeBasis && volumeMatchesFollowerDisplay(signal, followers)) return null;
  return signal.volume;
}

function creatorHandle(extra: Record<string, unknown>): string | null {
  const raw = nullableText(extra['uniqueId']) ?? nullableText(extra['unique_id']) ?? nullableText(extra['handle']);
  if (!raw) return null;
  const normalized = raw.trim().replace(/^@+/, '').toLowerCase();
  return normalized || null;
}

function compareNullableDesc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function compareNullableAsc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function buildCreators(store: MarketIntelStore): Record<string, CatalogCreator> {
  const factors = factorMap(store, 'F_creator_efficiency');
  const creatorSignals = latestSignals(store, "source = 'fastmoss' AND signal_key LIKE 'creator:%'", 200);
  const candidates: CatalogCreator[] = creatorSignals.map(signal => {
    const factor = factors.get(signal.signalKey);
    const followers = compactNumber(signal.extra['followerCountShow']);
    const soldCount = creatorSoldCount(signal, followers);
    return {
      creatorKey: signal.signalKey,
      creatorHandle: creatorHandle(signal.extra),
      name: signal.title,
      category: signal.category,
      rank: numberOrNull(signal.extra['rank']),
      followers,
      soldCount,
      gmv: signal.score,
      efficiencyScore: factor?.rawValue ?? null,
      efficiencyRankPct: factor?.rankPct ?? null,
      url: signal.url,
      snapshotDate: signal.snapshotDate,
    };
  });
  candidates.sort((a, b) =>
    compareNullableDesc(a.efficiencyScore, b.efficiencyScore)
    || compareNullableDesc(a.gmv, b.gmv)
    || compareNullableDesc(a.soldCount, b.soldCount)
    || compareNullableDesc(a.followers, b.followers)
    || a.creatorKey.localeCompare(b.creatorKey));

  const out: Record<string, CatalogCreator> = {};
  const seenHandles = new Set<string>();
  for (const creator of candidates) {
    const dedupeKey = creator.creatorHandle?.trim().toLowerCase() || creator.creatorKey;
    if (seenHandles.has(dedupeKey)) continue;
    seenHandles.add(dedupeKey);
    out[creator.creatorKey] = { ...creator, rank: seenHandles.size };
  }
  return out;
}

function buildShops(store: MarketIntelStore): Record<string, CatalogShop> {
  const factors = factorMap(store, 'F_shop_momentum');
  const shopSignals = latestSignals(store, "source = 'fastmoss' AND signal_key LIKE 'shop:%'", 200);
  const candidates: CatalogShop[] = shopSignals.map(signal => {
    const factor = factors.get(signal.signalKey);
    return {
      shopKey: signal.signalKey,
      name: signal.title,
      category: signal.category,
      region: signal.region || null,
      rank: numberOrNull(signal.extra['rank']),
      soldCount: compactNumber(signal.extra['soldCountShow']) ?? signal.volume,
      gmv: signal.score,
      momentumScore: factor?.rawValue ?? null,
      momentumRankPct: factor?.rankPct ?? null,
      url: signal.url,
      snapshotDate: signal.snapshotDate,
    };
  });
  candidates.sort((a, b) =>
    compareNullableDesc(a.momentumScore, b.momentumScore)
    || compareNullableDesc(a.gmv, b.gmv)
    || compareNullableDesc(a.soldCount, b.soldCount)
    || compareNullableAsc(a.rank, b.rank)
    || a.shopKey.localeCompare(b.shopKey));

  const out: Record<string, CatalogShop> = {};
  for (const shop of candidates) out[shop.shopKey] = shop;
  return out;
}

function normalizeVideoText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/#\S+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function viralProductBucket(video: ViralVideoSignal): string {
  if (video.productKey) return video.productKey;
  const tokens = normalizeVideoText(video.productTitle ?? video.title)
    .split(/\s+/)
    .filter(token => token.length >= 2)
    .slice(0, 4);
  return tokens.length ? `title:${tokens.join(' ')}` : video.videoKey;
}

function dedupeViralVideos(candidates: readonly ViralVideoSignal[]): ViralVideoSignal[] {
  const sorted = [...candidates].sort((a, b) =>
    (b.plays ?? -1) - (a.plays ?? -1)
    || (b.likes ?? -1) - (a.likes ?? -1)
    || a.videoKey.localeCompare(b.videoKey));
  const out: ViralVideoSignal[] = [];
  const bucketCounts = new Map<string, number>();
  for (const video of sorted) {
    const bucket = viralProductBucket(video);
    const count = bucketCounts.get(bucket) ?? 0;
    if (count >= 2) continue;
    bucketCounts.set(bucket, count + 1);
    out.push(video);
  }
  return out;
}

function buildCatalogSnapshot(store: MarketIntelStore, editionDate: string, generatedAt: string): CatalogSnapshot {
  const aliases = loadAliases(store);
  const productRows = loadLatestProducts(store, aliases);
  const products: CatalogProduct[] = productRows.map(({ extra: _extra, ...product }) => product);
  const risingSignalRows = latestSignals(
    store,
    "signal_type = 'rising_query' AND source IN ('mercadolivre', 'google_trends_br', 'shopee_br')",
    500,
  );
  const rankedRisingQueries: RisingQuery[] = risingSignalRows.map(signal => {
    const commerceConcept = primaryConceptKey(aliases, `${signal.title} ${signal.category ?? ''}`, null);
    const queryKind: RisingQueryKind = signal.source === 'mercadolivre' || signal.source === 'shopee_br' || commerceConcept !== null
      ? 'commerce'
      : 'general_trend';
    return {
      source: signal.source,
      term: signal.title,
      category: signal.category,
      queryKind,
      score: signal.score,
      volume: signal.volume,
      url: signal.url,
      snapshotDate: signal.snapshotDate,
    };
  }).sort((a, b) => {
    const kindOrder = (a.queryKind === 'commerce' ? 0 : 1) - (b.queryKind === 'commerce' ? 0 : 1);
    return kindOrder || (b.score ?? -999999999) - (a.score ?? -999999999) || a.term.localeCompare(b.term);
  });
  const isFilteredGeneralTrend = (row: RisingQuery): boolean => row.source === 'google_trends_br' && row.queryKind !== 'commerce';
  const filteredGeneralTrend = rankedRisingQueries.filter(isFilteredGeneralTrend).length;
  const risingQueries = rankedRisingQueries.filter(row => !isFilteredGeneralTrend(row)).slice(0, 150);
  const risingQueryCounts = {
    commerce: risingQueries.filter(row => row.queryKind === 'commerce').length,
    generalTrend: 0,
    total: risingQueries.length,
    filteredGeneralTrend,
  };

  const productByVideoId = new Map<string, ProductRow>();
  for (const product of productRows) {
    const videoId = nullableText(product.extra['videoId']);
    if (videoId) productByVideoId.set(videoId, product);
  }
  const viralCandidates: ViralVideoSignal[] = latestSignals(store, "source = 'fastmoss' AND signal_key LIKE 'video:%'", 100)
    .map(signal => {
      const videoId = signal.signalKey.replace(/^video:/, '');
      const product = productByVideoId.get(videoId);
      const rawTitle = signal.title.trim();
      const isPlaceholder = !rawTitle || /^FastMoss Brazil rising video \d+$/i.test(rawTitle);
      const resolvedTitle = isPlaceholder
        ? (product?.title ?? `TikTok 视频 #${videoId.slice(-6)}`)
        : rawTitle;
      return {
        videoKey: signal.signalKey,
        title: resolvedTitle,
        category: signal.category,
        plays: signal.volume,
        likes: compactNumber(signal.extra['diggCountShow']),
        roas: compactNumber(signal.extra['roas'] ?? signal.extra['adRoas'] ?? signal.extra['ad_roas']),
        productKey: product?.productKey ?? null,
        productTitle: product?.title ?? null,
        url: signal.url,
        snapshotDate: signal.snapshotDate,
      };
    });
  const viralVideos = dedupeViralVideos(viralCandidates);

  const anvisaSamples: AnvisaSample[] = rows(store.db
    .prepare(
      `SELECT external_id, title, brand, status_label, url, published_at, extra_json
       FROM v_latest_market_items
       WHERE source = 'anvisa' AND item_type = 'regulation'
       ORDER BY snapshot_date DESC, external_id
       LIMIT 100`,
    )
    .all())
    .map(row => {
      const extra = jsonObject(row['extra_json']);
      return {
        externalId: text(row['external_id']),
        title: text(row['title']),
        company: stripPiiLikeText(nullableText(extra['company']) ?? nullableText(row['brand'])),
        statusLabel: nullableText(row['status_label']),
        registrationNumber: nullableText(extra['registrationNumber']),
        expiresAt: nullableText(extra['expiresAt']),
        updatedAt: nullableText(row['published_at']),
        url: nullableText(row['url']),
      };
    });

  return {
    ...publicBase(editionDate, generatedAt),
    products,
    categoryPriceBands: buildPriceBands(productRows),
    risingQueries,
    risingQueryCounts,
    viralVideos,
    creators: buildCreators(store),
    shops: buildShops(store),
    anvisaSamples,
  };
}

function loadGeoRows(store: MarketIntelStore): GeoRegionRow[] {
  return rows(store.db
    .prepare('SELECT ibge_code, level, uf, name, population, avg_income_brl, income_tier FROM geo_regions ORDER BY ibge_code ASC')
    .all())
    .map(row => ({
      ibgeCode: text(row['ibge_code']),
      level: text(row['level']),
      uf: nullableText(row['uf'])?.toUpperCase() ?? null,
      name: text(row['name']),
      population: numberOrNull(row['population']),
      avgIncomeBrl: numberOrNull(row['avg_income_brl']),
      incomeTier: (nullableText(row['income_tier']) as BrazilIncomeTier | null),
    }));
}

function emptyTierCounts(): Record<BrazilIncomeTier, number> {
  return { A: 0, B: 0, C: 0, D: 0, E: 0 };
}

function buildGeoStatesSnapshot(store: MarketIntelStore, editionDate: string, generatedAt: string): GeoStatesSnapshot {
  const regions = loadGeoRows(store);
  const incomeFactors = factorMap(store, 'F_geo_income_index');
  const poolFactors = factorMap(store, 'F_geo_addressable_pool');
  const statesInput = BRAZIL_STATES.map(state => {
    const stateRow = regions.find(row => row.level === 'state' && row.uf === state.stateCode);
    const municipalities = regions.filter(row => row.level === 'municipality' && row.uf === state.stateCode);
    const tierCounts = emptyTierCounts();
    let population = 0;
    let incomeWeightedSum = 0;
    let incomePopulationWeight = 0;
    for (const municipality of municipalities) {
      const municipalityPopulation = municipality.population ?? 0;
      population += municipalityPopulation;
      if (municipality.incomeTier) tierCounts[municipality.incomeTier] += 1;
      if (municipalityPopulation > 0 && municipality.avgIncomeBrl !== null && municipality.avgIncomeBrl > 0) {
        incomeWeightedSum += municipalityPopulation * municipality.avgIncomeBrl;
        incomePopulationWeight += municipalityPopulation;
      }
    }
    if (population === 0) population = stateRow?.population ?? 0;
    const avgIncome = incomePopulationWeight > 0 ? incomeWeightedSum / incomePopulationWeight : stateRow?.avgIncomeBrl ?? null;
    const topMunicipalities: GeoMunicipalitySummary[] = municipalities
      .slice()
      .sort((a, b) => (b.population ?? 0) - (a.population ?? 0) || a.name.localeCompare(b.name))
      .slice(0, 5)
      .map(municipality => ({
        ibgeCode: municipality.ibgeCode,
        name: municipality.name,
        population: municipality.population,
        avgIncomeBrl: municipality.avgIncomeBrl,
        incomeTier: municipality.incomeTier,
      }));
    return {
      state,
      municipalityCount: municipalities.length,
      population,
      avgIncome,
      tierCounts,
      topMunicipalities,
      incomePopulationWeight,
      incomeWeightedSum,
    };
  });

  const totalPopulation = statesInput.reduce((sum, row) => sum + row.population, 0);
  const totalIncomeWeight = statesInput.reduce((sum, row) => sum + row.incomePopulationWeight, 0);
  const totalIncomeWeightedSum = statesInput.reduce((sum, row) => sum + row.incomeWeightedSum, 0);
  const incomeRanked = statesInput
    .slice()
    .sort((a, b) => (b.avgIncome ?? -1) - (a.avgIncome ?? -1) || a.state.stateCode.localeCompare(b.state.stateCode));
  const incomeRankByState = new Map(incomeRanked.map((row, index) => [row.state.stateCode, index + 1]));

  const states: GeoStateRow[] = statesInput.map(row => {
    const incomeFactor = incomeFactors.get(row.state.stateCode);
    const poolFactor = poolFactors.get(row.state.stateCode);
    const derivedPool = row.population > 0 && row.avgIncome !== null && row.avgIncome > 0
      ? Math.log10(row.population * row.avgIncome)
      : null;
    return {
      stateCode: row.state.stateCode,
      stateName: row.state.stateName,
      macroRegion: row.state.macroRegion,
      municipalityCount: row.municipalityCount,
      population: row.population,
      populationSharePct: totalPopulation > 0 ? round2((row.population / totalPopulation) * 100) : 0,
      avgIncomeBrl: row.avgIncome !== null ? round2(row.avgIncome) : null,
      incomeRank: incomeRankByState.get(row.state.stateCode) ?? 27,
      tierCounts: row.tierCounts,
      geoIncomeIndex: incomeFactor?.rawValue ?? (row.avgIncome !== null ? round2(row.avgIncome) : null),
      geoAddressablePool: poolFactor?.rawValue ?? (derivedPool !== null ? round6(derivedPool) : null),
      topMunicipalities: row.topMunicipalities,
    };
  });

  return {
    ...publicBase(editionDate, generatedAt),
    brazilTotals: {
      population: totalPopulation,
      municipalities: regions.filter(row => row.level === 'municipality').length,
      avgIncomeBrl: totalIncomeWeight > 0 ? round2(totalIncomeWeightedSum / totalIncomeWeight) : null,
    },
    states,
  };
}

function incomePercentileMap(values: readonly number[]): Map<number, number> {
  const valid = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b);
  const out = new Map<number, number>();
  if (!valid.length) return out;
  if (valid.length === 1) {
    const only = valid[0];
    if (only !== undefined) out.set(only, 50);
    return out;
  }
  const frequencies = new Map<number, number>();
  for (const value of valid) frequencies.set(value, (frequencies.get(value) ?? 0) + 1);
  let below = 0;
  for (const value of [...frequencies.keys()].sort((a, b) => a - b)) {
    const count = frequencies.get(value) ?? 0;
    out.set(value, round2(((below + (count - 1) / 2) / (valid.length - 1)) * 100));
    below += count;
  }
  return out;
}

function buildGeoMunicipalitiesCompact(store: MarketIntelStore, editionDate: string): GeoMunicipalitiesCompact {
  const municipalities = loadGeoRows(store)
    .filter(row => row.level === 'municipality' && /^\d{7}$/.test(row.ibgeCode) && row.uf)
    .sort((a, b) => a.ibgeCode.localeCompare(b.ibgeCode));
  const percentileByIncome = incomePercentileMap(municipalities.map(row => row.avgIncomeBrl).filter((value): value is number => value !== null));
  const rowsOut: Record<string, GeoMunicipalityCompactRow> = {};
  for (const municipality of municipalities) {
    rowsOut[municipality.ibgeCode] = [
      municipality.uf ?? '',
      municipality.name,
      municipality.population ?? 0,
      municipality.avgIncomeBrl,
      municipality.incomeTier,
      municipality.avgIncomeBrl !== null ? percentileByIncome.get(municipality.avgIncomeBrl) ?? null : null,
    ];
  }
  return {
    schemaVersion: PUBLIC_SCHEMA_VERSION,
    scope: 'public',
    market: 'BR',
    editionDate,
    fields: ['uf', 'name', 'pop', 'inc', 'tier', 'pct'],
    rows: rowsOut,
  };
}

function healthNote(status: ConnectorHealthStatus): string {
  if (status === 'ok') return '最近运行成功。';
  if (status === 'partial') return '部分端点或字段可用，缺口如实展示。';
  if (status === 'blocked') return '公开来源当前受限，不使用估算值补齐。';
  if (status === 'error') return '最近运行失败，等待下一轮采集。';
  if (status === 'running') return '采集仍在运行。';
  return '尚未运行，界面按缺失数据处理。';
}

function buildHealthSnapshot(store: MarketIntelStore, editionDate: string, generatedAt: string): HealthSnapshot {
  const healthRows = new Map(store.sourceHealth().map(row => [row.source, row]));
  const connectors: ConnectorHealthEntry[] = CONNECTORS.map(connector => {
    const row = healthRows.get(connector.id);
    const status: ConnectorHealthStatus = row?.last_status ?? 'never_run';
    return {
      source: connector.id,
      label: connector.label,
      labelZh: CONNECTOR_LABELS_ZH[connector.id] ?? connector.label,
      tier: connector.tier,
      status,
      httpStatus: row?.last_http_status ?? null,
      itemsFetched: row?.last_items_fetched ?? 0,
      itemsUpserted: row?.last_items_upserted ?? 0,
      lastSnapshotDate: row?.last_snapshot_date ?? null,
      lastStartedAt: row?.last_started_at ?? null,
      reason: row?.last_error_code ?? null,
      noteZh: healthNote(status),
    };
  });
  const statusCounts: Record<ConnectorHealthStatus, number> = { running: 0, ok: 0, partial: 0, blocked: 0, error: 0, never_run: 0 };
  for (const connector of connectors) statusCounts[connector.status] += 1;
  return {
    ...publicBase(editionDate, generatedAt),
    tableCounts: { ...store.counts() },
    statusCounts,
    connectors,
  };
}

function buildEditionArchive(
  briefing: DailyBriefingSnapshot,
  macro: MacroSnapshot,
  factors: FactorsSnapshot,
  health: HealthSnapshot,
): EditionArchiveSnapshot {
  return {
    schemaVersion: PUBLIC_SCHEMA_VERSION,
    scope: 'public',
    market: briefing.market,
    editionDate: briefing.editionDate,
    generatedAt: briefing.generatedAt,
    briefing: {
      headline: briefing.headline,
      executiveSummary: briefing.executiveSummary,
      topInsights: briefing.insights.slice(0, 3),
    },
    macroLatest: macro.latest,
    topOpportunities: factors.opportunityBoard.slice(0, 10),
    healthSummary: {
      statusCounts: health.statusCounts,
      connectorCount: health.connectors.length,
      okCount: health.statusCounts.ok,
      blockedCount: health.statusCounts.blocked,
      attentionCount: health.statusCounts.partial + health.statusCounts.blocked + health.statusCounts.error + health.statusCounts.never_run,
    },
  };
}

function findFormattedFact(briefing: DailyBriefingSnapshot, labelPart: string): string | null {
  return briefing.facts.find(fact => fact.label.includes(labelPart))?.formatted ?? null;
}

function buildLlmsTxt(bundleParts: {
  briefing: DailyBriefingSnapshot;
  macro: MacroSnapshot;
  factors: FactorsSnapshot;
  catalog: CatalogSnapshot;
  geoStates: GeoStatesSnapshot;
  health: HealthSnapshot;
}): string {
  const lines = [
    '# Rockmount 巴西商业情报',
    '',
    'Rockmount 发布巴西公开市场情报静态快照。数据覆盖官方宏观、海关、地理、合规、电商榜单、搜索趋势、FastMoss 社媒电商信号与多因子机会评分。所有 JSON 均为公开脱敏数据，不包含客户订单、买家 PII、租户数据或采集凭据。',
    '',
    '## 当日核心指标',
    `- 版次: ${bundleParts.briefing.editionDate}`,
    `- USD/BRL: ${findFormattedFact(bundleParts.briefing, 'USD/BRL PTAX 最新值') ?? '缺失'}`,
    `- 中国对巴西进口总额: ${findFormattedFact(bundleParts.briefing, '中国对巴西进口总额') ?? '缺失'}`,
    `- 综合机会榜数量: ${bundleParts.factors.opportunityBoard.length}`,
    `- 商品样本数量: ${bundleParts.catalog.products.length}`,
    `- IBGE 市镇覆盖: ${bundleParts.geoStates.brazilTotals.municipalities}`,
    `- 连接器正常数量: ${bundleParts.health.statusCounts.ok}`,
    '',
    '## JSON 端点',
    '- /data/manifest.json 发布清单、校验和与历史版次索引',
    '- /data/briefing.json 每日巴西商情脉搏，所有数字绑定 factId',
    '- /data/macro.json BCB 汇率、利率、通胀与中国进口供给序列',
    '- /data/factors.json 多因子机会榜、截面分布与历史序列',
    '- /data/catalog.json 跨平台商品、价格带、热搜、视频、达人与店铺',
    '- /data/reference.json 税费、平台费、SP 仓到 27 州物流与巴西零售日历基准',
    '- /data/geo-states.json 巴西 27 州消费力分层',
    '- /data/geo-municipalities.json 5,571 市镇紧凑索引，供 CEP 查询本地关联',
    '- /data/health.json 连接器真实运行状态与 blocked 边界',
    '- /data/editions/YYYY-MM-DD.json 每日归档版次',
    '',
    '使用这些数据时，请保留 source、period 与 factId 语境；blocked 或缺失字段代表真实数据缺口，不要用估算值补齐。',
    '',
  ];
  return lines.join('\n');
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function fileEntry(content: string, updatedAt: string): PublicFileEntry {
  return { sha256: sha256(content), bytes: Buffer.byteLength(content, 'utf8'), updatedAt };
}

function writeAtomicFile(outDir: string, relativePath: string, content: string | Buffer): void {
  const target = path.join(outDir, relativePath);
  mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temp, content);
  renameSync(temp, target);
}

function readEditionIndexes(editionsDir: string | undefined): PublicEditionIndexEntry[] {
  if (!editionsDir || !existsSync(editionsDir)) return [];
  const out: PublicEditionIndexEntry[] = [];
  for (const file of readdirSync(editionsDir).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort()) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path.join(editionsDir, file), 'utf8'));
      if (!isRecord(parsed)) continue;
      const date = text(parsed['editionDate']) || file.slice(0, 10);
      const briefing = isRecord(parsed['briefing']) ? parsed['briefing'] : {};
      const topOpportunities = Array.isArray(parsed['topOpportunities']) ? parsed['topOpportunities'] : [];
      out.push({
        date,
        path: `/data/editions/${date}.json`,
        headline: text(briefing['headline']),
        opportunityCount: topOpportunities.length,
      });
    } catch {
      continue;
    }
  }
  return out;
}

function mergedEditionIndex(existing: readonly PublicEditionIndexEntry[], current: PublicEditionIndexEntry): PublicEditionIndexEntry[] {
  const byDate = new Map<string, PublicEditionIndexEntry>();
  for (const entry of existing) byDate.set(entry.date, entry);
  byDate.set(current.date, current);
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 90);
}

function inferEditionDate(store: MarketIntelStore, now: Date): string {
  const candidates: string[] = [];
  for (const table of ['market_items', 'market_signals', 'market_factors']) {
    const row = store.db.prepare(`SELECT MAX(snapshot_date) AS d FROM ${table}`).get() as { d?: string | null } | undefined;
    if (typeof row?.d === 'string' && row.d) candidates.push(row.d);
  }
  return candidates.sort().at(-1) ?? saoPauloDate(now);
}

function orderedWritePaths(paths: readonly string[]): string[] {
  return paths.slice().sort((a, b) => {
    if (a === PUBLIC_DATA_FILES.manifest) return 1;
    if (b === PUBLIC_DATA_FILES.manifest) return -1;
    return a.localeCompare(b);
  });
}

export async function exportPublicSnapshot(store: MarketIntelStore, opts: ExportPublicSnapshotOptions): Promise<ExportPublicSnapshotResult> {
  if (!opts.outDir.trim()) throw new TypeError('out_dir_required');
  const nowDate = opts.now?.() ?? new Date();
  const generatedAt = nowDate.toISOString();
  const editionDate = opts.editionDate ?? inferEditionDate(store, nowDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(editionDate)) throw new TypeError('edition_date_invalid');

  const evidencePack = buildBriefingEvidencePack(store, editionDate);
  const briefing = opts.useLlm
    ? await generateLlmBriefing(evidencePack, { ...(opts.llm ?? {}), now: () => nowDate })
    : generateDeterministicBriefing(evidencePack, { now: () => nowDate });
  const macro = buildMacroSnapshot(store, editionDate, generatedAt);
  const factors = buildFactorsSnapshot(store, editionDate, generatedAt);
  const catalog = buildCatalogSnapshot(store, editionDate, generatedAt);
  const reference = buildBrazilReferenceSnapshot(editionDate, generatedAt);
  const geoStates = buildGeoStatesSnapshot(store, editionDate, generatedAt);
  const geoMunicipalities = buildGeoMunicipalitiesCompact(store, editionDate);
  const health = buildHealthSnapshot(store, editionDate, generatedAt);
  const edition = buildEditionArchive(briefing, macro, factors, health);
  const llmsTxt = buildLlmsTxt({ briefing, macro, factors, catalog, geoStates, health });

  const serializedFiles: Record<string, string> = {
    [PUBLIC_DATA_FILES.briefing]: JSON.stringify(briefing),
    [PUBLIC_DATA_FILES.macro]: JSON.stringify(macro),
    [PUBLIC_DATA_FILES.factors]: JSON.stringify(factors),
    [PUBLIC_DATA_FILES.catalog]: JSON.stringify(catalog),
    [PUBLIC_DATA_FILES.reference]: JSON.stringify(reference),
    [PUBLIC_DATA_FILES.geoStates]: JSON.stringify(geoStates),
    [PUBLIC_DATA_FILES.geoMunicipalities]: JSON.stringify(geoMunicipalities),
    [PUBLIC_DATA_FILES.health]: JSON.stringify(health),
    [`data/editions/${editionDate}.json`]: JSON.stringify(edition),
    'llms.txt': llmsTxt,
  };

  const files: Record<string, PublicFileEntry> = {};
  for (const [relativePath, serialized] of Object.entries(serializedFiles)) files[relativePath] = fileEntry(serialized, generatedAt);
  const editionsDir = opts.existingEditionsDir ?? path.join(opts.outDir, 'data', 'editions');
  const existingEditions = readEditionIndexes(editionsDir);
  const currentEdition: PublicEditionIndexEntry = {
    date: editionDate,
    path: `/data/editions/${editionDate}.json`,
    headline: briefing.headline,
    opportunityCount: edition.topOpportunities.length,
  };
  const manifest: PublicManifest = {
    schemaVersion: PUBLIC_SCHEMA_VERSION,
    scope: 'public',
    market: 'BR',
    brand: 'Rockmount',
    editionDate,
    generatedAt,
    files,
    editions: mergedEditionIndex(existingEditions, currentEdition),
    summaryCounts: {
      products: catalog.products.length,
      opportunities: factors.opportunityBoard.length,
      municipalities: Object.keys(geoMunicipalities.rows).length,
      states: geoStates.states.length,
      connectors: health.connectors.length,
      facts: briefing.facts.length,
    },
  };
  serializedFiles[PUBLIC_DATA_FILES.manifest] = JSON.stringify(manifest);

  const bundle: PublicSnapshotBundle = {
    manifest,
    briefing,
    macro,
    factors,
    catalog,
    reference,
    geoStates,
    geoMunicipalities,
    health,
    edition,
    llmsTxt,
  };
  const validation = validatePublicBundle(bundle, { extraForbiddenTerms: opts.extraForbiddenTerms ?? [] });
  if (!validation.ok) {
    const details = validation.violations.slice(0, 20).map(violation => `${violation.code}:${violation.message}`).join(';');
    throw new Error(`public_bundle_validation_failed:${details}`);
  }

  const writtenFiles: string[] = [];
  if (!opts.dryRun) {
    for (const relativePath of orderedWritePaths(Object.keys(serializedFiles))) {
      const serialized = serializedFiles[relativePath];
      if (serialized === undefined) continue;
      writeAtomicFile(opts.outDir, relativePath, serialized);
      writtenFiles.push(relativePath);
      if (opts.precompress) {
        const gzPath = `${relativePath}.gz`;
        writeAtomicFile(opts.outDir, gzPath, gzipSync(serialized));
        writtenFiles.push(gzPath);
      }
    }
  }

  return { bundle, serializedFiles, validation, writtenFiles, dryRun: opts.dryRun === true };
}
