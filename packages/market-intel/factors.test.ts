import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MarketIntelStore } from './db.ts';
import {
  DEFAULT_CONCEPT_ALIASES,
  computeAndStoreFactors,
  normalizeCrossSection,
  resolveConcepts,
  seedDefaultAliases,
} from './factors.ts';
import {
  entityScorecard,
  factorHistory,
  opportunityBoard,
  topFactors,
} from './query.ts';
import type { MarketFactorInput } from './types.ts';

const SNAPSHOT = '2026-12-04';
const NOW = () => new Date('2026-12-04T15:00:00Z');

function seedFactorStore(opts: { includeReclame?: boolean } = {}): MarketIntelStore {
  const includeReclame = opts.includeReclame ?? true;
  const store = new MarketIntelStore(':memory:');

  store.upsertRegions([
    { ibgeCode: '35', level: 'state', uf: 'SP', name: 'São Paulo', population: 12_000_000, avgIncomeBrl: 3900, source: 'ibge' },
    { ibgeCode: '33', level: 'state', uf: 'RJ', name: 'Rio de Janeiro', population: 5_000_000, avgIncomeBrl: 3100, source: 'ibge' },
    { ibgeCode: '29', level: 'state', uf: 'BA', name: 'Bahia', population: 14_000_000, avgIncomeBrl: 1800, source: 'ibge' },
    { ibgeCode: '3550308', level: 'municipality', uf: 'SP', name: 'São Paulo', population: 10_000_000, avgIncomeBrl: 4000, source: 'ibge' },
    { ibgeCode: '3509502', level: 'municipality', uf: 'SP', name: 'Campinas', population: 2_000_000, avgIncomeBrl: 2000, source: 'ibge' },
    { ibgeCode: '3304557', level: 'municipality', uf: 'RJ', name: 'Rio de Janeiro', population: 5_000_000, avgIncomeBrl: 3000, source: 'ibge' },
  ]);

  store.upsertMacroSeries([
    { source: 'bcb_macro', seriesKey: 'usd_brl_ptax_sell', period: '2026-12-02', value: 5.35, unit: 'BRL' },
    { source: 'bcb_macro', seriesKey: 'usd_brl_ptax_sell', period: '2026-12-03', value: 5.4, unit: 'BRL' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_3304', period: '2026-09', value: 100_000_000, unit: 'USD_FOB' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_3304', period: '2026-10', value: 150_000_000, unit: 'USD_FOB' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_8518', period: '2026-09', value: 200_000_000, unit: 'USD_FOB' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_8518', period: '2026-10', value: 100_000_000, unit: 'USD_FOB' },
  ]);

  store.upsertMarketItems([
    {
      source: 'fastmoss',
      itemType: 'product',
      externalId: 'fm-serum-1',
      title: 'Sérum Facial Niacinamida 10%',
      category: 'Cuidados com a pele',
      priceBrl: 45,
      metricValue: 1000,
      metricUnit: 'est_units',
      extra: { derivation: 'sale_rank' },
    },
    {
      source: 'fastmoss',
      itemType: 'product',
      externalId: 'fm-serum-2',
      title: 'Niacinamida Serum The Ordinary',
      category: 'Skin care',
      priceBrl: 55,
      metricValue: 500,
      metricUnit: 'est_units',
      extra: { derivation: 'new_product' },
    },
    {
      source: 'fastmoss',
      itemType: 'product',
      externalId: 'fm-airfryer',
      title: 'Air Fryer 5L digital',
      category: 'Casa e Cozinha',
      priceBrl: 280,
      metricValue: 300,
      metricUnit: 'est_units',
      extra: { derivation: 'sale_rank' },
    },
    {
      source: 'fastmoss',
      itemType: 'product',
      externalId: 'fm-earbuds',
      title: 'Fone Bluetooth Earbuds Pro',
      category: 'Eletrônicos',
      priceBrl: 80,
      metricValue: 900,
      metricUnit: 'est_units',
      extra: { derivation: 'popularity_rank' },
    },
    {
      source: 'amazon_br',
      itemType: 'product',
      externalId: 'amz-serum',
      title: 'Serum Niacinamida facial',
      category: 'Beleza',
      priceBrl: 60,
    },
    {
      source: 'buscape',
      itemType: 'product',
      externalId: 'bp-serum',
      title: 'Sérum niacinamida oferta',
      category: 'Beleza',
      priceBrl: 54,
    },
    {
      source: 'shopee_br',
      itemType: 'product',
      externalId: 'sh-serum',
      title: 'Serum niacinamida viral',
      category: 'Beleza',
      priceBrl: 49,
    },
    {
      source: 'amazon_br',
      itemType: 'product',
      externalId: 'amz-airfryer',
      title: 'Air Fryer 5L',
      category: 'Casa e Cozinha',
      priceBrl: 350,
    },
    {
      source: 'buscape',
      itemType: 'product',
      externalId: 'bp-airfryer',
      title: 'Fritadeira air fryer 5L',
      category: 'Casa e Cozinha',
      priceBrl: 320,
    },
    {
      source: 'amazon_br',
      itemType: 'product',
      externalId: 'amz-earbuds',
      title: 'Headphone bluetooth earbuds',
      category: 'Eletrônicos',
      priceBrl: 100,
    },
    {
      source: 'anvisa',
      itemType: 'regulation',
      externalId: 'anvisa-serum-1',
      title: 'Sérum facial niacinamida regulado',
      category: 'cosmetica',
      extra: { registered: true },
    },
    {
      source: 'anvisa',
      itemType: 'regulation',
      externalId: 'anvisa-serum-2',
      title: 'Niacinamida serum renovação',
      category: 'cosmetica',
      extra: { registered: false },
    },
    {
      source: 'anvisa',
      itemType: 'regulation',
      externalId: 'anvisa-sunscreen-1',
      title: 'Protetor solar FPS 50',
      category: 'cosmetica',
      extra: { registered: true, isExpired: true },
    },
    ...(includeReclame
      ? [
          {
            source: 'reclame_aqui',
            itemType: 'brand_reputation' as const,
            externalId: 'wepink',
            title: 'Wepink — reputação Reclame Aqui',
            category: 'beauty',
            brand: 'Wepink',
            metricValue: 6.0,
            metricUnit: 'RA_score_0_10',
            extra: { shortname: 'wepink', grade: 'Regular', complaintTotal: 20 },
          },
          {
            source: 'reclame_aqui',
            itemType: 'brand_reputation' as const,
            externalId: 'principia',
            title: 'Principia — reputação Reclame Aqui',
            category: 'beauty',
            brand: 'Principia',
            metricValue: 9.2,
            metricUnit: 'RA_score_0_10',
            extra: { shortname: 'principia', grade: 'RA1000', complaintTotal: 2 },
          },
          {
            source: 'reclame_aqui',
            itemType: 'complaint' as const,
            externalId: 'wepink:c1',
            title: 'Wepink: serum com problema',
            category: 'serum facial',
            brand: 'Wepink',
            extra: { brand: 'wepink', theme: 'serum com problema' },
          },
          {
            source: 'reclame_aqui',
            itemType: 'complaint' as const,
            externalId: 'shopee:c2',
            title: 'Shopee: fone bluetooth com defeito',
            category: 'fone bluetooth',
            brand: 'Shopee',
            extra: { brand: 'shopee', theme: 'fone bluetooth com defeito' },
          },
        ]
      : []),
  ], SNAPSHOT, 1_000);

  store.upsertMarketSignals([
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'video:v1',
      title: 'serum niacinamida viral skincare',
      volume: 2_000_000,
      score: 90,
      extra: { kind: 'rising_video', rank: 1 },
    },
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'video:v2',
      title: 'air fryer recipe viral',
      volume: 100_000,
      score: 60,
      extra: { kind: 'rising_video', rank: 2 },
    },
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'creator:c1',
      title: 'Creator One',
      volume: 10_000,
      score: 500,
      extra: { kind: 'top_creator', rank: 1 },
    },
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'creator:c2',
      title: 'Creator Two',
      volume: 2_000,
      score: 100,
      extra: { kind: 'top_creator', rank: 2 },
    },
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'creator:c3',
      title: 'Creator Without Metrics',
      extra: { kind: 'top_creator', rank: 3 },
    },
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'creator:c4',
      title: 'Creator Score Only',
      score: 80,
      extra: { kind: 'top_creator', rank: 4 },
    },
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'shop:s1',
      title: 'Shop One',
      volume: 50_000,
      score: 2_000,
      extra: { kind: 'top_shop', rank: 1 },
    },
    {
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: 'shop:s2',
      title: 'Shop Two',
      volume: 5_000,
      score: 500,
      extra: { kind: 'top_shop', rank: 2 },
    },
    {
      source: 'mercadolivre',
      signalType: 'rising_query',
      signalKey: 'serum-niacinamida',
      title: 'serum niacinamida',
      volume: 5_000,
    },
    {
      source: 'shopee_br',
      signalType: 'rising_query',
      signalKey: 'fone-bluetooth',
      title: 'fone bluetooth',
      volume: 10_000,
    },
    ...(includeReclame
      ? [
          {
            source: 'reclame_aqui',
            signalType: 'complaint_theme' as const,
            signalKey: 'wepink:serum problema',
            title: 'wepink: serum problema',
            category: 'beauty',
            score: 3,
            volume: 3,
            extra: { brand: 'wepink', theme: 'serum problema' },
          },
        ]
      : []),
  ], SNAPSHOT, 2_000);

  return store;
}

