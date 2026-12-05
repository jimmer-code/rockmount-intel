import type {
  BrazilPlatformFeeBenchmark,
  BrazilReferenceSnapshot,
  BrazilRetailCalendarEntry,
  BrazilStateFreightReferenceRow,
  BrazilUfCode,
  GoodsOrigin,
  PlatformFeeTier,
  PrepLeadTimePreset,
  PrepLeadTimePresetKey,
  PrepLeadTimeSegment,
} from './contract.ts';

const AS_OF = '2026-12-04';
const DEFAULT_SEA_PREP_DAYS = 80;

export const BRAZIL_UF_CODES = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO',
  'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI',
  'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const;

/** Sul/Sudeste states whose domestic sales use the 12% interstate ICMS rate; ES follows the 7% rule. */
const SOUTH_SOUTHEAST_EXCLUDING_ES: ReadonlySet<BrazilUfCode> = new Set([
  'SP', 'RJ', 'MG', 'PR', 'SC', 'RS',
]);

function subtractDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

interface StateFreightBaseRow extends Omit<BrazilStateFreightReferenceRow, 'stateCode' | 'interstateIcmsFromSpPct'> {
  stateCode: BrazilUfCode;
}

const STATE_FREIGHT_BASE_ROWS: readonly StateFreightBaseRow[] = [
  { stateCode: 'AC', stateName: 'Acre', macroRegion: 'Norte', relativeFreightMultiplier: 2.5, typicalTransitDaysMin: 8, typicalTransitDaysMax: 15, internalIcmsPct: 19 },
  { stateCode: 'AL', stateName: 'Alagoas', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.85, typicalTransitDaysMin: 5, typicalTransitDaysMax: 9, internalIcmsPct: 20.5 },
  { stateCode: 'AP', stateName: 'Amapá', macroRegion: 'Norte', relativeFreightMultiplier: 2.35, typicalTransitDaysMin: 8, typicalTransitDaysMax: 14, internalIcmsPct: 18 },
  { stateCode: 'AM', stateName: 'Amazonas', macroRegion: 'Norte', relativeFreightMultiplier: 2.45, typicalTransitDaysMin: 8, typicalTransitDaysMax: 15, internalIcmsPct: 20 },
  { stateCode: 'BA', stateName: 'Bahia', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.55, typicalTransitDaysMin: 4, typicalTransitDaysMax: 7, internalIcmsPct: 20.5 },
  { stateCode: 'CE', stateName: 'Ceará', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.8, typicalTransitDaysMin: 5, typicalTransitDaysMax: 9, internalIcmsPct: 20 },
  { stateCode: 'DF', stateName: 'Distrito Federal', macroRegion: 'Centro-Oeste', relativeFreightMultiplier: 1.4, typicalTransitDaysMin: 3, typicalTransitDaysMax: 6, internalIcmsPct: 20 },
  { stateCode: 'ES', stateName: 'Espírito Santo', macroRegion: 'Sudeste', relativeFreightMultiplier: 1.25, typicalTransitDaysMin: 2, typicalTransitDaysMax: 4, internalIcmsPct: 17 },
  { stateCode: 'GO', stateName: 'Goiás', macroRegion: 'Centro-Oeste', relativeFreightMultiplier: 1.35, typicalTransitDaysMin: 3, typicalTransitDaysMax: 6, internalIcmsPct: 19 },
  { stateCode: 'MA', stateName: 'Maranhão', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.75, typicalTransitDaysMin: 5, typicalTransitDaysMax: 9, internalIcmsPct: 23 },
  { stateCode: 'MT', stateName: 'Mato Grosso', macroRegion: 'Centro-Oeste', relativeFreightMultiplier: 1.45, typicalTransitDaysMin: 3, typicalTransitDaysMax: 6, internalIcmsPct: 17 },
  { stateCode: 'MS', stateName: 'Mato Grosso do Sul', macroRegion: 'Centro-Oeste', relativeFreightMultiplier: 1.55, typicalTransitDaysMin: 4, typicalTransitDaysMax: 7, internalIcmsPct: 17 },
  { stateCode: 'MG', stateName: 'Minas Gerais', macroRegion: 'Sudeste', relativeFreightMultiplier: 1.2, typicalTransitDaysMin: 2, typicalTransitDaysMax: 4, internalIcmsPct: 18 },
  { stateCode: 'PA', stateName: 'Pará', macroRegion: 'Norte', relativeFreightMultiplier: 2.1, typicalTransitDaysMin: 7, typicalTransitDaysMax: 12, internalIcmsPct: 19 },
  { stateCode: 'PB', stateName: 'Paraíba', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.9, typicalTransitDaysMin: 5, typicalTransitDaysMax: 10, internalIcmsPct: 20 },
  { stateCode: 'PR', stateName: 'Paraná', macroRegion: 'Sul', relativeFreightMultiplier: 1.2, typicalTransitDaysMin: 2, typicalTransitDaysMax: 4, internalIcmsPct: 19.5 },
  { stateCode: 'PE', stateName: 'Pernambuco', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.8, typicalTransitDaysMin: 5, typicalTransitDaysMax: 9, internalIcmsPct: 20.5 },
  { stateCode: 'PI', stateName: 'Piauí', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.75, typicalTransitDaysMin: 5, typicalTransitDaysMax: 9, internalIcmsPct: 22.5 },
  { stateCode: 'RJ', stateName: 'Rio de Janeiro', macroRegion: 'Sudeste', relativeFreightMultiplier: 1.15, typicalTransitDaysMin: 2, typicalTransitDaysMax: 3, internalIcmsPct: 20 },
  { stateCode: 'RN', stateName: 'Rio Grande do Norte', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.9, typicalTransitDaysMin: 5, typicalTransitDaysMax: 10, internalIcmsPct: 20 },
  { stateCode: 'RS', stateName: 'Rio Grande do Sul', macroRegion: 'Sul', relativeFreightMultiplier: 1.35, typicalTransitDaysMin: 3, typicalTransitDaysMax: 5, internalIcmsPct: 17 },
  { stateCode: 'RO', stateName: 'Rondônia', macroRegion: 'Norte', relativeFreightMultiplier: 2.2, typicalTransitDaysMin: 6, typicalTransitDaysMax: 11, internalIcmsPct: 19.5 },
  { stateCode: 'RR', stateName: 'Roraima', macroRegion: 'Norte', relativeFreightMultiplier: 2.6, typicalTransitDaysMin: 8, typicalTransitDaysMax: 16, internalIcmsPct: 20 },
  { stateCode: 'SC', stateName: 'Santa Catarina', macroRegion: 'Sul', relativeFreightMultiplier: 1.3, typicalTransitDaysMin: 2, typicalTransitDaysMax: 5, internalIcmsPct: 17 },
  { stateCode: 'SP', stateName: 'São Paulo', macroRegion: 'Sudeste', relativeFreightMultiplier: 1, typicalTransitDaysMin: 1, typicalTransitDaysMax: 2, internalIcmsPct: 18 },
  { stateCode: 'SE', stateName: 'Sergipe', macroRegion: 'Nordeste', relativeFreightMultiplier: 1.75, typicalTransitDaysMin: 4, typicalTransitDaysMax: 8, internalIcmsPct: 19 },
  { stateCode: 'TO', stateName: 'Tocantins', macroRegion: 'Norte', relativeFreightMultiplier: 1.95, typicalTransitDaysMin: 5, typicalTransitDaysMax: 10, internalIcmsPct: 20 },
];

