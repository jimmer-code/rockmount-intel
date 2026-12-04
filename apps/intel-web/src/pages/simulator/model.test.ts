import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeOrderEconomics, detectPriceCliffs, type FxBasis } from '../../domain/unitEconomics.ts';
import { buildOrderInput, PRESETS, switchMode, TAX_KINDS } from './model.ts';

const fx: FxBasis = { kind: 'published', cnyBrl: 0.8 };
const usdBrl = 5.6;

describe('simulator presets', () => {
  it('every preset produces a priced order on its own channel', () => {
    for (const presets of Object.values(PRESETS)) {
      for (const state of presets) {
        const input = buildOrderInput(state, fx, usdBrl);
        assert.ok(input, state.preset!);
        const result = computeOrderEconomics(state.channel, input);
        assert.ok(result, state.preset!);
        assert.equal(result.sellingPriceBrl, state.sellingPriceBrl);
        assert.equal(result.sellerMode, state.mode);
      }
    }
  });

  it('BR presets never offer Remessa Conforme', () => {
    for (const state of PRESETS.br_local) assert.ok(TAX_KINDS.br_local.includes(state.taxKind));
    assert.ok(!TAX_KINDS.br_local.includes('remessa_conforme'));
  });

  it('the ML R$79 preset lands in the free-shipping dead zone and recommends R$78.90', () => {
    const state = PRESETS.br_local.find(p => p.preset === 'br_ml_79')!;
    const input = buildOrderInput(state, null, null)!;
    const dead = detectPriceCliffs('mercadolivre', input).filter(a => a.severity === 'in_dead_zone');
    assert.equal(dead.length, 1);
    assert.equal(dead[0]!.cliffPriceBrl, 79);
    assert.equal(dead[0]!.recommendedPriceBrl, 78.9);
    assert.ok(dead[0]!.profitDeltaBrl > 0);
  });
});

describe('switchMode', () => {
  it('carries the landed RMB cost into a local BRL cost and drops Remessa for a CNPJ', () => {
    const cn = { ...PRESETS.cn_crossborder[0]!, taxKind: 'remessa_conforme' as const, simplesRatePct: 9 };
    const br = switchMode(cn, 'br_local', 0.8);
    assert.equal(br.mode, 'br_local');
    assert.equal(br.localCostBrl, (12 + 6) * 0.8);
    assert.equal(br.taxKind, 'local_simples');
    assert.equal(br.simplesRatePct, 6);
    assert.equal(br.preset, null);
    assert.ok(computeOrderEconomics(br.channel, buildOrderInput(br, null, null)!));
  });

  it('converts a local BRL cost back to RMB and leaves the same mode untouched', () => {
    const br = PRESETS.br_local[0]!;
    assert.equal(switchMode(br, 'br_local', 0.8), br);
    const cn = switchMode(br, 'cn_crossborder', 0.8);
    assert.equal(cn.purchaseCostRmb, 20);
    assert.equal(cn.firstMileRmb, 0);
  });

  it('cross-border needs an exchange rate, Remessa also needs USD/BRL', () => {
    const cn = PRESETS.cn_crossborder[0]!;
    assert.equal(buildOrderInput(cn, null, usdBrl), null);
    assert.equal(buildOrderInput({ ...cn, taxKind: 'remessa_conforme' }, fx, null), null);
    assert.ok(buildOrderInput({ ...cn, taxKind: 'remessa_conforme' }, fx, usdBrl));
  });
});
