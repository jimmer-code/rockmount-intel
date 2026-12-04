// Per-order unit economics for selling a China-sourced product in Brazil.
//
// Model (all money per shipped order, BRL):
//   landed      = goods + firstMile + duty + lastMile
//   goods       = purchaseCostRmb × cnyBrl,  firstMile = firstMileRmb × cnyBrl
//   duty        = (goods + firstMile) × dutyPct
//   realized    = price × (1 − returnRate)              revenue kept after returns
//   fees        = realized × (commission + platformFee) + fixedFee
//                 the % fees are charged on kept revenue; the per-item fixed fee on every shipped order
//   returnsLoss = price × returnRate                     revenue lost to returns; returned goods are written off
//   profit      = realized − fees − landed                contribution before advertising
// so price = landed + fees + returnsLoss + profit exactly, which the cost stack relies on.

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

export const THIN_MARGIN_PCT = 15;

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
  const netMarginPct = realizedRevenueBrl > 0 ? (netProfitBrl / realizedRevenueBrl) * 100 : null;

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
