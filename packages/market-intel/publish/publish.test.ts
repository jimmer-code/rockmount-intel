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
  type BrazilUfCode,
  type BriefingEvidencePack,
  type BriefingFact,
  type DailyBriefingSnapshot,
  type PrivateOverlayBundle,
  type PublicSnapshotBundle,
} from './contract.ts';
import { scanPublicSafety, validatePublicBundle, verifyBriefingFacts } from './fact-gate.ts';
import { buildBriefingEvidencePack, generateDeterministicBriefing, generateLlmBriefing } from './briefing.ts';
import { exportPublicSnapshot } from './exporter.ts';
import {
  BRAZIL_UF_CODES,
  PREP_LEAD_TIME_PRESETS,
  STATE_INTERNAL_ICMS_PCT,
  buildBrazilReferenceSnapshot,
  computeDifalPct,
  getInternalIcmsPct,
  getInterstateIcmsPct,
} from './brazil-reference.ts';
import { resolveCnyBrlCrossRate } from './fx-cross.ts';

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
      assert.equal(macro.latest.cnyBrlDate, '2026-12-03');
      assert.equal(macro.latest.cnyBrlSource, 'bcb_cross_rate');
      assert.equal(macro.latest.cnyBrlStatus, 'ok');
      assert.equal(macro.latest.cnyBrlWarning, null);
      assert.equal(macro.latest.impliedUsdCny, 7.1);
      assert.equal(macro.latest.usdCny, 7.1);
      assert.equal(macro.latest.fxDateGapDays, 0);
      assert.equal(macro.series.chinaImportTotal.find(point => point.period === '2026-10')?.yoyPct, 31.3302);
      assert.equal(macro.series.chinaImportTotal.find(point => point.period === '2026-09')?.momPct, null);
      assert.equal(macro.series.ncmImports[0]?.points.find(point => point.period === '2026-10')?.yoyPct, 40);
      assert.equal(macro.series.ncmImports[0]?.points.find(point => point.period === '2026-09')?.momPct, null);
      assert.equal(result.bundle.catalog.risingQueries.find(row => row.source === 'mercadolivre')?.queryKind, 'commerce');
      assert.equal(result.bundle.catalog.risingQueries.find(row => row.source === 'google_trends_br'), undefined);
      assert.deepEqual(result.bundle.catalog.risingQueryCounts, { commerce: 1, generalTrend: 0, total: 1, filteredGeneralTrend: 1 });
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
      assert.equal(reference.taxAndFees.vetSpreadPct, 2);
      assert.equal(reference.defaultPrepLeadDays, 80);
      assert.ok(reference.retailCalendar.length >= 8);
      const blackFriday = reference.retailCalendar.find(row => row.key === 'black_friday');
      assert.equal(blackFriday?.seaFreightPrepCutoffDate, '2026-09-08');
      assert.equal(blackFriday?.nextSeaFreightPrepCutoffDate, '2027-09-07');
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

const SOUTH_SOUTHEAST_UF = new Set(['SP', 'RJ', 'MG', 'PR', 'SC', 'RS']);

