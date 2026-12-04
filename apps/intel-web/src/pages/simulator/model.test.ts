import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeOrderEconomics, DEFAULT_REVERSE_SHIPPING_BRL, detectPriceCliffs, type FxBasis } from '../../domain/unitEconomics.ts';
import { buildOrderInput, initialState, PRESETS, switchMode, TAX_KINDS } from './model.ts';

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

describe('V2.1 simulator defaults and wiring', () => {
  it('defaults reverse shipping to the conservative R$10 and honors a manual zero override', () => {
    assert.equal(DEFAULT_REVERSE_SHIPPING_BRL, 10);
    for (const mode of ['cn_crossborder', 'br_local'] as const) {
      assert.equal(initialState(mode).reverseShippingCostBrl, 10);
    }
    const state = { ...initialState('br_local'), reverseShippingCostBrl: 0 };
    const input = buildOrderInput(state, null, null)!;
    assert.equal(input.reverseShippingCostBrl, 0);
  });

  it('defaults TikTok affiliate commission to the public-creator 12% tier', () => {
    for (const mode of ['cn_crossborder', 'br_local'] as const) {
      assert.equal(initialState(mode).affiliateCommissionPct, 12);
    }
    for (const state of [...PRESETS.cn_crossborder, ...PRESETS.br_local]) {
      if (state.channel === 'tiktok_shop_br') assert.equal(state.affiliateCommissionPct, 12, state.preset!);
    }
  });

  it('passes amazon fulfillment, weight tier, ICMS-ST and capital cost into the engine input', () => {
    const state = {
      ...initialState('br_local'),
      channel: 'amazon_br' as const,
      amazonFulfillment: 'dba' as const,
      amazonWeightTier: '500g_to_1kg' as const,
      icmsStPct: 4,
      capitalCostPct: 8,
    };
    const input = buildOrderInput(state, null, null)!;
    assert.equal(input.channelFeeOptions?.amazonFulfillment, 'dba');
    assert.equal(input.channelFeeOptions?.amazonWeightTier, '500g_to_1kg');
    assert.equal(input.icmsStPct, 4);
    assert.equal(input.capitalCostPct, 8);
    const result = computeOrderEconomics('amazon_br', input)!;
    assert.equal(result.platformFee.usesPlatformFulfillmentFreight, true);
    assert.ok(result.costStack.capitalCostBrl > 0);
  });

  it('activates Lucro Real from the folded pro panel state without breaking the tax union', () => {
    const state = { ...initialState('br_local'), taxKind: 'local_lucro_real' as const };
    const input = buildOrderInput(state, null, null)!;
    const result = computeOrderEconomics(state.channel, input)!;
    assert.equal(result.taxBreakdown.kind, 'local_lucro_real');
  });

  it('keeps local_lucro_real out of the main tax pills but representable in state', () => {
    assert.ok(!TAX_KINDS.br_local.includes('local_lucro_real'));
    assert.ok(!TAX_KINDS.cn_crossborder.includes('local_lucro_real'));
  });

  it('syncs the simples bracket selector into the simples rate the engine receives', () => {
    const state = { ...initialState('br_local'), simplesBracket: 'faixa_3' as const, simplesRatePct: 7.8 };
    const input = buildOrderInput(state, null, null)!;
    const result = computeOrderEconomics(state.channel, input)!;
    assert.equal(result.taxBreakdown.kind, 'local_simples');
    if (result.taxBreakdown.kind === 'local_simples') assert.equal(result.taxBreakdown.simplesRatePct, 7.8);
  });
});
