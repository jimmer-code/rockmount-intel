import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MarketIntelStore } from './db.ts';
import {
  crossSourcePriceComparison,
  healthReport,
  latestMacroRates,
  lookupCepWithRegion,
  recentSignals,
  stateOverview,
  topMarketItems,
} from './query.ts';

function seedStore(): MarketIntelStore {
  const store = new MarketIntelStore(':memory:');
  store.upsertRegions([
    { ibgeCode: '35', level: 'state', uf: 'SP', name: 'São Paulo', population: 44_411_238, source: 'ibge' },
    { ibgeCode: '33', level: 'state', uf: 'RJ', name: 'Rio de Janeiro', population: 16_055_174, source: 'ibge' },
    {
      ibgeCode: '3550308',
      level: 'municipality',
      uf: 'SP',
      name: 'São Paulo',
      population: 11_451_999,
      avgIncomeBrl: 4200,
      incomeTier: 'A',
      source: 'ibge',
    },
    {
      ibgeCode: '3509502',
      level: 'municipality',
      uf: 'SP',
      name: 'Campinas',
      population: 1_139_047,
      avgIncomeBrl: 3000,
      incomeTier: 'B',
      source: 'ibge',
    },
    {
      ibgeCode: '3304557',
      level: 'municipality',
      uf: 'RJ',
      name: 'Rio de Janeiro',
      population: 6_211_423,
      avgIncomeBrl: 3800,
      incomeTier: 'A',
      source: 'ibge',
    },
  ]);
  store.upsertCeps([
    {
      cep: '01310-100',
      uf: 'sp',
      municipality: 'São Paulo',
      ibgeCode: '3550308',
      neighborhood: 'Bela Vista',
      street: 'Avenida Paulista',
      lat: -23.5614,
      lng: -46.6559,
      source: 'brasilapi',
    },
  ]);
  store.upsertMacroSeries([
    { source: 'bcb', seriesKey: 'usd_brl', period: '2026-12-03', value: 5.8, unit: 'BRL' },
    { source: 'bcb', seriesKey: 'usd_brl', period: '2026-12-04', value: 5.85, unit: 'BRL' },
    { source: 'bcb', seriesKey: 'selic', period: '2026-10', value: 10.5, unit: '%_aa' },
    { source: 'bcb', seriesKey: 'selic', period: '2026-11', value: 10.75, unit: '%_aa' },
    { source: 'bcb', seriesKey: 'ipca', period: '2026-10', value: 0.38, unit: '%_mom' },
    { source: 'comexstat', seriesKey: 'comex_imports', period: '2026-09', value: 22.1, unit: 'USD_bn' },
    { source: 'comexstat', seriesKey: 'comex_imports', period: '2026-10', value: 23.4, unit: 'USD_bn' },
  ]);

  store.upsertMarketItems([
    {
      source: 'mercadolivre',
      itemType: 'product',
      externalId: 'MLB-serum-1',
      title: 'Sérum Facial Vitamina C 30ml',
      category: 'Beleza',
      brand: 'Marca X',
      priceBrl: 59.9,
      rank: 1,
      url: 'https://example.test/mlb-serum-1',
    },
  ], '2026-12-03', 1_000);
  store.upsertMarketItems([
    {
      source: 'mercadolivre',
      itemType: 'product',
      externalId: 'MLB-serum-1',
      title: 'Sérum Facial Vitamina C 30ml',
      category: 'Beleza',
      brand: 'Marca X',
      priceBrl: 54.9,
      rank: 1,
      url: 'https://example.test/mlb-serum-1',
    },
    {
      source: 'amazon_br',
      itemType: 'product',
      externalId: 'B0-serum',
      title: 'Serum Vitamina C Facial',
      category: 'Beleza',
      priceBrl: 69.9,
      rank: 2,
    },
    {
      source: 'buscape',
      itemType: 'product',
      externalId: 'BP-serum',
      title: 'Sérum vitamina C oferta',
      category: 'Beleza',
      priceBrl: 49.9,
      rank: 3,
    },
    {
      source: 'shopee_br',
      itemType: 'product',
      externalId: 'SH-serum',
      title: 'Sérum Facial Vitamina C 30ml',
      category: 'Beleza',
      priceBrl: 44.9,
      rank: 1,
    },
    {
      source: 'amazon_br',
      itemType: 'product',
      externalId: 'B0-airfryer',
      title: 'Air Fryer 5L',
      category: 'Casa',
      priceBrl: 399,
      rank: 1,
    },
    {
      source: 'mercadolivre',
      itemType: 'product',
      externalId: 'MLB-pct',
      title: '100% Vitamina C concentrada',
      category: 'Beleza',
      priceBrl: 79.9,
      rank: 4,
    },
    {
      source: 'fastmoss',
      itemType: 'keyword',
      externalId: 'FM-serum',
      title: 'serum viral no TikTok',
      category: 'Beleza',
      metricValue: 92,
      metricUnit: 'score',
    },
  ], '2026-12-04', 2_000);

  store.upsertMarketSignals([
    {
      source: 'shopee_br',
      signalType: 'rising_query',
      signalKey: 'hint:skincare:skin-care',
      title: 'skin care',
      score: 100,
      url: 'https://shopee.com.br/search?keyword=skin%20care',
    },
    {
      source: 'fastmoss',
      signalType: 'viral_hashtag',
      signalKey: 'hashtag:skincare',
      title: '#skincare',
      score: 91,
      volume: 2_000_000,
    },
  ], '2026-12-04', 3_000);
  store.upsertMarketSignals([
    {
      source: 'mercadolivre',
      signalType: 'rising_query',
      signalKey: 'old-query',
      title: 'query antiga',
      score: 10,
    },
  ], '2026-11-30', 4_000);
  return store;
}

