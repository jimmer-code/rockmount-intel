export const PUBLIC_SCHEMA_VERSION = '1.0' as const;
export const PRIVATE_OVERLAY_SCHEMA_VERSION = '1.1' as const;

export type MarketCode = 'BR' | (string & {});
export type DataLayerScope = 'public' | 'private_overlay';

export interface CanonicalEntityKeys {
  conceptKey?: string;
  stateCode?: string;
  ibgeCode?: string;
  creatorKey?: string;
  creatorHandle?: string;
  shopKey?: string;
  productKey?: string;
  sellerSku?: string;
  gtin?: string;
  videoKey?: string;
  cepPrefix?: string;
  ncmCode?: string;
}

export const CANONICAL_ENTITY_KEY_NAMES = [
  'conceptKey',
  'stateCode',
  'ibgeCode',
  'creatorKey',
  'creatorHandle',
  'shopKey',
  'productKey',
  'sellerSku',
  'gtin',
  'videoKey',
  'cepPrefix',
  'ncmCode',
] as const;

export const PUBLIC_DATA_FILES = {
  manifest: 'data/manifest.json',
  briefing: 'data/briefing.json',
  macro: 'data/macro.json',
  factors: 'data/factors.json',
  catalog: 'data/catalog.json',
  reference: 'data/reference.json',
  geoStates: 'data/geo-states.json',
  geoMunicipalities: 'data/geo-municipalities.json',
  health: 'data/health.json',
} as const;

export type PublicSnapshotFileKey = keyof typeof PUBLIC_DATA_FILES;

export interface PublicSnapshotBase {
  schemaVersion: typeof PUBLIC_SCHEMA_VERSION;
  scope: 'public';
  market: MarketCode;
  editionDate: string;
  generatedAt: string;
}

export interface PublicFileEntry {
  sha256: string;
  bytes: number;
  updatedAt: string;
}

export interface PublicEditionIndexEntry {
  date: string;
  path: string;
  headline: string;
  opportunityCount: number;
}

export interface PublicManifestSummaryCounts {
  products: number;
  opportunities: number;
  municipalities: number;
  states: number;
  connectors: number;
  facts: number;
}

export interface PublicManifest {
  schemaVersion: typeof PUBLIC_SCHEMA_VERSION;
  scope: 'public';
  market: MarketCode;
  brand: 'Rockmount';
  editionDate: string;
  generatedAt: string;
  files: Record<string, PublicFileEntry>;
  editions: PublicEditionIndexEntry[];
  summaryCounts: PublicManifestSummaryCounts;
}

export interface BriefingFact {
  factId: string;
  category: string;
  label: string;
  value: number;
  formatted: string;
  unit: string;
  source: string;
  period: string;
}

export interface BriefingInsight {
  id: string;
  title: string;
  summary: string;
  signalType: 'opportunity' | 'macro' | 'supply' | 'demand' | 'risk' | 'geo' | 'creator' | 'health' | (string & {});
  implication: string;
  factIds: string[];
  relatedConceptKey?: string;
  relatedStateCode?: string;
}

export interface DailyBriefingSnapshot extends PublicSnapshotBase {
  headline: string;
  executiveSummary: string;
  generatorMode: 'llm' | 'deterministic';
  factGatePassed: boolean;
  facts: BriefingFact[];
  insights: BriefingInsight[];
  riskNotes: string[];
}

export interface BriefingEvidencePack {
  market: MarketCode;
  editionDate: string;
  facts: BriefingFact[];
  attentionConnectors?: Array<{ source: string; status: ConnectorHealthStatus }>;
  cnyBrlStatus?: 'ok' | 'degraded' | 'invalid';
  cnyBrlWarning?: string | null;
}

export interface MacroLatestSnapshot {
  usdBrl: number | null;
  usdBrlDate: string | null;
  usdBrlDeltaPct: number | null;
  cnyBrlEstimate: number | null;
  cnyBrlDate?: string | null;
  cnyBrlSource?: string | null;
  cnyBrlStatus?: 'ok' | 'degraded' | 'invalid';
  cnyBrlWarning?: string | null;
  impliedUsdCny?: number | null;
  usdCny?: number | null;
  fxDateGapDays?: number | null;
  selicPct: number | null;
  selicDate: string | null;
  ipcaMonthlyPct: number | null;
  ipcaDate: string | null;
  chinaImportTotalUsd: number | null;
  chinaImportPeriod: string | null;
  chinaImportMomPct: number | null;
  usdBrl30dVolatilityPct: number | null;
}

