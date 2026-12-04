import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildBrazilReferenceSnapshot } from '../../../../packages/market-intel/publish/brazil-reference.ts';
import type { BrazilStateFreightReferenceRow, BrazilUfCode } from '../data/contract.ts';
import { initialState, type SimState } from '../pages/simulator/model.ts';
import {
  AD_EXCLUSION_MARGIN_PCT,
  WAREHOUSE_ORIGINS,
  computeCepProfit,
  computeGeoProfitMap,
  estimateStateLogistics,
  formatAdExclusionList,
  type GeoProfitSummary,
} from './geoProfit.ts';

const snapshot = buildBrazilReferenceSnapshot('2026-12-04', '2026-12-04T00:00:00.000Z');
const STATE_ROWS = snapshot.stateFreight;

const baseState: SimState = {
  ...initialState('br_local'),
  channel: 'amazon_br',
  sellingPriceBrl: 79.9,
  localCostBrl: 42,
  lastMileBrl: 6,
  returnRatePct: 5,
  taxKind: 'local_lucro_presumido',
  goodsOrigin: 'domestic',
  originUf: 'SP',
  destUf: 'SP',
  acosPct: 0,
  affiliateCommissionPct: 0,
  amazonFulfillment: 'self',
  reverseShippingCostBrl: 0,
};

function stateRow(uf: BrazilUfCode): BrazilStateFreightReferenceRow {
  const row = STATE_ROWS.find(candidate => candidate.stateCode === uf);
  assert.ok(row, `missing freight reference row for ${uf}`);
  return row as BrazilStateFreightReferenceRow;
}

function map(originUf: (typeof WAREHOUSE_ORIGINS)[number], simState: SimState = baseState): GeoProfitSummary {
  return computeGeoProfitMap({
    originUf,
    stateFreightRows: STATE_ROWS,
    simState,
    fx: null,
    usdBrl: null,
  });
}

