import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { MarketIntelStore } from '../db.ts';
import type { GeoRegionInput, MacroSeriesInput, MarketFactorInput, MarketItemInput, MarketSignalInput } from '../types.ts';
import {
  PRIVATE_OVERLAY_SCHEMA_VERSION,
  PUBLIC_SCHEMA_VERSION,
  type BriefingEvidencePack,
  type BriefingFact,
  type DailyBriefingSnapshot,
  type PrivateOverlayBundle,
  type PublicSnapshotBundle,
} from './contract.ts';
import { scanPublicSafety, validatePublicBundle, verifyBriefingFacts } from './fact-gate.ts';
import { generateDeterministicBriefing, generateLlmBriefing } from './briefing.ts';
import { exportPublicSnapshot } from './exporter.ts';

function fact(factId: string, value: number, unit = '', formatted = String(value)): BriefingFact {
  return {
    factId,
    category: 'test',
    label: `fact ${factId}`,
    value,
    formatted,
    unit,
    source: 'fixture',
    period: '2026-12-04',
  };
}

function evidence(facts: BriefingFact[]): BriefingEvidencePack {
  return { market: 'BR', editionDate: '2026-12-04', facts };
}

function briefingWithText(text: string, facts: BriefingFact[], factIds: string[] = []): DailyBriefingSnapshot {
  return {
    schemaVersion: PUBLIC_SCHEMA_VERSION,
    scope: 'public',
    market: 'BR',
    editionDate: '2026-12-04',
    generatedAt: '2026-12-04T12:00:00.000Z',
    headline: text,
    executiveSummary: text,
    generatorMode: 'deterministic',
    factGatePassed: false,
    facts,
    insights: factIds.length
      ? [{ id: 'I1', title: text, summary: text, signalType: 'macro', implication: text, factIds }]
      : [],
    riskNotes: [],
  };
}

describe('publish fact gate numeric verification', () => {
  it('accepts rounded values, integer percentages, and Chinese ten-thousand scaling', () => {
    const facts = [
      fact('F01', 9_193_116, 'USD', '919万'),
      fact('F02', 5.6065, 'BRL', '5.61'),
      fact('F03', 13.75, '%', '14%'),
    ];
    const briefing = briefingWithText('中国进口额为 919万 美元，汇率 5.61 BRL，Selic 为 14%。', facts, ['F01', 'F02', 'F03']);
    const result = verifyBriefingFacts(briefing, evidence(facts));

    assert.equal(result.ok, true);
    assert.deepEqual(result.violations, []);
  });

  it('rejects fabricated numbers that have no grounded evidence value', () => {
    const facts = [fact('F01', 5.6065, 'BRL', '5.61')];
    const briefing = briefingWithText('汇率 5.61 BRL，但进口激增 42%。', facts, ['F01']);
    const result = verifyBriefingFacts(briefing, evidence(facts));

    assert.equal(result.ok, false);
    assert.ok(result.violations.some(violation => violation.code === 'ungrounded_number'));
  });

  it('rejects cited fact ids missing from the evidence pack', () => {
    const facts = [fact('F01', 5.6065, 'BRL', '5.61')];
    const briefing = briefingWithText('汇率 5.61 BRL。', facts, ['F99']);
    const result = verifyBriefingFacts(briefing, evidence(facts));

    assert.equal(result.ok, false);
    assert.ok(result.violations.some(violation => violation.code === 'unknown_fact_id'));
  });
});