export interface MacroSeriesPoint {
  period: string;
  value: number;
  unit: string;
}

export interface ComexImportPoint {
  period: string;
  valueUsdFob: number;
  momPct: number | null;
  yoyPct: number | null;
}

export interface ComexNcmSeries {
  seriesKey: string;
  ncmCode: string;
  conceptKey: string | null;
  label: string;
  points: ComexImportPoint[];
}

export interface MacroSnapshotSeries {
  usdBrl: MacroSeriesPoint[];
  selic: MacroSeriesPoint[];
  ipcaMonthly: MacroSeriesPoint[];
  chinaImportTotal: ComexImportPoint[];
  ncmImports: ComexNcmSeries[];
}

export interface MacroSnapshot extends PublicSnapshotBase {
  latest: MacroLatestSnapshot;
  series: MacroSnapshotSeries;
}

export type IntelFactorEntityType = 'concept' | 'product' | 'brand' | 'creator' | 'shop' | 'region';

export interface FactorDefinition {
  factorName: string;
  titleZh: string;
  category: 'demand' | 'supply' | 'price' | 'compliance' | 'risk' | 'geo' | 'creator' | 'shop' | 'composite' | (string & {});
  direction: -1 | 1;
  weight: number | null;
  descriptionZh: string;
}

export interface OpportunityFactorBreakdown {
  present: boolean;
  weight: number | null;
  zscore: number | null;
  contribution: number | null;
  rawValue: number | null;
  rankPct: number | null;
}

export interface OpportunityBoardEntry {
  conceptKey: string;
  label: string;
  labelZh: string;
  compositeScore: number;
  zscore: number | null;
  rankPct: number | null;
  presentFactorCount: number;
  confidenceTier?: 'high' | 'low';
  breakdown: Record<string, OpportunityFactorBreakdown>;
}

export type OpportunityBoardSnapshotRow = OpportunityBoardEntry;

export interface FactorCrossSectionRow {
  entityType: IntelFactorEntityType;
  entityKey: string;
  entityLabel: string;
  snapshotDate: string;
  rawValue: number;
  zscore: number | null;
  rankPct: number | null;
  sampleSize: number;
  inputs: Record<string, unknown>;
}

export interface FactorHistoryPoint {
  date: string;
  rawValue: number;
  zscore: number | null;
  rankPct: number | null;
}

export interface FactorHistorySeries {
  entityType: IntelFactorEntityType;
  entityKey: string;
  entityLabel: string;
  factorName: string;
  points: FactorHistoryPoint[];
}

export interface FactorsSnapshot extends PublicSnapshotBase {
  factorDefinitions: FactorDefinition[];
  opportunityBoard: OpportunityBoardEntry[];
  crossSections: Record<string, FactorCrossSectionRow[]>;
  history: FactorHistorySeries[];
}

export interface CatalogProduct {
  productKey: string;
  source: string;
  externalId: string;
  title: string;
  conceptKey: string | null;
  category: string | null;
  brand: string | null;
  priceBrl: number | null;
  rank: number | null;
  metricValue: number | null;
  metricUnit: string | null;
  url: string | null;
  snapshotDate: string;
}

export interface PriceBandStats {
  sampleCount: number;
  minBrl: number;
  p25Brl: number;
  medianBrl: number;
  p75Brl: number;
  maxBrl: number;
}

export interface CategoryPriceBand extends PriceBandStats {
  conceptKey: string;
  labelZh: string;
  bySource: Record<string, PriceBandStats>;
}

export type RisingQueryKind = 'commerce' | 'general_trend';

export interface RisingQuery {
  source: string;
  term: string;
  category: string | null;
  queryKind: RisingQueryKind;
  score: number | null;
  volume: number | null;
  url: string | null;
  snapshotDate: string;
}