describe('brazil reference interstate ICMS rules', () => {
  it('exposes the 27 UF codes with internal modal rates', () => {
    assert.equal(BRAZIL_UF_CODES.length, 27);
    assert.equal(new Set(BRAZIL_UF_CODES).size, 27);
    for (const uf of BRAZIL_UF_CODES) {
      assert.equal(typeof STATE_INTERNAL_ICMS_PCT[uf], 'number', uf);
      assert.ok(getInternalIcmsPct(uf) >= 17 && getInternalIcmsPct(uf) <= 23, uf);
    }
  });

  it('returns null for same-state operations and 4% for imported goods on every interstate pair', () => {
    for (const uf of BRAZIL_UF_CODES) {
      assert.equal(getInterstateIcmsPct(uf, uf, 'domestic'), null);
      assert.equal(getInterstateIcmsPct(uf, uf, 'imported'), null);
      assert.equal(computeDifalPct(uf, uf, 'imported'), 0);
    }
    for (const origin of BRAZIL_UF_CODES) {
      for (const dest of BRAZIL_UF_CODES) {
        if (origin === dest) continue;
        assert.equal(getInterstateIcmsPct(origin, dest, 'imported'), 4, `${origin}->${dest}`);
      }
    }
    assert.equal(getInterstateIcmsPct('SP', 'RJ', 'imported'), 4);
    assert.equal(getInterstateIcmsPct('SP', 'AC', 'imported'), 4);
    assert.equal(getInterstateIcmsPct('SC', 'SP', 'imported'), 4);
    assert.equal(getInterstateIcmsPct('BA', 'SP', 'imported'), 4);
  });

  it('applies the domestic 12%/7% matrix across all 27x27 pairs', () => {
    assert.equal(getInterstateIcmsPct('SP', 'RJ'), 12);
    assert.equal(getInterstateIcmsPct('SP', 'ES'), 7);
    assert.equal(getInterstateIcmsPct('SP', 'AC'), 7);
    assert.equal(getInterstateIcmsPct('ES', 'SP'), 12);
    assert.equal(getInterstateIcmsPct('BA', 'SP'), 12);
    assert.equal(getInterstateIcmsPct('SC', 'RJ'), 12);
    assert.equal(getInterstateIcmsPct('SC', 'MA'), 7);
    for (const origin of BRAZIL_UF_CODES) {
      for (const dest of BRAZIL_UF_CODES) {
        if (origin === dest) continue;
        const expected = SOUTH_SOUTHEAST_UF.has(origin)
          ? (SOUTH_SOUTHEAST_UF.has(dest) ? 12 : 7)
          : 12;
        assert.equal(getInterstateIcmsPct(origin, dest, 'domestic'), expected, `${origin}->${dest}`);
      }
    }
  });

  it('computes DIFAL as destination internal rate minus interstate rate', () => {
    assert.equal(computeDifalPct('SP', 'RJ'), 8);
    assert.equal(computeDifalPct('SP', 'ES'), 10);
    assert.equal(computeDifalPct('SP', 'RJ', 'imported'), 16);
    assert.equal(computeDifalPct('SP', 'SP'), 0);
    assert.equal(getInternalIcmsPct('MA'), 23);
  });

  it('derives every interstateIcmsFromSpPct row from the shared rule', () => {
    const reference = buildBrazilReferenceSnapshot('2026-12-03', '2026-12-04T12:00:00.000Z');
    for (const row of reference.stateFreight) {
      assert.equal(row.interstateIcmsFromSpPct, getInterstateIcmsPct('SP', row.stateCode as BrazilUfCode, 'domestic'), row.stateCode);
    }
  });
});

