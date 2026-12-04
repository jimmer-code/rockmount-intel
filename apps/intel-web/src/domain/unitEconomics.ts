// Per-order unit economics for selling a China-sourced product in Brazil.
//
// Legacy Simulator model (all money per shipped order, BRL):
//   landed      = goods + firstMile + duty + lastMile
//   goods       = purchaseCostRmb × cnyBrl,  firstMile = firstMileRmb × cnyBrl
//   duty        = (goods + firstMile) × dutyPct
//   realized    = price × (1 − returnRate)              revenue kept after returns
//   fees        = realized × (commission + platformFee) + fixedFee
//                 the % fees are charged on kept revenue; the per-item fixed fee on every shipped order
//   returnsLoss = price × returnRate                     revenue lost to returns; returned goods are written off
//   profit      = realized − fees − landed                contribution before advertising
// so price = landed + fees + returnsLoss + profit exactly, which the cost stack relies on.

import type { BrazilUfCode, CommerceChannel, GoodsOrigin } from '../data/contract.ts';
import { REMESSA_CONFORME_ICMS_PCT, STATE_INTERNAL_ICMS_PCT, computeDifalPct, getInterstateIcmsPct } from './reference.ts';

export type FxBasis =
  | { kind: 'published'; cnyBrl: number }
  | { kind: 'derived'; usdBrl: number; usdCny: number };

export function cnyToBrl(fx: FxBasis): number | null {
  if (fx.kind === 'published') return fx.cnyBrl > 0 ? fx.cnyBrl : null;
  return fx.usdBrl > 0 && fx.usdCny > 0 ? fx.usdBrl / fx.usdCny : null;
}

export interface UnitEconomicsInput {
  fx: FxBasis;
  purchaseCostRmb: number;
  firstMileRmb: number;
  lastMileBrl: number;
  dutyPct: number;
  sellingPriceBrl: number;
  affiliateCommissionPct: number;
  platformFeePct: number;
  platformFixedFeeBrl: number;
  returnRatePct: number;
}

export interface CostStack {
  goodsBrl: number;
  firstMileBrl: number;
  dutyBrl: number;
  lastMileBrl: number;
  feesBrl: number;
  returnsLossBrl: number;
}

export type MarginHealth = 'loss' | 'thin' | 'healthy';

export interface UnitEconomicsResult {
  cnyBrl: number;
  landedCostBrl: number;
  stack: CostStack;
  realizedRevenueBrl: number;
  grossMarginPct: number | null;
  netProfitBrl: number;
  netMarginPct: number | null;
  breakEvenRoas: number | null;
  maxCpaBrl: number | null;
  breakEvenPriceBrl: number | null;
  health: MarginHealth;
}

const pct = (value: number) => value / 100;
const clampNumber = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const THIN_MARGIN_PCT = 15;

/** @deprecated Use computeOrderEconomics for channel- and tax-aware order economics. */
export function computeUnitEconomics(input: UnitEconomicsInput): UnitEconomicsResult | null {
  const cnyBrl = cnyToBrl(input.fx);
  if (cnyBrl === null) return null;

  const price = Math.max(0, input.sellingPriceBrl);
  const returnRate = pct(input.returnRatePct);
  const feeRate = pct(input.affiliateCommissionPct + input.platformFeePct);

  const goodsBrl = input.purchaseCostRmb * cnyBrl;
  const firstMileBrl = input.firstMileRmb * cnyBrl;
  const dutyBrl = (goodsBrl + firstMileBrl) * pct(input.dutyPct);
  const lastMileBrl = input.lastMileBrl;
  const landedCostBrl = goodsBrl + firstMileBrl + dutyBrl + lastMileBrl;

  const realizedRevenueBrl = price * (1 - returnRate);
  const fixedFeeBrl = Math.max(0, input.platformFixedFeeBrl);
  const feesBrl = realizedRevenueBrl * feeRate + fixedFeeBrl;
  const returnsLossBrl = price * returnRate;
  const netProfitBrl = realizedRevenueBrl - feesBrl - landedCostBrl;

  const keptShare = (1 - returnRate) * (1 - feeRate);
  const netMarginPct = price > 0 ? (netProfitBrl / price) * 100 : null;

  return {
    cnyBrl,
    landedCostBrl,
    stack: { goodsBrl, firstMileBrl, dutyBrl, lastMileBrl, feesBrl, returnsLossBrl },
    realizedRevenueBrl,
    grossMarginPct: price > 0 ? ((price - landedCostBrl) / price) * 100 : null,
    netProfitBrl,
    netMarginPct,
    breakEvenRoas: netProfitBrl > 0 ? price / netProfitBrl : null,
    maxCpaBrl: netProfitBrl > 0 ? netProfitBrl : null,
    breakEvenPriceBrl: keptShare > 0 ? (landedCostBrl + fixedFeeBrl) / keptShare : null,
    health: netProfitBrl <= 0 ? 'loss' : (netMarginPct ?? 0) < THIN_MARGIN_PCT ? 'thin' : 'healthy',
  };
}

export type SalesChannel = Exclude<CommerceChannel, 'other'>;
export const SALES_CHANNELS = ['tiktok_shop_br', 'mercadolivre', 'shopee_br', 'amazon_br'] as const satisfies readonly SalesChannel[];
export const TIKTOK_AFFILIATE_PRESETS = [0, 12, 20] as const;

export type RemessaPriceBasis = 'tax_exclusive' | 'tax_inclusive';

export interface RemessaConformeTaxInput {
  kind: 'remessa_conforme';
  destUf: BrazilUfCode;
  buyerShippingBrl?: number;
  usdBrl: number;
  icmsPctOverride?: number;
  priceBasis?: RemessaPriceBasis;
}

export interface LocalSimplesTaxInput {
  kind: 'local_simples';
  simplesRatePct?: number;
}

export interface LocalLucroPresumidoTaxInput {
  kind: 'local_lucro_presumido';
  originUf?: BrazilUfCode;
  destUf: BrazilUfCode;
  goodsOrigin?: GoodsOrigin;
  pisCofinsPct?: number;
  irpjCsllPct?: number;
  netOriginIcmsPct?: number;
}

export interface LocalLucroRealTaxInput {
  kind: 'local_lucro_real';
  originUf?: BrazilUfCode;
  destUf: BrazilUfCode;
  goodsOrigin?: GoodsOrigin;
  pisCofinsGrossPct?: number;
  pisCofinsCreditOnGoods?: boolean;
  irpjCsllOnProfitPct?: number;
  netOriginIcmsPct?: number;
}