export interface RisingQueryKindCounts {
  commerce: number;
  generalTrend: number;
  total: number;
  filteredGeneralTrend?: number;
}

export interface ViralVideoSignal {
  videoKey: string;
  title: string;
  category: string | null;
  plays: number | null;
  likes: number | null;
  roas: number | null;
  productKey: string | null;
  productTitle: string | null;
  url: string | null;
  snapshotDate: string;
}

export interface CatalogCreator {
  creatorKey: string;
  creatorHandle?: string | null;
  name: string;
  category: string | null;
  rank: number | null;
  followers: number | null;
  soldCount: number | null;
  gmv: number | null;
  efficiencyScore: number | null;
  efficiencyRankPct: number | null;
  url: string | null;
  snapshotDate: string;
}

export interface CatalogShop {
  shopKey: string;
  name: string;
  category: string | null;
  region: string | null;
  rank: number | null;
  soldCount: number | null;
  gmv: number | null;
  momentumScore: number | null;
  momentumRankPct: number | null;
  url: string | null;
  snapshotDate: string;
}

export interface AnvisaSample {
  externalId: string;
  title: string;
  company: string | null;
  statusLabel: string | null;
  registrationNumber: string | null;
  expiresAt: string | null;
  updatedAt: string | null;
  url: string | null;
}

export interface CatalogSnapshot extends PublicSnapshotBase {
  products: CatalogProduct[];
  categoryPriceBands: CategoryPriceBand[];
  risingQueries: RisingQuery[];
  risingQueryCounts: RisingQueryKindCounts;
  viralVideos: ViralVideoSignal[];
  creators: Record<string, CatalogCreator>;
  shops: Record<string, CatalogShop>;
  anvisaSamples: AnvisaSample[];
}

export type BrazilIncomeTier = 'A' | 'B' | 'C' | 'D' | 'E';
export type BrazilMacroRegion = 'Norte' | 'Nordeste' | 'Centro-Oeste' | 'Sudeste' | 'Sul';

export interface GeoMunicipalitySummary {
  ibgeCode: string;
  name: string;
  population: number | null;
  avgIncomeBrl: number | null;
  incomeTier: BrazilIncomeTier | null;
}

export interface GeoStateRow {
  stateCode: string;
  stateName: string;
  macroRegion: BrazilMacroRegion;
  municipalityCount: number;
  population: number;
  populationSharePct: number;
  avgIncomeBrl: number | null;
  incomeRank: number;
  tierCounts: Record<BrazilIncomeTier, number>;
  geoIncomeIndex: number | null;
  geoAddressablePool: number | null;
  topMunicipalities: GeoMunicipalitySummary[];
}

export interface GeoStatesSnapshot extends PublicSnapshotBase {
  brazilTotals: {
    population: number;
    municipalities: number;
    avgIncomeBrl: number | null;
  };
  states: GeoStateRow[];
}

export type GeoMunicipalityCompactRow = [string, string, number, number | null, string | null, number | null];

export interface GeoMunicipalitiesCompact {
  schemaVersion: typeof PUBLIC_SCHEMA_VERSION;
  scope: 'public';
  market: MarketCode;
  editionDate: string;
  fields: ['uf', 'name', 'pop', 'inc', 'tier', 'pct'];
  rows: Record<string, GeoMunicipalityCompactRow>;
}

export type ConnectorHealthStatus = 'running' | 'ok' | 'partial' | 'blocked' | 'error' | 'never_run';

export interface ConnectorHealthEntry {
  source: string;
  label: string;
  labelZh: string;
  tier: string;
  status: ConnectorHealthStatus;
  httpStatus: number | null;
  itemsFetched: number;
  itemsUpserted: number;
  lastSnapshotDate: string | null;
  lastStartedAt: number | null;
  reason: string | null;
  noteZh: string;
}

export interface HealthSnapshot extends PublicSnapshotBase {
  tableCounts: Record<string, number>;
  statusCounts: Record<ConnectorHealthStatus, number>;
  connectors: ConnectorHealthEntry[];
}