describe('brazil reference platform fee tiers', () => {
  const reference = buildBrazilReferenceSnapshot('2026-12-03', '2026-12-04T12:00:00.000Z');
  const byChannel = new Map(reference.taxAndFees.platformFees.map(row => [row.channel, row]));

  it('models Shopee price bands and derives the legacy ranges', () => {
    const shopee = byChannel.get('shopee_br');
    assert.ok(shopee);
    assert.deepEqual(shopee.tiers?.map(tier => [tier.tierKey, tier.minPriceBrl, tier.maxPriceBrl, tier.commissionPct, tier.fixedFeeBrl]), [
      ['shopee_lt_80', 0, 80, 20, 4.5],
      ['shopee_80_to_99_99', 80, 100, 14, 16],
      ['shopee_100_to_199_99', 100, 200, 14, 20],
      ['shopee_gte_200', 200, null, 14, 26],
    ]);
    assert.deepEqual(shopee.commissionPctRange, [14, 20]);
    assert.deepEqual(shopee.fixedPerItemFeeBrlRange, [4.5, 26]);
    assert.deepEqual(shopee.priceCliffs?.map(cliff => [cliff.thresholdBrl, cliff.kind, cliff.recommendedBelowBrl]), [
      [80, 'fee_tier_jump', 79.9],
      [100, 'fee_tier_jump', 99.9],
      [200, 'fee_tier_jump', 199.9],
    ]);
    assert.equal(shopee.requiresLocalCnpj, false);
    assert.equal(shopee.supportsAffiliate, false);
  });

  it('models TikTok tiers and the non-refundable shipping program', () => {
    const tiktok = byChannel.get('tiktok_shop_br');
    assert.ok(tiktok);
    assert.deepEqual(tiktok.tiers?.map(tier => [tier.tierKey, tier.minPriceBrl, tier.maxPriceBrl, tier.commissionPct, tier.fixedFeeBrl]), [
      ['tiktok_lt_50', 0, 50, 10, 4],
      ['tiktok_gte_50', 50, null, 6, 6],
    ]);
    assert.deepEqual(tiktok.commissionPctRange, [6, 10]);
    assert.deepEqual(tiktok.fixedPerItemFeeBrlRange, [4, 6]);
    assert.deepEqual(tiktok.shippingFeeProgram, {
      enabledByDefault: true,
      ratePct: 6,
      capBrl: 50,
      refundableOnReturn: false,
      labelZh: 'Shipping Fee Program (6%，封顶 R$50，退货不退)',
      labelPt: 'Programa de Frete (6%, teto R$50, não reembolsável)',
    });
    assert.equal(tiktok.requiresLocalCnpj, true);
    assert.equal(tiktok.supportsAffiliate, true);
  });

  it('models Mercado Livre plans, the R$79 shipping cliff, and the legacy ranges', () => {
    const ml = byChannel.get('mercadolivre');
    assert.ok(ml);
    const classicoFull = ml.tiers?.find(tier => tier.tierKey === 'mercadolivre_classico_full');
    const premiumFull = ml.tiers?.find(tier => tier.tierKey === 'mercadolivre_premium_full');
    const classicoFlex = ml.tiers?.find(tier => tier.tierKey === 'mercadolivre_classico_flex_low');
    const premiumFlex = ml.tiers?.find(tier => tier.tierKey === 'mercadolivre_premium_flex_low');
    assert.equal(classicoFull?.commissionPct, 12);
    assert.deepEqual(classicoFull?.commissionPctRange, [10, 14]);
    assert.deepEqual(classicoFull?.fulfillmentTypes, ['full', 'coleta', 'agencia']);
    assert.equal(premiumFull?.commissionPct, 17);
    assert.deepEqual(premiumFull?.commissionPctRange, [15, 19]);
    assert.equal(classicoFlex?.fixedFeeBrl, 6.75);
    assert.deepEqual(classicoFlex?.fulfillmentTypes, ['flex', 'self']);
    assert.equal(premiumFlex?.fixedFeeBrl, 6.75);
    assert.deepEqual(ml.commissionPctRange, [10, 19]);
    assert.deepEqual(ml.fixedPerItemFeeBrlRange, [0, 6.75]);
    assert.equal(ml.freeShippingCliffBrl, 79);
    assert.deepEqual(ml.priceCliffs?.map(cliff => [cliff.cliffKey, cliff.thresholdBrl, cliff.kind, cliff.recommendedBelowBrl]), [
      ['ml_free_shipping_79', 79, 'free_shipping_mandatory', 78.9],
    ]);
    assert.ok(ml.notesZh.some(note => note.includes('Full/Coleta') && note.includes('固定费为 0') && note.includes('互斥')));
    assert.ok(ml.notesZh.some(note => note.includes('Flex/Self') && note.includes('R$6.75') && note.includes('自配送')));
    assert.ok(ml.notesZh.some(note => note.includes('≥R$79') && note.includes('强制包邮') && note.includes('互斥')));
    assert.equal(ml.requiresLocalCnpj, true);
  });

  it('models Amazon plans and derives the legacy ranges', () => {
    const amazon = byChannel.get('amazon_br');
    assert.ok(amazon);
    assert.deepEqual(amazon.tiers?.map(tier => [tier.tierKey, tier.commissionPct, tier.fixedFeeBrl, tier.planType]), [
      ['amazon_professional', 14, 0, 'professional'],
      ['amazon_individual', 14, 2, 'individual'],
    ]);
    assert.deepEqual(amazon.commissionPctRange, [10, 15]);
    assert.deepEqual(amazon.fixedPerItemFeeBrlRange, [0, 2]);
    assert.deepEqual(amazon.priceCliffs?.map(cliff => [cliff.cliffKey, cliff.thresholdBrl, cliff.kind, cliff.recommendedBelowBrl]), [
      ['amazon_fulfillment_cliff_79', 79, 'fee_tier_jump', 78.9],
    ]);
    const cliff = amazon.priceCliffs?.[0];
    assert.ok(cliff?.descriptionZh.includes('R$5.65'));
    assert.ok(cliff?.descriptionZh.includes('R$6.05'));
    assert.ok(cliff?.descriptionZh.includes('R$10.05'));
    assert.ok(cliff?.descriptionZh.includes('R$15.55+'));
    assert.ok(cliff?.descriptionPt.includes('R$5,65'));
    assert.ok(cliff?.descriptionPt.includes('R$15,55+'));
    assert.ok(amazon.notesZh.some(note => note.includes('FBA/DBA') && note.includes('重量分档') && note.includes('互斥')));
    assert.equal(amazon.requiresLocalCnpj, true);
  });

  it('adds tax benchmarks for vet spread, imported ICMS, and lucro presumido', () => {
    assert.equal(reference.taxAndFees.vetSpreadPct, 2);
    assert.equal(reference.taxAndFees.localCnpj.importedInterstateIcmsPct, 4);
    assert.deepEqual(reference.taxAndFees.localCnpj.lucroPresumidoRef, { pisCofinsPct: 3.65, irpjCsllEffectivePct: 2.28 });
  });
});

