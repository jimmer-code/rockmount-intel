import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeUnitEconomics, cnyToBrl, type UnitEconomicsInput } from './unitEconomics.ts';
import { percentileInBand } from './priceBand.ts';

const base: UnitEconomicsInput = {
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

const close = (actual: number | null, expected: number) => {
  assert.ok(actual !== null, 'expected a number, got null');
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} !== ${expected}`);
};

describe('computeUnitEconomics', () => {
  it('derives CNY→BRL from BCB USD/BRL and a USD/CNY assumption when no cross rate is published', () => {
    close(cnyToBrl({ kind: 'derived', usdBrl: 5.6065, usdCny: 7.1 }), 5.6065 / 7.1);
    assert.equal(cnyToBrl({ kind: 'derived', usdBrl: 5.6, usdCny: 0 }), null);
    assert.equal(computeUnitEconomics({ ...base, fx: { kind: 'derived', usdBrl: 5.6, usdCny: 0 } }), null);
  });

  it('computes landed cost, profit, margins and break-even figures for a profitable order', () => {
    const r = computeUnitEconomics(base)!;
    // goods 8 + first mile 4 + last mile 6 = 18 landed; fees 20% of 50 = 10; profit 22.
    close(r.landedCostBrl, 18);
    close(r.netProfitBrl, 22);
    close(r.netMarginPct, 44);
    close(r.grossMarginPct, 64);
    close(r.breakEvenRoas, 50 / 22);
    close(r.maxCpaBrl, 22);
    close(r.breakEvenPriceBrl, 18 / 0.8);
    assert.equal(r.health, 'healthy');
  });

  it('charges duty on goods plus first mile, and loses returned revenue while fees apply to kept revenue', () => {
    const r = computeUnitEconomics({ ...base, dutyPct: 20, returnRatePct: 10 })!;
    close(r.stack.dutyBrl, 2.4);
    close(r.realizedRevenueBrl, 45);
    close(r.stack.feesBrl, 9);
    close(r.stack.returnsLossBrl, 5);
    close(r.netProfitBrl, 45 - 9 - 20.4);
  });

  it('charges a platform fixed fee per shipped order and folds it into the break-even price', () => {
    const r = computeUnitEconomics({ ...base, platformFixedFeeBrl: 4, returnRatePct: 10 })!;
    close(r.stack.feesBrl, 45 * 0.2 + 4);
    close(r.netProfitBrl, 45 - 13 - 18);
    close(r.breakEvenPriceBrl, (18 + 4) / (0.9 * 0.8));
    const atBreakEven = computeUnitEconomics({ ...base, platformFixedFeeBrl: 4, returnRatePct: 10, sellingPriceBrl: r.breakEvenPriceBrl! })!;
    close(atBreakEven.netProfitBrl, 0);
  });

  it('decomposes the selling price exactly into costs, fees, returns and profit', () => {
    const r = computeUnitEconomics({ ...base, dutyPct: 37, returnRatePct: 8, platformFixedFeeBrl: 4.5, sellingPriceBrl: 29.9 })!;
    const s = r.stack;
    close(s.goodsBrl + s.firstMileBrl + s.dutyBrl + s.lastMileBrl + s.feesBrl + s.returnsLossBrl + r.netProfitBrl, 29.9);
  });

  it('reports a loss with no break-even ROAS when the price cannot cover costs', () => {
    const r = computeUnitEconomics({ ...base, sellingPriceBrl: 15 })!;
    assert.ok(r.netProfitBrl < 0);
    assert.equal(r.breakEvenRoas, null);
    assert.equal(r.maxCpaBrl, null);
    assert.equal(r.health, 'loss');
  });

  it('flags a thin margin below 15%', () => {
    assert.equal(computeUnitEconomics({ ...base, sellingPriceBrl: 25 })!.health, 'thin');
  });

  it('has no break-even price when fees or returns consume all revenue', () => {
    assert.equal(computeUnitEconomics({ ...base, returnRatePct: 100 })!.breakEvenPriceBrl, null);
    assert.equal(computeUnitEconomics({ ...base, affiliateCommissionPct: 60, platformFeePct: 40 })!.breakEvenPriceBrl, null);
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