export type LocalTaxRegimeInput = LocalSimplesTaxInput | LocalLucroPresumidoTaxInput | LocalLucroRealTaxInput;
export type TaxRegimeInput = RemessaConformeTaxInput | LocalTaxRegimeInput;

export type SimplesBracketKey = 'faixa_1' | 'faixa_2' | 'faixa_3' | 'faixa_4' | 'faixa_5' | 'faixa_6';
export const SIMPLES_ANEXO_I_BRACKETS: Record<SimplesBracketKey, { labelZh: string; labelPt: string; upToAnnualRevenueBrl: number; effectiveRatePct: number }> = {
  faixa_1: { labelZh: '第 1 档 · 年营收 ≤ R$180k', labelPt: 'Faixa 1 · RBT12 até R$180 mil', upToAnnualRevenueBrl: 180_000, effectiveRatePct: 4 },
  faixa_2: { labelZh: '第 2 档 · R$180k–360k', labelPt: 'Faixa 2 · R$180–360 mil', upToAnnualRevenueBrl: 360_000, effectiveRatePct: 5.5 },
  faixa_3: { labelZh: '第 3 档 · R$360k–720k', labelPt: 'Faixa 3 · R$360–720 mil', upToAnnualRevenueBrl: 720_000, effectiveRatePct: 7.8 },
  faixa_4: { labelZh: '第 4 档 · R$720k–1.8M', labelPt: 'Faixa 4 · R$720 mil–1,8 mi', upToAnnualRevenueBrl: 1_800_000, effectiveRatePct: 9.5 },
  faixa_5: { labelZh: '第 5 档 · R$1.8M–3.6M', labelPt: 'Faixa 5 · R$1,8–3,6 mi', upToAnnualRevenueBrl: 3_600_000, effectiveRatePct: 12.5 },
  faixa_6: { labelZh: '第 6 档 · R$3.6M–4.8M', labelPt: 'Faixa 6 · R$3,6–4,8 mi', upToAnnualRevenueBrl: 4_800_000, effectiveRatePct: 16.5 },
};

export type MlWeightTierKey = 'up_to_300g' | '300g_to_500g' | '500g_to_1kg' | '1kg_to_2kg' | '2kg_to_5kg';
export const ML_FREE_SHIPPING_WEIGHT_TIERS: Record<MlWeightTierKey, { labelZh: string; labelPt: string; under79EnviosBrl: number; surchargeBrl: number }> = {
  up_to_300g: { labelZh: '≤ 300g（轻小件）', labelPt: 'Até 300g', under79EnviosBrl: 5.65, surchargeBrl: 16.9 },
  '300g_to_500g': { labelZh: '300g–500g（标准标品）', labelPt: '300g–500g', under79EnviosBrl: 6.25, surchargeBrl: 18.9 },
  '500g_to_1kg': { labelZh: '500g–1kg', labelPt: '500g–1kg', under79EnviosBrl: 6.95, surchargeBrl: 21.9 },
  '1kg_to_2kg': { labelZh: '1kg–2kg', labelPt: '1kg–2kg', under79EnviosBrl: 7.95, surchargeBrl: 25.9 },
  '2kg_to_5kg': { labelZh: '2kg–5kg', labelPt: '2kg–5kg', under79EnviosBrl: 9.95, surchargeBrl: 32.9 },
};

export type AmazonWeightTierKey = 'up_to_250g' | '250g_to_500g' | '500g_to_1kg' | '1kg_to_2kg';
export const AMAZON_FULFILLMENT_WEIGHT_TIERS: Record<AmazonWeightTierKey, { labelZh: string; labelPt: string; fbaUnder79Brl: number; fbaGte79Brl: number; dbaUnder79Brl: number; dbaGte79Brl: number }> = {
  up_to_250g: { labelZh: '≤ 250g（轻小件）', labelPt: 'Até 250g', fbaUnder79Brl: 5.65, fbaGte79Brl: 10.05, dbaUnder79Brl: 5.95, dbaGte79Brl: 11.25 },
  '250g_to_500g': { labelZh: '250g–500g（标准轻小件）', labelPt: '250g–500g', fbaUnder79Brl: 6.05, fbaGte79Brl: 12.45, dbaUnder79Brl: 6.45, dbaGte79Brl: 13.45 },
  '500g_to_1kg': { labelZh: '500g–1kg', labelPt: '500g–1kg', fbaUnder79Brl: 6.95, fbaGte79Brl: 15.55, dbaUnder79Brl: 7.45, dbaGte79Brl: 16.55 },
  '1kg_to_2kg': { labelZh: '1kg–2kg', labelPt: '1kg–2kg', fbaUnder79Brl: 8.45, fbaGte79Brl: 19.95, dbaUnder79Brl: 8.95, dbaGte79Brl: 20.95 },
};

export interface ChannelFeeOptions {
  tiktokShippingProgramEnabled?: boolean;
  mlPlan?: 'classico' | 'premium';
  mlCommissionPct?: number;
  mlFulfillment?: 'full' | 'coleta' | 'agencia' | 'flex' | 'self';
  mlFreeShippingSurchargeBrl?: number;
  mlUnder79EnviosBrl?: number;
  mlWeightTier?: MlWeightTierKey;
  amazonPlan?: 'professional' | 'individual';
  amazonCommissionPct?: number;
  amazonFulfillment?: 'fba' | 'dba' | 'self';
  amazonWeightTier?: AmazonWeightTierKey;
}

export interface PlatformFeeResolution {
  channel: SalesChannel;
  commissionPct: number;
  fixedFeeBrl: number;
  shippingProgramFeeBrl: number;
  mlFreeShippingSurchargeBrl: number;
  platformFulfillmentFreightBrl: number;
  usesPlatformFulfillmentFreight: boolean;
}

function boundedOverride(value: number | undefined, fallback: number, min: number, max: number): number {
  return value === undefined || !Number.isFinite(value) ? fallback : clampNumber(value, min, max);
}

