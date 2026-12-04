import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  CatalogCreator,
  CategoryPriceBand,
  GeoStateRow,
  OpportunityBoardEntry,
  PrivateOverlayBundle,
} from './contract.ts';
import { adCreativesByVideo, mergeConcepts, mergeCreators, mergeGeoStates, overlayCoverage, simulatorPrefill } from './merge.ts';
import { emptyOverlayTemplate, parsePrivateOverlay } from './overlay.ts';

// Test-only tenant bundle. The public app never ships private rows.
function overlay(overrides: Partial<PrivateOverlayBundle> = {}): PrivateOverlayBundle {
  return {
    ...emptyOverlayTemplate('BR'),
    generatedAt: '2026-12-04T00:00:00Z',
    tenantLabel: 'test-tenant',
    period: { startDate: '2026-11-01', endDate: '2026-11-30', windowDays: 30, currency: 'BRL' },
    fxAnchor: { usdBrl: 5.6, cnyBrl: 0.84 },
    availableLenses: ['geo_profit', 'creator_credit', 'sku_economics', 'buyer_pain', 'ad_creative_economics'],
    geoProfit: [
      { stateCode: 'SP', channel: 'tiktok_shop_br', orderCount: 120, gmvBrl: 9000, netMarginPct: 18, returnRatePct: 4, avgShippingBrl: 11, roas: 3.2, adAction: 'scale', rtoRatePct: 2.5, icmsDifalPct: 0 },
      { stateCode: 'SP', ibgeCode: '3550308', orderCount: 80, gmvBrl: 6000, netMarginPct: 20, returnRatePct: 3, avgShippingBrl: 9, roas: 3.5, adAction: 'scale' },
      { stateCode: 'SP', cepPrefix: '01310', orderCount: 9, gmvBrl: 600, netMarginPct: 20, returnRatePct: 3, avgShippingBrl: 9, roas: 3.5, adAction: 'scale' },
      { stateCode: 'XX', orderCount: 1, gmvBrl: 10, netMarginPct: 1, returnRatePct: 0, avgShippingBrl: 5, roas: null, adAction: 'insufficient_data' },
    ],
    creatorCredit: [
      { creatorKey: 'creator:1', samplesSent: 4, videosPublished: 3, fulfillmentRatePct: 75, avgReplyHours: 6, netRoas: 2.1, creditTier: 'trusted' },
      { creatorKey: 'tenant-crm-77', creatorHandle: '@Gui.Santos', samplesSent: 2, videosPublished: 2, fulfillmentRatePct: 100, avgReplyHours: 3, netRoas: 4.4, creditTier: 'trusted', sparkAdsAuthorized: true },
    ],
    skuEconomics: [
      { conceptKey: 'sunscreen', productKey: 'product:fastmoss:1', sellerSku: 'SUN-50', landedCostRmb: 14, actualReturnRatePct: 6, actualCommissionPct: 12, netMarginPct: 21, stockDays: 30, paidRoas: 3.1, breakevenRoas: 2.2 },
      { conceptKey: 'sunscreen', landedCostRmb: 13, actualReturnRatePct: 5, actualCommissionPct: 11, netMarginPct: 22, stockDays: 28, affiliateCommissionPct: 10, platformFeePct: 8 },
      { conceptKey: 'hair_care', productKey: 'product:amazon_br:B1', landedCostRmb: 9, actualReturnRatePct: 3, actualCommissionPct: 15, netMarginPct: 25, stockDays: 12 },
    ],
    buyerPain: [
      { conceptKey: 'sunscreen', channel: 'tiktok_shop_br', topObjections: [{ label: 'textura', sharePct: 40 }], returnReasons: [], sampleCount: 52 },
      { conceptKey: 'sunscreen', channel: 'mercadolivre', topObjections: [{ label: 'preço', sharePct: 30 }], returnReasons: [], sampleCount: 18 },
    ],
    adCreatives: [
      { creativeId: 'cr-1', videoKey: 'video:1', spendBrl: 500, gmvBrl: 1800, roas: 3.6, ctrPct: 1.8, hook3sRatePct: 31, daysActive: 9, fatigueStatus: 'scaling' },
      { creativeId: 'cr-2', videoKey: 'video:1', spendBrl: 200, gmvBrl: 300, roas: 1.5, ctrPct: 0.9, hook3sRatePct: 18, daysActive: 21, fatigueStatus: 'fatiguing' },
      { creativeId: 'cr-3', videoKey: 'video:404', spendBrl: 50, gmvBrl: 0, roas: 0, ctrPct: 0.2, hook3sRatePct: 9, daysActive: 3, fatigueStatus: 'kill' },
    ],
    ...overrides,
  };
}