export interface EditionArchiveSnapshot extends PublicSnapshotBase {
  briefing: {
    headline: string;
    executiveSummary: string;
    topInsights: BriefingInsight[];
  };
  macroLatest: MacroLatestSnapshot;
  topOpportunities: OpportunityBoardEntry[];
  healthSummary: {
    statusCounts: Record<ConnectorHealthStatus, number>;
    connectorCount: number;
    okCount: number;
    blockedCount: number;
    attentionCount: number;
  };
}

export interface PublicSnapshotFileMap {
  manifest: PublicManifest;
  briefing: DailyBriefingSnapshot;
  macro: MacroSnapshot;
  factors: FactorsSnapshot;
  catalog: CatalogSnapshot;
  reference: BrazilReferenceSnapshot;
  geoStates: GeoStatesSnapshot;
  geoMunicipalities: GeoMunicipalitiesCompact;
  health: HealthSnapshot;
}

export interface PublicSnapshotBundle extends PublicSnapshotFileMap {
  edition: EditionArchiveSnapshot;
  llmsTxt: string;
}

export type CommerceChannel = 'tiktok_shop_br' | 'mercadolivre' | 'shopee_br' | 'amazon_br' | 'other';
export type FulfillmentMode = 'cross_border_rc' | 'local_cnpj_self' | 'local_platform_full';
export type PrivateLensId = 'geo_profit' | 'creator_credit' | 'sku_economics' | 'buyer_pain' | 'ad_creative_economics';

export interface PrivateOverlayPeriod {
  startDate: string;
  endDate: string;
  windowDays: number;
  currency: 'BRL';
}

export interface PrivateFxAnchor {
  usdBrl: number | null;
  cnyBrl: number | null;
}

export interface PrivateOverlayRowDimensions {
  shopKey?: string;
  channel?: CommerceChannel;
  fulfillmentMode?: FulfillmentMode;
}

export interface PrivateGeoProfitRow extends PrivateOverlayRowDimensions {
  stateCode: string;
  ibgeCode?: string;
  cepPrefix?: string;
  orderCount: number;
  gmvBrl: number;
  netMarginPct: number;
  returnRatePct: number;
  avgShippingBrl: number;
  roas: number | null;
  adAction: 'scale' | 'hold' | 'exclude' | 'insufficient_data';
  deliverySuccessRatePct?: number;
  rtoRatePct?: number;
  carrierLossRatePct?: number;
  avgTransitDays?: number;
  freightToGmvPct?: number;
  icmsDifalPct?: number;
  primaryCarrier?: string;
}

export interface PrivateCreatorCreditRow extends PrivateOverlayRowDimensions {
  creatorKey: string;
  creatorHandle?: string;
  samplesSent: number;
  videosPublished: number;
  fulfillmentRatePct: number;
  avgReplyHours: number;
  netRoas: number | null;
  creditTier: 'trusted' | 'watch' | 'blacklist' | 'new';
  samplesDelivered?: number;
  pendingWithinWindow?: number;
  avgDaysToPublish?: number;
  sampleCostBrl?: number;
  gmvGeneratedBrl?: number;
  netGmvAfterReturnsBrl?: number;
  commissionPaidBrl?: number;
  contentFormat?: 'video' | 'live' | 'both';
  sparkAdsAuthorized?: boolean;
}

export interface PrivateSkuEconomicsRow extends PrivateOverlayRowDimensions {
  conceptKey: string;
  productKey?: string;
  sellerSku?: string;
  platformItemId?: string;
  gtin?: string;
  ncmCode?: string;
  landedCostRmb: number;
  actualReturnRatePct: number;
  actualCommissionPct: number;
  netMarginPct: number;
  stockDays: number;
  unitsSold?: number;
  gmvBrl?: number;
  avgSellingPriceBrl?: number;
  adSpendBrl?: number;
  adGmvBrl?: number;
  affiliateGmvBrl?: number;
  organicGmvBrl?: number;
  paidRoas?: number;
  blendedRoas?: number;
  breakevenRoas?: number;
  cogsRmb?: number;
  landedCostBrl?: number;
  platformFeePct?: number;
  affiliateCommissionPct?: number;
  effectiveTaxPct?: number;
  avgFreightCostBrl?: number;
  reorderLeadDays?: number;
  settlementDays?: number;
}