export function resolvePlatformFee(channel: SalesChannel, sellingPriceBrl: number, options: ChannelFeeOptions = {}): PlatformFeeResolution {
  const price = Math.max(0, sellingPriceBrl);
  if (channel === 'shopee_br') {
    const tier = price < 80
      ? { commissionPct: 20, fixedFeeBrl: 4.5 }
      : price < 100
        ? { commissionPct: 14, fixedFeeBrl: 16 }
        : price < 200
          ? { commissionPct: 14, fixedFeeBrl: 20 }
          : { commissionPct: 14, fixedFeeBrl: 26 };
    return { channel, ...tier, shippingProgramFeeBrl: 0, mlFreeShippingSurchargeBrl: 0, platformFulfillmentFreightBrl: 0, usesPlatformFulfillmentFreight: false };
  }
  if (channel === 'tiktok_shop_br') {
    const tier = price < 50 ? { commissionPct: 10, fixedFeeBrl: 4 } : { commissionPct: 6, fixedFeeBrl: 6 };
    const shippingProgramFeeBrl = options.tiktokShippingProgramEnabled === false ? 0 : Math.min(50, price * 0.06);
    return { channel, ...tier, shippingProgramFeeBrl, mlFreeShippingSurchargeBrl: 0, platformFulfillmentFreightBrl: 0, usesPlatformFulfillmentFreight: false };
  }
  if (channel === 'mercadolivre') {
    const plan = options.mlPlan ?? 'classico';
    const commissionPct = boundedOverride(options.mlCommissionPct, plan === 'premium' ? 17 : 12, 10, 19);
    const fulfillment = options.mlFulfillment ?? 'full';
    const isFullOrColeta = fulfillment === 'full' || fulfillment === 'coleta' || fulfillment === 'agencia';
    const tier = ML_FREE_SHIPPING_WEIGHT_TIERS[options.mlWeightTier ?? '300g_to_500g'];
    if (price >= 79) {
      const surcharge = Math.max(0, options.mlFreeShippingSurchargeBrl ?? tier.surchargeBrl);
      return {
        channel,
        commissionPct,
        fixedFeeBrl: 0,
        shippingProgramFeeBrl: 0,
        mlFreeShippingSurchargeBrl: surcharge,
        platformFulfillmentFreightBrl: surcharge,
        usesPlatformFulfillmentFreight: true,
      };
    }
    if (isFullOrColeta) {
      const envios = Math.max(0, options.mlUnder79EnviosBrl ?? tier.under79EnviosBrl);
      return {
        channel,
        commissionPct,
        fixedFeeBrl: 0,
        shippingProgramFeeBrl: 0,
        mlFreeShippingSurchargeBrl: 0,
        platformFulfillmentFreightBrl: envios,
        usesPlatformFulfillmentFreight: true,
      };
    }
    return {
      channel,
      commissionPct,
      fixedFeeBrl: 6.75,
      shippingProgramFeeBrl: 0,
      mlFreeShippingSurchargeBrl: 0,
      platformFulfillmentFreightBrl: 0,
      usesPlatformFulfillmentFreight: false,
    };
  }
  if (channel === 'amazon_br') {
    const fulfillment = options.amazonFulfillment ?? 'fba';
    const tier = AMAZON_FULFILLMENT_WEIGHT_TIERS[options.amazonWeightTier ?? '250g_to_500g'];
    const platformFulfillmentFreightBrl = fulfillment === 'fba'
      ? (price < 79 ? tier.fbaUnder79Brl : tier.fbaGte79Brl)
      : fulfillment === 'dba'
        ? (price < 79 ? tier.dbaUnder79Brl : tier.dbaGte79Brl)
        : 0;
    return {
      channel,
      commissionPct: boundedOverride(options.amazonCommissionPct, 14, 0, 30),
      fixedFeeBrl: options.amazonPlan === 'individual' ? 2 : 0,
      shippingProgramFeeBrl: 0,
      mlFreeShippingSurchargeBrl: 0,
      platformFulfillmentFreightBrl,
      usesPlatformFulfillmentFreight: fulfillment !== 'self',
    };
  }
  throw new RangeError(`unsupported sales channel: ${String(channel)}`);
}

export const DEFAULT_REVERSE_SHIPPING_BRL = 10;

export interface OrderEconomicsSharedInput {
  sellingPriceBrl: number;
  baseLastMileBrl?: number;
  freightMultiplier?: number;
  returnRatePct?: number;
  reverseShippingCostBrl?: number;
  affiliateCommissionPct?: number;
  acosPct?: number;
  icmsStPct?: number;
  capitalCostPct?: number;
  channelFeeOptions?: ChannelFeeOptions;
}

export interface CnCrossBorderOrderInput extends OrderEconomicsSharedInput {
  sellerMode: 'cn_crossborder';
  fx: FxBasis;
  purchaseCostRmb: number;
  firstMileRmb: number;
  vetSpreadPct?: number;
  tax: TaxRegimeInput;
}

export interface BrLocalOrderInput extends OrderEconomicsSharedInput {
  sellerMode: 'br_local';
  localCostBrl: number;
  tax: LocalTaxRegimeInput;
}

export type OrderEconomicsInput = CnCrossBorderOrderInput | BrLocalOrderInput;
export type SellerMode = OrderEconomicsInput['sellerMode'];

export interface OrderCostStack {
  goodsBrl: number;
  firstMileBrl: number;
  lastMileBrl: number;
  taxBrl: number;
  platformFeeBrl: number;
  affiliateFeeBrl: number;
  adSpendBrl: number;
  vetFxLossBrl: number;
  returnsLossBrl: number;
  capitalCostBrl: number;
}

export interface ReturnSunkBreakdown {
  lostRevenueBrl: number;
  sunkOutboundFreightBrl: number;
  sunkFixedFeeBrl: number;
  sunkShippingProgramBrl: number;
  reverseShippingBrl: number;
}

export interface TaxIcmsStBreakdownFields {
  icmsStPct: number;
  icmsStBrl: number;
}

export interface RemessaConformeTaxBreakdown extends TaxIcmsStBreakdownFields {
  kind: 'remessa_conforme';
  priceBasis: RemessaPriceBasis;
  destUf: BrazilUfCode;
  icmsPct: number;
  buyerShippingBrl: number;
  customsBaseBrl: number;
  customsBaseUsd: number;
  iiBrl: number;
  icmsBrl: number;
  remessaTaxBrl: number;
  sellerTaxBrl: number;
  buyerCheckoutTotalBrl: number;
}

export interface LocalSimplesTaxBreakdown extends TaxIcmsStBreakdownFields {
  kind: 'local_simples';
  simplesRatePct: number;
  difalPct: 0;
  sellerTaxBrl: number;
}

export interface LocalLucroPresumidoTaxBreakdown extends TaxIcmsStBreakdownFields {
  kind: 'local_lucro_presumido';
  originUf: BrazilUfCode;
  destUf: BrazilUfCode;
  goodsOrigin: GoodsOrigin;
  pisCofinsPct: number;
  irpjCsllPct: number;
  pisCofinsBrl: number;
  irpjCsllBrl: number;
  difalPct: number;
  difalBrl: number;
  interstateIcmsPct: 4 | 7 | 12 | null;
  destInternalIcmsPct: number;
  netOriginIcmsPct: number;
  netOriginIcmsBrl: number;
  totalRatePct: number;
  sellerTaxBrl: number;
}