const state = (stateCode: string): GeoStateRow => ({
  stateCode,
  stateName: stateCode,
  macroRegion: 'Sudeste',
  municipalityCount: 1,
  population: 1,
  populationSharePct: 1,
  avgIncomeBrl: 1000,
  incomeRank: 1,
  tierCounts: { A: 0, B: 0, C: 1, D: 0, E: 0 },
  geoIncomeIndex: null,
  geoAddressablePool: null,
  topMunicipalities: [],
});

const creator = (creatorKey: string, creatorHandle: string | null = null): CatalogCreator => ({
  creatorKey, creatorHandle, name: creatorKey, category: null, rank: 1, followers: null, soldCount: null, gmv: null,
  efficiencyScore: null, efficiencyRankPct: null, url: null, snapshotDate: '2026-12-04',
});

const entry = (conceptKey: string): OpportunityBoardEntry => ({
  conceptKey, label: conceptKey, labelZh: conceptKey, compositeScore: 0, zscore: null, rankPct: null, presentFactorCount: 0, breakdown: {},
});

const band = (conceptKey: string): CategoryPriceBand => ({
  conceptKey, labelZh: conceptKey, sampleCount: 1, minBrl: 1, p25Brl: 1, medianBrl: 1, p75Brl: 1, maxBrl: 1, bySource: {},
});

describe('public mode', () => {
  it('leaves every private side null or empty without an overlay', () => {
    const geo = mergeGeoStates([state('SP'), state('RJ')], null);
    assert.deepEqual(geo.map(g => [g.join.stateCode, g.privateGeoProfit]), [['SP', null], ['RJ', null]]);
    assert.ok(mergeCreators({ 'creator:1': creator('creator:1') }, null).every(c => c.privateCreatorCredit === null));
    const concepts = mergeConcepts([entry('sunscreen')], [band('sunscreen')], null);
    assert.deepEqual(concepts, [{
      join: { conceptKey: 'sunscreen' },
      publicOpportunity: entry('sunscreen'),
      publicPriceBand: band('sunscreen'),
      privateSkuEconomics: null,
      privateSkuEconomicsList: [],
      privateBuyerPain: null,
      privateBuyerPainList: [],
    }]);
    assert.equal(simulatorPrefill('sunscreen', null), null);
    assert.equal(adCreativesByVideo(null).size, 0);
  });
});

describe('mergeGeoStates', () => {
  it('joins state-level rows by stateCode and surfaces private states the public snapshot lacks', () => {
    const merged = mergeGeoStates([state('SP'), state('RJ')], overlay());
    const sp = merged.find(m => m.join.stateCode === 'SP')!;
    assert.equal(sp.privateGeoProfit?.orderCount, 120, 'municipality- and CEP-level rows must not stand in for the state row');
    assert.equal(sp.privateGeoProfit?.rtoRatePct, 2.5);
    assert.equal(merged.find(m => m.join.stateCode === 'RJ')!.privateGeoProfit, null);
    const orphan = merged.find(m => m.join.stateCode === 'XX')!;
    assert.equal(orphan.publicState, null);
    assert.equal(orphan.privateGeoProfit?.adAction, 'insufficient_data');
  });

  it('ignores rows of a lens the tenant did not enable', () => {
    const merged = mergeGeoStates([state('SP')], overlay({ availableLenses: ['sku_economics'] }));
    assert.deepEqual(merged.map(m => m.privateGeoProfit), [null]);
  });
});

describe('mergeCreators', () => {
  it('joins by creatorKey, falls back to the normalised @handle, and keeps public creators without private rows', () => {
    const merged = mergeCreators(
      { 'creator:1': creator('creator:1'), 'creator:2': creator('creator:2', 'gui.santos'), 'creator:3': creator('creator:3') },
      overlay(),
    );
    assert.equal(merged.find(m => m.join.creatorKey === 'creator:1')!.privateCreatorCredit?.creditTier, 'trusted');
    assert.equal(merged.find(m => m.join.creatorKey === 'creator:2')!.privateCreatorCredit?.netRoas, 4.4);
    assert.equal(merged.find(m => m.join.creatorKey === 'creator:3')!.privateCreatorCredit, null);
    assert.equal(merged.length, 3, 'a handle-joined row must not also appear as an orphan');
  });
});