describe('publish safety scanner', () => {
  it('rejects private overlay markers, PII, secrets, emails, and local paths', () => {
    const serialized = JSON.stringify({
      scope: 'private_overlay',
      buyer_message: 'hello',
      recipient_name: ' Ana ',
      full_address: 'Rua X',
      document: '123.456.789-09',
      contact: 'buyer@example.com',
      cookie: 'fd_tk=secret',
      auth: 'Bearer token',
      key: 'sk-test',
      github: 'ghp_test',
      slack: 'xoxb-test',
      google: 'AIzaTest',
      macPath: '/Users/jimmy/file',
      linuxPath: '/home/jimmy/file',
      runtimePath: '/opt/rockmount/runtime',
      credentials: '~/.rockmount/credentials',
      tenant: 'forbidden-tenant',
    });
    const result = scanPublicSafety(serialized, ['forbidden-tenant']);
    const codes = new Set(result.violations.map(violation => violation.code));

    assert.equal(result.ok, false);
    assert.equal(codes.has('private_overlay_marker'), true);
    assert.equal(codes.has('cpf_detected'), true);
    assert.equal(codes.has('email_detected'), true);
    assert.equal(codes.has('secret_token_detected'), true);
    assert.equal(codes.has('local_path_detected'), true);
    assert.equal(codes.has('forbidden_term_detected'), true);
  });

  it('accepts ordinary public JSON without forbidden markers', () => {
    const result = scanPublicSafety(JSON.stringify({ scope: 'public', market: 'BR', value: 5.61 }));

    assert.equal(result.ok, true);
    assert.deepEqual(result.violations, []);
  });
});

describe('briefing generator', () => {
  const briefingFacts = [
    fact('F01', 0.42, 'score', '0.42'),
    fact('F02', 5.6065, 'BRL', '5.61'),
    fact('F03', 9_193_116, 'USD_FOB', '919万'),
  ].map((item, index) => ({
    ...item,
    category: index === 0 ? 'opportunity' : index === 1 ? 'macro_fx' : 'macro_import',
    label: index === 0 ? '综合机会分：skincare' : index === 1 ? 'USD/BRL PTAX 最新值' : '中国对巴西进口总额',
  }));

  it('generates a deterministic Chinese briefing that passes the fact gate', () => {
    const pack = evidence(briefingFacts);
    const briefing = generateDeterministicBriefing(pack, { now: () => new Date('2026-12-04T12:00:00Z') });

    assert.equal(briefing.generatorMode, 'deterministic');
    assert.equal(briefing.factGatePassed, true);
    assert.ok(briefing.headline.includes('巴西商情脉搏'));
    assert.ok(briefing.insights.length >= 2);
    assert.ok(briefing.insights.every(insight => insight.factIds.length > 0));
  });

  it('accepts valid strict JSON from an injected OpenAI-compatible fetch', async () => {
    const pack = evidence(briefingFacts);
    const llmPayload = {
      headline: '巴西商情脉搏：护肤机会上行',
      executiveSummary: '综合机会分为 0.42，汇率锚点为 5.61。',
      insights: [
        {
          id: 'I1',
          title: '护肤机会继续上行',
          summary: '护肤概念综合机会分为 0.42。',
          signalType: 'opportunity',
          implication: '先用价格带复核，再决定是否扩大样本。',
          factIds: ['F01'],
        },
      ],
      riskNotes: ['连接器缺口要如实展示。'],
    };
    const fetchMock: typeof fetch = async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(llmPayload) } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });

    const briefing = await generateLlmBriefing(pack, {
      apiKey: 'test-key',
      baseUrl: 'https://llm.example/v1',
      model: 'test-model',
      fetch: fetchMock,
      now: () => new Date('2026-12-04T12:00:00Z'),
    });

    assert.equal(briefing.generatorMode, 'llm');
    assert.equal(briefing.factGatePassed, true);
    assert.equal(briefing.headline, llmPayload.headline);
  });

  it('retries hallucinated numbers with feedback and falls back to deterministic mode', async () => {
    const pack = evidence(briefingFacts);
    const bodies: string[] = [];
    const hallucinated = {
      headline: '巴西商情脉搏：进口激增',
      executiveSummary: '进口激增 42%。',
      insights: [
        {
          id: 'I1',
          title: '进口激增 42%',
          summary: '进口激增 42%。',
          signalType: 'supply',
          implication: '需要跟进。',
          factIds: ['F03'],
        },
      ],
      riskNotes: [],
    };
    const fetchMock: typeof fetch = async (_input, init) => {
      bodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(hallucinated) } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const briefing = await generateLlmBriefing(pack, {
      apiKey: 'test-key',
      baseUrl: 'https://llm.example/v1',
      model: 'test-model',
      fetch: fetchMock,
      now: () => new Date('2026-12-04T12:00:00Z'),
    });

    assert.equal(bodies.length, 2);
    assert.ok(bodies[1]?.includes('ungrounded_number'));
    assert.equal(briefing.generatorMode, 'deterministic');
    assert.equal(briefing.factGatePassed, true);
  });
});