export interface LocalLucroRealTaxBreakdown extends TaxIcmsStBreakdownFields {
  kind: 'local_lucro_real';
  originUf: BrazilUfCode;
  destUf: BrazilUfCode;
  goodsOrigin: GoodsOrigin;
  pisCofinsGrossPct: number;
  pisCofinsGrossBrl: number;
  pisCofinsCreditOnGoods: boolean;
  pisCofinsCreditBrl: number;
  pisCofinsBrl: number;
  irpjCsllOnProfitPct: number;
  preIncomeTaxProfitBrl: number;
  irpjCsllBrl: number;
  difalPct: number;
  difalBrl: number;
  interstateIcmsPct: 4 | 7 | 12 | null;
  destInternalIcmsPct: number;
  netOriginIcmsPct: number;
  netOriginIcmsBrl: number;
  revenueTaxBrl: number;
  sellerTaxBrl: number;
}

export type TaxBreakdown = RemessaConformeTaxBreakdown | LocalSimplesTaxBreakdown | LocalLucroPresumidoTaxBreakdown | LocalLucroRealTaxBreakdown;

export interface OrderEconomicsResult {
  channel: SalesChannel;
  sellerMode: SellerMode;
  sellingPriceBrl: number;
  cnyBrl: number | null;
  realizedRevenueBrl: number;
  buyerCheckoutTotalBrl: number;
  sellerTaxBrl: number;
  costStack: OrderCostStack;
  totalCostBrl: number;
  netProfitBrl: number;
  netMarginPct: number | null;
  profitBeforeAdsBrl: number;
  breakEvenRoas: number | null;
  maxCpaBrl: number | null;
  breakEvenPriceBrl: number | null;
  grossMarginPct: number | null;
  health: MarginHealth;
  platformFee: PlatformFeeResolution;
  taxBreakdown: TaxBreakdown;
  returnSunkBreakdown: ReturnSunkBreakdown;
  channelSupportsRemessa: boolean;
}

interface TaxComputation {
  sellerTaxBrl: number;
  breakdown: TaxBreakdown;
  buyerCheckoutTotalBrl: number;
}

interface TaxComputationContext {
  goodsBrl: number;
  nonTaxCostBrl: number;
  icmsStPct: number;
}

function nonNegativeOrNull(value: number | undefined, fallback: number): number | null {
  const resolved = value ?? fallback;
  return Number.isFinite(resolved) ? Math.max(0, resolved) : null;
}

function isBrazilUf(value: string): value is BrazilUfCode {
  return Object.prototype.hasOwnProperty.call(STATE_INTERNAL_ICMS_PCT, value);
}

function remessaIcmsPct(tax: RemessaConformeTaxInput): number | null {
  if (!isBrazilUf(tax.destUf)) return null;
  const pctValue = tax.icmsPctOverride ?? REMESSA_CONFORME_ICMS_PCT[tax.destUf];
  return Number.isFinite(pctValue) && pctValue > 0 && pctValue < 100 ? pctValue : null;
}

function computeRemessaConformeTax(tax: RemessaConformeTaxInput, price: number, realizedRevenueBrl: number, context: TaxComputationContext): TaxComputation | null {
  if (!Number.isFinite(tax.usdBrl) || tax.usdBrl <= 0) return null;
  const icmsPct = remessaIcmsPct(tax);
  if (icmsPct === null) return null;
  const buyerShippingBrl = nonNegativeOrNull(tax.buyerShippingBrl, 0);
  if (buyerShippingBrl === null) return null;
  const priceBasis = tax.priceBasis ?? 'tax_exclusive';
  if (priceBasis !== 'tax_exclusive' && priceBasis !== 'tax_inclusive') return null;
  const icmsRate = icmsPct / 100;
  const checkoutMerchandiseAndFreightBrl = price + buyerShippingBrl;

  let customsBaseBrl: number;
  let iiBrl: number;
  let icmsBrl: number;
  if (priceBasis === 'tax_exclusive') {
    customsBaseBrl = checkoutMerchandiseAndFreightBrl;
    const customsBaseUsd = customsBaseBrl / tax.usdBrl;
    iiBrl = customsBaseUsd <= 50 ? 0 : Math.max(0, 0.6 * customsBaseBrl - 30 * tax.usdBrl);
    icmsBrl = (customsBaseBrl + iiBrl) * icmsRate / (1 - icmsRate);
  } else {
    const netBeforeIcmsBrl = checkoutMerchandiseAndFreightBrl * (1 - icmsRate);
    if (netBeforeIcmsBrl <= 50 * tax.usdBrl) {
      customsBaseBrl = netBeforeIcmsBrl;
      iiBrl = 0;
      icmsBrl = checkoutMerchandiseAndFreightBrl * icmsRate;
    } else {
      customsBaseBrl = Math.max(50 * tax.usdBrl, (netBeforeIcmsBrl + 30 * tax.usdBrl) / 1.6);
      iiBrl = Math.max(0, 0.6 * customsBaseBrl - 30 * tax.usdBrl);
      icmsBrl = (customsBaseBrl + iiBrl) * icmsRate / (1 - icmsRate);
    }
  }

  const remessaTaxBrl = iiBrl + icmsBrl;
  const regimeSellerTaxBrl = priceBasis === 'tax_inclusive' ? remessaTaxBrl : 0;
  const icmsStBrl = realizedRevenueBrl * (context.icmsStPct / 100);
  const sellerTaxBrl = regimeSellerTaxBrl + icmsStBrl;
  const buyerCheckoutTotalBrl = priceBasis === 'tax_inclusive'
    ? checkoutMerchandiseAndFreightBrl
    : checkoutMerchandiseAndFreightBrl + remessaTaxBrl;
  return {
    sellerTaxBrl,
    buyerCheckoutTotalBrl,
    breakdown: {
      kind: 'remessa_conforme',
      priceBasis,
      destUf: tax.destUf,
      icmsPct,
      buyerShippingBrl,
      customsBaseBrl,
      customsBaseUsd: customsBaseBrl / tax.usdBrl,
      iiBrl,
      icmsBrl,
      remessaTaxBrl,
      sellerTaxBrl,
      buyerCheckoutTotalBrl,
      icmsStPct: context.icmsStPct,
      icmsStBrl,
    },
  };
}

