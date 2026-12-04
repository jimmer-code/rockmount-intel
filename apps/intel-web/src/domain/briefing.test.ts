import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BriefingFact, FactorDefinition, OpportunityBoardEntry, OpportunityFactorBreakdown } from '../data/contract.ts';
import { factValue } from './facts.ts';
import { coverage, recomputeComposite, weightedFactors } from './opportunity.ts';

describe('recomputeComposite', () => {
  // Real breakdown for "Casa e vestuário" in the 2026-12-04 snapshot (published composite 1.4474333).
  const cell = (present: boolean, weight: number, zscore: number | null, contribution: number): OpportunityFactorBreakdown => ({
    present, weight, zscore, contribution, rawValue: null, rankPct: null,
  });
  const breakdown = {
    F_tiktok_velocity: cell(true, 0.35, 1.3761, 0.481635),
    F_cross_platform_gap: cell(true, 0.25, 1.5473, 0.386825),
    F_import_supply_wave: cell(false, 0.2, null, 0),
    F_price_premium: cell(false, 0.1, null, 0),
    F_anvisa_compliance_density: cell(false, 0.1, null, 0),
    F_reclame_risk: cell(false, -0.15, null, 0),
  };

  it('re-normalises contributions over present weights, reproducing the published composite', () => {
    assert.ok(Math.abs(recomputeComposite(breakdown)! - 1.4474333333) < 1e-6);
  });

  it('returns null when no factor is present', () => {
    assert.equal(recomputeComposite({ F_price_premium: cell(false, 0.1, null, 0) }), null);
  });
});

describe('factValue', () => {
  const fact = (formatted: string, unit: string): BriefingFact => ({
    factId: 'F01', category: 'test', label: 'x', value: 0, formatted, unit, source: 'bcb_macro', period: '2026-12-03',
  });

  it('puts the currency symbol in front of money and leaves self-describing values alone', () => {
    assert.equal(factValue(fact('510', 'BRL')), 'R$ 510');
    assert.equal(factValue(fact('75.28亿', 'USD_FOB')), 'US$ 75.28亿');
    assert.equal(factValue(fact('9.31%', '%')), '9.31%');
    assert.equal(factValue(fact('13.75%', '% a.a.')), '13.75%');
    assert.equal(factValue(fact('30', 'day')), '30 天');
    assert.equal(factValue(fact('0.841981', 'BRL_per_CNY')), '0.841981');
  });
});

describe('weightedFactors', () => {
  const def = (factorName: string, weight: number | null): FactorDefinition => ({
    factorName, titleZh: factorName, category: 'demand', direction: 1, weight, descriptionZh: '',
  });
  const cell = (present: boolean, weight: number) => ({ present, weight, zscore: present ? 1 : null, contribution: 0, rawValue: null, rankPct: null });
  // The 2026-12-04 snapshot publishes ANVISA at +0.10 while the engine scores it at 0.
  const definitions = [def('F_price_premium', 0.1), def('F_anvisa_compliance_density', 0.1), def('F_tiktok_velocity', 0.35), def('F_geo_income_index', null), def('F_composite_opportunity', null)];
  const board: OpportunityBoardEntry[] = [{
    conceptKey: 'sunscreen', label: 'Protetor solar', labelZh: '防晒护理', compositeScore: -0.156, zscore: null, rankPct: null, presentFactorCount: 1,
    breakdown: { F_tiktok_velocity: cell(false, 0.35), F_price_premium: cell(true, 0.1), F_anvisa_compliance_density: cell(true, 0) },
  }];

  it('takes the weight the engine scored with and drops factors that do not move the composite', () => {
    assert.deepEqual(weightedFactors(definitions, board).map(f => [f.factorName, f.weight]), [['F_tiktok_velocity', 0.35], ['F_price_premium', 0.1]]);
  });

  it('counts coverage over the weighted factors only', () => {
    assert.deepEqual(coverage(board[0]!, weightedFactors(definitions, board)), { present: 1, total: 2 });
  });
});