const UF_CODES = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'] as const;

function createPopulatedStore(): MarketIntelStore {
  const store = new MarketIntelStore(':memory:');
  const regions: GeoRegionInput[] = UF_CODES.map((uf, index) => ({
    ibgeCode: String(index + 1).padStart(2, '0'),
    level: 'state',
    uf,
    name: `State ${uf}`,
    population: 1_000_000 + index * 10_000,
    avgIncomeBrl: 1_200 + index * 20,
    source: 'fixture',
  }));
  const tiers = ['A', 'B', 'C', 'D', 'E'] as const;
  for (let i = 0; i < 5571; i++) {
    const uf = UF_CODES[i % UF_CODES.length] ?? 'SP';
    regions.push({
      ibgeCode: String(1_000_000 + i),
      level: 'municipality',
      uf,
      name: `Municipio ${i}`,
      population: 1_000 + (i % 5_000) * 10,
      avgIncomeBrl: 850 + (i % 2_600),
      incomeTier: tiers[i % tiers.length],
      source: 'fixture',
    });
  }
  store.upsertRegions(regions, 1_000);

  const macro: MacroSeriesInput[] = [
    { source: 'bcb_macro', seriesKey: 'usd_brl_ptax_sell', period: '2026-11-10', value: 5.2, unit: 'BRL' },
    { source: 'bcb_macro', seriesKey: 'usd_brl_ptax_sell', period: '2026-11-20', value: 5.8, unit: 'BRL' },
    { source: 'bcb_macro', seriesKey: 'usd_brl_ptax_sell', period: '2026-12-02', value: 5.5, unit: 'BRL' },
    { source: 'bcb_macro', seriesKey: 'usd_brl_ptax_sell', period: '2026-12-03', value: 5.6065, unit: 'BRL' },
    { source: 'bcb_macro', seriesKey: 'usd_cny', period: '2026-12-03', value: 7.1, unit: 'CNY_per_USD' },
    { source: 'bcb_macro', seriesKey: 'meta_selic', period: '2026-12-03', value: 13.75, unit: '% a.a.' },
    { source: 'bcb_macro', seriesKey: 'ipca_monthly', period: '2026-10-01', value: 0.14, unit: '% a.m.' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_china_total', period: '2025-10', value: 7_000_000, unit: 'USD_FOB' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_china_total', period: '2026-09', value: 8_000_000, unit: 'USD_FOB' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_china_total', period: '2026-10', value: 9_193_116, unit: 'USD_FOB' },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_3304', period: '2025-10', value: 1_000_000, unit: 'USD_FOB', extra: { ncmChapterLabel: 'Perfumaria, cosméticos e cuidados com a pele' } },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_3304', period: '2026-09', value: 1_000_000, unit: 'USD_FOB', extra: { ncmChapterLabel: 'Perfumaria, cosméticos e cuidados com a pele' } },
    { source: 'comex_stat', seriesKey: 'comex_import_usd_ncm_3304', period: '2026-10', value: 1_400_000, unit: 'USD_FOB', extra: { ncmChapterLabel: 'Perfumaria, cosméticos e cuidados com a pele' } },
  ];
  store.upsertMacroSeries(macro, 1_000);

  const items: MarketItemInput[] = [
    { source: 'fastmoss', itemType: 'product', externalId: 'FM-P-1', snapshotDate: '2026-12-03', title: 'skincare serum facial vitamina c', category: 'facial care', priceBrl: 49.9, rank: 1, metricValue: 1200, metricUnit: 'est_units', url: 'https://www.fastmoss.com/pt/e-commerce/detail/FM-P-1', extra: { derivation: 'sale_rank', videoId: 'v1' } },
    { source: 'amazon_br', itemType: 'product', externalId: 'AM-P-1', snapshotDate: '2026-12-03', title: 'skincare serum facial', category: 'facial care', priceBrl: 69.9, rank: 1, metricValue: 300, metricUnit: 'reviews', url: 'https://www.amazon.com.br/dp/AM-P-1' },
    { source: 'anvisa', itemType: 'regulation', externalId: 'anvisa:REG1', snapshotDate: '2026-12-03', title: 'serum facial registrado', category: 'cosmetica', brand: 'Empresa Publica', url: 'https://consultas.anvisa.gov.br/#/cosmeticos/', statusLabel: 'registro_ativo', extra: { company: 'Empresa Publica', registrationNumber: 'REG1', registered: true } },
  ];
  store.upsertMarketItems(items, '2026-12-03', 1_000);

  const signals: MarketSignalInput[] = [
    { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'video:v1', snapshotDate: '2026-12-03', title: 'skincare demo video', category: 'facial care', score: 80, volume: 500_000, url: 'https://www.fastmoss.com/pt/media-source/videoDetail/v1', extra: { kind: 'rising_video', diggCountShow: '642,1 mil', rank: 1 } },
    { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'video:v2', snapshotDate: '2026-12-03', title: 'serum demo video two', category: 'facial care', score: 70, volume: 600_000, url: 'https://www.fastmoss.com/pt/media-source/videoDetail/v2', extra: { kind: 'rising_video', diggCountShow: '5,2 mi', rank: 2 } },
    { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'video:v3', snapshotDate: '2026-12-03', title: 'serum demo video three', category: 'facial care', score: 60, volume: 700_000, url: 'https://www.fastmoss.com/pt/media-source/videoDetail/v3', extra: { kind: 'rising_video', diggCountShow: '1,5 bi', rank: 3 } },
    { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'creator:c1', snapshotDate: '2026-12-03', title: 'Creator One', category: 'facial care', score: 90_000, volume: 900, url: 'https://www.fastmoss.com/pt/influencer/detail/c1', extra: { kind: 'top_creator', rank: 1, followerCountShow: '120K', soldCountShow: '900', uniqueId: '@CreatorOne' } },
    { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'creator:c2', snapshotDate: '2026-12-03', title: 'Creator Two', category: 'facial care', score: 80_000, volume: 642_100, url: 'https://www.fastmoss.com/pt/influencer/detail/c2', extra: { kind: 'top_creator', rank: 2, followerCountShow: '642,1 mil', uniqueId: '@CreatorTwo', volumeBasis: 'followers' } },
    { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'creator:c3', snapshotDate: '2026-12-03', title: 'Creator Three', category: 'facial care', score: 70_000, volume: 642_150, url: 'https://www.fastmoss.com/pt/influencer/detail/c3', extra: { kind: 'top_creator', rank: 3, followerCountShow: '642,1 mil', uniqueId: '@CreatorThree' } },
    { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'shop:s1', snapshotDate: '2026-12-03', title: 'Shop One', category: 'facial care', score: 120_000, volume: 1_100, url: 'https://www.fastmoss.com/pt/shop-marketing/detail/s1', extra: { kind: 'top_shop', rank: 1, soldCountShow: '1.1K' } },
    { source: 'mercadolivre', signalType: 'rising_query', signalKey: 'rq:serum', snapshotDate: '2026-12-03', title: 'serum facial', category: 'beauty', score: 90, volume: 5_000, url: 'https://lista.mercadolivre.com.br/serum-facial' },
    { source: 'google_trends_br', signalType: 'rising_query', signalKey: 'rq:football', snapshotDate: '2026-12-03', title: 'flamengo ao vivo', category: 'sports', score: 95, volume: 8_000, url: 'https://trends.google.com/trends/explore?q=flamengo' },
  ];
  store.upsertMarketSignals(signals, '2026-12-03', 1_000);

  const factors: MarketFactorInput[] = [
    { entityType: 'concept', entityKey: 'skincare_serum', entityLabel: 'Skincare', factorName: 'F_composite_opportunity', snapshotDate: '2026-12-03', rawValue: 0.42, zscore: 0.8, rankPct: 95, sampleSize: 4, inputs: { presentFactorCount: 4, breakdown: { F_tiktok_velocity: { present: true, weight: 0.35, zscore: 1.1, contribution: 0.385, rawValue: 7.2, rankPct: 92 } } } },
    { entityType: 'concept', entityKey: 'skincare_serum', entityLabel: 'Skincare', factorName: 'F_import_supply_wave', snapshotDate: '2026-12-03', rawValue: 40, zscore: 1.2, rankPct: 96, sampleSize: 2, inputs: { latestPeriod: '2026-10', latestValueUsdFob: 1_400_000 } },
    { entityType: 'creator', entityKey: 'creator:c1', entityLabel: 'Creator One', factorName: 'F_creator_efficiency', snapshotDate: '2026-12-03', rawValue: 8.2, zscore: 1, rankPct: 90, sampleSize: 1 },
    { entityType: 'shop', entityKey: 'shop:s1', entityLabel: 'Shop One', factorName: 'F_shop_momentum', snapshotDate: '2026-12-03', rawValue: 8.8, zscore: 1.1, rankPct: 91, sampleSize: 1 },
    { entityType: 'region', entityKey: 'SP', entityLabel: 'São Paulo', factorName: 'F_geo_income_index', snapshotDate: '2026-12-03', rawValue: 2999, zscore: 1, rankPct: 96, sampleSize: 200 },
    { entityType: 'region', entityKey: 'SP', entityLabel: 'São Paulo', factorName: 'F_geo_addressable_pool', snapshotDate: '2026-12-03', rawValue: 10.2, zscore: 1, rankPct: 97, sampleSize: 200 },
  ];
  store.upsertFactors(factors, '2026-12-03', 1_000);

  const runId = store.startRun('bcb_macro', '2026-12-03', 'default', 1_000);
  store.finishRun(runId, { status: 'ok', itemsFetched: 4, itemsUpserted: 4, httpStatus: 200, finishedAt: 1_100 });
  return store;
}