describe('mergeConcepts and simulatorPrefill', () => {
  it('prefers a concept-level SKU row, keeps every SKU and buyer-pain row in the 1:N lists', () => {
    const merged = mergeConcepts([entry('sunscreen'), entry('hair_care')], [band('sunscreen')], overlay());
    const sunscreen = merged.find(m => m.join.conceptKey === 'sunscreen')!;
    assert.deepEqual(sunscreen.join, { conceptKey: 'sunscreen' });
    assert.equal(sunscreen.privateSkuEconomics?.landedCostRmb, 13);
    assert.equal(sunscreen.privateSkuEconomicsList?.length, 2);
    assert.equal(sunscreen.privateBuyerPain?.sampleCount, 52);
    assert.deepEqual(sunscreen.privateBuyerPainList?.map(p => p.channel), ['tiktok_shop_br', 'mercadolivre']);
    const hair = merged.find(m => m.join.conceptKey === 'hair_care')!;
    assert.deepEqual(hair.join, { conceptKey: 'hair_care', productKey: 'product:amazon_br:B1' });
    assert.equal(hair.publicPriceBand, null);
  });

  it('prefills the simulator with measured SKU economics, preferring the v1.1 split commission fields', () => {
    assert.deepEqual(simulatorPrefill('sunscreen', overlay()), {
      purchaseCostRmb: 13,
      returnRatePct: 5,
      affiliateCommissionPct: 10,
      platformFeePct: 8,
      source: { tenantLabel: 'test-tenant', productKey: null, sellerSku: null },
    });
    assert.equal(simulatorPrefill('hair_care', overlay())?.affiliateCommissionPct, 15);
    assert.equal(simulatorPrefill('hair_care', overlay())?.platformFeePct, null);
    assert.equal(simulatorPrefill('oral_care', overlay()), null);
  });
});

describe('adCreativesByVideo', () => {
  it('groups creatives by the public videoKey they ran on', () => {
    const byVideo = adCreativesByVideo(overlay());
    assert.deepEqual(byVideo.get('video:1')?.map(c => c.creativeId), ['cr-1', 'cr-2']);
    assert.equal(adCreativesByVideo(overlay({ availableLenses: ['geo_profit'] })).size, 0);
  });
});

describe('overlayCoverage', () => {
  it('reports per-lens join coverage against public keys, all five lenses included', () => {
    const coverage = overlayCoverage(overlay(), {
      stateCodes: new Set(['SP']),
      creatorKeys: new Set(['creator:1']),
      creatorHandles: new Set(['gui.santos']),
      conceptKeys: new Set(['sunscreen']),
      videoKeys: new Set(['video:1']),
    });
    assert.deepEqual(coverage, [
      { lens: 'geo_profit', rows: 4, joined: 3 },
      { lens: 'creator_credit', rows: 2, joined: 2 },
      { lens: 'sku_economics', rows: 3, joined: 2 },
      { lens: 'buyer_pain', rows: 2, joined: 2 },
      { lens: 'ad_creative_economics', rows: 3, joined: 2 },
    ]);
  });
});

describe('parsePrivateOverlay', () => {
  it('accepts a well-formed v1.1 bundle, and one without the optional adCreatives', () => {
    assert.equal(parsePrivateOverlay(JSON.parse(JSON.stringify(overlay()))).ok, true);
    const { adCreatives: _, ...withoutCreatives } = overlay({ availableLenses: ['geo_profit'] });
    assert.equal(parsePrivateOverlay(withoutCreatives).ok, true);
  });

  it('rejects a public snapshot, a v1.0 bundle, unknown lenses and malformed rows with readable errors', () => {
    assert.equal(parsePrivateOverlay({ schemaVersion: '1.0', scope: 'public', market: 'BR' }).ok, false);
    const v10 = parsePrivateOverlay({ ...overlay(), schemaVersion: '1.0' });
    assert.equal(v10.ok, false);
    if (!v10.ok) assert.ok(v10.errors.some(e => e.includes('schemaVersion')));
    const bad = parsePrivateOverlay({
      ...overlay(),
      availableLenses: ['geo_profit', 'mind_reading'],
      period: { startDate: '2026-11-01', endDate: '2026-11-30', windowDays: '30', currency: 'BRL' },
      geoProfit: [{ stateCode: 'SP', orderCount: '12', channel: 'magalu' }],
      creatorCredit: [{ ...overlay().creatorCredit[0], sparkAdsAuthorized: 'yes' }],
      adCreatives: [{ creativeId: 'cr-9', spendBrl: 1, gmvBrl: 1, roas: 1, ctrPct: 1, hook3sRatePct: 1, daysActive: 1, fatigueStatus: 'tired' }],
    });
    assert.equal(bad.ok, false);
    if (bad.ok) return;
    assert.ok(bad.errors.some(e => e.includes('availableLenses')));
    assert.ok(bad.errors.some(e => e.startsWith('period') && e.includes('windowDays')));
    assert.ok(bad.errors.some(e => e.startsWith('geoProfit[0]') && e.includes('orderCount')));
    assert.ok(bad.errors.some(e => e.startsWith('geoProfit[0]') && e.includes('channel')));
    assert.ok(bad.errors.some(e => e.startsWith('creatorCredit[0]') && e.includes('sparkAdsAuthorized')));
    assert.ok(bad.errors.some(e => e.startsWith('adCreatives[0]') && e.includes('fatigueStatus')));
  });
});