function close(actual: number | null, expected: number, epsilon = 1e-6): void {
  assert.ok(actual !== null, 'expected a number, got null');
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} !== ${expected}`);
}

describe('estimateStateLogistics', () => {
  it('uses the published SP reference row verbatim', () => {
    const rj = stateRow('RJ');
    const estimate = estimateStateLogistics('SP', rj);

    assert.equal(estimate.freightMultiplier, rj.relativeFreightMultiplier);
    assert.equal(estimate.transitDaysMin, rj.typicalTransitDaysMin);
    assert.equal(estimate.transitDaysMax, rj.typicalTransitDaysMax);
  });

  it('charges 1.0x and 1-2 days inside the warehouse state for every hub', () => {
    for (const origin of WAREHOUSE_ORIGINS) {
      const estimate = estimateStateLogistics(origin, stateRow(origin));
      assert.deepEqual(estimate, { freightMultiplier: 1, transitDaysMin: 1, transitDaysMax: 2 }, origin);
    }
  });

  it('keeps SC/PR on the cheap Sul corridor and prices Sudeste at 1.25x', () => {
    assert.deepEqual(estimateStateLogistics('SC', stateRow('RS')), {
      freightMultiplier: 1.1,
      transitDaysMin: 1,
      transitDaysMax: 3,
    });
    assert.deepEqual(estimateStateLogistics('PR', stateRow('SC')), {
      freightMultiplier: 1.1,
      transitDaysMin: 1,
      transitDaysMax: 3,
    });

    const spFromSc = estimateStateLogistics('SC', stateRow('SP'));
    assert.equal(spFromSc.freightMultiplier, 1.25);
    assert.ok(spFromSc.freightMultiplier >= 1.2 && spFromSc.freightMultiplier <= 1.3);
  });

  it('gives MG a discount toward ES/GO/DF/BA and a premium toward the South', () => {
    const es = stateRow('ES');
    const esFromMg = estimateStateLogistics('MG', es);
    assert.equal(esFromMg.freightMultiplier, 1.13);
    assert.ok(esFromMg.freightMultiplier < es.relativeFreightMultiplier);
    assert.equal(esFromMg.transitDaysMin, Math.max(1, es.typicalTransitDaysMin - 1));

    const rs = stateRow('RS');
    assert.equal(estimateStateLogistics('MG', rs).freightMultiplier, Math.round((rs.relativeFreightMultiplier + 0.1) * 100) / 100);
    assert.equal(estimateStateLogistics('MG', stateRow('AM')).freightMultiplier, 2.55);
  });

  it('always clamps to at least 1.0x with a valid transit window', () => {
    for (const origin of WAREHOUSE_ORIGINS) {
      for (const row of STATE_ROWS) {
        const estimate = estimateStateLogistics(origin, row);
        assert.ok(estimate.freightMultiplier >= 1, `${origin} -> ${row.stateCode}`);
        assert.ok(estimate.transitDaysMin >= 1, `${origin} -> ${row.stateCode}`);
        assert.ok(estimate.transitDaysMax >= estimate.transitDaysMin, `${origin} -> ${row.stateCode}`);
      }
    }
  });
});

describe('computeGeoProfitMap', () => {
  it('evaluates all 27 states and makes the origin state the best market', () => {
    for (const origin of WAREHOUSE_ORIGINS) {
      const summary = map(origin);
      assert.equal(summary.rows.length, 27, origin);

      const own = summary.rows.find(row => row.stateCode === origin);
      assert.ok(own, origin);
      assert.equal(own.freightMultiplier, 1);
      assert.equal(own.difalPct, 0);
      assert.equal(own.transitDaysMin, 1);
      assert.equal(own.transitDaysMax, 2);

      assert.equal(summary.bestState?.stateCode, origin, origin);
      assert.equal(summary.rows.length, summary.profitableCount + summary.lossCount);
      assert.equal(summary.excludedStates.length, summary.lossCount + summary.riskCount);
    }
  });

  it('moves intrastate freight, DIFAL and the profit ranking when the warehouse changes', () => {
    const fromSp = map('SP');
    const fromSc = map('SC');
    const fromMg = map('MG');
    const fromPr = map('PR');

    assert.equal(fromSp.bestState?.stateCode, 'SP');
    assert.equal(fromSc.bestState?.stateCode, 'SC');
    assert.equal(fromMg.bestState?.stateCode, 'MG');
    assert.equal(fromPr.bestState?.stateCode, 'PR');

    const spFromSp = fromSp.rows.find(row => row.stateCode === 'SP')!;
    const spFromSc = fromSc.rows.find(row => row.stateCode === 'SP')!;
    assert.equal(spFromSp.freightMultiplier, 1);
    assert.equal(spFromSc.freightMultiplier, 1.25);
    assert.equal(spFromSp.difalPct, 0);
    assert.equal(spFromSc.difalPct, 6);
    assert.ok(spFromSc.netProfitBrl < spFromSp.netProfitBrl);

    const rjFromSp = fromSp.rows.find(row => row.stateCode === 'RJ')!;
    const rjFromMg = fromMg.rows.find(row => row.stateCode === 'RJ')!;
    assert.equal(rjFromSp.freightMultiplier, 1.15);
    assert.equal(rjFromMg.freightMultiplier, 1.15);
    assert.equal(rjFromSp.difalPct, 8);
    assert.equal(rjFromMg.difalPct, 8);
  });

  it('makes imported goods (4% interstate) visibly less profitable than domestic goods', () => {
    const domestic = map('SP', { ...baseState, goodsOrigin: 'domestic' });
    const imported = map('SP', { ...baseState, goodsOrigin: 'imported' });

    const rjDomestic = domestic.rows.find(row => row.stateCode === 'RJ')!;
    const rjImported = imported.rows.find(row => row.stateCode === 'RJ')!;
    assert.equal(rjDomestic.interstateIcmsPct, 12);
    assert.equal(rjImported.interstateIcmsPct, 4);
    assert.equal(rjDomestic.difalPct, 8);
    assert.equal(rjImported.difalPct, 16);
    assert.ok(rjImported.netProfitBrl < rjDomestic.netProfitBrl);

    const amDomestic = domestic.rows.find(row => row.stateCode === 'AM')!;
    const amImported = imported.rows.find(row => row.stateCode === 'AM')!;
    assert.equal(amDomestic.interstateIcmsPct, 7);
    assert.equal(amImported.interstateIcmsPct, 4);
    assert.equal(amDomestic.difalPct, 13);
    assert.equal(amImported.difalPct, 16);

    assert.ok(imported.excludedStates.length > domestic.excludedStates.length);
    assert.ok(domestic.excludedStates.length > 0);
  });

  it('classifies loss below zero and risk below the 5% ad-exclusion margin', () => {
    const summary = map('SP');
    const loss = summary.rows.find(row => row.stateCode === 'RR')!;
    const risk = summary.rows.find(row => row.stateCode === 'ES')!;
    const healthy = summary.rows.find(row => row.stateCode === 'SP')!;

    assert.equal(loss.health, 'loss');
    assert.ok(loss.netProfitBrl <= 0);
    assert.equal(risk.health, 'risk');
    assert.ok(risk.netProfitBrl > 0 && (risk.netMarginPct ?? 0) < AD_EXCLUSION_MARGIN_PCT);
    assert.equal(healthy.health, 'healthy');
    assert.ok((healthy.netMarginPct ?? 0) >= AD_EXCLUSION_MARGIN_PCT);
    assert.equal(healthy.adExcludeRecommended, false);
    assert.equal(loss.adExcludeRecommended, true);
    assert.equal(summary.worstState?.stateCode, 'RR');
    assert.ok(summary.avgNetProfitBrl > summary.worstState!.netProfitBrl);
  });

  it('uses stateNames when the caller supplies a localized name map', () => {
    const summary = computeGeoProfitMap({
      originUf: 'SP',
      stateFreightRows: STATE_ROWS,
      stateNames: new Map([['SP', '圣保罗州']]),
      simState: baseState,
      fx: null,
      usdBrl: null,
    });
    assert.equal(summary.rows.find(row => row.stateCode === 'SP')?.stateName, '圣保罗州');
    assert.equal(summary.rows.find(row => row.stateCode === 'RJ')?.stateName, 'Rio de Janeiro');
  });
});

describe('formatAdExclusionList', () => {
  const summary = map('SP');

  it('lists every excluded state with its name and UF in Chinese', () => {
    const text = formatAdExclusionList(summary.excludedStates, 'zh-CN');
    assert.ok(text.includes('TikTok Ads / Meta Ads'));
    assert.ok(text.includes('广告地域排除清单'));
    for (const row of summary.excludedStates) {
      assert.ok(text.includes(`${row.stateName} (${row.stateCode})`), row.stateCode);
    }
    assert.ok(text.includes('亏损'));
    assert.ok(text.includes('薄利风险'));
  });

  it('lists every excluded state with its name and UF in Portuguese', () => {
    const text = formatAdExclusionList(summary.excludedStates, 'pt-BR');
    assert.ok(text.includes('TikTok Ads / Meta Ads'));
    assert.ok(text.includes('Exclusão geográfica'));
    for (const row of summary.excludedStates) {
      assert.ok(text.includes(`${row.stateName} (${row.stateCode})`), row.stateCode);
    }
    assert.ok(text.includes('perda'));
    assert.ok(text.includes('margem fina'));
    assert.ok(text.includes('R$'));
  });

  it('says every state is safe when nothing needs excluding', () => {
    assert.ok(formatAdExclusionList([], 'zh-CN').includes('均可投放'));
    assert.ok(formatAdExclusionList([], 'pt-BR').includes('Nenhum estado'));
  });
});

describe('computeCepProfit', () => {
  it('returns exact freight, transit, DIFAL and profit for SP, RJ and AM', () => {
    const sp = computeCepProfit('SP', 'SP', STATE_ROWS, baseState, null, null);
    assert.ok(sp);
    assert.equal(sp.estimatedFreightBrl, 6);
    assert.equal(sp.transitDaysMin, 1);
    assert.equal(sp.transitDaysMax, 2);
    assert.equal(sp.difalPct, 0);
    assert.equal(sp.interstateIcmsPct, null);
    close(sp.netProfitBrl, 12.7771335);
    close(sp.netMarginPct, 15.9914061);
    assert.equal(sp.health, 'healthy');

    const rj = computeCepProfit('RJ', 'SP', STATE_ROWS, baseState, null, null);
    assert.ok(rj);
    assert.equal(rj.estimatedFreightBrl, 6.9);
    assert.equal(rj.transitDaysMin, 2);
    assert.equal(rj.transitDaysMax, 3);
    assert.equal(rj.difalPct, 8);
    assert.equal(rj.interstateIcmsPct, 12);
    close(rj.netProfitBrl, 5.8047335);
    close(rj.netMarginPct, 7.2649981);
    assert.equal(rj.health, 'healthy');

    const am = computeCepProfit('AM', 'SP', STATE_ROWS, baseState, null, null);
    assert.ok(am);
    assert.equal(am.estimatedFreightBrl, 14.7);
    assert.equal(am.transitDaysMin, 8);
    assert.equal(am.transitDaysMax, 15);
    assert.equal(am.difalPct, 13);
    assert.equal(am.interstateIcmsPct, 7);
    close(am.netProfitBrl, -5.7905165);
    assert.equal(am.health, 'loss');
  });

  it('recomputes freight and DIFAL from a non-SP warehouse', () => {
    const spFromSc = computeCepProfit('SP', 'SC', STATE_ROWS, baseState, null, null);
    assert.ok(spFromSc);
    assert.equal(spFromSc.estimatedFreightBrl, 7.5);
    assert.equal(spFromSc.transitDaysMin, 2);
    assert.equal(spFromSc.transitDaysMax, 3);
    assert.equal(spFromSc.difalPct, 6);
    assert.equal(spFromSc.interstateIcmsPct, 12);
    close(spFromSc.netProfitBrl, 6.7228335);
  });

  it('returns null for an unknown UF', () => {
    assert.equal(computeCepProfit('XX' as BrazilUfCode, 'SP', STATE_ROWS, baseState, null, null), null);
  });
});

describe('platform fulfillment mutual exclusion on the geo map', () => {
  it('Amazon FBA freight replaces the corridor freight instead of scaling with it', () => {
    const fbaState: SimState = { ...baseState, amazonFulfillment: 'fba' };
    const fba = map('SP', fbaState);
    const self = map('SP', baseState);
    const spFba = fba.rows.find(r => r.stateCode === 'SP')!;
    const amFba = fba.rows.find(r => r.stateCode === 'AM')!;
    // FBA freight is the flat platform rate in every state: corridor multipliers must not scale it.
    assert.equal(spFba.estimatedFreightBrl, amFba.estimatedFreightBrl);
    const spSelf = self.rows.find(r => r.stateCode === 'SP')!;
    const amSelf = self.rows.find(r => r.stateCode === 'AM')!;
    assert.ok(amSelf.estimatedFreightBrl > spSelf.estimatedFreightBrl);
    assert.notEqual(spFba.estimatedFreightBrl, spSelf.estimatedFreightBrl);
  });

  it('Mercado Livre Full at ≥R$79 charges the surcharge once, never plus corridor freight', () => {
    const mlState: SimState = {
      ...baseState,
      channel: 'mercadolivre',
      sellingPriceBrl: 99.9,
    };
    const result = map('SP', mlState);
    const sp = result.rows.find(r => r.stateCode === 'SP')!;
    const am = result.rows.find(r => r.stateCode === 'AM')!;
    // 300g–500g surcharge is R$18.90 flat in every state: no corridor multiplication, no addition.
    assert.equal(sp.estimatedFreightBrl, 18.9);
    assert.equal(am.estimatedFreightBrl, 18.9);
  });

  it('difal is computed for Lucro Real exactly as for Lucro Presumido', () => {
    const realState: SimState = { ...baseState, taxKind: 'local_lucro_real' as const };
    const presumido = map('SP', baseState);
    const real = map('SP', realState);
    for (const uf of ['RJ', 'AM', 'BA'] as const) {
      const a = presumido.rows.find(r => r.stateCode === uf)!;
      const b = real.rows.find(r => r.stateCode === uf)!;
      assert.equal(b.difalPct, a.difalPct, uf);
    }
  });
});