describe('public snapshot exporter', () => {
  it('exports a validated full bundle with compact municipalities, checksums, archives, and merged factor keys', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    const now = () => new Date('2026-12-04T12:00:00Z');
    try {
      const first = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now, precompress: true });
      assert.equal(first.validation.ok, true);
      assert.equal(first.validation.geoMunicipalitiesGzipBytes < 250 * 1024, true);
      assert.equal(Object.keys(first.bundle.geoMunicipalities.rows).length, 5571);
      assert.equal(first.bundle.geoStates.states.length, 27);
      assert.equal(first.bundle.health.connectors.length, 14);
      assert.equal(first.bundle.briefing.generatorMode, 'deterministic');
      assert.equal(first.bundle.briefing.factGatePassed, true);
      assert.equal(first.bundle.macro.latest.usdBrl, 5.6065);
      assert.equal(first.bundle.macro.latest.chinaImportMomPct, 14.914);
      assert.equal(first.bundle.factors.opportunityBoard[0]?.conceptKey, 'skincare_serum');
      assert.equal(first.bundle.catalog.creators['creator:c1']?.efficiencyScore, 8.2);
      assert.equal(first.bundle.catalog.shops['shop:s1']?.momentumScore, 8.8);
      assert.ok((first.bundle.catalog.categoryPriceBands.find(band => band.conceptKey === 'overall')?.medianBrl ?? 0) > 0);

      const requiredPaths = [
        'data/manifest.json',
        'data/briefing.json',
        'data/macro.json',
        'data/factors.json',
        'data/catalog.json',
        'data/reference.json',
        'data/geo-states.json',
        'data/geo-municipalities.json',
        'data/health.json',
        'data/editions/2026-12-03.json',
        'llms.txt',
      ];
      for (const relativePath of requiredPaths) {
        assert.equal(existsSync(path.join(outDir, relativePath)), true, relativePath);
      }
      assert.equal(existsSync(path.join(outDir, 'data/briefing.json.gz')), true);
      const briefingText = readFileSync(path.join(outDir, 'data/briefing.json'), 'utf8');
      const briefingSha = createHash('sha256').update(briefingText, 'utf8').digest('hex');
      assert.equal(first.bundle.manifest.files['data/briefing.json']?.sha256, briefingSha);
      assert.equal(first.bundle.manifest.files['data/briefing.json']?.bytes, Buffer.byteLength(briefingText, 'utf8'));
      assert.ok(readFileSync(path.join(outDir, 'llms.txt'), 'utf8').includes('/data/manifest.json'));
      assert.equal(gzipSync(readFileSync(path.join(outDir, 'data/geo-municipalities.json'), 'utf8')).byteLength < 250 * 1024, true);

      const second = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-04', now });
      assert.deepEqual(second.bundle.manifest.editions.map(edition => edition.date), ['2026-12-04', '2026-12-03']);
      const third = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-04', now });
      assert.deepEqual(third.bundle.manifest.editions.map(edition => edition.date), ['2026-12-04', '2026-12-03']);
      assert.equal(validatePublicBundle(third.bundle).ok, true);
      const corrupted = JSON.parse(JSON.stringify(third.bundle)) as PublicSnapshotBundle;
      const briefingEntry = corrupted.manifest.files['data/briefing.json'];
      assert.ok(briefingEntry);
      briefingEntry.sha256 = '0'.repeat(64);
      assert.equal(validatePublicBundle(corrupted).ok, false);
    } finally {
      store.close();
    }
  });

  it('keeps private overlay contracts keyed by canonical public join keys', () => {
    const overlay: PrivateOverlayBundle = {
      schemaVersion: PRIVATE_OVERLAY_SCHEMA_VERSION,
      scope: 'private_overlay',
      market: 'BR',
      generatedAt: '2026-12-04T12:00:00.000Z',
      tenantLabel: 'tenant-fixture',
      period: { startDate: '2026-11-04', endDate: '2026-12-03', windowDays: 30, currency: 'BRL' },
      fxAnchor: { usdBrl: 5.6065, cnyBrl: 0.789648 },
      availableLenses: ['geo_profit', 'creator_credit', 'sku_economics', 'buyer_pain', 'ad_creative_economics'],
      geoProfit: [{ stateCode: 'SP', ibgeCode: '3550308', cepPrefix: '01000', orderCount: 10, gmvBrl: 1000, netMarginPct: 12, returnRatePct: 3, avgShippingBrl: 18, roas: 2.1, adAction: 'scale', rtoRatePct: 1.5, deliverySuccessRatePct: 96, avgTransitDays: 2, freightToGmvPct: 8, icmsDifalPct: 0, primaryCarrier: 'correios', shopKey: 'shop:main', channel: 'tiktok_shop_br', fulfillmentMode: 'local_cnpj_self' }],
      creatorCredit: [{ creatorKey: 'creator:c1', creatorHandle: 'creatorone', samplesSent: 4, samplesDelivered: 4, pendingWithinWindow: 1, videosPublished: 3, fulfillmentRatePct: 75, avgReplyHours: 8, avgDaysToPublish: 5, sampleCostBrl: 120, gmvGeneratedBrl: 900, netGmvAfterReturnsBrl: 860, commissionPaidBrl: 90, netRoas: 1.8, creditTier: 'trusted', contentFormat: 'video', sparkAdsAuthorized: true, shopKey: 'shop:main', channel: 'tiktok_shop_br' }],
      skuEconomics: [{ conceptKey: 'skincare_serum', productKey: 'product:fastmoss:FM-P-1', sellerSku: 'SERUM-30ML', platformItemId: 'FM-P-1', gtin: '7890000000000', ncmCode: '33049990', unitsSold: 40, gmvBrl: 1996, avgSellingPriceBrl: 49.9, adSpendBrl: 300, adGmvBrl: 900, affiliateGmvBrl: 500, organicGmvBrl: 596, paidRoas: 3, blendedRoas: 6.65, breakevenRoas: 2.2, landedCostRmb: 18, cogsRmb: 15, landedCostBrl: 14.2, platformFeePct: 12, affiliateCommissionPct: 10, effectiveTaxPct: 8, avgFreightCostBrl: 7.5, actualReturnRatePct: 3, actualCommissionPct: 12, netMarginPct: 16, stockDays: 30, reorderLeadDays: 45, settlementDays: 15, shopKey: 'shop:main', channel: 'tiktok_shop_br', fulfillmentMode: 'local_cnpj_self' }],
      buyerPain: [{ conceptKey: 'skincare_serum', topObjections: [{ label: 'price', sharePct: 40 }], returnReasons: [{ reason: 'size', sharePct: 20 }], sampleCount: 25, shopKey: 'shop:main', channel: 'tiktok_shop_br' }],
      adCreatives: [{ creativeId: 'creative:1', videoKey: 'video:v1', productKey: 'product:fastmoss:FM-P-1', sellerSku: 'SERUM-30ML', creatorKey: 'creator:c1', creatorHandle: 'creatorone', spendBrl: 300, gmvBrl: 900, roas: 3, ctrPct: 1.8, hook3sRatePct: 42, daysActive: 9, fatigueStatus: 'stable', shopKey: 'shop:main', channel: 'tiktok_shop_br' }],
    };

    assert.equal(overlay.geoProfit[0]?.stateCode, 'SP');
    assert.equal(overlay.creatorCredit[0]?.creatorKey, 'creator:c1');
    assert.equal(overlay.skuEconomics[0]?.conceptKey, 'skincare_serum');
    assert.equal(overlay.buyerPain[0]?.conceptKey, 'skincare_serum');
    assert.equal(overlay.period?.windowDays, 30);
    assert.equal(overlay.fxAnchor?.cnyBrl, 0.789648);
    assert.equal(overlay.adCreatives?.[0]?.fatigueStatus, 'stable');
    assert.equal(overlay.geoProfit[0]?.rtoRatePct, 1.5);
    assert.equal(overlay.skuEconomics[0]?.paidRoas, 3);
    assert.equal(overlay.skuEconomics[0]?.reorderLeadDays, 45);
    assert.equal(overlay.creatorCredit[0]?.creatorHandle, 'creatorone');
  });
});