function factorRow(store: MarketIntelStore, entityType: string, entityKey: string, factorName: string): Record<string, unknown> {
  const row = store.db
    .prepare('SELECT * FROM market_factors WHERE entity_type = ? AND entity_key = ? AND factor_name = ?')
    .get(entityType, entityKey, factorName) as Record<string, unknown> | undefined;
  assert.ok(row, `missing factor ${entityType}/${entityKey}/${factorName}`);
  return row;
}

function inputsOf(row: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(String(row['inputs_json'])) as Record<string, unknown>;
}

describe('market-intel factor normalization and concept resolution', () => {
  it('normalizeCrossSection computes population zscores, percentile ranks, inversion, and singleton edge case', () => {
    const input: MarketFactorInput[] = [
      { entityType: 'concept' as const, entityKey: 'low', entityLabel: 'Low', factorName: 'F_positive', snapshotDate: SNAPSHOT, rawValue: 10 },
      { entityType: 'concept' as const, entityKey: 'mid', entityLabel: 'Mid', factorName: 'F_positive', snapshotDate: SNAPSHOT, rawValue: 20 },
      { entityType: 'concept' as const, entityKey: 'high', entityLabel: 'High', factorName: 'F_positive', snapshotDate: SNAPSHOT, rawValue: 30 },
      { entityType: 'concept' as const, entityKey: 'low', entityLabel: 'Low', factorName: 'F_negative', snapshotDate: SNAPSHOT, rawValue: 10, direction: -1 as const },
      { entityType: 'concept' as const, entityKey: 'mid', entityLabel: 'Mid', factorName: 'F_negative', snapshotDate: SNAPSHOT, rawValue: 20, direction: -1 as const },
      { entityType: 'concept' as const, entityKey: 'high', entityLabel: 'High', factorName: 'F_negative', snapshotDate: SNAPSHOT, rawValue: 30, direction: -1 as const },
      { entityType: 'concept' as const, entityKey: 'only', entityLabel: 'Only', factorName: 'F_single', snapshotDate: SNAPSHOT, rawValue: 7 },
    ];
    const out = normalizeCrossSection(input);
    assert.equal(input[0]?.zscore, undefined, 'input rows are not mutated');
    const positive = new Map(out.filter(r => r.factorName === 'F_positive').map(r => [r.entityKey, r]));
    assert.equal(positive.get('low')?.zscore, -1.2247);
    assert.equal(positive.get('mid')?.zscore, 0);
    assert.equal(positive.get('high')?.zscore, 1.2247);
    assert.equal(positive.get('low')?.rankPct, 0);
    assert.equal(positive.get('mid')?.rankPct, 50);
    assert.equal(positive.get('high')?.rankPct, 100);

    const negative = new Map(out.filter(r => r.factorName === 'F_negative').map(r => [r.entityKey, r]));
    assert.equal(negative.get('low')?.rankPct, 100);
    assert.equal(negative.get('mid')?.rankPct, 50);
    assert.equal(negative.get('high')?.rankPct, 0);

    const single = out.find(r => r.factorName === 'F_single');
    assert.equal(single?.zscore, null);
    assert.equal(single?.rankPct, 50);

    // Non-finite raw values are safely filtered instead of poisoning group stats.
    const withNaN = normalizeCrossSection([
      { entityType: 'concept', entityKey: 'bad', entityLabel: 'Bad', factorName: 'F_nan', snapshotDate: SNAPSHOT, rawValue: Number.NaN },
      { entityType: 'concept', entityKey: 'ok', entityLabel: 'Ok', factorName: 'F_nan', snapshotDate: SNAPSHOT, rawValue: 10 },
    ]);
    assert.equal(withNaN.length, 1);
    assert.equal(withNaN[0]?.entityKey, 'ok');
    assert.equal(withNaN[0]?.zscore, null);
  });

  it('resolveConcepts is deterministic, deduplicates concepts, matches accents and NCM prefixes', () => {
    const serum = resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Sérum facial com Ácido Glicólico');
    assert.equal(serum.filter(r => r.entityKey === 'skincare_serum').length, 1);
    assert.equal(serum[0]?.entityKey, 'skincare_serum');

    const audio = resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Headphone bluetooth earbud');
    assert.equal(audio.filter(r => r.entityKey === 'audio_earbuds').length, 1);

    const ncm = resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'sem texto relevante', '33049990');
    assert.ok(ncm.some(r => r.entityKey === 'skincare_serum'));
    assert.ok(ncm.some(r => r.entityKey === 'sunscreen'));

    assert.deepEqual(resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'produto completamente diferente'), []);
    assert.deepEqual(
      resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Sérum facial com Ácido Glicólico'),
      resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Sérum facial com Ácido Glicólico'),
    );
  });

  it('does not classify topical vitamin or collagen products as supplements', () => {
    const serum = resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Sérum facial Vitamina C');
    assert.ok(serum.some(r => r.entityKey === 'skincare_serum'));
    assert.equal(serum.some(r => r.entityKey === 'supplements'), false);

    const hairMask = resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Máscara capilar com colágeno hidrolisado');
    assert.ok(hairMask.some(r => r.entityKey === 'hair_care'));
    assert.equal(hairMask.some(r => r.entityKey === 'supplements'), false);

    assert.ok(resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Magnésio suplemento em cápsulas').some(r => r.entityKey === 'supplements'));
    assert.ok(resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'Vitamina D3 em comprimidos').some(r => r.entityKey === 'supplements'));
  });

  it('resolves expanded cross-border concepts and every tracked NCM prefix', () => {
    const textCases: Array<[string, string]> = [
      ['Vestido regata conjunto feminino', 'womens_apparel'],
      ['Palheta limpador parabrisa automotivo', 'auto_accessories'],
      ['Extensor elastico faixa elastica', 'home_fitness'],
      ['Mochila impermeavel feminina', 'bags_backpacks'],
      ['Organizador porta escova copo termico', 'home_storage'],
      ['Carregador turbo cabo usb power bank', 'mobile_accessories'],
      ['Escova secadora chapinha modelador cachos', 'hair_appliances'],
      ['Body splash perfume colonia', 'fragrance_body'],
      ['Arminha de gel brinquedo infantil', 'toys_leisure'],
    ];
    for (const [text, expected] of textCases) {
      assert.ok(resolveConcepts(DEFAULT_CONCEPT_ALIASES, text).some(r => r.entityKey === expected), `${expected} matches ${text}`);
    }

    const ncmCases: Array<[string, string]> = [
      ['3304', 'skincare_serum'], ['3305', 'hair_care'], ['3306', 'oral_care'], ['3303', 'fragrance_body'],
      ['2106', 'supplements'], ['8518', 'audio_earbuds'], ['8517', 'mobile_accessories'], ['8504', 'mobile_accessories'],
      ['9102', 'mobile_accessories'], ['8516', 'hair_appliances'], ['8509', 'kitchen_appliance'], ['8510', 'hair_appliances'],
      ['9405', 'home_lighting_decor'], ['6302', 'home_apparel'], ['3924', 'home_storage'], ['6109', 'womens_apparel'],
      ['6204', 'womens_apparel'], ['4202', 'bags_backpacks'], ['9506', 'home_fitness'], ['9503', 'toys_leisure'],
      ['8512', 'auto_accessories'],
    ];
    for (const [prefix, expected] of ncmCases) {
      assert.ok(resolveConcepts(DEFAULT_CONCEPT_ALIASES, 'sem texto', `${prefix}0000`).some(r => r.entityKey === expected), `${prefix} maps to ${expected}`);
    }
  });

  it('seedDefaultAliases is idempotent in storage', () => {
    const store = new MarketIntelStore(':memory:');
    try {
      const first = seedDefaultAliases(store);
      const countAfterFirst = store.counts().entity_aliases;
      const second = seedDefaultAliases(store);
      assert.equal(first, DEFAULT_CONCEPT_ALIASES.length);
      assert.equal(second, DEFAULT_CONCEPT_ALIASES.length);
      assert.equal(store.counts().entity_aliases, countAfterFirst);
    } finally {
      store.close();
    }
  });
});