/** Destination-state modal internal ICMS rate, one entry per UF. */
export const STATE_INTERNAL_ICMS_PCT: Record<BrazilUfCode, number> = Object.fromEntries(
  STATE_FREIGHT_BASE_ROWS.map(row => [row.stateCode, row.internalIcmsPct]),
) as Record<BrazilUfCode, number>;

/**
 * Remessa Conforme (RTS / Convênio ICMS 81/2023) import ICMS rate by destination UF.
 * Source: Comsefaz table (2025-12) + PA Decreto 4.829/2025 (19% effective 2026-01-01).
 * Distinct from internal modal ICMS (e.g., SP/RJ/MG stay at 17%, AC/SE are 20%).
 */
export const REMESSA_CONFORME_ICMS_PCT: Record<BrazilUfCode, number> = {
  AC: 20,
  AL: 20,
  AP: 18,
  AM: 17,
  BA: 20,
  CE: 20,
  DF: 17,
  ES: 17,
  GO: 17,
  MA: 17,
  MT: 17,
  MS: 17,
  MG: 17,
  PA: 19,
  PB: 20,
  PR: 17,
  PE: 17,
  PI: 20,
  RJ: 17,
  RN: 20,
  RS: 17,
  RO: 17,
  RR: 20,
  SC: 17,
  SP: 17,
  SE: 20,
  TO: 17,
};