describe('publish merchant audit regressions', () => {
  it('parses Portuguese compact suffixes without inflating mil into millions', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      assert.equal(result.bundle.catalog.viralVideos.find(video => video.videoKey === 'video:v1')?.likes, 642_100);
      assert.equal(result.bundle.catalog.viralVideos.find(video => video.videoKey === 'video:v2')?.likes, 5_200_000);
      assert.equal(result.bundle.catalog.viralVideos.find(video => video.videoKey === 'video:v3')?.likes, 1_500_000_000);
    } finally {
      store.close();
    }
  });

  it('selects the highest-specificity concept instead of the first broad match', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      store.upsertMarketItems([
        { source: 'amazon_br', itemType: 'product', externalId: 'AM-P-SUN', snapshotDate: '2026-12-03', title: 'protetor solar facial fps 50', category: 'facial care', priceBrl: 59.9, rank: 2, metricValue: 100, metricUnit: 'reviews', url: 'https://www.amazon.com.br/dp/AM-P-SUN' },
      ], '2026-12-03', 1_001);
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      assert.equal(result.bundle.catalog.products.find(product => product.externalId === 'AM-P-SUN')?.conceptKey, 'sunscreen');
    } finally {
      store.close();
    }
  });

  it('keeps follower-only creator sales empty and exports a clean creator handle', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const followerOnly = result.bundle.catalog.creators['creator:c2'];
      assert.equal(followerOnly?.soldCount, null);
      assert.equal(result.bundle.catalog.creators['creator:c3']?.soldCount, null);
      assert.equal(followerOnly?.creatorHandle, 'creatortwo');
      assert.equal(result.bundle.catalog.creators['creator:c1']?.creatorHandle, 'creatorone');
    } finally {
      store.close();
    }
  });

  it('exports macro YoY, FX volatility, CNY estimate, and tagged commerce trend rows', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const macro = result.bundle.macro;
      assert.equal(macro.latest.usdBrl30dVolatilityPct, 11.5385);
      assert.equal(macro.latest.cnyBrlEstimate, 0.789648);
      assert.equal(macro.series.chinaImportTotal.find(point => point.period === '2026-10')?.yoyPct, 31.3302);
      assert.equal(macro.series.chinaImportTotal.find(point => point.period === '2026-09')?.momPct, null);
      assert.equal(macro.series.ncmImports[0]?.points.find(point => point.period === '2026-10')?.yoyPct, 40);
      assert.equal(macro.series.ncmImports[0]?.points.find(point => point.period === '2026-09')?.momPct, null);
      assert.equal(result.bundle.catalog.risingQueries.find(row => row.source === 'mercadolivre')?.queryKind, 'commerce');
      assert.equal(result.bundle.catalog.risingQueries.find(row => row.source === 'google_trends_br')?.queryKind, 'general_trend');
      assert.deepEqual(result.bundle.catalog.risingQueryCounts, { commerce: 1, generalTrend: 1, total: 2 });
    } finally {
      store.close();
    }
  });

  it('exports reference.json with 27 UF freight rows and a manifest checksum', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), precompress: true });
      const reference = result.bundle.reference;
      assert.equal(reference.stateFreight.length, 27);
      assert.deepEqual(new Set(reference.stateFreight.map(row => row.stateCode)), new Set(UF_CODES));
      assert.ok(reference.stateFreight.every(row => row.relativeFreightMultiplier > 0 && row.typicalTransitDaysMin <= row.typicalTransitDaysMax));
      assert.equal(reference.stateFreight.find(row => row.stateCode === 'SP')?.interstateIcmsFromSpPct, null);
      assert.ok(reference.taxAndFees.remessaConformeCrossBorder.some(row => row.referenceStatus === 'historical_benchmark' && row.importTaxPct === 20));
      assert.ok(reference.taxAndFees.remessaConformeCrossBorder.some(row => row.referenceStatus === 'current_reference' && row.importTaxPct === 0));
      assert.equal(reference.taxAndFees.platformFees.length, 4);
      assert.ok(reference.retailCalendar.length >= 8);
      assert.equal(reference.retailCalendar.find(row => row.key === 'black_friday')?.seaFreightPrepCutoffDate, '2026-10-08');
      assert.equal(existsSync(path.join(outDir, 'data/reference.json')), true);
      const referenceText = readFileSync(path.join(outDir, 'data/reference.json'), 'utf8');
      const referenceSha = createHash('sha256').update(referenceText, 'utf8').digest('hex');
      assert.equal(result.bundle.manifest.files['data/reference.json']?.sha256, referenceSha);
      assert.equal(validatePublicBundle(result.bundle).ok, true);
    } finally {
      store.close();
    }
  });

  it('removes static census recitation and counts never-run connectors in attention risk notes', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const allText = [result.bundle.briefing.headline, result.bundle.briefing.executiveSummary, ...result.bundle.briefing.insights.flatMap(insight => [insight.title, insight.summary, insight.implication])].join('\n');
      assert.equal(allText.includes('2999'), false);
      assert.equal(allText.includes('州均月收入最高值'), false);
      const attentionFact = result.bundle.briefing.facts.find(item => item.label === '需要关注的连接器数');
      assert.equal(attentionFact?.value, 13);
      assert.equal(result.bundle.edition.healthSummary.attentionCount, 13);
      assert.equal(result.bundle.health.statusCounts.never_run, 13);
      assert.ok(result.bundle.briefing.riskNotes.some(note => note.includes(attentionFact?.formatted ?? '13')));
      assert.ok(result.bundle.briefing.riskNotes.some(note => note.includes('meta_ad_library')));
      assert.ok(result.bundle.briefing.facts.some(item => item.label === 'USD/BRL 30日高低振幅' && item.value === 11.54));
      assert.ok(result.bundle.briefing.facts.some(item => item.label === '1000美元采购额30天高低成本差' && item.value === 600));
      assert.ok(result.bundle.briefing.facts.some(item => item.label === '10000元人民币采购额折算BRL成本' && item.value === 7896.48));
      assert.ok(result.bundle.briefing.facts.some(item => item.category === 'supply_wave' && item.label.includes('NCM 3304') && item.label.includes('同比') && item.value === 40));
      assert.ok(result.bundle.briefing.facts.some(item => item.label === 'TikTok/FastMoss样本价格中位数' && item.value === 49.9));
      assert.ok(result.bundle.briefing.facts.some(item => item.label === '货架电商样本价格中位数' && item.value === 69.9));
      assert.ok(result.bundle.briefing.insights.some(insight => insight.summary.includes('多因子互证') || insight.summary.includes('覆盖偏低')));
      assert.ok(result.bundle.briefing.insights.some(insight => insight.summary.includes('采购基准')));
      assert.ok(result.bundle.briefing.insights.some(insight => insight.summary.includes('价格中位数')));
      assert.equal(result.bundle.briefing.factGatePassed, true);
    } finally {
      store.close();
    }
  });

  it('uses private overlay schema v1.1', () => {
    assert.equal(PRIVATE_OVERLAY_SCHEMA_VERSION, '1.1');
  });
});