describe('market-intel quantitative factor engine', () => {
  it('computes all built-in factors from realistic multi-source fixtures', () => {
    const store = seedFactorStore();
    try {
      const summary = computeAndStoreFactors(store, { snapshotDate: SNAPSHOT, now: NOW });
      assert.equal(summary.snapshotDate, SNAPSHOT);
      assert.equal(summary.aliasesSeeded, DEFAULT_CONCEPT_ALIASES.length);
      assert.equal(summary.rowsComputed, summary.rowsUpserted);
      assert.equal(store.counts().market_factors, summary.rowsUpserted);

      for (const factorName of [
        'F_tiktok_velocity',
        'F_cross_platform_gap',
        'F_price_premium',
        'F_import_supply_wave',
        'F_anvisa_compliance_density',
        'F_reclame_risk',
        'F_geo_income_index',
        'F_geo_addressable_pool',
        'F_creator_efficiency',
        'F_shop_momentum',
        'F_composite_opportunity',
      ]) {
        assert.ok((summary.byFactor[factorName] ?? 0) > 0, `${factorName} computed`);
      }

      const velocity = factorRow(store, 'concept', 'skincare_serum', 'F_tiktok_velocity');
      const expectedVelocity = Math.log1p(1500) + 0.5 * 2 + 0.15 * Math.log1p(2_000_000);
      assert.ok(Math.abs(Number(velocity['raw_value']) - expectedVelocity) < 1e-9);
      const velocityInputs = inputsOf(velocity);
      assert.equal(velocityInputs['totalEstUnits'], 1500);
      assert.equal(velocityInputs['multiListCount'], 2);
      assert.equal(velocityInputs['totalVideoViews'], 2_000_000);

      const gap = factorRow(store, 'concept', 'skincare_serum', 'F_cross_platform_gap');
      const gapInputs = inputsOf(gap);
      assert.ok(Number(gap['raw_value']) !== 0);
      assert.equal(gapInputs['shelfItemCount'], 3);
      assert.equal(gapInputs['shelfSignalCount'], 1);
      assert.ok((gapInputs['shelfSources'] as string[]).includes('amazon_br'));
      assert.ok((gapInputs['shelfSources'] as string[]).includes('mercadolivre'));

      const premium = factorRow(store, 'concept', 'skincare_serum', 'F_price_premium');
      assert.ok(Math.abs(Number(premium['raw_value']) - (50 / 57)) < 1e-9);
      const premiumInputs = inputsOf(premium);
      assert.equal(premiumInputs['fastmossAvgPriceBrl'], 50);
      assert.equal(premiumInputs['shelfBenchmarkAvgPriceBrl'], 57);
      assert.deepEqual(premiumInputs['usdBrlPtaxSell'], { value: 5.4, period: '2026-12-03', unit: 'BRL' });

      const importWave = factorRow(store, 'concept', 'skincare_serum', 'F_import_supply_wave');
      assert.equal(Number(importWave['raw_value']), 50);
      assert.equal(inputsOf(importWave)['latestPeriod'], '2026-10');
      assert.equal(inputsOf(importWave)['previousPeriod'], '2026-09');
      const audioImportWave = factorRow(store, 'concept', 'audio_earbuds', 'F_import_supply_wave');
      assert.equal(Number(audioImportWave['raw_value']), -50);

      const anvisa = factorRow(store, 'concept', 'skincare_serum', 'F_anvisa_compliance_density');
      assert.equal(Number(anvisa['raw_value']), 2);
      assert.equal(Number(anvisa['direction']), -1);
      assert.equal(inputsOf(anvisa)['activeRegistrationCount'], 1);
      const expiredSunscreen = factorRow(store, 'concept', 'sunscreen', 'F_anvisa_compliance_density');
      assert.equal(inputsOf(expiredSunscreen)['activeRegistrationCount'], 0);
      assert.equal((inputsOf(expiredSunscreen)['statuses'] as Record<string, number>)['vencido'], 1);

      const conceptRisk = factorRow(store, 'concept', 'skincare_serum', 'F_reclame_risk');
      assert.equal(Number(conceptRisk['direction']), -1);
      const expectedConceptRisk = Math.log1p(1) + 0.5 * Math.log1p(3);
      assert.ok(Math.abs(Number(conceptRisk['raw_value']) - expectedConceptRisk) < 1e-9);
      const brandRisk = factorRow(store, 'brand', 'wepink', 'F_reclame_risk');
      const principiaRisk = factorRow(store, 'brand', 'principia', 'F_reclame_risk');
      assert.equal(Number(brandRisk['direction']), -1);
      // RA score is 0-10: 6.0 yields 0.4 risk; 9.2 yields 0.08 risk (not clamped to 0 at >=5).
      assert.ok(Math.abs(Number(inputsOf(brandRisk)['reputationRisk']) - 0.4) < 1e-6);
      assert.ok(Math.abs(Number(inputsOf(principiaRisk)['reputationRisk']) - 0.08) < 1e-6);
      assert.ok(Number(brandRisk['raw_value']) > Number(principiaRisk['raw_value']));

      const spIncome = factorRow(store, 'region', 'SP', 'F_geo_income_index');
      const expectedIncome = (10_000_000 * 4000 + 2_000_000 * 2000) / 12_000_000;
      assert.ok(Math.abs(Number(spIncome['raw_value']) - expectedIncome) < 1e-6);
      const spPool = factorRow(store, 'region', 'SP', 'F_geo_addressable_pool');
      assert.ok(Math.abs(Number(spPool['raw_value']) - Math.log10(12_000_000 * expectedIncome)) < 1e-9);
      const baIncome = factorRow(store, 'region', 'BA', 'F_geo_income_index');
      assert.equal(Number(baIncome['raw_value']), 1800);
      assert.equal(inputsOf(baIncome)['basis'], 'state_row_fallback');

      const creator = factorRow(store, 'creator', 'creator:c1', 'F_creator_efficiency');
      assert.ok(Math.abs(Number(creator['raw_value']) - (Math.log1p(10_000) + 0.5 * Math.log1p(500))) < 1e-9);
      const creatorMissing = store.db.prepare("SELECT COUNT(*) AS c FROM market_factors WHERE entity_type = 'creator' AND entity_key = 'creator:c3'").get() as { c: number };
      assert.equal(creatorMissing.c, 0);
      const scoreOnlyInputs = inputsOf(factorRow(store, 'creator', 'creator:c4', 'F_creator_efficiency'));
      assert.equal(scoreOnlyInputs['signalBasis'], 'score_only');

      const shop = factorRow(store, 'shop', 'shop:s1', 'F_shop_momentum');
      assert.ok(Math.abs(Number(shop['raw_value']) - (Math.log1p(50_000) + 0.5 * Math.log1p(2_000))) < 1e-9);

      const composite = factorRow(store, 'concept', 'skincare_serum', 'F_composite_opportunity');
      const compositeInputs = inputsOf(composite);
      assert.equal(compositeInputs['presentFactorCount'], 5);
      assert.equal(compositeInputs['denominator'], 1.05);
      assert.equal(compositeInputs['confidenceTier'], 'high');
      assert.equal(compositeInputs['shrinkageFactor'], 1);
      assert.deepEqual(compositeInputs['missingFactors'], []);
      const breakdown = compositeInputs['breakdown'] as Record<string, Record<string, unknown>>;
      assert.equal(breakdown['F_tiktok_velocity']?.['present'], true);
      assert.equal(breakdown['F_reclame_risk']?.['weight'], -0.15);
      assert.equal(breakdown['F_anvisa_compliance_density']?.['weight'], 0);
      assert.equal(breakdown['F_anvisa_compliance_density']?.['informational'], true);
    } finally {
      store.close();
    }
  });

  it('omits Reclame Aqui risk entirely when blocked/absent and reweights composite instead of fabricating zero', () => {
    const store = seedFactorStore({ includeReclame: false });
    try {
      const summary = computeAndStoreFactors(store, { snapshotDate: SNAPSHOT, now: NOW });
      assert.equal(summary.inputCoverage.reclameAquiRecords, 0);
      assert.equal(summary.byFactor['F_reclame_risk'], undefined);
      const count = store.db
        .prepare("SELECT COUNT(*) AS c FROM market_factors WHERE factor_name = 'F_reclame_risk'")
        .get() as { c: number };
      assert.equal(count.c, 0);

      const composite = factorRow(store, 'concept', 'skincare_serum', 'F_composite_opportunity');
      const inputs = inputsOf(composite);
      assert.ok((inputs['missingFactors'] as string[]).includes('F_reclame_risk'));
      assert.equal(inputs['denominator'], 0.9);
      const breakdown = inputs['breakdown'] as Record<string, Record<string, unknown>>;
      assert.equal(breakdown['F_reclame_risk']?.['present'], false);
      assert.equal(breakdown['F_reclame_risk']?.['contribution'], 0);
    } finally {
      store.close();
    }
  });

  it('is idempotent across repeated factor runs on the same snapshot', () => {
    const store = seedFactorStore();
    try {
      const first = computeAndStoreFactors(store, { snapshotDate: SNAPSHOT, now: NOW });
      const firstCount = store.counts().market_factors;
      const firstAliases = store.counts().entity_aliases;
      const second = computeAndStoreFactors(store, { snapshotDate: SNAPSHOT, now: NOW });
      assert.equal(second.rowsComputed, first.rowsComputed);
      assert.equal(second.rowsUpserted, first.rowsUpserted);
      assert.equal(store.counts().market_factors, firstCount);
      assert.equal(store.counts().entity_aliases, firstAliases);
    } finally {
      store.close();
    }
  });

  it('serves typed factor board, scorecard, top factor, and history queries', () => {
    const store = seedFactorStore();
    try {
      computeAndStoreFactors(store, { snapshotDate: '2026-12-03', now: NOW });
      computeAndStoreFactors(store, { snapshotDate: SNAPSHOT, now: NOW });

      const board = opportunityBoard(store, 5);
      assert.ok(board.length > 0);
      assert.ok(board.length <= 5);
      assert.ok(board.every(row => row.compositeScore !== undefined));
      const sorted = [...board].sort((a, b) => b.compositeScore - a.compositeScore);
      assert.deepEqual(board.map(r => r.compositeScore), sorted.map(r => r.compositeScore));

      const topVelocity = topFactors(store, { entityType: 'concept', factorName: 'F_tiktok_velocity', limit: 10 });
      assert.ok(topVelocity.length > 0);
      assert.ok(topVelocity.every(row => row.entityType === 'concept' && row.factorName === 'F_tiktok_velocity'));
      assert.equal(topVelocity[0]?.snapshotDate, SNAPSHOT);

      const scorecard = entityScorecard(store, 'concept', 'skincare_serum');
      assert.ok(scorecard.some(row => row.factorName === 'F_composite_opportunity'));
      assert.ok(scorecard.some(row => row.factorName === 'F_price_premium'));
      assert.ok(scorecard.every(row => row.snapshotDate === SNAPSHOT));
      assert.ok(scorecard.every(row => typeof row.inputs === 'object'));

      const datedScorecard = entityScorecard(store, 'concept', 'skincare_serum', '2026-12-03');
      assert.ok(datedScorecard.length > 0);
      assert.ok(datedScorecard.every(row => row.snapshotDate === '2026-12-03'));

      const history = factorHistory(store, 'concept', 'skincare_serum', 'F_composite_opportunity', 10);
      assert.equal(history.length, 2);
      assert.deepEqual(history.map(row => row.snapshotDate), [SNAPSHOT, '2026-12-03']);

      const before = store.counts().market_factors;
      topFactors(store, { factorName: "'; DROP TABLE market_factors;--" });
      assert.equal(store.counts().market_factors, before);
    } finally {
      store.close();
    }
  });

  it('does not dilute F_composite_opportunity when a factor has only a single entity (std === 0)', () => {
    const store = new MarketIntelStore(':memory:');
    try {
      store.upsertMarketItems([
        { source: 'fastmoss', itemType: 'product', externalId: 'p1', title: 'Serum Vitamina C', priceBrl: 50, metricValue: 500, metricUnit: 'est_units' },
        { source: 'fastmoss', itemType: 'product', externalId: 'p2', title: 'Air Fryer 5L', priceBrl: 300, metricValue: 50, metricUnit: 'est_units' },
        // Only skincare_serum has ANVISA data (singleton cohort -> zscore must be null, not 0).
        { source: 'anvisa', itemType: 'regulation', externalId: 'reg1', title: 'SERUM VITAMINA C', statusLabel: 'ATIVO' },
      ], SNAPSHOT, 1_000);

      computeAndStoreFactors(store, { snapshotDate: SNAPSHOT, now: NOW });
      const anvisa = factorRow(store, 'concept', 'skincare_serum', 'F_anvisa_compliance_density');
      assert.equal(anvisa['zscore'], null);
      assert.equal(Number(anvisa['rank_pct']), 50);

      const composite = factorRow(store, 'concept', 'skincare_serum', 'F_composite_opportunity');
      const inputs = inputsOf(composite);
      assert.ok((inputs['missingFactors'] as string[]).includes('F_anvisa_compliance_density'));
      const breakdown = inputs['breakdown'] as Record<string, Record<string, unknown>>;
      assert.equal(breakdown['F_anvisa_compliance_density']?.['present'], false);
    } finally {
      store.close();
    }
  });

  it('shrinks low-corroboration composites so one strong factor cannot leapfrog four corroborated factors', () => {
    const store = new MarketIntelStore(':memory:');
    try {
      store.upsertMacroSeries([
        { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_3304', period: '2026-09', value: 100, unit: 'USD_FOB' },
        { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_3304', period: '2026-10', value: 150, unit: 'USD_FOB' },
        { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_8509', period: '2026-09', value: 100, unit: 'USD_FOB' },
        { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_8509', period: '2026-10', value: 110, unit: 'USD_FOB' },
      ]);
      store.upsertMarketItems([
        { source: 'fastmoss', itemType: 'product', externalId: 'f-a', title: 'Serum niacinamida', priceBrl: 50, metricValue: 100, metricUnit: 'est_units', extra: { derivation: 'sale_rank' } },
        { source: 'fastmoss', itemType: 'product', externalId: 'f-b', title: 'Pasta de dente clareadora', priceBrl: 20, metricValue: 100, metricUnit: 'est_units', extra: { derivation: 'sale_rank' } },
        { source: 'fastmoss', itemType: 'product', externalId: 'f-c', title: 'Air fryer 5L', priceBrl: 280, metricValue: 100, metricUnit: 'est_units', extra: { derivation: 'sale_rank' } },
        { source: 'amazon_br', itemType: 'product', externalId: 'a-a', title: 'Serum niacinamida', priceBrl: 60 },
        { source: 'buscape', itemType: 'product', externalId: 'a-b', title: 'Serum niacinamida', priceBrl: 54 },
        { source: 'amazon_br', itemType: 'product', externalId: 'c-a', title: 'Air fryer 5L', priceBrl: 350 },
        { source: 'buscape', itemType: 'product', externalId: 'c-b', title: 'Air fryer 5L', priceBrl: 320 },
        { source: 'reclame_aqui', itemType: 'complaint', externalId: 'ra-a', title: 'Marca A: serum com problema', category: 'serum', brand: 'Marca A' },
        { source: 'reclame_aqui', itemType: 'complaint', externalId: 'ra-c1', title: 'Marca C: air fryer com problema', category: 'air fryer', brand: 'Marca C' },
        { source: 'reclame_aqui', itemType: 'complaint', externalId: 'ra-c2', title: 'Marca C: air fryer queimado', category: 'air fryer', brand: 'Marca C' },
        { source: 'reclame_aqui', itemType: 'complaint', externalId: 'ra-c3', title: 'Marca C: air fryer defeito', category: 'air fryer', brand: 'Marca C' },
      ], SNAPSHOT, 1_000);

      computeAndStoreFactors(store, { snapshotDate: SNAPSHOT, now: NOW });
      const well = factorRow(store, 'concept', 'skincare_serum', 'F_composite_opportunity');
      const sparse = factorRow(store, 'concept', 'sunscreen', 'F_composite_opportunity');
      const wellInputs = inputsOf(well);
      const sparseInputs = inputsOf(sparse);
      assert.ok(Number(wellInputs['presentFactorCount']) >= 4);
      assert.equal(wellInputs['confidenceTier'], 'high');
      assert.equal(sparseInputs['presentFactorCount'], 1);
      assert.equal(sparseInputs['confidenceTier'], 'low');
      assert.ok(Math.abs(Number(sparseInputs['shrinkageFactor']) - (1 / 3)) < 1e-9);
      assert.ok(Number(well['raw_value']) > Number(sparse['raw_value']));
    } finally {
      store.close();
    }
  });
});