describe('market-intel analytical queries', () => {
  it('lookupCepWithRegion normalizes CEP and joins municipality region economics', () => {
    const store = seedStore();
    try {
      const row = lookupCepWithRegion(store, '01310-100');
      assert.ok(row);
      assert.equal(row.cep, '01310100');
      assert.equal(row.uf, 'SP');
      assert.equal(row.municipality, 'São Paulo');
      assert.equal(row.neighborhood, 'Bela Vista');
      assert.equal(row.lat, -23.5614);
      assert.equal(row.lng, -46.6559);
      assert.equal(row.population, 11_451_999);
      assert.equal(row.avgIncomeBrl, 4200);
      assert.equal(row.incomeTier, 'A');
      assert.equal(row.regionName, 'São Paulo');
      assert.equal(row.regionLevel, 'municipality');
      assert.equal(lookupCepWithRegion(store, '123'), null);
      assert.equal(lookupCepWithRegion(store, '99999999'), null);
    } finally {
      store.close();
    }
  });

  it('stateOverview returns all 27 states and population-weighted municipality income', () => {
    const store = seedStore();
    try {
      const rows = stateOverview(store);
      assert.equal(rows.length, 27);
      const sp = rows.find(r => r.uf === 'SP');
      assert.ok(sp);
      assert.equal(sp.stateName, 'São Paulo');
      assert.equal(sp.municipalityCount, 2);
      assert.equal(sp.totalPopulation, 12_591_046);
      const expected = (11_451_999 * 4200 + 1_139_047 * 3000) / 12_591_046;
      assert.ok(Math.abs((sp.avgIncomeBrl ?? 0) - Math.round(expected * 100) / 100) < 0.011);
      const rj = rows.find(r => r.uf === 'RJ');
      assert.equal(rj?.municipalityCount, 1);
      assert.equal(rj?.avgIncomeBrl, 3800);
      const ac = rows.find(r => r.uf === 'AC');
      assert.equal(ac?.municipalityCount, 0);
      assert.equal(ac?.totalPopulation, 0);
      assert.equal(ac?.avgIncomeBrl, null);
    } finally {
      store.close();
    }
  });

  it('latestMacroRates returns one newest row per series key', () => {
    const store = seedStore();
    try {
      const rows = latestMacroRates(store);
      assert.deepEqual(rows.map(r => r.seriesKey), ['comex_imports', 'ipca', 'selic', 'usd_brl']);
      assert.equal(rows.find(r => r.seriesKey === 'usd_brl')?.period, '2026-12-04');
      assert.equal(rows.find(r => r.seriesKey === 'usd_brl')?.value, 5.85);
      assert.equal(rows.find(r => r.seriesKey === 'selic')?.period, '2026-11');
      assert.equal(rows.find(r => r.seriesKey === 'comex_imports')?.value, 23.4);
      assert.equal(new Set(rows.map(r => r.seriesKey)).size, rows.length);
    } finally {
      store.close();
    }
  });

  it('topMarketItems uses latest snapshots and composable typed filters', () => {
    const store = seedStore();
    try {
      const rows = topMarketItems(store, {
        keyword: 'vitamina c',
        itemType: 'product',
        category: 'Beleza',
        minPriceBrl: 45,
        maxPriceBrl: 60,
        limit: 20,
      });
      assert.deepEqual(rows.map(r => r.source).sort(), ['buscape', 'mercadolivre']);
      const ml = rows.find(r => r.source === 'mercadolivre');
      assert.equal(ml?.priceBrl, 54.9);
      assert.equal(ml?.snapshotDate, '2026-12-04');
      assert.equal(ml?.category, 'Beleza');
      assert.equal(typeof ml?.extra, 'object');

      const shopeeOnly = topMarketItems(store, { source: 'shopee_br', keyword: 'vitamina c' });
      assert.equal(shopeeOnly.length, 1);
      assert.equal(shopeeOnly[0]?.priceBrl, 44.9);

      const literalPercent = topMarketItems(store, { keyword: '100%' });
      assert.equal(literalPercent.length, 1);
      assert.equal(literalPercent[0]?.externalId, 'MLB-pct');

      const before = store.counts().market_items;
      const injection = topMarketItems(store, { keyword: "'; DROP TABLE market_items;--" });
      assert.equal(injection.length, 0);
      assert.equal(store.counts().market_items, before);
    } finally {
      store.close();
    }
  });

  it('crossSourcePriceComparison aggregates latest prices per source for a keyword', () => {
    const store = seedStore();
    try {
      const rows = crossSourcePriceComparison(store, 'vitamina c');
      assert.deepEqual(rows.map(r => r.source), ['shopee_br', 'buscape', 'mercadolivre', 'amazon_br']);
      assert.equal(rows[0]?.itemCount, 1);
      assert.equal(rows[0]?.minPriceBrl, 44.9);
      assert.equal(rows[0]?.avgPriceBrl, 44.9);
      assert.equal(rows[0]?.maxPriceBrl, 44.9);
      assert.equal(rows.find(r => r.source === 'mercadolivre')?.itemCount, 2);
      assert.equal(rows.find(r => r.source === 'mercadolivre')?.avgPriceBrl, 67.4);
      assert.throws(() => crossSourcePriceComparison(store, '   '), /keyword_required/);
    } finally {
      store.close();
    }
  });

  it('recentSignals filters source, type, sinceDate, and limit', () => {
    const store = seedStore();
    try {
      const all = recentSignals(store, { sinceDate: '2026-12-01' });
      assert.equal(all.length, 2);
      assert.ok(all.every(r => r.snapshotDate >= '2026-12-01'));

      const shopee = recentSignals(store, { source: 'shopee_br', signalType: 'rising_query', sinceDate: '2026-12-01' });
      assert.equal(shopee.length, 1);
      assert.equal(shopee[0]?.title, 'skin care');
      assert.equal(shopee[0]?.score, 100);
      assert.equal(typeof shopee[0]?.extra, 'object');

      const limited = recentSignals(store, { limit: 1 });
      assert.equal(limited.length, 1);
      assert.equal(limited[0]?.snapshotDate, '2026-12-04');
    } finally {
      store.close();
    }
  });

  it('healthReport summarizes source health statuses and table row counts', () => {
    const store = seedStore();
    try {
      const okRun = store.startRun('bcb', '2026-12-04', 'default', 10_000);
      store.finishRun(okRun, { status: 'ok', itemsFetched: 7, itemsUpserted: 7, httpStatus: 200, finishedAt: 10_100 });
      const blockedRun = store.startRun('shopee_br', '2026-12-04', 'default', 20_000);
      store.finishRun(blockedRun, {
        status: 'blocked',
        itemsFetched: 0,
        itemsUpserted: 0,
        httpStatus: 403,
        errorCode: 'shopee_antibot_90309999',
        errorDetail: 'anti-bot challenge',
        finishedAt: 20_100,
      });

      const report = healthReport(store);
      assert.equal(report.tableCounts.market_items, store.counts().market_items);
      assert.equal(report.tableCounts.fetch_runs, 2);
      assert.equal(report.totalSources, 2);
      assert.equal(report.statusCounts.ok, 1);
      assert.equal(report.statusCounts.blocked, 1);
      assert.equal(report.statusCounts.error, 0);
      assert.equal(report.lastStartedAt, 20_000);
      const shopee = report.sources.find(s => s.source === 'shopee_br');
      assert.equal(shopee?.lastHttpStatus, 403);
      assert.equal(shopee?.lastErrorCode, 'shopee_antibot_90309999');
    } finally {
      store.close();
    }
  });

  it('query functions are read-only over the store', () => {
    const store = seedStore();
    try {
      const before = JSON.stringify(store.counts());
      lookupCepWithRegion(store, '01310100');
      stateOverview(store);
      latestMacroRates(store);
      topMarketItems(store, { keyword: 'serum' });
      crossSourcePriceComparison(store, 'vitamina c');
      recentSignals(store);
      healthReport(store);
      assert.equal(JSON.stringify(store.counts()), before);
    } finally {
      store.close();
    }
  });
});