export interface PrivateBuyerPainRow extends PrivateOverlayRowDimensions {
  conceptKey: string;
  topObjections: Array<{ label: string; sharePct: number }>;
  returnReasons: Array<{ reason: string; sharePct: number }>;
  sampleCount: number;
}

export interface PrivateAdCreativeRow extends PrivateOverlayRowDimensions {
  creativeId: string;
  videoKey?: string;
  productKey?: string;
  sellerSku?: string;
  creatorKey?: string;
  creatorHandle?: string;
  spendBrl: number;
  gmvBrl: number;
  roas: number;
  ctrPct: number;
  hook3sRatePct: number;
  daysActive: number;
  fatigueStatus: 'scaling' | 'stable' | 'fatiguing' | 'kill';
}

export interface PrivateOverlayBundle {
  schemaVersion: typeof PRIVATE_OVERLAY_SCHEMA_VERSION;
  scope: 'private_overlay';
  market: MarketCode;
  generatedAt: string;
  tenantLabel: string;
  period?: PrivateOverlayPeriod;
  fxAnchor?: PrivateFxAnchor;
  availableLenses: PrivateLensId[];
  geoProfit: PrivateGeoProfitRow[];
  creatorCredit: PrivateCreatorCreditRow[];
  skuEconomics: PrivateSkuEconomicsRow[];
  buyerPain: PrivateBuyerPainRow[];
  adCreatives?: PrivateAdCreativeRow[];
}

export interface BrazilReferenceSource {
  sourceKey: string;
  label: string;
  url?: string;
  noteZh?: string;
}

export interface BrazilRemessaConformeTier {
  tierKey: 'up_to_usd_50' | 'above_usd_50';
  maxCustomsValueUsd: number | null;
  importTaxPct: number;
  importTaxDeductionUsd: number | null;
  icmsPctRange: [number, number];
  effectiveTotalPctRange: [number, number] | null;
  validFrom: string;
  validTo: string | null;
  referenceStatus: 'current_reference' | 'historical_benchmark';
  notesZh: string;
}

export type BrazilUfCode =
  | 'AC' | 'AL' | 'AP' | 'AM' | 'BA' | 'CE' | 'DF' | 'ES' | 'GO'
  | 'MA' | 'MT' | 'MS' | 'MG' | 'PA' | 'PB' | 'PR' | 'PE' | 'PI'
  | 'RJ' | 'RN' | 'RS' | 'RO' | 'RR' | 'SC' | 'SP' | 'SE' | 'TO';

export type GoodsOrigin = 'imported' | 'domestic';

export type PlatformPlanType = 'default' | 'classico' | 'premium' | 'professional' | 'individual';
export type PlatformFulfillmentType = 'full' | 'coleta' | 'agencia' | 'flex' | 'self' | 'fba' | 'dba';

export interface PlatformFeeTier {
  tierKey: string;
  minPriceBrl: number;
  maxPriceBrl: number | null;
  commissionPct: number;
  commissionPctRange?: [number, number];
  fixedFeeBrl: number;
  planType?: PlatformPlanType;
  fulfillmentTypes?: PlatformFulfillmentType[];
  notesZh?: string;
}

export interface PlatformPriceCliff {
  cliffKey: string;
  thresholdBrl: number;
  kind: 'free_shipping_mandatory' | 'fee_tier_jump';
  descriptionZh: string;
  descriptionPt: string;
  recommendedBelowBrl: number;
}

export interface PlatformShippingProgram {
  enabledByDefault: boolean;
  ratePct: number;
  capBrl: number;
  refundableOnReturn: boolean;
  labelZh: string;
  labelPt: string;
}

export interface BrazilPlatformFeeBenchmark {
  channel: CommerceChannel;
  label: string;
  commissionPctRange: [number, number];
  fixedPerItemFeeBrlRange: [number, number] | null;
  tiers?: PlatformFeeTier[];
  priceCliffs?: PlatformPriceCliff[];
  shippingFeeProgram?: PlatformShippingProgram;
  freeShippingCliffBrl?: number;
  requiresLocalCnpj?: boolean;
  supportsAffiliate?: boolean;
  asOf: string;
  sourceQuality: 'benchmark_reference';
  notesZh: string[];
}