describe('brazil reference prep lead time presets', () => {
  const reference = buildBrazilReferenceSnapshot('2026-12-03', '2026-12-04T12:00:00.000Z');

  it('exposes the 80/15/7 day presets with additive segments', () => {
    assert.equal(PREP_LEAD_TIME_PRESETS.length, 3);
    const sea = PREP_LEAD_TIME_PRESETS.find(preset => preset.presetKey === 'sea_80d');
    assert.ok(sea);
    assert.equal(sea.totalDays, 80);
    assert.deepEqual(sea.segments.map(segment => [segment.key, segment.days]), [
      ['factory', 15],
      ['sea_freight', 40],
      ['customs', 15],
      ['warehouse_inbound', 10],
    ]);
    assert.equal(sea.segments.reduce((sum, segment) => sum + segment.days, 0), 80);
    assert.equal(PREP_LEAD_TIME_PRESETS.find(preset => preset.presetKey === 'air_15d')?.totalDays, 15);
    assert.equal(PREP_LEAD_TIME_PRESETS.find(preset => preset.presetKey === 'local_7d')?.totalDays, 7);
    assert.equal(reference.defaultPrepLeadDays, 80);
    assert.deepEqual(reference.prepLeadTimePresets?.map(preset => preset.presetKey), ['sea_80d', 'air_15d', 'local_7d']);
  });

  it('derives 80-day cutoffs and per-preset cutoffs for each retail date', () => {
    const blackFriday = reference.retailCalendar.find(row => row.key === 'black_friday');
    assert.ok(blackFriday);
    assert.equal(blackFriday.seaFreightPrepCutoffDays, 80);
    assert.equal(blackFriday.seaFreightPrepCutoffDate, '2026-09-08');
    assert.equal(blackFriday.nextDate, '2027-11-26');
    assert.equal(blackFriday.nextSeaFreightPrepCutoffDate, '2027-09-07');
    assert.deepEqual(blackFriday.cutoffByPreset, {
      sea_80d: { date2026: '2026-09-08', nextDate: '2027-09-07', totalDays: 80 },
      air_15d: { date2026: '2026-11-12', nextDate: '2027-11-11', totalDays: 15 },
      local_7d: { date2026: '2026-11-20', nextDate: '2027-11-19', totalDays: 7 },
    });
    assert.deepEqual(blackFriday.prepSegments?.map(segment => segment.days), [15, 40, 15, 10]);
    assert.ok(blackFriday.prepReminderZh.includes('80'));

    const christmas = reference.retailCalendar.find(row => row.key === 'christmas');
    assert.equal(christmas?.seaFreightPrepCutoffDate, '2026-10-06');
  });
});