export function getRemessaIcmsPct(uf: BrazilUfCode): number {
  return REMESSA_CONFORME_ICMS_PCT[uf];
}

/**
 * Brazilian interstate ICMS rate (Resolução do Senado 22/1989 and 13/2012).
 * Same-state operations are internal and have no interstate rate (null).
 * Imported goods carry a flat 4%. Domestic goods from Sul/Sudeste move at 12%
 * inside that bloc and 7% to the rest of the country; ES and the Norte,
 * Nordeste and Centro-Oeste states sell interstate at 12%.
 */
export function getInterstateIcmsPct(
  originUf: BrazilUfCode,
  destUf: BrazilUfCode,
  goodsOrigin: GoodsOrigin = 'domestic',
): 4 | 7 | 12 | null {
  if (originUf === destUf) return null;
  if (goodsOrigin === 'imported') return 4;
  if (!SOUTH_SOUTHEAST_EXCLUDING_ES.has(originUf)) return 12;
  return SOUTH_SOUTHEAST_EXCLUDING_ES.has(destUf) ? 12 : 7;
}

export function getInternalIcmsPct(uf: BrazilUfCode): number {
  return STATE_INTERNAL_ICMS_PCT[uf];
}

/** DIFAL is the positive gap between the destination internal rate and the interstate rate. */
export function computeDifalPct(
  originUf: BrazilUfCode,
  destUf: BrazilUfCode,
  goodsOrigin: GoodsOrigin = 'domestic',
): number {
  if (originUf === destUf) return 0;
  const interstate = getInterstateIcmsPct(originUf, destUf, goodsOrigin);
  if (interstate === null) return 0;
  return Math.max(0, Math.round((getInternalIcmsPct(destUf) - interstate) * 100) / 100);
}

const STATE_FREIGHT_ROWS: BrazilStateFreightReferenceRow[] = STATE_FREIGHT_BASE_ROWS.map(row => ({
  ...row,
  interstateIcmsFromSpPct: getInterstateIcmsPct('SP', row.stateCode, 'domestic') as 7 | 12 | null,
}));

const SEA_80D_SEGMENTS: PrepLeadTimeSegment[] = [
  { key: 'factory', labelZh: '工厂生产', labelPt: 'Produção na fábrica', days: 15 },
  { key: 'sea_freight', labelZh: '海运', labelPt: 'Frete marítimo', days: 40 },
  { key: 'customs', labelZh: '清关', labelPt: 'Desembaraço aduaneiro', days: 15 },
  { key: 'warehouse_inbound', labelZh: '入仓上架', labelPt: 'Entrada no armazém', days: 10 },
];

export const PREP_LEAD_TIME_PRESETS: readonly PrepLeadTimePreset[] = [
  {
    presetKey: 'sea_80d',
    labelZh: '海运 80 天全链路',
    labelPt: 'Frete marítimo 80 dias',
    totalDays: 80,
    segments: SEA_80D_SEGMENTS,
  },
  {
    presetKey: 'air_15d',
    labelZh: '空运 15 天',
    labelPt: 'Frete aéreo 15 dias',
    totalDays: 15,
    segments: [
      { key: 'air_freight', labelZh: '空运', labelPt: 'Frete aéreo', days: 15 },
    ],
  },
  {
    presetKey: 'local_7d',
    labelZh: '本地采购 7 天',
    labelPt: 'Compra local 7 dias',
    totalDays: 7,
    segments: [
      { key: 'local_sourcing', labelZh: '本地采购', labelPt: 'Compra local', days: 7 },
    ],
  },
];

function buildCutoffPresets(date2026: string, nextDate: string): Record<PrepLeadTimePresetKey, { date2026: string; nextDate: string; totalDays: number }> {
  const out = {} as Record<PrepLeadTimePresetKey, { date2026: string; nextDate: string; totalDays: number }>;
  for (const preset of PREP_LEAD_TIME_PRESETS) {
    out[preset.presetKey] = {
      date2026: subtractDays(date2026, preset.totalDays),
      nextDate: subtractDays(nextDate, preset.totalDays),
      totalDays: preset.totalDays,
    };
  }
  return out;
}

