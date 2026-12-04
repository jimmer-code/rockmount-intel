// The pricing sandbox's form state and how it becomes a V2 engine input. Pure, so presets and the
// seller-mode switch are tested without a browser.
import type { BrazilUfCode, GoodsOrigin, MacroLatestSnapshot } from '../../data/contract.ts';
import {
  cnyToBrl,
  DEFAULT_REVERSE_SHIPPING_BRL,
  type AmazonWeightTierKey,
  type ChannelFeeOptions,
  type FxBasis,
  type LocalTaxRegimeInput,
  type MlWeightTierKey,
  type OrderEconomicsInput,
  type RemessaPriceBasis,
  type SalesChannel,
  type SellerMode,
  type SimplesBracketKey,
  type TaxRegimeInput,
} from '../../domain/unitEconomics.ts';

export type TaxKind = TaxRegimeInput['kind'];

export const CHANNEL_NAME: Record<SalesChannel, string> = {
  shopee_br: 'Shopee',
  tiktok_shop_br: 'TikTok Shop',
  mercadolivre: 'Mercado Livre',
  amazon_br: 'Amazon',
};

export const TAX_KINDS: Record<SellerMode, readonly TaxKind[]> = {
  cn_crossborder: ['local_simples', 'local_lucro_presumido', 'remessa_conforme'],
  br_local: ['local_simples', 'local_lucro_presumido'],
};

export type PresetId = 'cn_shopee_49' | 'cn_tiktok_69' | 'cn_ml_99' | 'br_shopee_49' | 'br_ml_79' | 'br_tiktok_69';

export interface SimState {
  mode: SellerMode;
  preset: PresetId | null;
  channel: SalesChannel;
  sellingPriceBrl: number;
  // cn_crossborder costs
  purchaseCostRmb: number;
  firstMileRmb: number;
  vetSpreadPct: number;
  // br_local cost
  localCostBrl: number;
  lastMileBrl: number;
  // channel options; each applies only on its own channel
  affiliateCommissionPct: number;
  tiktokShippingProgram: boolean;
  mlPlan: 'classico' | 'premium';
  mlFulfillment: 'full' | 'flex';
  mlWeightTier: MlWeightTierKey;
  mlSurchargeBrl: number | null; // null = the weight tier's published surcharge
  amazonPlan: 'professional' | 'individual';
  amazonCommissionPct: number;
  amazonFulfillment: 'fba' | 'dba' | 'self';
  amazonWeightTier: AmazonWeightTierKey;
  // tax
  taxKind: TaxKind;
  simplesRatePct: number;
  simplesBracket: SimplesBracketKey | null;
  originUf: BrazilUfCode;
  destUf: BrazilUfCode;
  goodsOrigin: GoodsOrigin;
  remessaBuyerShippingBrl: number;
  remessaPriceBasis: RemessaPriceBasis;
  // ads & returns
  acosPct: number;
  returnRatePct: number;
  reverseShippingCostBrl: number;
  icmsStPct: number;
  capitalCostPct: number;
  kitDiscountPct: number;
}

const BASE: Omit<SimState, 'mode' | 'preset' | 'goodsOrigin'> = {
  channel: 'shopee_br',
  sellingPriceBrl: 49.9,
  purchaseCostRmb: 12,
  firstMileRmb: 6,
  vetSpreadPct: 2,
  localCostBrl: 16,
  lastMileBrl: 5,
  affiliateCommissionPct: 12,
  tiktokShippingProgram: true,
  mlPlan: 'classico',
  mlFulfillment: 'full',
  mlWeightTier: '300g_to_500g',
  mlSurchargeBrl: null,
  amazonPlan: 'professional',
  amazonCommissionPct: 14,
  amazonFulfillment: 'fba',
  amazonWeightTier: '250g_to_500g',
  taxKind: 'local_simples',
  simplesRatePct: 6,
  simplesBracket: null,
  originUf: 'SP',
  destUf: 'SP',
  remessaBuyerShippingBrl: 0,
  remessaPriceBasis: 'tax_exclusive',
  acosPct: 0,
  returnRatePct: 4,
  reverseShippingCostBrl: DEFAULT_REVERSE_SHIPPING_BRL,
  icmsStPct: 0,
  capitalCostPct: 0,
  kitDiscountPct: 0,
};

function preset(mode: SellerMode, id: PresetId, overrides: Partial<SimState>): SimState {
  return { ...BASE, goodsOrigin: mode === 'cn_crossborder' ? 'imported' : 'domestic', ...overrides, mode, preset: id };
}

export const PRESETS: Record<SellerMode, readonly SimState[]> = {
  cn_crossborder: [
    preset('cn_crossborder', 'cn_shopee_49', {
      channel: 'shopee_br',
      purchaseCostRmb: 12,
      firstMileRmb: 6,
      lastMileBrl: 5,
      sellingPriceBrl: 49.9,
      returnRatePct: 4,
    }),
    preset('cn_crossborder', 'cn_tiktok_69', {
      channel: 'tiktok_shop_br',
      purchaseCostRmb: 16,
      firstMileRmb: 8,
      lastMileBrl: 7,
      affiliateCommissionPct: 12,
      tiktokShippingProgram: true,
      sellingPriceBrl: 69.9,
      returnRatePct: 6,
    }),
    preset('cn_crossborder', 'cn_ml_99', {
      channel: 'mercadolivre',
      mlPlan: 'classico',
      mlFulfillment: 'full',
      mlWeightTier: '300g_to_500g',
      taxKind: 'local_lucro_presumido',
      originUf: 'SP',
      destUf: 'RJ',
      goodsOrigin: 'imported',
      purchaseCostRmb: 22,
      firstMileRmb: 10,
      lastMileBrl: 6,
      sellingPriceBrl: 99.9,
      returnRatePct: 5,
    }),
  ],
  br_local: [
    preset('br_local', 'br_shopee_49', {
      channel: 'shopee_br',
      localCostBrl: 16,
      lastMileBrl: 5,
      sellingPriceBrl: 49.9,
      returnRatePct: 4,
    }),
    preset('br_local', 'br_ml_79', {
      channel: 'mercadolivre',
      mlPlan: 'classico',
      mlFulfillment: 'full',
      mlWeightTier: '300g_to_500g',
      localCostBrl: 24,
      lastMileBrl: 6,
      sellingPriceBrl: 79,
      returnRatePct: 4,
    }),
    preset('br_local', 'br_tiktok_69', {
      channel: 'tiktok_shop_br',
      localCostBrl: 18,
      lastMileBrl: 6,
      affiliateCommissionPct: 12,
      tiktokShippingProgram: true,
      sellingPriceBrl: 69.9,
      returnRatePct: 6,
    }),
  ],
};