describe('cny brl cross-rate resolution', () => {
  const usdBrl = [{ period: '2026-12-03', value: 5.6065, source: 'bcb_macro' }];

  it('derives the valid 2026-12-03 rate from USD/BRL and USD/CNY', () => {
    const result = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [{ period: '2026-12-03', value: 6.6587, source: 'bcb_macro' }],
    });
    assert.equal(result.cnyBrlEstimate, 0.841981);
    assert.equal(result.cnyBrlDate, '2026-12-03');
    assert.equal(result.cnyBrlSource, 'bcb_cross_rate');
    assert.equal(result.cnyBrlStatus, 'ok');
    assert.equal(result.cnyBrlWarning, null);
    assert.equal(result.impliedUsdCny, 6.6587);
    assert.equal(result.usdCny, 6.6587);
    assert.equal(result.fxDateGapDays, 0);
  });

  it('prefers the same-source ECB cross over mixed-source input and direct quotes', () => {
    const result = resolveCnyBrlCrossRate({
      usdBrlSeries: [{ period: '2026-12-03', value: 5.7035, source: 'bcb_macro' }],
      usdCnySeries: [{ period: '2026-12-03', value: 6.6706, source: 'bcb_macro', extra: { brlRate: 5.699 } }],
      directCnySeries: [{ period: '2026-12-03', value: 0.2, source: 'unverified_direct' }],
    });
    assert.equal(result.cnyBrlEstimate, 0.854346);
    assert.equal(result.cnyBrlSource, 'frankfurter_ecb_cross');
    assert.equal(result.cnyBrlStatus, 'ok');
    assert.equal(result.impliedUsdCny, 6.6759);
    assert.equal(result.usdCny, 6.6706);
  });

  it('prefers an exact date and otherwise the closest observation within three days', () => {
    const usdCnySeries = [
      { period: '2026-11-20', value: 7.1 },
      { period: '2026-12-02', value: 6.66 },
      { period: '2026-12-06', value: 6.7 },
    ];
    const closest = resolveCnyBrlCrossRate({ usdBrlSeries: usdBrl, usdCnySeries });
    assert.equal(closest.cnyBrlEstimate, 0.841817);
    assert.equal(closest.cnyBrlDate, '2026-12-02');
    assert.equal(closest.fxDateGapDays, 1);
    assert.equal(closest.cnyBrlStatus, 'ok');

    const exact = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [...usdCnySeries, { period: '2026-12-03', value: 6.6587 }],
    });
    assert.equal(exact.cnyBrlEstimate, 0.841981);
    assert.equal(exact.cnyBrlDate, '2026-12-03');
    assert.equal(exact.fxDateGapDays, 0);
  });

  it('degrades a lag of more than three days and a mismatch of more than seven days', () => {
    const lag = resolveCnyBrlCrossRate({
      usdBrlSeries: [{ period: '2026-12-10', value: 5.6065 }],
      usdCnySeries: [{ period: '2026-12-05', value: 6.6587 }],
    });
    assert.equal(lag.fxDateGapDays, 5);
    assert.equal(lag.cnyBrlStatus, 'degraded');
    assert.equal(lag.cnyBrlWarning, 'cny_brl_date_lag');
    assert.equal(lag.cnyBrlEstimate, 0.841981);

    const mismatch = resolveCnyBrlCrossRate({
      usdBrlSeries: [{ period: '2026-12-15', value: 5.6065 }],
      usdCnySeries: [{ period: '2026-12-05', value: 6.6587 }],
    });
    assert.equal(mismatch.fxDateGapDays, 10);
    assert.equal(mismatch.cnyBrlStatus, 'degraded');
    assert.equal(mismatch.cnyBrlWarning, 'cny_brl_date_mismatch');
  });

  it('falls back to the same-source ECB cross when the FX dates diverge', () => {
    const result = resolveCnyBrlCrossRate({
      usdBrlSeries: [{ period: '2026-12-10', value: 5.6065 }],
      usdCnySeries: [{ period: '2026-12-01', value: 6.6587, extra: { brlRate: 5.5 } }],
    });
    assert.equal(result.fxDateGapDays, 9);
    assert.equal(result.cnyBrlEstimate, 0.825987);
    assert.equal(result.cnyBrlSource, 'frankfurter_ecb_fallback');
    assert.equal(result.cnyBrlStatus, 'degraded');
    assert.equal(result.cnyBrlWarning, 'cny_brl_date_mismatch_fallback');
  });

  it('degrades moderate source divergence and rejects extreme divergence', () => {
    const divergent = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [{ period: '2026-12-03', value: 6.6587, extra: { brlRate: 5.046 } }],
    });
    assert.equal(divergent.cnyBrlStatus, 'degraded');
    assert.equal(divergent.cnyBrlWarning, 'cny_brl_source_divergence');
    assert.equal(divergent.cnyBrlEstimate, 0.757806);
    assert.equal(divergent.cnyBrlSource, 'frankfurter_ecb_cross');
    assert.equal(divergent.impliedUsdCny, 7.3983);
    assert.equal(divergent.usdCny, 6.6587);

    const extreme = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [{ period: '2026-12-03', value: 6.6587, extra: { brlRate: 4.4 } }],
    });
    assert.equal(extreme.cnyBrlEstimate, null);
    assert.equal(extreme.cnyBrlStatus, 'invalid');
    assert.equal(extreme.cnyBrlWarning, 'cny_brl_source_divergence_extreme');
    assert.equal(extreme.usdCny, 6.6587);
  });

  it('rejects an implied USD/CNY outside the plausible band', () => {
    const result = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [{ period: '2026-12-03', value: 0.9 }],
    });
    assert.equal(result.cnyBrlEstimate, null);
    assert.equal(result.cnyBrlStatus, 'invalid');
    assert.equal(result.cnyBrlWarning, 'cny_brl_implied_usd_cny_out_of_range');
    assert.equal(result.impliedUsdCny, 0.9);
    assert.equal(result.usdCny, 0.9);
  });

  it('uses a direct CNY/BRL quote only when USD/CNY is absent and the implied rate is plausible', () => {
    const crossWins = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [{ period: '2026-12-03', value: 6.6587, source: 'bcb_macro' }],
      directCnySeries: [{ period: '2026-12-03', value: 0.2, source: 'unverified_direct' }],
    });
    assert.equal(crossWins.cnyBrlEstimate, 0.841981);
    assert.equal(crossWins.cnyBrlSource, 'bcb_cross_rate');
    assert.equal(crossWins.cnyBrlStatus, 'ok');
    assert.equal(crossWins.usdCny, 6.6587);

    const direct = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [],
      directCnySeries: [{ period: '2026-12-03', value: 0.8419813, source: 'bcb_macro' }],
    });
    assert.equal(direct.cnyBrlEstimate, 0.8419813);
    assert.equal(direct.cnyBrlStatus, 'ok');
    assert.equal(direct.impliedUsdCny, 6.6587);
    assert.equal(direct.cnyBrlSource, 'bcb_macro');
    assert.equal(direct.usdCny, null);

    const corrupt = resolveCnyBrlCrossRate({
      usdBrlSeries: usdBrl,
      usdCnySeries: [],
      directCnySeries: [{ period: '2026-12-03', value: 0.2, source: 'bcb_macro' }],
    });
    assert.equal(corrupt.cnyBrlEstimate, null);
    assert.equal(corrupt.cnyBrlStatus, 'invalid');
    assert.equal(corrupt.cnyBrlWarning, 'cny_brl_implied_usd_cny_out_of_range');
    assert.equal(corrupt.usdCny, null);
  });

  it('resolves the same-source ECB pair even when BCB PTAX is missing', () => {
    const result = resolveCnyBrlCrossRate({
      usdBrlSeries: [],
      usdCnySeries: [{ period: '2026-12-04', value: 6.6706, extra: { brlRate: 5.7035 } }],
    });
    assert.equal(result.cnyBrlEstimate, 0.855021);
    assert.equal(result.cnyBrlDate, '2026-12-04');
    assert.equal(result.cnyBrlSource, 'frankfurter_ecb_cross');
    assert.equal(result.cnyBrlStatus, 'ok');
    assert.equal(result.cnyBrlWarning, null);
    assert.equal(result.impliedUsdCny, 6.6706);
    assert.equal(result.usdCny, 6.6706);
    assert.equal(result.fxDateGapDays, null);

    const outOfRange = resolveCnyBrlCrossRate({
      usdBrlSeries: [],
      usdCnySeries: [{ period: '2026-12-04', value: 0.9, extra: { brlRate: 5.7035 } }],
    });
    assert.equal(outOfRange.cnyBrlEstimate, null);
    assert.equal(outOfRange.cnyBrlStatus, 'invalid');
    assert.equal(outOfRange.cnyBrlWarning, 'cny_brl_implied_usd_cny_out_of_range');
  });

  it('reports missing series as degraded rather than fabricating a rate', () => {
    const result = resolveCnyBrlCrossRate({ usdBrlSeries: [], usdCnySeries: [], directCnySeries: [] });
    assert.equal(result.cnyBrlEstimate, null);
    assert.equal(result.cnyBrlStatus, 'degraded');
    assert.equal(result.cnyBrlWarning, 'cny_brl_series_missing');
    assert.equal(result.usdCny, null);
  });
});