function calendarEntry(
  editionDate: string,
  input: Omit<
    BrazilRetailCalendarEntry,
    'nextDate' | 'seaFreightPrepCutoffDays' | 'seaFreightPrepCutoffDate' | 'nextSeaFreightPrepCutoffDate' | 'prepSegments' | 'cutoffByPreset' | 'prepReminderZh'
  > & { date2027: string },
): BrazilRetailCalendarEntry {
  const nextDate = input.date2026 >= editionDate ? input.date2026 : input.date2027;
  const cutoffByPreset = buildCutoffPresets(input.date2026, nextDate);
  const seaCutoff = cutoffByPreset.sea_80d;
  const nextYear = nextDate.slice(0, 4);
  return {
    ...input,
    nextDate,
    seaFreightPrepCutoffDays: DEFAULT_SEA_PREP_DAYS,
    seaFreightPrepCutoffDate: seaCutoff.date2026,
    nextSeaFreightPrepCutoffDate: seaCutoff.nextDate,
    prepSegments: SEA_80D_SEGMENTS,
    cutoffByPreset,
    prepReminderZh: `海运全链路备货至少提前 ${DEFAULT_SEA_PREP_DAYS} 天（工厂 15 + 海运 40 + 清关 15 + 入仓 10），${nextYear} 年截单为 ${seaCutoff.nextDate}。`,
  };
}

function deriveCommissionPctRange(tiers: readonly PlatformFeeTier[]): [number, number] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const tier of tiers) {
    const bounds = tier.commissionPctRange ?? [tier.commissionPct, tier.commissionPct];
    min = Math.min(min, bounds[0]);
    max = Math.max(max, bounds[1]);
  }
  return [min, max];
}

function deriveFixedFeeRange(tiers: readonly PlatformFeeTier[]): [number, number] {
  const fees = tiers.map(tier => tier.fixedFeeBrl);
  return [Math.min(...fees), Math.max(...fees)];
}

function platformBenchmark(
  input: Omit<BrazilPlatformFeeBenchmark, 'asOf' | 'sourceQuality' | 'commissionPctRange' | 'fixedPerItemFeeBrlRange'> & { tiers: PlatformFeeTier[] },
): BrazilPlatformFeeBenchmark {
  return {
    ...input,
    commissionPctRange: deriveCommissionPctRange(input.tiers),
    fixedPerItemFeeBrlRange: deriveFixedFeeRange(input.tiers),
    asOf: AS_OF,
    sourceQuality: 'benchmark_reference',
  };
}

const SHOPEE_TIERS: PlatformFeeTier[] = [
  { tierKey: 'shopee_lt_80', minPriceBrl: 0, maxPriceBrl: 80, commissionPct: 20, fixedFeeBrl: 4.5, planType: 'default', notesZh: '80 BRL 以下常见 CPF/CNPJ 佣金档。' },
  { tierKey: 'shopee_80_to_99_99', minPriceBrl: 80, maxPriceBrl: 100, commissionPct: 14, fixedFeeBrl: 16, planType: 'default' },
  { tierKey: 'shopee_100_to_199_99', minPriceBrl: 100, maxPriceBrl: 200, commissionPct: 14, fixedFeeBrl: 20, planType: 'default' },
  { tierKey: 'shopee_gte_200', minPriceBrl: 200, maxPriceBrl: null, commissionPct: 14, fixedFeeBrl: 26, planType: 'default' },
];

const TIKTOK_TIERS: PlatformFeeTier[] = [
  { tierKey: 'tiktok_lt_50', minPriceBrl: 0, maxPriceBrl: 50, commissionPct: 10, fixedFeeBrl: 4, planType: 'default' },
  { tierKey: 'tiktok_gte_50', minPriceBrl: 50, maxPriceBrl: null, commissionPct: 6, fixedFeeBrl: 6, planType: 'default' },
];

const MERCADOLIVRE_TIERS: PlatformFeeTier[] = [
  { tierKey: 'mercadolivre_classico_full', minPriceBrl: 0, maxPriceBrl: null, commissionPct: 12, commissionPctRange: [10, 14], fixedFeeBrl: 0, planType: 'classico', fulfillmentTypes: ['full', 'coleta', 'agencia'] },
  { tierKey: 'mercadolivre_premium_full', minPriceBrl: 0, maxPriceBrl: null, commissionPct: 17, commissionPctRange: [15, 19], fixedFeeBrl: 0, planType: 'premium', fulfillmentTypes: ['full', 'coleta', 'agencia'] },
  { tierKey: 'mercadolivre_classico_flex_low', minPriceBrl: 0, maxPriceBrl: 79, commissionPct: 12, commissionPctRange: [10, 14], fixedFeeBrl: 6.75, planType: 'classico', fulfillmentTypes: ['flex', 'self'] },
  { tierKey: 'mercadolivre_premium_flex_low', minPriceBrl: 0, maxPriceBrl: 79, commissionPct: 17, commissionPctRange: [15, 19], fixedFeeBrl: 6.75, planType: 'premium', fulfillmentTypes: ['flex', 'self'] },
];