export function initialState(mode: SellerMode): SimState {
  return PRESETS[mode][0]!;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

// Carries the same product across a seller-mode flip: the landed RMB cost becomes the local BRL cost
// (and back), and Remessa Conforme, which a Brazilian CNPJ cannot use, falls back to Simples 6%.
export function switchMode(state: SimState, mode: SellerMode, cnyBrl: number | null): SimState {
  if (state.mode === mode) return state;
  const next: SimState = { ...state, mode, preset: null };
  if (mode === 'br_local') {
    if (cnyBrl !== null) next.localCostBrl = round2((state.purchaseCostRmb + state.firstMileRmb) * cnyBrl);
    if (state.taxKind === 'remessa_conforme') {
      next.taxKind = 'local_simples';
      next.simplesRatePct = 6;
      next.simplesBracket = null;
    }
  } else if (cnyBrl !== null && cnyBrl > 0) {
    next.purchaseCostRmb = round2(state.localCostBrl / cnyBrl);
    next.firstMileRmb = 0;
  }
  return next;
}

export const DEFAULT_USD_CNY = 7.1;

// The published CNY/BRL cross wins unless the exporter flagged it invalid; otherwise derive it from PTAX.
export function resolveFx(latest: MacroLatestSnapshot): FxBasis | null {
  if (latest.cnyBrlEstimate !== null && latest.cnyBrlEstimate > 0 && latest.cnyBrlStatus !== 'invalid') {
    return { kind: 'published', cnyBrl: latest.cnyBrlEstimate };
  }
  return latest.usdBrl !== null ? { kind: 'derived', usdBrl: latest.usdBrl, usdCny: DEFAULT_USD_CNY } : null;
}

export function resolveCnyBrl(fx: FxBasis | null): number | null {
  return fx ? cnyToBrl(fx) : null;
}

export function channelFeeOptions(state: SimState): ChannelFeeOptions {
  return {
    tiktokShippingProgramEnabled: state.tiktokShippingProgram,
    mlPlan: state.mlPlan,
    mlFulfillment: state.mlFulfillment,
    mlWeightTier: state.mlWeightTier,
    ...(state.mlSurchargeBrl !== null ? { mlFreeShippingSurchargeBrl: state.mlSurchargeBrl } : {}),
    amazonPlan: state.amazonPlan,
    amazonCommissionPct: state.amazonCommissionPct,
    amazonFulfillment: state.amazonFulfillment,
    amazonWeightTier: state.amazonWeightTier,
  };
}

function localTax(state: SimState): LocalTaxRegimeInput {
  if (state.taxKind === 'local_lucro_presumido') {
    return { kind: 'local_lucro_presumido', originUf: state.originUf, destUf: state.destUf, goodsOrigin: state.goodsOrigin };
  }
  if (state.taxKind === 'local_lucro_real') {
    return { kind: 'local_lucro_real', originUf: state.originUf, destUf: state.destUf, goodsOrigin: state.goodsOrigin };
  }
  return { kind: 'local_simples', simplesRatePct: state.simplesRatePct };
}

// Null when the inputs the engine needs (CNY/BRL for cross-border, USD/BRL for Remessa) are missing.
export function buildOrderInput(state: SimState, fx: FxBasis | null, usdBrl: number | null): OrderEconomicsInput | null {
  const shared = {
    sellingPriceBrl: state.sellingPriceBrl,
    baseLastMileBrl: state.lastMileBrl,
    returnRatePct: state.returnRatePct,
    reverseShippingCostBrl: state.reverseShippingCostBrl,
    affiliateCommissionPct: state.affiliateCommissionPct,
    acosPct: state.acosPct,
    icmsStPct: state.icmsStPct,
    capitalCostPct: state.capitalCostPct,
    channelFeeOptions: channelFeeOptions(state),
  };
  if (state.mode === 'br_local') {
    return { ...shared, sellerMode: 'br_local', localCostBrl: state.localCostBrl, tax: localTax(state) };
  }
  if (fx === null) return null;
  let tax: TaxRegimeInput = localTax(state);
  if (state.taxKind === 'remessa_conforme') {
    if (usdBrl === null) return null;
    tax = {
      kind: 'remessa_conforme',
      destUf: state.destUf,
      buyerShippingBrl: state.remessaBuyerShippingBrl,
      usdBrl,
      priceBasis: state.remessaPriceBasis,
    };
  }
  return {
    ...shared,
    sellerMode: 'cn_crossborder',
    fx,
    purchaseCostRmb: state.purchaseCostRmb,
    firstMileRmb: state.firstMileRmb,
    vetSpreadPct: state.vetSpreadPct,
    tax,
  };
}