function computeLocalTax(
  sellerMode: SellerMode,
  tax: LocalTaxRegimeInput,
  price: number,
  realizedRevenueBrl: number,
  context: TaxComputationContext,
): TaxComputation | null {
  if (tax.kind === 'local_simples') {
    if (tax.simplesRatePct !== undefined && (!Number.isFinite(tax.simplesRatePct) || tax.simplesRatePct <= 0)) return null;
    const simplesRatePct = clampNumber(tax.simplesRatePct ?? 6, 4, 19);
    const icmsStBrl = realizedRevenueBrl * (context.icmsStPct / 100);
    const sellerTaxBrl = realizedRevenueBrl * (simplesRatePct / 100) + icmsStBrl;
    return {
      sellerTaxBrl,
      buyerCheckoutTotalBrl: price,
      breakdown: { kind: 'local_simples', simplesRatePct, difalPct: 0, sellerTaxBrl, icmsStPct: context.icmsStPct, icmsStBrl },
    };
  }

  const originUf = tax.originUf ?? 'SP';
  if (!isBrazilUf(originUf) || !isBrazilUf(tax.destUf)) return null;
  const goodsOrigin = tax.goodsOrigin ?? (sellerMode === 'cn_crossborder' ? 'imported' : 'domestic');
  if (goodsOrigin !== 'imported' && goodsOrigin !== 'domestic') return null;

  if (tax.kind === 'local_lucro_real') {
    const pisCofinsGrossInput = tax.pisCofinsGrossPct ?? 9.25;
    const irpjCsllOnProfitInput = tax.irpjCsllOnProfitPct ?? 24;
    const netOriginIcmsInput = tax.netOriginIcmsPct ?? 0;
    if (
      !Number.isFinite(pisCofinsGrossInput)
      || pisCofinsGrossInput < 0
      || !Number.isFinite(irpjCsllOnProfitInput)
      || irpjCsllOnProfitInput < 0
      || !Number.isFinite(netOriginIcmsInput)
      || netOriginIcmsInput < 0
    ) return null;
    const pisCofinsGrossPct = pisCofinsGrossInput;
    const irpjCsllOnProfitPct = irpjCsllOnProfitInput;
    const difalPctValue = computeDifalPct(originUf, tax.destUf, goodsOrigin);
    const netOriginIcmsPct = netOriginIcmsInput;
    const pisCofinsGrossBrl = realizedRevenueBrl * (pisCofinsGrossPct / 100);
    const pisCofinsCreditOnGoods = tax.pisCofinsCreditOnGoods !== false;
    const pisCofinsCreditBrl = pisCofinsCreditOnGoods ? context.goodsBrl * 0.0925 : 0;
    const pisCofinsBrl = Math.max(0, pisCofinsGrossBrl - pisCofinsCreditBrl);
    const difalBrl = realizedRevenueBrl * (difalPctValue / 100);
    const netOriginIcmsBrl = realizedRevenueBrl * (netOriginIcmsPct / 100);
    const icmsStBrl = realizedRevenueBrl * (context.icmsStPct / 100);
    const revenueTaxBrl = pisCofinsBrl + difalBrl + netOriginIcmsBrl;
    const preIncomeTaxProfitBrl = price - context.nonTaxCostBrl - revenueTaxBrl - icmsStBrl;
    const irpjCsllBrl = Math.max(0, preIncomeTaxProfitBrl) * (irpjCsllOnProfitPct / 100);
    const sellerTaxBrl = revenueTaxBrl + icmsStBrl + irpjCsllBrl;
    return {
      sellerTaxBrl,
      buyerCheckoutTotalBrl: price,
      breakdown: {
        kind: 'local_lucro_real',
        originUf,
        destUf: tax.destUf,
        goodsOrigin,
        pisCofinsGrossPct,
        pisCofinsGrossBrl,
        pisCofinsCreditOnGoods,
        pisCofinsCreditBrl,
        pisCofinsBrl,
        irpjCsllOnProfitPct,
        preIncomeTaxProfitBrl,
        irpjCsllBrl,
        difalPct: difalPctValue,
        difalBrl,
        interstateIcmsPct: getInterstateIcmsPct(originUf, tax.destUf, goodsOrigin),
        destInternalIcmsPct: STATE_INTERNAL_ICMS_PCT[tax.destUf],
        netOriginIcmsPct,
        netOriginIcmsBrl,
        revenueTaxBrl,
        sellerTaxBrl,
        icmsStPct: context.icmsStPct,
        icmsStBrl,
      },
    };
  }

  const pisCofinsInput = tax.pisCofinsPct ?? 3.65;
  const irpjCsllInput = tax.irpjCsllPct ?? 2.28;
  const netOriginIcmsInput = tax.netOriginIcmsPct ?? 0;
  if (!Number.isFinite(pisCofinsInput) || pisCofinsInput < 0 || !Number.isFinite(irpjCsllInput) || irpjCsllInput < 0 || !Number.isFinite(netOriginIcmsInput)) return null;
  const pisCofinsPct = pisCofinsInput;
  const irpjCsllPct = irpjCsllInput;
  const difalPctValue = computeDifalPct(originUf, tax.destUf, goodsOrigin);
  const netOriginIcmsPct = Math.max(0, netOriginIcmsInput);
  const totalRatePct = pisCofinsPct + irpjCsllPct + difalPctValue + netOriginIcmsPct;
  const icmsStBrl = realizedRevenueBrl * (context.icmsStPct / 100);
  const sellerTaxBrl = realizedRevenueBrl * (totalRatePct / 100) + icmsStBrl;
  return {
    sellerTaxBrl,
    buyerCheckoutTotalBrl: price,
    breakdown: {
      kind: 'local_lucro_presumido',
      originUf,
      destUf: tax.destUf,
      goodsOrigin,
      pisCofinsPct,
      irpjCsllPct,
      pisCofinsBrl: realizedRevenueBrl * (pisCofinsPct / 100),
      irpjCsllBrl: realizedRevenueBrl * (irpjCsllPct / 100),
      difalPct: difalPctValue,
      difalBrl: realizedRevenueBrl * (difalPctValue / 100),
      interstateIcmsPct: getInterstateIcmsPct(originUf, tax.destUf, goodsOrigin),
      destInternalIcmsPct: STATE_INTERNAL_ICMS_PCT[tax.destUf],
      netOriginIcmsPct,
      netOriginIcmsBrl: realizedRevenueBrl * (netOriginIcmsPct / 100),
      totalRatePct,
      sellerTaxBrl,
      icmsStPct: context.icmsStPct,
      icmsStBrl,
    },
  };
}