const AMAZON_TIERS: PlatformFeeTier[] = [
  { tierKey: 'amazon_professional', minPriceBrl: 0, maxPriceBrl: null, commissionPct: 14, commissionPctRange: [10, 15], fixedFeeBrl: 0, planType: 'professional' },
  { tierKey: 'amazon_individual', minPriceBrl: 0, maxPriceBrl: null, commissionPct: 14, commissionPctRange: [10, 15], fixedFeeBrl: 2, planType: 'individual' },
];

const PLATFORM_FEES: BrazilPlatformFeeBenchmark[] = [
  platformBenchmark({
    channel: 'tiktok_shop_br',
    label: 'TikTok Shop Brasil',
    tiers: TIKTOK_TIERS,
    shippingFeeProgram: {
      enabledByDefault: true,
      ratePct: 6,
      capBrl: 50,
      refundableOnReturn: false,
      labelZh: 'Shipping Fee Program (6%，封顶 R$50，退货不退)',
      labelPt: 'Programa de Frete (6%, teto R$50, não reembolsável)',
    },
    requiresLocalCnpj: true,
    supportsAffiliate: true,
    notesZh: [
      '官方卖家费用页按折后价分档。低于 50 BRL 为 10% + 4 BRL/件，50 BRL 及以上为 6% + 6 BRL/件。',
      'Shipping Fee Program 另收 6%，单件上限 50 BRL 且退货不退还。达人佣金和广告费不包含在此基准内。',
    ],
  }),
  platformBenchmark({
    channel: 'mercadolivre',
    label: 'Mercado Livre Brasil',
    tiers: MERCADOLIVRE_TIERS,
    priceCliffs: [
      {
        cliffKey: 'ml_free_shipping_79',
        thresholdBrl: 79,
        kind: 'free_shipping_mandatory',
        descriptionZh: '79 BRL 起 Mercado Envios 强制包邮门槛生效，低价单的运费会直接吞掉利润。',
        descriptionPt: 'A partir de R$79 o frete grátis obrigatório do Mercado Envios entra em vigor.',
        recommendedBelowBrl: 78.9,
      },
    ],
    freeShippingCliffBrl: 79,
    requiresLocalCnpj: true,
    supportsAffiliate: false,
    notesZh: [
      'Clássico 通常约 10% 至 14%，Premium 通常约 15% 至 19%，具体取决于类目。',
      'Full/Coleta 的 <R$79 订单使用 Envios 起始运费，固定费为 0；该 Envios 运费与通用最后一公里运费互斥，只能二选一。',
      'Flex/Self 的 <R$79 订单收 R$6.75 固定费，并叠加卖家自配送成本。',
      '≥R$79 订单触发 Mercado Envios 强制包邮；该包邮成本同样与通用最后一公里运费互斥。',
    ],
  }),
  platformBenchmark({
    channel: 'shopee_br',
    label: 'Shopee Brasil',
    tiers: SHOPEE_TIERS,
    priceCliffs: [
      {
        cliffKey: 'shopee_fee_jump_80',
        thresholdBrl: 80,
        kind: 'fee_tier_jump',
        descriptionZh: '低于 80 BRL 佣金 20% 且单件费 4.50 BRL；达到 80 BRL 后佣金降至 14%，单件费跳到 16 BRL。',
        descriptionPt: 'Abaixo de R$80: 20% + R$4,50 por item; a partir de R$80: 14% + R$16 por item.',
        recommendedBelowBrl: 79.9,
      },
      {
        cliffKey: 'shopee_fee_jump_100',
        thresholdBrl: 100,
        kind: 'fee_tier_jump',
        descriptionZh: '达到 100 BRL 后单件费跳到 20 BRL，佣金仍为 14%。',
        descriptionPt: 'A partir de R$100 o fee fixo sobe para R$20 por item, com comissão de 14%.',
        recommendedBelowBrl: 99.9,
      },
      {
        cliffKey: 'shopee_fee_jump_200',
        thresholdBrl: 200,
        kind: 'fee_tier_jump',
        descriptionZh: '达到 200 BRL 后单件费跳到 26 BRL，佣金仍为 14%。',
        descriptionPt: 'A partir de R$200 o fee fixo sobe para R$26 por item, com comissão de 14%.',
        recommendedBelowBrl: 199.9,
      },
    ],
    requiresLocalCnpj: false,
    supportsAffiliate: false,
    notesZh: [
      '2026-10-01 后 CNPJ 与常见 CPF 口径：80 BRL 以下通常 20% + 4.50 BRL/件，80 BRL 以上按价格带为 14% + 16 至 26 BRL/件。',
      '低于 8 BRL 商品、CPF 高订单量附加费、FSS、CCB、SPayLater 和物流服务费需按店铺后台账单单列。',
    ],
  }),
  platformBenchmark({
    channel: 'amazon_br',
    label: 'Amazon Brasil',
    tiers: AMAZON_TIERS,
    priceCliffs: [
      {
        cliffKey: 'amazon_fulfillment_cliff_79',
        thresholdBrl: 79,
        kind: 'fee_tier_jump',
        descriptionZh: 'FBA/DBA 履约费在 R$79 跳档：<R$79 约 R$5.65 至 R$6.05，≥R$79 约 R$10.05 至 R$15.55+。',
        descriptionPt: 'A taxa de fulfillment FBA/DBA salta em R$79: abaixo de R$79 fica cerca de R$5,65 a R$6,05; a partir de R$79 fica cerca de R$10,05 a R$15,55+.',
        recommendedBelowBrl: 78.9,
      },
    ],
    requiresLocalCnpj: true,
    supportsAffiliate: false,
    notesZh: [
      '销售佣金按类目多为 10% 至 15%，并有单件最低佣金。',
      'Individual 计划按售出商品收 2 BRL/件。Professional 计划按月订阅，不把月租摊入此单件基准。',
      'FBA/DBA 履约费按重量分档：<R$79 通常约 R$5.65 至 R$6.05，≥R$79 跳到约 R$10.05 至 R$15.55+；该履约费与通用最后一公里运费互斥，不能重复计入。',
    ],
  }),
];

