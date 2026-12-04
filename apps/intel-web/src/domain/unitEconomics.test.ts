import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AMAZON_FULFILLMENT_WEIGHT_TIERS,
  ML_FREE_SHIPPING_WEIGHT_TIERS,
  SIMPLES_ANEXO_I_BRACKETS,
  TIKTOK_AFFILIATE_PRESETS,
  compareChannels,
  computeKitComparison,
  computeOrderEconomics,
  computeUnitEconomics,
  cnyToBrl,
  detectPriceCliffs,
  resolvePlatformFee,
  type BrLocalOrderInput,
  type CnCrossBorderOrderInput,
  type FxBasis,
  type OrderEconomicsInput,
  type SalesChannel,
  type UnitEconomicsInput,
} from './unitEconomics.ts';
import { percentileInBand } from './priceBand.ts';

const close = (actual: number | null, expected: number, epsilon = 1e-9) => {
  assert.ok(actual !== null, 'expected a number, got null');
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} !== ${expected}`);
};

const publishedFx: FxBasis = { kind: 'published', cnyBrl: 0.8 };
const simplesTax = { kind: 'local_simples' } as const;

function cnInput(overrides: Partial<CnCrossBorderOrderInput> = {}): CnCrossBorderOrderInput {
  return {
    fx: publishedFx,
    purchaseCostRmb: 10,
    firstMileRmb: 5,
    sellingPriceBrl: 100,
    baseLastMileBrl: 6,
    freightMultiplier: 1,
    returnRatePct: 0,
    tax: simplesTax,
    ...overrides,
    sellerMode: 'cn_crossborder',
  };
}

function brInput(overrides: Partial<BrLocalOrderInput> = {}): BrLocalOrderInput {
  return {
    localCostBrl: 12,
    sellingPriceBrl: 100,
    baseLastMileBrl: 6,
    freightMultiplier: 1,
    returnRatePct: 0,
    tax: simplesTax,
    ...overrides,
    sellerMode: 'br_local',
  };
}

function atPrice(input: OrderEconomicsInput, sellingPriceBrl: number): OrderEconomicsInput {
  return { ...input, sellingPriceBrl } as OrderEconomicsInput;
}

function profitAt(channel: SalesChannel, input: OrderEconomicsInput, price: number): number {
  const result = computeOrderEconomics(channel, atPrice(input, price));
  assert.ok(result !== null, `expected computable order economics at ${price}`);
  return result.netProfitBrl;
}

const CHANNELS: readonly SalesChannel[] = ['tiktok_shop_br', 'mercadolivre', 'shopee_br', 'amazon_br'];

const legacyBase: UnitEconomicsInput = {
  fx: { kind: 'published', cnyBrl: 0.8 },
  purchaseCostRmb: 10,
  firstMileRmb: 5,
  lastMileBrl: 6,
  dutyPct: 0,
  sellingPriceBrl: 50,
  affiliateCommissionPct: 10,
  platformFeePct: 10,
  platformFixedFeeBrl: 0,
  returnRatePct: 0,
};

describe('computeUnitEconomics legacy shim', () => {
  it('derives CNY→BRL from BCB USD/BRL and a USD/CNY assumption when no cross rate is published', () => {
    close(cnyToBrl({ kind: 'derived', usdBrl: 5.6065, usdCny: 7.1 }), 5.6065 / 7.1);
    assert.equal(cnyToBrl({ kind: 'derived', usdBrl: 5.6, usdCny: 0 }), null);
    assert.equal(computeUnitEconomics({ ...legacyBase, fx: { kind: 'derived', usdBrl: 5.6, usdCny: 0 } }), null);
  });

  it('computes landed cost, profit, margins and break-even figures for a profitable order', () => {
    const r = computeUnitEconomics(legacyBase)!;
    close(r.landedCostBrl, 18);
    close(r.netProfitBrl, 22);
    close(r.netMarginPct, 44);
    close(r.grossMarginPct, 64);
    close(r.breakEvenRoas, 50 / 22);
    close(r.maxCpaBrl, 22);
    close(r.breakEvenPriceBrl, 18 / 0.8);
    assert.equal(r.health, 'healthy');
  });

  it('uses selling price as the net-margin denominator even when returns reduce realized revenue', () => {
    const r = computeUnitEconomics({ ...legacyBase, returnRatePct: 10 })!;
    close(r.netMarginPct, (r.netProfitBrl / 50) * 100);
    assert.ok(Math.abs((r.netMarginPct ?? 0) - (r.netProfitBrl / 50) * 100) < 0.01);
  });

  it('charges duty on goods plus first mile, and loses returned revenue while fees apply to kept revenue', () => {
    const r = computeUnitEconomics({ ...legacyBase, dutyPct: 20, returnRatePct: 10 })!;
    close(r.stack.dutyBrl, 2.4);
    close(r.realizedRevenueBrl, 45);
    close(r.stack.feesBrl, 9);
    close(r.stack.returnsLossBrl, 5);
    close(r.netProfitBrl, 45 - 9 - 20.4);
  });

  it('charges a platform fixed fee per shipped order and folds it into the break-even price', () => {
    const r = computeUnitEconomics({ ...legacyBase, platformFixedFeeBrl: 4, returnRatePct: 10 })!;
    close(r.stack.feesBrl, 45 * 0.2 + 4);
    close(r.netProfitBrl, 45 - 13 - 18);
    close(r.breakEvenPriceBrl, (18 + 4) / (0.9 * 0.8));
    const atBreakEven = computeUnitEconomics({ ...legacyBase, platformFixedFeeBrl: 4, returnRatePct: 10, sellingPriceBrl: r.breakEvenPriceBrl! })!;
    close(atBreakEven.netProfitBrl, 0);
  });

  it('decomposes the selling price exactly into costs, fees, returns and profit', () => {
    const r = computeUnitEconomics({ ...legacyBase, dutyPct: 37, returnRatePct: 8, platformFixedFeeBrl: 4.5, sellingPriceBrl: 29.9 })!;
    const s = r.stack;
    close(s.goodsBrl + s.firstMileBrl + s.dutyBrl + s.lastMileBrl + s.feesBrl + s.returnsLossBrl + r.netProfitBrl, 29.9);
  });

  it('reports a loss with no break-even ROAS when the price cannot cover costs', () => {
    const r = computeUnitEconomics({ ...legacyBase, sellingPriceBrl: 15 })!;
    assert.ok(r.netProfitBrl < 0);
    assert.equal(r.breakEvenRoas, null);
    assert.equal(r.maxCpaBrl, null);
    assert.equal(r.health, 'loss');
  });

  it('flags a thin margin below 15%', () => {
    assert.equal(computeUnitEconomics({ ...legacyBase, sellingPriceBrl: 25 })!.health, 'thin');
  });

  it('has no break-even price when fees or returns consume all revenue', () => {
    assert.equal(computeUnitEconomics({ ...legacyBase, returnRatePct: 100 })!.breakEvenPriceBrl, null);
    assert.equal(computeUnitEconomics({ ...legacyBase, affiliateCommissionPct: 60, platformFeePct: 40 })!.breakEvenPriceBrl, null);
  });
});

describe('resolvePlatformFee golden invoices', () => {
  it('uses the exact Shopee four-tier schedule instead of a flat R$26 fee', () => {
    const cases = [
      { price: 51.46, commissionPct: 20, fixedFeeBrl: 4.5 },
      { price: 85, commissionPct: 14, fixedFeeBrl: 16 },
      { price: 150, commissionPct: 14, fixedFeeBrl: 20 },
      { price: 210, commissionPct: 14, fixedFeeBrl: 26 },
    ];
    for (const c of cases) {
      const fee = resolvePlatformFee('shopee_br', c.price);
      assert.equal(fee.commissionPct, c.commissionPct, `commission at ${c.price}`);
      assert.equal(fee.fixedFeeBrl, c.fixedFeeBrl, `fixed fee at ${c.price}`);
      const order = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: c.price }))!;
      close(order.costStack.platformFeeBrl, c.price * (c.commissionPct / 100) + c.fixedFeeBrl, 1e-8);
    }
  });

  it('uses the exact TikTok two-tier schedule and shipping-program cap', () => {
    assert.equal(resolvePlatformFee('tiktok_shop_br', 49.99).commissionPct, 10);
    assert.equal(resolvePlatformFee('tiktok_shop_br', 49.99).fixedFeeBrl, 4);
    assert.equal(resolvePlatformFee('tiktok_shop_br', 50).commissionPct, 6);
    assert.equal(resolvePlatformFee('tiktok_shop_br', 50).fixedFeeBrl, 6);
    close(resolvePlatformFee('tiktok_shop_br', 100).shippingProgramFeeBrl, 6);
    close(resolvePlatformFee('tiktok_shop_br', 1000).shippingProgramFeeBrl, 50);
    assert.equal(resolvePlatformFee('tiktok_shop_br', 1000, { tiktokShippingProgramEnabled: false }).shippingProgramFeeBrl, 0);
  });

  it('resolves Mercado Livre plan, fulfillment fixed fee, weight-tier and editable free-shipping surcharge', () => {
    assert.equal(resolvePlatformFee('mercadolivre', 100).commissionPct, 12);
    assert.equal(resolvePlatformFee('mercadolivre', 100, { mlPlan: 'premium' }).commissionPct, 17);
    assert.equal(resolvePlatformFee('mercadolivre', 100, { mlCommissionPct: 14 }).commissionPct, 14);
    assert.equal(resolvePlatformFee('mercadolivre', 78.99).mlFreeShippingSurchargeBrl, 0);
    assert.equal(resolvePlatformFee('mercadolivre', 79).mlFreeShippingSurchargeBrl, ML_FREE_SHIPPING_WEIGHT_TIERS['300g_to_500g'].surchargeBrl);
    assert.equal(resolvePlatformFee('mercadolivre', 79, { mlWeightTier: 'up_to_300g' }).mlFreeShippingSurchargeBrl, 16.9);
    assert.equal(resolvePlatformFee('mercadolivre', 79, { mlFreeShippingSurchargeBrl: 22.75 }).mlFreeShippingSurchargeBrl, 22.75);
    assert.equal(resolvePlatformFee('mercadolivre', 78.99, { mlFulfillment: 'flex' }).fixedFeeBrl, 6.75);
    assert.equal(resolvePlatformFee('mercadolivre', 79, { mlFulfillment: 'self' }).fixedFeeBrl, 0);
    assert.equal(resolvePlatformFee('mercadolivre', 78.99, { mlFulfillment: 'full' }).fixedFeeBrl, 0);
  });

  it('resolves Amazon plan fixed fees and commission override', () => {
    assert.equal(resolvePlatformFee('amazon_br', 100).fixedFeeBrl, 0);
    assert.equal(resolvePlatformFee('amazon_br', 100, { amazonPlan: 'individual' }).fixedFeeBrl, 2);
    assert.equal(resolvePlatformFee('amazon_br', 100).commissionPct, 14);
    assert.equal(resolvePlatformFee('amazon_br', 100, { amazonCommissionPct: 11 }).commissionPct, 11);
  });
});

describe('Remessa Conforme exact tax math', () => {
  it('uses price plus buyer shipping as the customs base below US$50 in tax-exclusive mode', () => {
    const tax = { kind: 'remessa_conforme', destUf: 'ES', usdBrl: 5, buyerShippingBrl: 10 } as const;
    const r = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 190, tax }))!;
    const tb = r.taxBreakdown;
    if (tb.kind !== 'remessa_conforme') assert.fail('expected remessa breakdown');
    close(tb.customsBaseBrl, 200);
    close(tb.customsBaseUsd, 40);
    close(tb.iiBrl, 0);
    close(tb.icmsBrl, 200 * 0.17 / 0.83);
    close(tb.remessaTaxBrl, tb.icmsBrl);
    close(tb.buyerCheckoutTotalBrl, 200 + tb.icmsBrl);
    close(tb.sellerTaxBrl, 0);
    close(r.costStack.taxBrl, 0);
    assert.ok(tb.customsBaseBrl > 12, 'customs base is checkout merchandise plus freight, not goods + first mile');
  });

  it('applies ICMS por dentro at 17%/0.83 and 20%/0.80 below US$50', () => {
    for (const [destUf, rate] of [['ES', 0.17], ['CE', 0.2]] as const) {
      const tax = { kind: 'remessa_conforme', destUf, usdBrl: 5 } as const;
      const r = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 200, tax }))!;
      const tb = r.taxBreakdown;
      if (tb.kind !== 'remessa_conforme') assert.fail('expected remessa breakdown');
      close(tb.icmsBrl, 200 * rate / (1 - rate));
      close((tb.icmsBrl / 200) * 100, (rate / (1 - rate)) * 100);
    }
  });

  it('uses the dedicated Convênio ICMS 81/2023 RTS table instead of clamping internal modal rates', () => {
    const expectedRates = [
      ['SP', 17],
      ['RJ', 17],
      ['MG', 17],
      ['AC', 20],
      ['SE', 20],
      ['PA', 19],
      ['AP', 18],
    ] as const;
    for (const [destUf, expectedPct] of expectedRates) {
      const r = computeOrderEconomics(
        'shopee_br',
        cnInput({
          sellingPriceBrl: 100,
          tax: { kind: 'remessa_conforme', destUf, usdBrl: 5.4, priceBasis: 'tax_inclusive' },
        }),
      )!;
      const tb = r.taxBreakdown;
      if (tb.kind !== 'remessa_conforme') assert.fail('expected remessa breakdown');
      assert.equal(tb.icmsPct, expectedPct, `wrong RTS ICMS for ${destUf}`);
      close(tb.sellerTaxBrl, expectedPct);
      close(r.costStack.taxBrl, expectedPct);
    }
  });

  it('inverts tax-inclusive prices below US$50 so checkout stays unchanged and the seller absorbs ICMS', () => {
    const tax = { kind: 'remessa_conforme', destUf: 'ES', usdBrl: 5, buyerShippingBrl: 10, priceBasis: 'tax_inclusive' } as const;
    const r = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 190, tax }))!;
    const tb = r.taxBreakdown;
    if (tb.kind !== 'remessa_conforme') assert.fail('expected remessa breakdown');
    close(tb.customsBaseBrl, 166);
    close(tb.iiBrl, 0);
    close(tb.icmsBrl, 34);
    close(tb.remessaTaxBrl, 34);
    close(tb.buyerCheckoutTotalBrl, 200);
    close(tb.sellerTaxBrl, 34);
    close(r.costStack.taxBrl, 34);
  });

  it('applies 60% II minus US$30 and ICMS por dentro above US$50 in tax-exclusive mode', () => {
    const tax = { kind: 'remessa_conforme', destUf: 'ES', usdBrl: 5, buyerShippingBrl: 20 } as const;
    const r = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 480, tax }))!;
    const tb = r.taxBreakdown;
    if (tb.kind !== 'remessa_conforme') assert.fail('expected remessa breakdown');
    close(tb.customsBaseBrl, 500);
    close(tb.customsBaseUsd, 100);
    close(tb.iiBrl, 150);
    close(tb.icmsBrl, 650 * 0.17 / 0.83);
    close(tb.remessaTaxBrl, tb.iiBrl + tb.icmsBrl);
    close(tb.buyerCheckoutTotalBrl, 500 + tb.remessaTaxBrl);
    close(tb.sellerTaxBrl, 0);
  });

  it('solves the exact tax-inclusive inversion above US$50', () => {
    const tax = { kind: 'remessa_conforme', destUf: 'ES', usdBrl: 5, priceBasis: 'tax_inclusive' } as const;
    const r = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 500, tax }))!;
    const tb = r.taxBreakdown;
    if (tb.kind !== 'remessa_conforme') assert.fail('expected remessa breakdown');
    close(tb.customsBaseBrl, 353.125);
    close(tb.iiBrl, 61.875);
    close(tb.icmsBrl, 85);
    close(tb.remessaTaxBrl, 146.875);
    close(tb.buyerCheckoutTotalBrl, 500);
    close(tb.customsBaseBrl + tb.iiBrl + tb.icmsBrl, 500);
    close(tb.sellerTaxBrl, 146.875);
    close(r.costStack.taxBrl, 146.875);
  });

  it('rejects invalid USD/BRL instead of silently falling back to zero tax', () => {
    const tax = { kind: 'remessa_conforme', destUf: 'SP', usdBrl: 0 } as const;
    assert.equal(computeOrderEconomics('shopee_br', cnInput({ tax })), null);
  });
});

describe('local Brazilian tax regimes', () => {
  it('applies Simples Nacional to realized revenue with a 6% default and clamped 4%-19% override', () => {
    const r = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 100, returnRatePct: 10 }))!;
    close(r.costStack.taxBrl, 90 * 0.06);
    const low = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 100, tax: { kind: 'local_simples', simplesRatePct: 2 } }))!;
    close(low.costStack.taxBrl, 4);
    const high = computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 100, tax: { kind: 'local_simples', simplesRatePct: 25 } }))!;
    close(high.costStack.taxBrl, 19);
    assert.equal(computeOrderEconomics('shopee_br', cnInput({ tax: { kind: 'local_simples', simplesRatePct: 0 } })), null);
  });

  it('never adds DIFAL to B2C Simples even on an interstate order', () => {
    const r = computeOrderEconomics('mercadolivre', brInput({ sellingPriceBrl: 100, tax: { kind: 'local_simples' } }))!;
    const tb = r.taxBreakdown;
    if (tb.kind !== 'local_simples') assert.fail('expected simples breakdown');
    assert.equal(tb.difalPct, 0);
  });

  it('computes Lucro Presumido DIFAL invoices across origin, destination, and goods origin', () => {
    const cases = [
      { originUf: 'SP', destUf: 'SP', goodsOrigin: 'domestic', interstate: null, difal: 0 },
      { originUf: 'SP', destUf: 'RJ', goodsOrigin: 'domestic', interstate: 12, difal: 8 },
      { originUf: 'SP', destUf: 'RJ', goodsOrigin: 'imported', interstate: 4, difal: 16 },
      { originUf: 'SP', destUf: 'MA', goodsOrigin: 'imported', interstate: 4, difal: 19 },
      { originUf: 'SC', destUf: 'SP', goodsOrigin: 'domestic', interstate: 12, difal: 6 },
    ] as const;
    for (const c of cases) {
      const tax = { kind: 'local_lucro_presumido', originUf: c.originUf, destUf: c.destUf, goodsOrigin: c.goodsOrigin } as const;
      const r = computeOrderEconomics('shopee_br', brInput({ sellingPriceBrl: 100, tax }))!;
      const tb = r.taxBreakdown;
      if (tb.kind !== 'local_lucro_presumido') assert.fail('expected lucro presumido breakdown');
      assert.equal(tb.interstateIcmsPct, c.interstate);
      close(tb.difalPct, c.difal);
      close(tb.difalBrl, 100 * (c.difal / 100));
      close(tb.pisCofinsBrl, 3.65);
      close(tb.irpjCsllBrl, 2.28);
      close(tb.sellerTaxBrl, 3.65 + 2.28 + c.difal);
    }
  });

  it('defaults goods origin to imported for China cross-border and domestic for local Brazilian stock', () => {
    const lucro = { kind: 'local_lucro_presumido', originUf: 'SP', destUf: 'RJ' } as const;
    const cn = computeOrderEconomics('shopee_br', cnInput({ tax: lucro }))!;
    if (cn.taxBreakdown.kind !== 'local_lucro_presumido') assert.fail('expected lucro breakdown');
    assert.equal(cn.taxBreakdown.goodsOrigin, 'imported');
    const br = computeOrderEconomics('shopee_br', brInput({ tax: lucro }))!;
    if (br.taxBreakdown.kind !== 'local_lucro_presumido') assert.fail('expected lucro breakdown');
    assert.equal(br.taxBreakdown.goodsOrigin, 'domestic');
  });

  it('makes Remessa Conforme unrepresentable for local stock at the type level and rejects it at runtime', () => {
    const invalid = {
      ...brInput(),
      tax: { kind: 'remessa_conforme', destUf: 'SP', usdBrl: 5 },
    } as unknown as BrLocalOrderInput;
    assert.equal(computeOrderEconomics('shopee_br', invalid), null);
  });

  it('rejects an unknown or missing tax regime instead of inventing a zero-tax path', () => {
    const unknown = { ...cnInput(), tax: { kind: 'zero_percent' } } as unknown as CnCrossBorderOrderInput;
    assert.equal(computeOrderEconomics('shopee_br', unknown), null);
    const missing = { ...cnInput(), tax: undefined } as unknown as CnCrossBorderOrderInput;
    assert.equal(computeOrderEconomics('shopee_br', missing), null);
  });
});

describe('channel isolation, VET, and return sunk costs', () => {
  it('does not refund the TikTok shipping program on returns', () => {
    const r = computeOrderEconomics('tiktok_shop_br', cnInput({ sellingPriceBrl: 100, returnRatePct: 20 }))!;
    close(r.platformFee.shippingProgramFeeBrl, 6);
    close(r.costStack.platformFeeBrl, 80 * 0.06 + 6 + 6);
    close(r.returnSunkBreakdown.sunkShippingProgramBrl, 1.2);
  });

  it('charges affiliate commission only on TikTok Shop while ACOS applies independently to every channel', () => {
    const tax = { kind: 'remessa_conforme', destUf: 'SP', usdBrl: 5 } as const;
    const rows = compareChannels(cnInput({ sellingPriceBrl: 100, affiliateCommissionPct: 15, acosPct: 10, tax }));
    assert.equal(rows.length, 4);
    for (const row of rows) {
      close(row.costStack.adSpendBrl, 10);
      if (row.channel === 'tiktok_shop_br') close(row.costStack.affiliateFeeBrl, 15);
      else close(row.costStack.affiliateFeeBrl, 0);
      assert.equal(row.channelSupportsRemessa, row.channel === 'shopee_br');
    }
  });

  it('uses a 2% VET spread by default in China mode, honors overrides, and forces zero for local stock', () => {
    close(computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 100 }))!.costStack.vetFxLossBrl, 2);
    close(computeOrderEconomics('shopee_br', cnInput({ sellingPriceBrl: 100, vetSpreadPct: 3.5 }))!.costStack.vetFxLossBrl, 3.5);
    close(computeOrderEconomics('shopee_br', brInput({ sellingPriceBrl: 100 }))!.costStack.vetFxLossBrl, 0);
  });

  it('carries outbound freight, fixed fee, shipping program, and reverse freight as return sunk costs', () => {
    const r = computeOrderEconomics(
      'tiktok_shop_br',
      cnInput({ sellingPriceBrl: 100, baseLastMileBrl: 10, returnRatePct: 20, reverseShippingCostBrl: 10 }),
    )!;
    close(r.costStack.returnsLossBrl, 20 + 2);
    close(r.returnSunkBreakdown.lostRevenueBrl, 20);
    close(r.returnSunkBreakdown.sunkOutboundFreightBrl, 2);
    close(r.returnSunkBreakdown.sunkFixedFeeBrl, 1.2);
    close(r.returnSunkBreakdown.sunkShippingProgramBrl, 1.2);
    close(r.returnSunkBreakdown.reverseShippingBrl, 2);
    const noReturns = computeOrderEconomics(
      'tiktok_shop_br',
      cnInput({ sellingPriceBrl: 100, baseLastMileBrl: 10, returnRatePct: 0, reverseShippingCostBrl: 10 }),
    )!;
    assert.ok(r.netProfitBrl < noReturns.netProfitBrl);
  });
});

describe('price cliff detector', () => {
  const cliffInput = () => cnInput({
    purchaseCostRmb: 10,
    firstMileRmb: 5,
    baseLastMileBrl: 5,
    sellingPriceBrl: 79,
    returnRatePct: 0,
    acosPct: 0,
    affiliateCommissionPct: 0,
  });

  it('detects the Mercado Livre R$79 dead zone and solves its escape price from the real profit curve', () => {
    const input = cliffInput();
    const alerts = detectPriceCliffs('mercadolivre', input);
    const alert = alerts.find(a => a.severity === 'in_dead_zone' && a.cliffPriceBrl === 79);
    assert.ok(alert, `expected ML dead-zone alert, got ${JSON.stringify(alerts)}`);
    close(alert.recommendedPriceBrl, 78.9);
    assert.ok(alert.profitDeltaBrl > 0);
    close(alert.recommendedProfitBrl, profitAt('mercadolivre', input, 78.9));
    close(alert.currentProfitBrl, profitAt('mercadolivre', input, 79));
    assert.ok(alert.escapePriceBrl !== null);
    close(alert.escapePriceBrl, 94.72);
    assert.ok(profitAt('mercadolivre', input, alert.escapePriceBrl) + 1e-9 >= profitAt('mercadolivre', input, 78.9));
  });

  it('detects the Shopee R$80 dead zone at R$82 and recommends staying just below the cliff', () => {
    const input = { ...cliffInput(), sellingPriceBrl: 82 };
    const alerts = detectPriceCliffs('shopee_br', input);
    const alert = alerts.find(a => a.severity === 'in_dead_zone' && a.cliffPriceBrl === 80);
    assert.ok(alert, `expected Shopee dead-zone alert, got ${JSON.stringify(alerts)}`);
    close(alert.recommendedPriceBrl, 79.9);
    assert.ok(alert.profitDeltaBrl > 0);
    assert.ok(alert.escapePriceBrl !== null);
    close(alert.escapePriceBrl, 88.5);
    assert.ok(profitAt('shopee_br', input, alert.escapePriceBrl) + 1e-9 >= profitAt('shopee_br', input, 79.9));
  });

  it('keeps the exact regime boundary as a single alert when the current price has centavos', () => {
    const input = { ...cliffInput(), sellingPriceBrl: 82.37 };
    const alerts = detectPriceCliffs('shopee_br', input).filter(a => a.severity === 'in_dead_zone');
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]!.cliffPriceBrl, 80);
    assert.equal(alerts[0]!.recommendedPriceBrl, 79.9);
  });

  it('warns when a price approaching from below would cross into a cliff within R$5', () => {
    const input = { ...cliffInput(), sellingPriceBrl: 77 };
    const alerts = detectPriceCliffs('mercadolivre', input);
    const alert = alerts.find(a => a.severity === 'approaching' && a.cliffPriceBrl === 79);
    assert.ok(alert, `expected approaching alert, got ${JSON.stringify(alerts)}`);
    close(alert.recommendedPriceBrl, 78.9);
    assert.ok(alert.escapePriceBrl !== null);
  });
});

describe('V2 engine property invariants', () => {
  const scenarioInputs: Array<[string, (price: number) => OrderEconomicsInput]> = [
    ['cn remessa exclusive', price => cnInput({
      sellingPriceBrl: price,
      returnRatePct: 8,
      reverseShippingCostBrl: 2,
      acosPct: 4,
      affiliateCommissionPct: 6,
      tax: { kind: 'remessa_conforme', destUf: 'SP', usdBrl: 5 },
    })],
    ['cn remessa inclusive', price => cnInput({
      sellingPriceBrl: price,
      returnRatePct: 8,
      reverseShippingCostBrl: 2,
      acosPct: 4,
      affiliateCommissionPct: 6,
      tax: { kind: 'remessa_conforme', destUf: 'SP', usdBrl: 5, priceBasis: 'tax_inclusive' },
    })],
    ['cn simples', price => cnInput({
      sellingPriceBrl: price,
      returnRatePct: 8,
      reverseShippingCostBrl: 2,
      acosPct: 4,
      affiliateCommissionPct: 6,
    })],
    ['cn lucro', price => cnInput({
      sellingPriceBrl: price,
      returnRatePct: 8,
      reverseShippingCostBrl: 2,
      acosPct: 4,
      affiliateCommissionPct: 6,
      tax: { kind: 'local_lucro_presumido', originUf: 'SP', destUf: 'RJ' },
    })],
    ['br simples', price => brInput({
      sellingPriceBrl: price,
      returnRatePct: 8,
      reverseShippingCostBrl: 2,
      acosPct: 4,
      affiliateCommissionPct: 6,
    })],
    ['br lucro', price => brInput({
      sellingPriceBrl: price,
      returnRatePct: 8,
      reverseShippingCostBrl: 2,
      acosPct: 4,
      affiliateCommissionPct: 6,
      tax: { kind: 'local_lucro_presumido', originUf: 'SP', destUf: 'RJ' },
    })],
  ];

  it('keeps the accounting identity and one margin denominator across a price/channel/tax sweep', () => {
    let checked = 0;
    for (const [label, makeInput] of scenarioInputs) {
      for (const channel of CHANNELS) {
        for (let price = 10; price <= 500; price += 9.73) {
          const input = makeInput(price);
          const r = computeOrderEconomics(channel, input);
          assert.ok(r !== null, `${label}/${channel}/${price}`);
          const stackSum = Object.values(r.costStack).reduce((sum, value) => sum + value, 0);
          assert.ok(Math.abs(stackSum + r.netProfitBrl - price) < 0.01, `${label}/${channel}/${price}: accounting identity`);
          assert.ok(Math.abs((r.netMarginPct ?? 0) - (r.netProfitBrl / price) * 100) < 0.01, `${label}/${channel}/${price}: margin denominator`);
          checked += 1;
        }
      }
    }
    assert.ok(checked > 1000, `expected a broad sweep, checked ${checked}`);
  });

  it('solves break-even across platform tiers, the TikTok shipping cap, and the Remessa customs kink', () => {
    const input = cnInput({
      purchaseCostRmb: 200,
      firstMileRmb: 100,
      baseLastMileBrl: 40,
      returnRatePct: 8,
      reverseShippingCostBrl: 2,
      acosPct: 4,
      affiliateCommissionPct: 6,
      tax: { kind: 'remessa_conforme', destUf: 'SP', usdBrl: 5, priceBasis: 'tax_inclusive' },
    });
    for (const channel of CHANNELS) {
      const probe = computeOrderEconomics(channel, input);
      assert.ok(probe?.breakEvenPriceBrl != null, `${channel} should have a high-segment break-even price`);
      const be = probe.breakEvenPriceBrl;
      assert.ok(be > 200, `${channel} break-even ${be} should cross upper price regimes`);
      const at = computeOrderEconomics(channel, atPrice(input, be));
      assert.ok(at !== null);
      assert.ok(Math.abs(at.netProfitBrl) <= 0.02, `${channel} residual ${at.netProfitBrl} at ${be}`);
    }
  });

  it('returns no V2 break-even price when returns consume every order', () => {
    const r = computeOrderEconomics('shopee_br', cnInput({ returnRatePct: 100 }));
    assert.ok(r !== null);
    assert.equal(r.breakEvenPriceBrl, null);
  });

  it('back-substitutes break-even prices within R$0.02, allowing only true discontinuity boundary jumps', () => {
    for (const [, makeInput] of scenarioInputs) {
      for (const channel of CHANNELS) {
        const probe = computeOrderEconomics(channel, makeInput(100));
        assert.ok(probe !== null);
        if (probe.breakEvenPriceBrl === null) continue;
        const be = probe.breakEvenPriceBrl;
        const at = computeOrderEconomics(channel, makeInput(be));
        assert.ok(at !== null, `${channel} break-even input invalid at ${be}`);
        if (at.netProfitBrl > 0.02) {
          const before = computeOrderEconomics(channel, makeInput(Math.max(0.01, be - 0.02)));
          assert.ok(before !== null);
          assert.ok(at.netProfitBrl >= 0);
          assert.ok(before.netProfitBrl < 0, `${channel} jump-up boundary at ${be}`);
        } else {
          assert.ok(Math.abs(at.netProfitBrl) <= 0.02, `${channel} residual ${at.netProfitBrl} at ${be}`);
        }
      }
    }
  });

  it('evaluates 500 SKUs with cliff detection in under 200 ms', () => {
    const inputs = Array.from({ length: 500 }, (_, i) => cnInput({
      purchaseCostRmb: 8 + (i % 17) * 0.4,
      firstMileRmb: 3 + (i % 7) * 0.3,
      sellingPriceBrl: 35 + (i % 160),
      baseLastMileBrl: 4 + (i % 5),
      returnRatePct: 3 + (i % 9),
      acosPct: 2 + (i % 4),
      reverseShippingCostBrl: 2,
    }));
    const start = performance.now();
    let profitSum = 0;
    let alertCount = 0;
    for (const [i, input] of inputs.entries()) {
      const channel = CHANNELS[i % CHANNELS.length]!;
      const result = computeOrderEconomics(channel, input);
      assert.ok(result !== null);
      profitSum += result.netProfitBrl;
      alertCount += detectPriceCliffs(channel, input).length;
    }
    const elapsedMs = performance.now() - start;
    assert.ok(Number.isFinite(profitSum));
    assert.ok(alertCount >= 0);
    assert.ok(elapsedMs < 200, `500 SKU evaluations took ${elapsedMs.toFixed(2)}ms`);
  });
});

describe('V2.1 ML fulfillment mutual exclusion', () => {
  const low = () => brInput({ sellingPriceBrl: 49.9, channelFeeOptions: { mlFulfillment: 'full' } });
  const high = () => brInput({ sellingPriceBrl: 82, channelFeeOptions: { mlFulfillment: 'full' } });

  it('ML Full at R$49.90 charges the Envios tier fee and ignores baseLastMileBrl entirely', () => {
    const base5 = computeOrderEconomics('mercadolivre', { ...low(), baseLastMileBrl: 5 })!;
    const base25 = computeOrderEconomics('mercadolivre', { ...low(), baseLastMileBrl: 25 })!;
    close(base5.costStack.lastMileBrl, 6.25);
    assert.equal(base5.platformFee.usesPlatformFulfillmentFreight, true);
    assert.equal(base5.platformFee.fixedFeeBrl, 0);
    assert.equal(base5.netProfitBrl, base25.netProfitBrl);
    assert.equal(base5.totalCostBrl, base25.totalCostBrl);
  });

  it('ML Full and Flex at R$82.00 both charge the mandatory free-shipping surcharge and ignore baseLastMileBrl', () => {
    for (const fulfillment of ['full', 'flex'] as const) {
      const input = { ...high(), channelFeeOptions: { mlFulfillment: fulfillment } };
      const base5 = computeOrderEconomics('mercadolivre', { ...input, baseLastMileBrl: 5 })!;
      const base25 = computeOrderEconomics('mercadolivre', { ...input, baseLastMileBrl: 25 })!;
      close(base5.costStack.lastMileBrl, 18.9);
      assert.equal(base5.platformFee.mlFreeShippingSurchargeBrl, 18.9);
      assert.equal(base5.platformFee.usesPlatformFulfillmentFreight, true);
      assert.equal(base5.netProfitBrl, base25.netProfitBrl);
    }
  });

  it('ML Flex at R$49.90 charges the R$6.75 fixed fee plus generic seller freight', () => {
    const input = brInput({ sellingPriceBrl: 49.9, baseLastMileBrl: 5, channelFeeOptions: { mlFulfillment: 'flex' } });
    const result = computeOrderEconomics('mercadolivre', input)!;
    assert.equal(result.platformFee.fixedFeeBrl, 6.75);
    assert.equal(result.platformFee.usesPlatformFulfillmentFreight, false);
    assert.equal(result.platformFee.platformFulfillmentFreightBrl, 0);
    close(result.costStack.lastMileBrl, 5);
    const expensiveFreight = computeOrderEconomics('mercadolivre', { ...input, baseLastMileBrl: 25 })!;
    close(expensiveFreight.costStack.lastMileBrl, 25);
    assert.ok(expensiveFreight.netProfitBrl < result.netProfitBrl);
  });

  it('honors the mlUnder79EnviosBrl override and the per-tier Envios table', () => {
    const custom = computeOrderEconomics('mercadolivre', {
      ...low(),
      channelFeeOptions: { mlFulfillment: 'full', mlUnder79EnviosBrl: 4.1 },
    })!;
    close(custom.costStack.lastMileBrl, 4.1);
    const light = computeOrderEconomics('mercadolivre', {
      ...low(),
      channelFeeOptions: { mlFulfillment: 'full', mlWeightTier: 'up_to_300g' },
    })!;
    close(light.costStack.lastMileBrl, ML_FREE_SHIPPING_WEIGHT_TIERS.up_to_300g.under79EnviosBrl);
  });
});

describe('V2.1 Amazon FBA/DBA fulfillment', () => {
  const amz = (price: number, fulfillment: 'fba' | 'dba' | 'self', baseLastMileBrl = 5) => computeOrderEconomics('amazon_br', brInput({
    sellingPriceBrl: price,
    baseLastMileBrl,
    channelFeeOptions: { amazonFulfillment: fulfillment },
  }))!;

  it('FBA and DBA at R$49.90 use the light-parcel under-79 fees and ignore baseLastMileBrl', () => {
    const tier = AMAZON_FULFILLMENT_WEIGHT_TIERS['250g_to_500g'];
    const fba5 = amz(49.9, 'fba', 5);
    const fba25 = amz(49.9, 'fba', 25);
    close(fba5.costStack.lastMileBrl, tier.fbaUnder79Brl);
    assert.equal(fba5.platformFee.usesPlatformFulfillmentFreight, true);
    assert.equal(fba5.netProfitBrl, fba25.netProfitBrl);
    close(amz(49.9, 'dba').costStack.lastMileBrl, tier.dbaUnder79Brl);
  });

  it('FBA and DBA at R$82.00 step up to the ≥R$79 fees and still ignore baseLastMileBrl', () => {
    const tier = AMAZON_FULFILLMENT_WEIGHT_TIERS['250g_to_500g'];
    const fba = amz(82, 'fba');
    const dba = amz(82, 'dba');
    close(fba.costStack.lastMileBrl, tier.fbaGte79Brl);
    close(dba.costStack.lastMileBrl, tier.dbaGte79Brl);
    assert.equal(fba.netProfitBrl, amz(82, 'fba', 25).netProfitBrl);
    assert.ok(fba.costStack.lastMileBrl > tier.fbaUnder79Brl);
  });

  it('Amazon self-fulfillment never charges platform freight and uses the seller freight', () => {
    const self = amz(49.9, 'self');
    assert.equal(self.platformFee.usesPlatformFulfillmentFreight, false);
    assert.equal(self.platformFee.platformFulfillmentFreightBrl, 0);
    close(self.costStack.lastMileBrl, 5);
    close(amz(49.9, 'self', 25).costStack.lastMileBrl, 25);
  });

  it('detects the Amazon R$79 dead zone at R$82, recommending R$78.90 plus an escape price', () => {
    const input = brInput({ sellingPriceBrl: 82, channelFeeOptions: { amazonFulfillment: 'fba' } });
    const alerts = detectPriceCliffs('amazon_br', input).filter(a => a.severity === 'in_dead_zone');
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]!.cliffPriceBrl, 79);
    assert.equal(alerts[0]!.recommendedPriceBrl, 78.9);
    assert.ok(alerts[0]!.escapePriceBrl > 82);
    assert.ok(alerts[0]!.recommendedProfitBrl > alerts[0]!.currentProfitBrl);
    const escaped = computeOrderEconomics('amazon_br', { ...input, sellingPriceBrl: alerts[0]!.escapePriceBrl })!;
    assert.ok(escaped.netProfitBrl >= alerts[0]!.recommendedProfitBrl - 1e-6);
  });

  it('self-fulfillment has no R$79 fulfillment cliff because freight never steps up', () => {
    const input = brInput({ sellingPriceBrl: 82, channelFeeOptions: { amazonFulfillment: 'self' } });
    assert.equal(detectPriceCliffs('amazon_br', input).filter(a => a.cliffPriceBrl === 79).length, 0);
  });

  it('weight tiers scale both FBA and DBA fees', () => {
    const heavy = computeOrderEconomics('amazon_br', brInput({
      sellingPriceBrl: 82,
      channelFeeOptions: { amazonFulfillment: 'fba', amazonWeightTier: '1kg_to_2kg' },
    }))!;
    close(heavy.costStack.lastMileBrl, AMAZON_FULFILLMENT_WEIGHT_TIERS['1kg_to_2kg'].fbaGte79Brl);
  });
});

describe('V2.1 TikTok affiliate presets', () => {
  it('exposes exactly the 0/12/20 quick tiers', () => {
    assert.deepEqual([...TIKTOK_AFFILIATE_PRESETS], [0, 12, 20]);
  });

  it('applies each tier only to TikTok Shop', () => {
    for (const pct of TIKTOK_AFFILIATE_PRESETS) {
      const input = brInput({ sellingPriceBrl: 69.9, affiliateCommissionPct: pct });
      const tiktok = computeOrderEconomics('tiktok_shop_br', input)!;
      close(tiktok.costStack.affiliateFeeBrl, input.sellingPriceBrl * (pct / 100));
      for (const channel of ['shopee_br', 'mercadolivre', 'amazon_br'] as const) {
        const other = computeOrderEconomics(channel, input)!;
        assert.equal(other.costStack.affiliateFeeBrl, 0, channel);
      }
    }
  });
});

describe('V2.1 kit comparison', () => {
  it('keeps the 1-pack at the exact single-unit price and amortizes fixed fees across units', () => {
    const input = brInput({ sellingPriceBrl: 30 });
    const rows = computeKitComparison('shopee_br', input);
    assert.equal(rows.length, 3);
    assert.equal(rows[0]!.units, 1);
    assert.equal(rows[0]!.kitPriceBrl, 30);
    assert.equal(rows[1]!.kitPriceBrl, 60);
    assert.equal(rows[2]!.kitPriceBrl, 90);
    close(rows[0]!.fixedFeePerUnitBrl, 4.5);
    close(rows[1]!.fixedFeePerUnitBrl, 2.25);
    assert.ok(rows[1]!.lastMilePerUnitBrl < rows[0]!.lastMilePerUnitBrl);
    assert.ok(rows[1]!.profitPerUnitBrl > rows[0]!.profitPerUnitBrl);
  });

  it('applies the bundle discount only to multi-packs, never to the 1-pack', () => {
    const input = brInput({ sellingPriceBrl: 49.9, channelFeeOptions: { mlFulfillment: 'full' } });
    const rows = computeKitComparison('mercadolivre', input, { bundleDiscountPct: 10 });
    assert.equal(rows[0]!.kitPriceBrl, 49.9);
    assert.equal(rows[1]!.kitPriceBrl, Math.round(49.9 * 2 * 0.9 * 100) / 100);
    assert.equal(rows[2]!.kitPriceBrl, Math.round(49.9 * 3 * 0.9 * 100) / 100);
    const undiscounted = computeKitComparison('mercadolivre', input, { bundleDiscountPct: 0 });
    assert.equal(undiscounted[1]!.kitPriceBrl, 99.8);
  });

  it('surfaces an in-dead-zone cliff when a multi-pack crosses the R$79 ML boundary', () => {
    const input = brInput({ sellingPriceBrl: 40, localCostBrl: 12, channelFeeOptions: { mlFulfillment: 'full' } });
    const rows = computeKitComparison('mercadolivre', input);
    assert.equal(rows[1]!.kitPriceBrl, 80);
    assert.ok(rows[1]!.cliffAlert, 'expected 2-pack at R$80 to sit in the ML dead zone');
    assert.equal(rows[1]!.cliffAlert!.cliffPriceBrl, 79);
    assert.equal(rows[0]!.cliffAlert, null);
  });

  it('scales goods cost per unit while keeping a single-order freight for the whole bundle', () => {
    const input = brInput({ sellingPriceBrl: 30, localCostBrl: 10, channelFeeOptions: { mlFulfillment: 'full' } });
    const rows = computeKitComparison('mercadolivre', input);
    const single = computeOrderEconomics('mercadolivre', input)!;
    assert.ok(rows[1]!.netProfitBrl > rows[0]!.netProfitBrl);
    // goods cost doubles, but the Envios freight is paid once per order, not per unit.
    close(rows[1]!.lastMilePerUnitBrl, single.costStack.lastMileBrl / 2, 1e-6);
  });

  it('supports custom quantities and rejects invalid ones', () => {
    const input = brInput({ sellingPriceBrl: 30 });
    const rows = computeKitComparison('shopee_br', input, { quantities: [1, 4, 0, Number.NaN] });
    assert.deepEqual(rows.map(r => r.units), [1, 4]);
  });
});

describe('V2.1 pro tax and capital cost', () => {
  it('publishes six Simples Anexo I brackets with the calibrated effective rates', () => {
    const keys = Object.keys(SIMPLES_ANEXO_I_BRACKETS);
    assert.equal(keys.length, 6);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_1.effectiveRatePct, 4);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_2.effectiveRatePct, 5.5);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_3.effectiveRatePct, 7.8);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_4.effectiveRatePct, 9.5);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_5.effectiveRatePct, 12.5);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_6.effectiveRatePct, 16.5);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_1.upToAnnualRevenueBrl, 180_000);
    assert.equal(SIMPLES_ANEXO_I_BRACKETS.faixa_6.upToAnnualRevenueBrl, 4_800_000);
  });

  const lucroRealInput = (overrides: Record<string, unknown> = {}) => brInput({
    sellingPriceBrl: 100,
    baseLastMileBrl: 6,
    localCostBrl: 12,
    returnRatePct: 0,
    channelFeeOptions: { amazonFulfillment: 'self' },
    tax: { kind: 'local_lucro_real', originUf: 'SP', destUf: 'SP', goodsOrigin: 'domestic' },
    ...overrides,
  });

  it('computes Lucro Real non-cumulative PIS/COFINS with goods credit and IRPJ/CSLL on positive profit', () => {
    const result = computeOrderEconomics('amazon_br', lucroRealInput())!;
    const tax = result.taxBreakdown;
    assert.equal(tax.kind, 'local_lucro_real');
    if (tax.kind !== 'local_lucro_real') return;
    close(tax.pisCofinsGrossBrl, 9.25);
    close(tax.pisCofinsCreditBrl, 12 * 0.0925);
    close(tax.pisCofinsBrl, 9.25 - 12 * 0.0925);
    // Amazon professional self: 14% commission, no fixed fee; freight is the seller's R$6.
    close(result.costStack.platformFeeBrl, 14);
    close(result.costStack.goodsBrl + result.costStack.lastMileBrl + result.costStack.platformFeeBrl, 32);
    close(tax.preIncomeTaxProfitBrl, 100 - 32 - tax.pisCofinsBrl);
    close(tax.irpjCsllBrl, (100 - 32 - tax.pisCofinsBrl) * 0.24);
    close(result.netProfitBrl, 100 - 32 - tax.sellerTaxBrl);
    // exact accounting identity
    close(result.totalCostBrl + result.netProfitBrl, 100);
  });

  it('drops the PIS/COFINS credit when pisCofinsCreditOnGoods is false', () => {
    const withCredit = computeOrderEconomics('amazon_br', lucroRealInput())!;
    const without = computeOrderEconomics('amazon_br', {
      ...lucroRealInput(),
      tax: { kind: 'local_lucro_real' as const, originUf: 'SP' as const, destUf: 'SP' as const, pisCofinsCreditOnGoods: false },
    })!;
    const taxWith = withCredit.taxBreakdown.kind === 'local_lucro_real' ? withCredit.taxBreakdown : null;
    const taxWithout = without.taxBreakdown.kind === 'local_lucro_real' ? without.taxBreakdown : null;
    assert.ok(taxWith && taxWithout);
    close(taxWithout.pisCofinsCreditBrl, 0);
    close(taxWithout.pisCofinsBrl, 9.25);
    assert.ok(without.netProfitBrl < withCredit.netProfitBrl);
  });

  it('never charges IRPJ/CSLL on a loss-making order but keeps break-even solvable and monotonic', () => {
    const result = computeOrderEconomics('amazon_br', lucroRealInput({ sellingPriceBrl: 20 }))!;
    const tax = result.taxBreakdown;
    assert.equal(tax.kind, 'local_lucro_real');
    if (tax.kind !== 'local_lucro_real') return;
    assert.ok(tax.preIncomeTaxProfitBrl < 0);
    close(tax.irpjCsllBrl, 0);
    assert.ok(result.netProfitBrl < 0);
    const profitable = computeOrderEconomics('amazon_br', lucroRealInput())!;
    assert.ok(profitable.breakEvenPriceBrl !== null && profitable.breakEvenPriceBrl > 20 && profitable.breakEvenPriceBrl < 100);
    const atBreakEven = computeOrderEconomics('amazon_br', { ...lucroRealInput(), sellingPriceBrl: profitable.breakEvenPriceBrl! })!;
    assert.ok(Math.abs(atBreakEven.netProfitBrl) < 0.02, `break-even residual ${atBreakEven.netProfitBrl}`);
  });

  it('adds ICMS-ST on realized revenue inside seller tax for every local regime', () => {
    const simples = computeOrderEconomics('shopee_br', brInput({ icmsStPct: 10, returnRatePct: 0 }))!;
    const base = computeOrderEconomics('shopee_br', brInput({ returnRatePct: 0 }))!;
    close(simples.taxBreakdown.icmsStBrl, 10);
    close(simples.sellerTaxBrl - base.sellerTaxBrl, 10);
    close(simples.costStack.taxBrl, simples.sellerTaxBrl);
    const presumido = computeOrderEconomics('shopee_br', {
      ...brInput({ icmsStPct: 10, returnRatePct: 0 }),
      tax: { kind: 'local_lucro_presumido', destUf: 'SP' },
    })!;
    close(presumido.taxBreakdown.icmsStBrl, 10);
  });

  it('books capital cost on goods plus first mile and preserves the accounting identity', () => {
    const br = computeOrderEconomics('amazon_br', { ...lucroRealInput({ capitalCostPct: 10 }), tax: { kind: 'local_simples' as const, simplesRatePct: 6 } })!;
    close(br.costStack.capitalCostBrl, 1.2);
    close(br.totalCostBrl + br.netProfitBrl, br.sellingPriceBrl);
    const cn = computeOrderEconomics('shopee_br', cnInput({ capitalCostPct: 10 }))!;
    close(cn.costStack.capitalCostBrl, (10 * 0.8 + 5 * 0.8) * 0.1);
    close(cn.totalCostBrl + cn.netProfitBrl, cn.sellingPriceBrl);
    const zero = computeOrderEconomics('shopee_br', cnInput())!;
    close(zero.costStack.capitalCostBrl, 0);
  });

  it('capital cost is an input-level cost, not a percentage of revenue', () => {
    const lowPrice = computeOrderEconomics('shopee_br', cnInput({ capitalCostPct: 10, sellingPriceBrl: 100 }))!;
    const highPrice = computeOrderEconomics('shopee_br', cnInput({ capitalCostPct: 10, sellingPriceBrl: 200 }))!;
    close(lowPrice.costStack.capitalCostBrl, highPrice.costStack.capitalCostBrl);
  });
});

describe('percentileInBand', () => {
  const band = { sampleCount: 25, minBrl: 11.83, p25Brl: 61.99, medianBrl: 69.9, p75Brl: 101.9, maxBrl: 752.42 };

  it('hits the published quantiles exactly and interpolates between them', () => {
    assert.equal(percentileInBand(band, 69.9), 50);
    assert.equal(percentileInBand(band, 61.99), 25);
    close(percentileInBand(band, (69.9 + 101.9) / 2), 62.5);
  });

  it('clamps outside the band and handles a one-price band', () => {
    assert.equal(percentileInBand(band, 5), 0);
    assert.equal(percentileInBand(band, 900), 100);
    const single = { sampleCount: 1, minBrl: 17.9, p25Brl: 17.9, medianBrl: 17.9, p75Brl: 17.9, maxBrl: 17.9 };
    assert.equal(percentileInBand(single, 17.9), 50);
    assert.equal(percentileInBand(single, 10), 0);
    assert.equal(percentileInBand(single, 20), 100);
  });
});