function computeTax(
  sellerMode: SellerMode,
  tax: TaxRegimeInput,
  price: number,
  realizedRevenueBrl: number,
  context: TaxComputationContext,
): TaxComputation | null {
  if (tax.kind === 'remessa_conforme') {
    return sellerMode === 'br_local' ? null : computeRemessaConformeTax(tax, price, realizedRevenueBrl, context);
  }
  if (tax.kind === 'local_simples' || tax.kind === 'local_lucro_presumido' || tax.kind === 'local_lucro_real') {
    return computeLocalTax(sellerMode, tax, price, realizedRevenueBrl, context);
  }
  return null;
}

function inputAtPrice(input: OrderEconomicsInput, sellingPriceBrl: number): OrderEconomicsInput {
  return { ...input, sellingPriceBrl } as OrderEconomicsInput;
}

function isSalesChannel(channel: string): channel is SalesChannel {
  return (SALES_CHANNELS as readonly string[]).includes(channel);
}

function channelSupportsRemessa(channel: SalesChannel): boolean {
  return channel === 'shopee_br';
}

function evaluateOrder(channel: SalesChannel, input: OrderEconomicsInput): OrderEconomicsResult | null {
  if (!input || typeof input !== 'object' || !input.tax || typeof input.tax !== 'object') return null;
  if (!isSalesChannel(channel) || !Number.isFinite(input.sellingPriceBrl) || input.sellingPriceBrl < 0) return null;
  const price = input.sellingPriceBrl;
  const baseLastMileBrl = nonNegativeOrNull(input.baseLastMileBrl, 0);
  const freightMultiplier = nonNegativeOrNull(input.freightMultiplier, 1);
  const reverseShippingCostBrl = nonNegativeOrNull(input.reverseShippingCostBrl, 0);
  const affiliateCommissionPct = nonNegativeOrNull(input.affiliateCommissionPct, 0);
  const acosPct = nonNegativeOrNull(input.acosPct, 0);
  const icmsStPct = nonNegativeOrNull(input.icmsStPct, 0);
  const capitalCostPct = nonNegativeOrNull(input.capitalCostPct, 0);
  if (
    baseLastMileBrl === null
    || freightMultiplier === null
    || reverseShippingCostBrl === null
    || affiliateCommissionPct === null
    || acosPct === null
    || icmsStPct === null
    || capitalCostPct === null
    || !Number.isFinite(input.returnRatePct ?? 0)
  ) return null;

  let cnyBrl: number | null = null;
  let goodsBrl: number;
  let firstMileBrl: number;
  let vetSpreadPct = 0;
  if (input.sellerMode === 'cn_crossborder') {
    cnyBrl = cnyToBrl(input.fx);
    const purchaseCostRmb = nonNegativeOrNull(input.purchaseCostRmb, 0);
    const firstMileRmb = nonNegativeOrNull(input.firstMileRmb, 0);
    const vet = nonNegativeOrNull(input.vetSpreadPct, 2);
    if (cnyBrl === null || purchaseCostRmb === null || firstMileRmb === null || vet === null) return null;
    goodsBrl = purchaseCostRmb * cnyBrl;
    firstMileBrl = firstMileRmb * cnyBrl;
    vetSpreadPct = vet;
  } else if (input.sellerMode === 'br_local') {
    const localCostBrl = nonNegativeOrNull(input.localCostBrl, 0);
    if (localCostBrl === null) return null;
    goodsBrl = localCostBrl;
    firstMileBrl = 0;
  } else {
    return null;
  }

  const returnRatePct = input.returnRatePct ?? 0;
  const r = clampNumber(returnRatePct, 0, 99.99) / 100;
  const kept = 1 - r;
  const realizedRevenueBrl = price * kept;
  const platformFee = resolvePlatformFee(channel, price, input.channelFeeOptions ?? {});
  const lastMileBrl = platformFee.usesPlatformFulfillmentFreight
    ? platformFee.platformFulfillmentFreightBrl
    : baseLastMileBrl * freightMultiplier;
  const platformFeeBrl = realizedRevenueBrl * (platformFee.commissionPct / 100) + platformFee.fixedFeeBrl + platformFee.shippingProgramFeeBrl;
  const affiliateFeeBrl = channel === 'tiktok_shop_br' ? realizedRevenueBrl * (affiliateCommissionPct / 100) : 0;
  const adSpendBrl = price * (acosPct / 100);
  const vetFxLossBrl = input.sellerMode === 'cn_crossborder' ? realizedRevenueBrl * (vetSpreadPct / 100) : 0;
  const returnsLossBrl = price * r + r * reverseShippingCostBrl;
  const capitalCostBrl = (goodsBrl + firstMileBrl) * (capitalCostPct / 100);
  const nonTaxCostBrl = goodsBrl
    + firstMileBrl
    + lastMileBrl
    + platformFeeBrl
    + affiliateFeeBrl
    + adSpendBrl
    + vetFxLossBrl
    + returnsLossBrl
    + capitalCostBrl;
  const tax = computeTax(input.sellerMode, input.tax, price, realizedRevenueBrl, {
    goodsBrl,
    nonTaxCostBrl,
    icmsStPct,
  });
  if (tax === null) return null;

  const costStack: OrderCostStack = {
    goodsBrl,
    firstMileBrl,
    lastMileBrl,
    taxBrl: tax.sellerTaxBrl,
    platformFeeBrl,
    affiliateFeeBrl,
    adSpendBrl,
    vetFxLossBrl,
    returnsLossBrl,
    capitalCostBrl,
  };
  const totalCostBrl = nonTaxCostBrl + costStack.taxBrl;
  const netProfitBrl = price - totalCostBrl;
  const netMarginPct = price > 0 ? (netProfitBrl / price) * 100 : null;
  const profitBeforeAdsBrl = netProfitBrl + adSpendBrl;

  return {
    channel,
    sellerMode: input.sellerMode,
    sellingPriceBrl: price,
    cnyBrl,
    realizedRevenueBrl,
    buyerCheckoutTotalBrl: tax.buyerCheckoutTotalBrl,
    sellerTaxBrl: tax.sellerTaxBrl,
    costStack,
    totalCostBrl,
    netProfitBrl,
    netMarginPct,
    profitBeforeAdsBrl,
    breakEvenRoas: profitBeforeAdsBrl > 0 ? price / profitBeforeAdsBrl : null,
    maxCpaBrl: profitBeforeAdsBrl > 0 ? profitBeforeAdsBrl : null,
    breakEvenPriceBrl: null,
    grossMarginPct: price > 0 ? ((price - goodsBrl - firstMileBrl - lastMileBrl - costStack.taxBrl) / price) * 100 : null,
    health: netProfitBrl <= 0 ? 'loss' : (netMarginPct ?? 0) < THIN_MARGIN_PCT ? 'thin' : 'healthy',
    platformFee,
    taxBreakdown: tax.breakdown,
    returnSunkBreakdown: {
      lostRevenueBrl: price * r,
      sunkOutboundFreightBrl: r * lastMileBrl,
      sunkFixedFeeBrl: r * platformFee.fixedFeeBrl,
      sunkShippingProgramBrl: r * platformFee.shippingProgramFeeBrl,
      reverseShippingBrl: r * reverseShippingCostBrl,
    },
    channelSupportsRemessa: channelSupportsRemessa(channel),
  };
}