export function buildBrazilReferenceSnapshot(editionDate: string, generatedAt: string): BrazilReferenceSnapshot {
  return {
    schemaVersion: '1.0',
    scope: 'public',
    market: 'BR',
    editionDate,
    generatedAt,
    taxAndFees: {
      asOf: AS_OF,
      sourceQuality: 'benchmark_reference',
      vetSpreadPct: 2.0,
      remessaConformeCrossBorder: [
        {
          tierKey: 'up_to_usd_50',
          maxCustomsValueUsd: 50,
          importTaxPct: 20,
          importTaxDeductionUsd: 0,
          icmsPctRange: [17, 20],
          effectiveTotalPctRange: [44.5, 50],
          validFrom: '2024-08-01',
          validTo: '2026-05-11',
          referenceStatus: 'historical_benchmark',
          notesZh: '2024-08-01 至 2026-05-11 的 Remessa Conforme 商家测算口径。50 美元以下 II 为 20%，ICMS 按目的州 17% 至 20% 且通常以内含税率放大。',
        },
        {
          tierKey: 'above_usd_50',
          maxCustomsValueUsd: null,
          importTaxPct: 60,
          importTaxDeductionUsd: 20,
          icmsPctRange: [17, 20],
          effectiveTotalPctRange: [92, 100],
          validFrom: '2024-08-01',
          validTo: '2026-05-11',
          referenceStatus: 'historical_benchmark',
          notesZh: '同一历史窗口内，50 美元以上 II 为 60% 并减去 20 美元固定抵扣。92% 以上是大额订单的渐进测算锚，低价订单因固定抵扣而不同。',
        },
        {
          tierKey: 'up_to_usd_50',
          maxCustomsValueUsd: 50,
          importTaxPct: 0,
          importTaxDeductionUsd: 0,
          icmsPctRange: [17, 20],
          effectiveTotalPctRange: [20.48, 25],
          validFrom: '2026-05-12',
          validTo: null,
          referenceStatus: 'current_reference',
          notesZh: 'Receita Federal 2026-05-12 起口径。50 美元以下 II 为 0%，仍需支付目的州 ICMS。此处按 ICMS 内含税换算为商品税前成本占比。',
        },
        {
          tierKey: 'above_usd_50',
          maxCustomsValueUsd: null,
          importTaxPct: 60,
          importTaxDeductionUsd: 30,
          icmsPctRange: [17, 20],
          effectiveTotalPctRange: null,
          validFrom: '2026-05-12',
          validTo: null,
          referenceStatus: 'current_reference',
          notesZh: '50 美元以上 II 为 60% 并减去 30 美元固定抵扣。固定抵扣使实际税率随订单金额变化，不能用单一百分比代替逐票测算。',
        },
      ],
      localCnpj: {
        simplesNacionalRetailTypicalEffectivePctRange: [6, 11.5],
        simplesNacionalAnexoINominalPctRange: [4, 19],
        interstateIcmsPctReference: [7, 12],
        importedInterstateIcmsPct: 4,
        destinationInternalIcmsPctRange: [17, 23],
        lucroPresumidoRef: {
          pisCofinsPct: 3.65,
          irpjCsllEffectivePct: 2.28,
        },
        difalNoteZh: '本地 CNPJ 跨州销售通常比较目的州内部 ICMS 与 7% 或 12% 州际税率之间的 DIFAL；进口商品州际税率按 Resolução do Senado 13/2012 为 4%。州内 modal rate 目前约 17% 至 23%，Simples Nacional、FCP、产品例外和 2026 税改过渡都要按发票场景复核。',
      },
      platformFees: PLATFORM_FEES,
    },
    stateFreight: STATE_FREIGHT_ROWS,
    retailCalendar: [
      calendarEntry(editionDate, {
        key: 'carnaval',
        labelZh: '狂欢节',
        labelPt: 'Carnaval',
        month: 2,
        day: null,
        dateRule: '移动节日，复活节前 47 天；2026 年 02-17，2027 年 02-09',
        date2026: '2026-02-17',
        date2027: '2027-02-09',
        peakCategories: ['womens_apparel', 'fragrance_body', 'hair_appliances', 'audio_earbuds'],
      }),
      calendarEntry(editionDate, {
        key: 'consumer_day',
        labelZh: '消费者日 03-15',
        labelPt: 'Dia do Consumidor',
        month: 3,
        day: 15,
        dateRule: '固定日期 03-15',
        date2026: '2026-03-15',
        date2027: '2027-03-15',
        peakCategories: ['mobile_accessories', 'home_storage', 'smart_kitchen', 'audio_earbuds'],
      }),
      calendarEntry(editionDate, {
        key: 'mothers_day',
        labelZh: '母亲节（5月第2个周日）',
        labelPt: 'Dia das Mães',
        month: 5,
        day: null,
        dateRule: '5月第2个周日；2026 年 05-10，2027 年 05-09',
        date2026: '2026-05-10',
        date2027: '2027-05-09',
        peakCategories: ['skincare_serum', 'fragrance_body', 'haircare', 'home_apparel'],
      }),
      calendarEntry(editionDate, {
        key: 'valentines_day_br',
        labelZh: '巴西情人节 06-12',
        labelPt: 'Dia dos Namorados',
        month: 6,
        day: 12,
        dateRule: '固定日期 06-12',
        date2026: '2026-06-12',
        date2027: '2027-06-12',
        peakCategories: ['fragrance_body', 'womens_apparel', 'bags_backpacks', 'toys_leisure'],
      }),
      calendarEntry(editionDate, {
        key: 'fathers_day',
        labelZh: '父亲节（8月第2个周日）',
        labelPt: 'Dia dos Pais',
        month: 8,
        day: null,
        dateRule: '8月第2个周日；2026 年 08-09，2027 年 08-08',
        date2026: '2026-08-09',
        date2027: '2027-08-08',
        peakCategories: ['auto_accessories', 'home_fitness', 'audio_earbuds', 'mobile_accessories'],
      }),
      calendarEntry(editionDate, {
        key: 'childrens_day',
        labelZh: '儿童节 10-12',
        labelPt: 'Dia das Crianças',
        month: 10,
        day: 12,
        dateRule: '固定日期 10-12',
        date2026: '2026-10-12',
        date2027: '2027-10-12',
        peakCategories: ['toys_leisure', 'audio_earbuds', 'home_fitness'],
      }),
      calendarEntry(editionDate, {
        key: 'singles_day_11_11',
        labelZh: '11.11 大促',
        labelPt: '11.11',
        month: 11,
        day: 11,
        dateRule: '固定日期 11-11',
        date2026: '2026-11-11',
        date2027: '2027-11-11',
        peakCategories: ['mobile_accessories', 'smart_kitchen', 'home_storage', 'hair_appliances'],
      }),
      calendarEntry(editionDate, {
        key: 'black_friday',
        labelZh: 'Black Friday',
        labelPt: 'Black Friday',
        month: 11,
        day: null,
        dateRule: '11月第4个周五；2026 年 11-27，2027 年 11-26',
        date2026: '2026-11-27',
        date2027: '2027-11-26',
        peakCategories: ['audio_earbuds', 'smart_kitchen', 'home_lighting_decor', 'home_fitness'],
      }),
      calendarEntry(editionDate, {
        key: 'cyber_monday',
        labelZh: 'Cyber Monday',
        labelPt: 'Cyber Monday',
        month: 11,
        day: null,
        dateRule: 'Black Friday 后第一个周一；2026 年 11-30，2027 年 11-29',
        date2026: '2026-11-30',
        date2027: '2027-11-29',
        peakCategories: ['audio_earbuds', 'mobile_accessories', 'smart_kitchen', 'home_lighting_decor'],
      }),
      calendarEntry(editionDate, {
        key: 'christmas',
        labelZh: '圣诞节 12-25',
        labelPt: 'Natal',
        month: 12,
        day: 25,
        dateRule: '固定日期 12-25',
        date2026: '2026-12-25',
        date2027: '2027-12-25',
        peakCategories: ['toys_leisure', 'home_lighting_decor', 'fragrance_body', 'home_apparel'],
      }),
    ],
    prepLeadTimePresets: [...PREP_LEAD_TIME_PRESETS],
    defaultPrepLeadDays: DEFAULT_SEA_PREP_DAYS,
    seasonalityNoteZh: '巴西位于南半球，12 月至 3 月为夏季，6 月至 8 月为冬季，季节节奏与中国和北半球电商相反。跨境海运按 80 天全链路倒排（工厂 15 + 海运 40 + 清关 15 + 入仓 10），空运 15 天与本地采购 7 天可另行缩短。',
    sources: [
      {
        sourceKey: 'receita_remessa_conforme',
        label: 'Receita Federal: tributação de remessas internacionais',
        url: 'https://www.gov.br/receitafederal/pt-br/assuntos/aduana-e-comercio-exterior/manuais/remessas-postal-e-expressa/topicos/tributacao',
        noteZh: 'Remessa Conforme II、ICMS 和 2026-05-12 后规则。',
      },
      {
        sourceKey: 'tiktok_seller_fees',
        label: 'TikTok Shop Brasil seller fees',
        url: 'https://seller.tiktok.com/br/seller-fees',
        noteZh: '平台佣金、单件固定费和 Shipping Fee Program。',
      },
      {
        sourceKey: 'mercadolivre_fee_guide',
        label: 'Mercado Livre seller fee guide',
        url: 'https://vendedores.mercadolivre.com.br/aprender/nota/como-funcionam-as-taxas-do-mercado-livre',
        noteZh: 'Clássico/Premium 佣金带与低价固定费。',
      },
      {
        sourceKey: 'shopee_seller_commission',
        label: 'Shopee Brasil seller commission policy',
        url: 'https://seller.shopee.com.br/edu/article/26839/Comissao-para-vendedores-CNPJ-e-CPF-em-2026',
        noteZh: 'Shopee 2026 卖家佣金价格带、单件固定费与低价商品例外。',
      },
      {
        sourceKey: 'amazon_br_pricing',
        label: 'Amazon Brasil pricing',
        url: 'https://venda.amazon.com.br/precos',
        noteZh: '类目佣金、最低佣金和 Individual 单件费。',
      },
      {
        sourceKey: 'amazon_retail_calendar',
        label: 'Amazon Brasil seasonal retail calendar',
        url: 'https://venda.amazon.com.br/sellerblog/descubra-como-se-planejar-melhor-para-vender-em-datas-sazonais',
        noteZh: '2026 巴西零售节点、Black Friday、Cyber Monday 与季节性类目参考。',
      },
      {
        sourceKey: 'icms_state_table',
        label: 'ICMS state-rate reference tables',
        url: 'https://www.ncmbrasil.com.br/icms',
        noteZh: '27 州内部 ICMS modal rate 与州际 4%/7%/12% 规则。税费基准不替代会计师逐票审核。',
      },
    ],
  };
}