describe('publish fx gate and briefing degradation', () => {
  it('rejects corrupted FX values and stale implied USD/CNY in validatePublicBundle', async () => {
    const store = createPopulatedStore();
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const cloneBundle = () => JSON.parse(JSON.stringify(result.bundle)) as PublicSnapshotBundle;
      assert.equal(validatePublicBundle(result.bundle).violations.some(violation => violation.code === 'fx_cross_rate_mismatch'), false);

      for (const badEstimate of [0, -0.2, 0.2, 2.5]) {
        const corrupted = cloneBundle();
        corrupted.macro.latest.cnyBrlEstimate = badEstimate;
        assert.ok(validatePublicBundle(corrupted).violations.some(violation => violation.code === 'fx_cross_rate_implausible'), `estimate ${badEstimate}`);
      }

      const invalidBundle = cloneBundle();
      invalidBundle.macro.latest.cnyBrlEstimate = null;
      invalidBundle.macro.latest.cnyBrlStatus = 'invalid';
      invalidBundle.macro.latest.cnyBrlWarning = 'cny_brl_source_divergence_extreme';
      const invalidStatus = validatePublicBundle(invalidBundle);
      assert.ok(invalidStatus.violations.some(violation => violation.code === 'fx_cross_rate_invalid' && violation.detail === 'cny_brl_source_divergence_extreme'));

      const mismatched = cloneBundle();
      mismatched.macro.latest.impliedUsdCny = (mismatched.macro.latest.impliedUsdCny ?? 0) + 0.1;
      assert.ok(validatePublicBundle(mismatched).violations.some(violation => violation.code === 'fx_cross_rate_mismatch'));
    } finally {
      store.close();
    }
  });

  it('blocks the exporter instead of publishing an implausible USD/CNY input', async () => {
    const store = createPopulatedStore();
    store.upsertMacroSeries([
      { source: 'bcb_macro', seriesKey: 'usd_cny', period: '2026-12-03', value: 0.9, unit: 'CNY_per_USD' },
    ], 1_001);
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const pack = buildBriefingEvidencePack(store, '2026-12-03');
      assert.equal(pack.cnyBrlStatus, 'invalid');
      const briefing = generateDeterministicBriefing(pack, { now: () => new Date('2026-12-04T12:00:00Z') });
      assert.equal(briefing.factGatePassed, true);
      assert.ok(briefing.riskNotes.some(note => note.includes('未通过交叉校验')));
      await assert.rejects(
        () => exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true }),
        (error: unknown) => error instanceof Error && error.message.includes('fx_cross_rate_invalid'),
      );
    } finally {
      store.close();
    }
  });

  it('blocks the exporter when BCB and ECB crosses diverge beyond the extreme bound', async () => {
    const store = createPopulatedStore();
    store.upsertMacroSeries([
      { source: 'bcb_macro', seriesKey: 'usd_cny', period: '2026-12-03', value: 6.6587, unit: 'CNY_per_USD', extra: { brlRate: 4.4 } },
    ], 1_001);
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      await assert.rejects(
        () => exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true }),
        (error: unknown) => error instanceof Error && error.message.includes('fx_cross_rate_invalid'),
      );
    } finally {
      store.close();
    }
  });

  it('adds a grounded risk note for degraded and invalid crosses without numbers', () => {
    const facts = [fact('F01', 5.6065, 'BRL', '5.61')];
    const degraded = generateDeterministicBriefing({ ...evidence(facts), cnyBrlStatus: 'degraded', cnyBrlWarning: 'cny_brl_date_lag' }, { now: () => new Date('2026-12-04T12:00:00Z') });
    assert.equal(degraded.factGatePassed, true);
    assert.ok(degraded.riskNotes.some(note => note.includes('交叉推算')));

    const invalid = generateDeterministicBriefing({ ...evidence(facts), cnyBrlStatus: 'invalid', cnyBrlWarning: 'cny_brl_source_divergence_extreme' }, { now: () => new Date('2026-12-04T12:00:00Z') });
    assert.equal(invalid.factGatePassed, true);
    assert.ok(invalid.riskNotes.some(note => note.includes('未通过交叉校验')));

    const missing = generateDeterministicBriefing({ ...evidence(facts), cnyBrlStatus: 'degraded', cnyBrlWarning: 'cny_brl_series_missing' }, { now: () => new Date('2026-12-04T12:00:00Z') });
    assert.equal(missing.factGatePassed, true);
    assert.ok(missing.riskNotes.some(note => note.includes('缺少可用')));
  });
});