function profitAtPrice(channel: SalesChannel, input: OrderEconomicsInput, price: number): number | null {
  return evaluateOrder(channel, inputAtPrice(input, price))?.netProfitBrl ?? null;
}

function uniqueSortedBreakpoints(values: readonly number[]): number[] {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const out: number[] = [];
  for (const value of sorted) {
    if (value <= 0.01) continue;
    if (out.length === 0 || Math.abs(value - out[out.length - 1]!) > 1e-9) out.push(value);
  }
  return out;
}

function platformBreakpoints(channel: SalesChannel, options: ChannelFeeOptions): number[] {
  if (channel === 'shopee_br') return [80, 100, 200];
  if (channel === 'tiktok_shop_br') return options.tiktokShippingProgramEnabled === false ? [50] : [50, 50 / 0.06];
  if (channel === 'mercadolivre') return [79];
  if (channel === 'amazon_br') return (options.amazonFulfillment ?? 'fba') === 'self' ? [] : [79];
  return [];
}

function remessaThresholdPrice(tax: TaxRegimeInput): number | null {
  if (tax.kind !== 'remessa_conforme') return null;
  if (!Number.isFinite(tax.usdBrl) || tax.usdBrl <= 0) return null;
  const icmsPct = remessaIcmsPct(tax);
  if (icmsPct === null) return null;
  const buyerShippingBrl = Math.max(0, tax.buyerShippingBrl ?? 0);
  if ((tax.priceBasis ?? 'tax_exclusive') === 'tax_inclusive') {
    return (50 * tax.usdBrl) / (1 - icmsPct / 100) - buyerShippingBrl;
  }
  return 50 * tax.usdBrl - buyerShippingBrl;
}

function regimeBreakpoints(channel: SalesChannel, input: OrderEconomicsInput): number[] {
  const values = platformBreakpoints(channel, input.channelFeeOptions ?? {});
  const remessaThreshold = remessaThresholdPrice(input.tax);
  return uniqueSortedBreakpoints(remessaThreshold === null ? values : [...values, remessaThreshold]);
}

// Profit is piecewise-linear in price inside a regime segment, but Lucro Real adds interior kinks
// (the PIS/COFINS goods-credit floor and the IRPJ/CSLL positive-profit threshold), so pure linear
// extrapolation can miss. Bracket the target with a doubling scan, then bisect the monotone curve.
function bisectProfitTarget(
  channel: SalesChannel,
  input: OrderEconomicsInput,
  left: number,
  right: number,
  targetProfit: number,
): number {
  for (let i = 0; i < 80; i += 1) {
    const mid = (left + right) / 2;
    const profitMid = profitAtPrice(channel, input, mid);
    if (profitMid === null) break;
    if (profitMid >= targetProfit) right = mid;
    else left = mid;
  }
  return (left + right) / 2;
}

function crossingInSegment(
  channel: SalesChannel,
  input: OrderEconomicsInput,
  lo: number,
  hi: number,
  targetProfit: number,
): number | null {
  if (!(lo < hi)) return null;
  const profitLo = profitAtPrice(channel, input, lo);
  if (profitLo === null) return null;
  if (profitLo >= targetProfit - 1e-9) return lo;

  const sample = hi === Number.POSITIVE_INFINITY ? lo + Math.max(1, Math.abs(lo) * 0.01) : lo + (hi - lo) / 2;
  if (!(sample > lo)) return null;
  const profitSample = profitAtPrice(channel, input, sample);
  if (profitSample === null) return null;
  const slope = (profitSample - profitLo) / (sample - lo);
  if (!Number.isFinite(slope) || slope <= 1e-12) return null;

  let below = lo;
  const estimate = lo + (targetProfit - profitLo) / slope;
  if (estimate > lo && (hi === Number.POSITIVE_INFINITY || estimate < hi)) {
    const profitEstimate = profitAtPrice(channel, input, estimate);
    if (profitEstimate !== null) {
      if (Math.abs(profitEstimate - targetProfit) <= 1e-7) return estimate;
      if (profitEstimate >= targetProfit) return bisectProfitTarget(channel, input, lo, estimate, targetProfit);
      below = estimate;
    }
  }

  let step = Math.max(1, Math.abs(below - lo), Math.abs(lo) * 0.01);
  let probe: number | null = null;
  for (let i = 0; i < 60; i += 1) {
    const next = hi === Number.POSITIVE_INFINITY ? below + step : Math.min(below + step, hi);
    if (!(next > below)) break;
    const profitNext = profitAtPrice(channel, input, next);
    if (profitNext === null) break;
    if (profitNext >= targetProfit) {
      probe = next;
      break;
    }
    if (next >= hi) break;
    below = next;
    step *= 2;
  }
  if (probe === null) return null;
  return bisectProfitTarget(channel, input, below, probe, targetProfit);
}

function solvePriceForTargetProfit(
  channel: SalesChannel,
  input: OrderEconomicsInput,
  startPrice: number,
  targetProfit: number,
): number | null {
  const start = Math.max(0.01, startPrice);
  const points = [start, ...regimeBreakpoints(channel, input).filter(point => point > start + 1e-9)];
  for (const [index, lo] of points.entries()) {
    const hi = points[index + 1] ?? Number.POSITIVE_INFINITY;
    const root = crossingInSegment(channel, input, lo, hi, targetProfit);
    if (root !== null) return root;
  }
  return null;
}

export function computeOrderEconomics(channel: SalesChannel, input: OrderEconomicsInput): OrderEconomicsResult | null {
  const evaluated = evaluateOrder(channel, input);
  if (evaluated === null) return null;
  const breakEvenPriceBrl = (input.returnRatePct ?? 0) >= 100
    ? null
    : solvePriceForTargetProfit(channel, input, 0.01, 0);
  return { ...evaluated, breakEvenPriceBrl };
}