export interface BrazilTaxAndFeesReference {
  asOf: string;
  sourceQuality: 'benchmark_reference';
  vetSpreadPct?: number;
  remessaConformeCrossBorder: BrazilRemessaConformeTier[];
  localCnpj: {
    simplesNacionalRetailTypicalEffectivePctRange: [number, number];
    simplesNacionalAnexoINominalPctRange: [number, number];
    interstateIcmsPctReference: [number, number];
    importedInterstateIcmsPct?: 4;
    destinationInternalIcmsPctRange: [number, number];
    lucroPresumidoRef?: {
      pisCofinsPct: number;
      irpjCsllEffectivePct: number;
    };
    difalNoteZh: string;
  };
  platformFees: BrazilPlatformFeeBenchmark[];
}

export interface BrazilStateFreightReferenceRow {
  stateCode: string;
  stateName: string;
  macroRegion: BrazilMacroRegion;
  relativeFreightMultiplier: number;
  typicalTransitDaysMin: number;
  typicalTransitDaysMax: number;
  interstateIcmsFromSpPct: 7 | 12 | null;
  internalIcmsPct: number;
}

export type PrepLeadTimePresetKey = 'sea_80d' | 'air_15d' | 'local_7d';

export interface PrepLeadTimeSegment {
  key: 'factory' | 'sea_freight' | 'customs' | 'warehouse_inbound' | 'air_freight' | 'local_sourcing';
  labelZh: string;
  labelPt: string;
  days: number;
}

export interface PrepLeadTimePreset {
  presetKey: PrepLeadTimePresetKey;
  labelZh: string;
  labelPt: string;
  totalDays: number;
  segments: PrepLeadTimeSegment[];
}

export interface BrazilRetailCalendarEntry {
  key: string;
  labelZh: string;
  labelPt: string;
  month: number;
  day: number | null;
  dateRule: string;
  date2026: string;
  date2027?: string;
  nextDate?: string;
  peakCategories: string[];
  seaFreightPrepCutoffDays: number;
  seaFreightPrepCutoffDate: string;
  nextSeaFreightPrepCutoffDate?: string;
  prepSegments?: PrepLeadTimeSegment[];
  cutoffByPreset?: Record<PrepLeadTimePresetKey, { date2026: string; nextDate: string; totalDays: number }>;
  prepReminderZh: string;
}

export interface BrazilReferenceSnapshot extends PublicSnapshotBase {
  taxAndFees: BrazilTaxAndFeesReference;
  stateFreight: BrazilStateFreightReferenceRow[];
  retailCalendar: BrazilRetailCalendarEntry[];
  prepLeadTimePresets?: PrepLeadTimePreset[];
  defaultPrepLeadDays?: number;
  seasonalityNoteZh: string;
  sources: BrazilReferenceSource[];
}

export interface IntelDataProvider {
  loadPublicSnapshot<K extends PublicSnapshotFileKey>(file: K): Promise<PublicSnapshotFileMap[K]>;
  loadEdition(date: string): Promise<EditionArchiveSnapshot>;
  loadPrivateOverlay?(): Promise<PrivateOverlayBundle | null>;
}

export interface MergedGeoState {
  join: {
    stateCode: string;
    ibgeCode?: string;
  };
  publicState: GeoStateRow | null;
  privateGeoProfit: PrivateGeoProfitRow | null;
}

export interface MergedCreator {
  join: {
    creatorKey: string;
  };
  publicCreator: CatalogCreator | null;
  privateCreatorCredit: PrivateCreatorCreditRow | null;
}

export interface MergedConcept {
  join: {
    conceptKey: string;
    productKey?: string;
  };
  publicOpportunity: OpportunityBoardEntry | null;
  publicPriceBand: CategoryPriceBand | null;
  privateSkuEconomics: PrivateSkuEconomicsRow | null;
  privateSkuEconomicsList?: PrivateSkuEconomicsRow[];
  privateBuyerPain: PrivateBuyerPainRow | null;
  privateBuyerPainList?: PrivateBuyerPainRow[];
}