describe('publish catalog cleaning rules', () => {
  it('drops non-commerce Google Trends rows and keeps commerce-matched ones', async () => {
    const store = createPopulatedStore();
    store.upsertMarketSignals([
      { source: 'google_trends_br', signalType: 'rising_query', signalKey: 'rq:serum-gt', snapshotDate: '2026-12-03', title: 'serum facial', category: 'beauty', score: 85, volume: 4_000, url: 'https://trends.google.com/trends/explore?q=serum' },
    ], '2026-12-03', 1_001);
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const queries = result.bundle.catalog.risingQueries;
      assert.equal(queries.some(query => query.term === 'flamengo ao vivo'), false);
      assert.equal(queries.some(query => query.source === 'google_trends_br' && query.term === 'serum facial' && query.queryKind === 'commerce'), true);
      assert.deepEqual(result.bundle.catalog.risingQueryCounts, { commerce: 2, generalTrend: 0, total: 2, filteredGeneralTrend: 1 });
    } finally {
      store.close();
    }
  });

  it('caps viral videos at two per canonical product bucket', async () => {
    const store = createPopulatedStore();
    const copies = [700, 100, 900, 300, 500];
    store.upsertMarketSignals(copies.map((plays, index) => ({
      source: 'fastmoss',
      signalType: 'top_ad_hook',
      signalKey: `video:x${index + 1}`,
      snapshotDate: '2026-12-03',
      title: 'kit serum facial completo',
      category: 'facial care',
      score: 50,
      volume: plays,
      url: `https://www.fastmoss.com/pt/media-source/videoDetail/x${index + 1}`,
      extra: { kind: 'rising_video' },
    })), '2026-12-03', 1_001);
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const bucket = result.bundle.catalog.viralVideos.filter(video => video.title === 'kit serum facial completo');
      assert.deepEqual(bucket.map(video => video.videoKey), ['video:x3', 'video:x1']);
      assert.deepEqual(bucket.map(video => video.plays), [900, 700]);
      assert.equal(result.bundle.catalog.viralVideos.some(video => ['video:x2', 'video:x4', 'video:x5'].includes(video.videoKey)), false);
    } finally {
      store.close();
    }
  });

  it('orders shops by momentum before GMV and sold count', async () => {
    const store = createPopulatedStore();
    store.upsertMarketSignals([
      { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'shop:s2', snapshotDate: '2026-12-03', title: 'Shop Two', category: 'facial care', score: 90_000, volume: 900, url: 'https://www.fastmoss.com/pt/shop-marketing/detail/s2', extra: { kind: 'top_shop', rank: 2, soldCountShow: '900' } },
      { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'shop:s3', snapshotDate: '2026-12-03', title: 'Shop Three', category: 'facial care', score: 300_000, volume: 100, url: 'https://www.fastmoss.com/pt/shop-marketing/detail/s3', extra: { kind: 'top_shop', rank: 3, soldCountShow: '100' } },
    ], '2026-12-03', 1_001);
    store.upsertFactors([
      { entityType: 'shop', entityKey: 'shop:s2', entityLabel: 'Shop Two', factorName: 'F_shop_momentum', snapshotDate: '2026-12-03', rawValue: 9.5, zscore: 1, rankPct: 99, sampleSize: 1 },
      { entityType: 'shop', entityKey: 'shop:s3', entityLabel: 'Shop Three', factorName: 'F_shop_momentum', snapshotDate: '2026-12-03', rawValue: 2.1, zscore: -1, rankPct: 10, sampleSize: 1 },
    ], '2026-12-03', 1_001);
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const shops = Object.values(result.bundle.catalog.shops);
      assert.deepEqual(shops.map(shop => shop.shopKey), ['shop:s2', 'shop:s1', 'shop:s3']);
      for (let index = 1; index < shops.length; index++) {
        const previous = shops[index - 1]?.momentumScore ?? null;
        const current = shops[index]?.momentumScore ?? null;
        assert.ok((previous ?? Number.NEGATIVE_INFINITY) >= (current ?? Number.NEGATIVE_INFINITY));
      }
    } finally {
      store.close();
    }
  });

  it('deduplicates creators by handle and assigns unique sequential ranks', async () => {
    const store = createPopulatedStore();
    store.upsertMarketSignals([
      { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'creator:c4', snapshotDate: '2026-12-03', title: 'Creator Four', category: 'facial care', score: 60_000, volume: 500, url: 'https://www.fastmoss.com/pt/influencer/detail/c4', extra: { kind: 'top_creator', rank: 1, followerCountShow: '50K', soldCountShow: '200', uniqueId: '@CreatorOne' } },
      { source: 'fastmoss', signalType: 'top_ad_hook', signalKey: 'creator:c5', snapshotDate: '2026-12-03', title: 'Creator Five', category: 'facial care', score: 50_000, volume: 400, url: 'https://www.fastmoss.com/pt/influencer/detail/c5', extra: { kind: 'top_creator', rank: 1, followerCountShow: '40K', soldCountShow: '150', uniqueId: '@CreatorFive' } },
    ], '2026-12-03', 1_001);
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'rockmount-intel-export-'));
    try {
      const result = await exportPublicSnapshot(store, { outDir, editionDate: '2026-12-03', now: () => new Date('2026-12-04T12:00:00Z'), dryRun: true });
      const creators = result.bundle.catalog.creators;
      assert.equal(creators['creator:c4'], undefined);
      assert.equal(creators['creator:c5']?.creatorHandle, 'creatorfive');
      const rows = Object.values(creators);
      assert.deepEqual(rows.map(creator => creator.creatorKey), ['creator:c1', 'creator:c2', 'creator:c3', 'creator:c5']);
      assert.deepEqual(rows.map(creator => creator.rank), [1, 2, 3, 4]);
      assert.equal(new Set(rows.map(creator => creator.rank)).size, rows.length);
    } finally {
      store.close();
    }
  });
});