export function compareChannels(
  input: OrderEconomicsInput,
  channels: readonly SalesChannel[] = SALES_CHANNELS,
): OrderEconomicsResult[] {
  return channels
    .map(channel => computeOrderEconomics(channel, input))
    .filter((result): result is OrderEconomicsResult => result !== null);
}

export interface PriceCliffAlert {
  severity: 'in_dead_zone' | 'approaching';
  channel: SalesChannel;
  cliffPriceBrl: number;
  recommendedPriceBrl: number;
  currentPriceBrl: number;
  currentProfitBrl: number;
  recommendedProfitBrl: number;
  atCliffProfitBrl: number;
  profitDeltaBrl: number;
  escapePriceBrl: number;
}

function roundPrice(value: number): number {
  return Number(value.toFixed(2));
}

function solveEscapePrice(channel: SalesChannel, input: OrderEconomicsInput, startPrice: number, targetProfit: number): number | null {
  let searchStart = startPrice;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const root = solvePriceForTargetProfit(channel, input, searchStart, targetProfit);
    if (root === null) return null;
    const rounded = roundPrice(Math.ceil((root - 1e-9) * 100) / 100);
    const profit = profitAtPrice(channel, input, rounded);
    if (profit !== null && profit >= targetProfit - 1e-9) return rounded;
    searchStart = rounded + 0.01;
  }
  return null;
}

function cliffCandidates(channel: SalesChannel, input: OrderEconomicsInput): number[] {
  const byRoundedPrice = new Map<number, number>();
  for (const boundary of regimeBreakpoints(channel, input)) {
    const key = roundPrice(boundary);
    if (!byRoundedPrice.has(key)) byRoundedPrice.set(key, boundary);
  }
  return [...byRoundedPrice.values()].sort((a, b) => a - b);
}

export function detectPriceCliffs(channel: SalesChannel, input: OrderEconomicsInput): PriceCliffAlert[] {
  if (!isSalesChannel(channel)) return [];
  const current = evaluateOrder(channel, input);
  if (current === null) return [];
  const currentPrice = current.sellingPriceBrl;
  const currentProfit = current.netProfitBrl;
  const alerts: PriceCliffAlert[] = [];
  const emitted = new Set<string>();

  for (const boundary of cliffCandidates(channel, input)) {
    if (!Number.isFinite(boundary) || boundary < 0.11) continue;
    const belowPrice = roundPrice(boundary - 0.1);
    const belowProfit = profitAtPrice(channel, input, belowPrice);
    const atCliffProfit = profitAtPrice(channel, input, boundary);
    if (belowProfit === null || atCliffProfit === null) continue;
    if (!(belowProfit > atCliffProfit + 0.01)) continue;
    const escapePriceBrl = solveEscapePrice(channel, input, boundary, belowProfit);
    if (escapePriceBrl === null) continue;

    const inDeadZone = currentPrice >= boundary && currentPrice < escapePriceBrl && belowProfit > currentProfit + 0.01;
    const approaching = !inDeadZone && currentPrice < boundary && boundary - currentPrice <= 5;
    if (!inDeadZone && !approaching) continue;
    const severity = inDeadZone ? 'in_dead_zone' : 'approaching';
    const key = `${severity}:${roundPrice(boundary)}`;
    if (emitted.has(key)) continue;
    emitted.add(key);
    alerts.push({
      severity,
      channel,
      cliffPriceBrl: boundary,
      recommendedPriceBrl: belowPrice,
      currentPriceBrl: currentPrice,
      currentProfitBrl: currentProfit,
      recommendedProfitBrl: belowProfit,
      atCliffProfitBrl: atCliffProfit,
      profitDeltaBrl: belowProfit - currentProfit,
      escapePriceBrl,
    });
  }
  return alerts.sort((a, b) => a.cliffPriceBrl - b.cliffPriceBrl);
}


export interface KitComparisonRow {
  units: number;
  kitPriceBrl: number;
  netProfitBrl: number;
  profitPerUnitBrl: number;
  netMarginPct: number | null;
  maxCpaBrl: number | null;
  breakEvenRoas: number | null;
  fixedFeePerUnitBrl: number;
  lastMilePerUnitBrl: number;
  health: MarginHealth;
  cliffAlert: PriceCliffAlert | null;
}

function roundKitPrice(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeKitComparison(
  channel: SalesChannel,
  input: OrderEconomicsInput,
  options: { bundleDiscountPct?: number; quantities?: readonly number[] } = {},
): KitComparisonRow[] {
  const discountInput = options.bundleDiscountPct ?? 0;
  const bundleDiscountPct = Number.isFinite(discountInput) ? clampNumber(discountInput, 0, 99.99) : 0;
  const rows: KitComparisonRow[] = [];
  for (const rawUnits of options.quantities ?? [1, 2, 3]) {
    if (!Number.isFinite(rawUnits) || rawUnits < 1) continue;
    const units = Math.floor(rawUnits);
    const discountPct = units === 1 ? 0 : bundleDiscountPct;
    const kitPriceBrl = roundKitPrice(input.sellingPriceBrl * units * (1 - discountPct / 100));
    const scaledInput: OrderEconomicsInput = input.sellerMode === 'cn_crossborder'
      ? {
          ...input,
          sellingPriceBrl: kitPriceBrl,
          purchaseCostRmb: input.purchaseCostRmb * units,
          firstMileRmb: input.firstMileRmb * units,
        }
      : {
          ...input,
          sellingPriceBrl: kitPriceBrl,
          localCostBrl: input.localCostBrl * units,
        };
    const result = computeOrderEconomics(channel, scaledInput);
    if (result === null) continue;
    const cliffAlert = detectPriceCliffs(channel, scaledInput).find(alert => alert.severity === 'in_dead_zone') ?? null;
    rows.push({
      units,
      kitPriceBrl,
      netProfitBrl: result.netProfitBrl,
      profitPerUnitBrl: result.netProfitBrl / units,
      netMarginPct: result.netMarginPct,
      maxCpaBrl: result.maxCpaBrl,
      breakEvenRoas: result.breakEvenRoas,
      fixedFeePerUnitBrl: result.platformFee.fixedFeeBrl / units,
      lastMilePerUnitBrl: result.costStack.lastMileBrl / units,
      health: result.health,
      cliffAlert,
    });
  }
  return rows;
}
