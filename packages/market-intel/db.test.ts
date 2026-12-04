import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CONNECTORS, getConnector, selectConnectors } from './connectors/index.ts';
import { MarketIntelStore } from './db.ts';
import { detectBlock } from './http.ts';
import { runCollectors } from './runner.ts';
import { normalizeCep, normalizeName, type MarketConnector } from './types.ts';

describe('MarketIntelStore & runner foundation', () => {
  it('applies migrations idempotently, enforces 0700/0600, and deduplicates upserts', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'rm-mi-test-'));
    const dbPath = path.join(dir, 'nested', 'market-intel.db');
    try {
      const s1 = new MarketIntelStore(dbPath);
      const dirMode = statSync(path.dirname(dbPath)).mode & 0o777;
      const dbMode = statSync(dbPath).mode & 0o777;
      assert.equal(dirMode, 0o700);
      assert.equal(dbMode, 0o600);

      // Upsert twice on same snapshot_date: row counts must remain stable.
      const items = [
        {
          source: 'mercadolivre',
          itemType: 'product' as const,
          externalId: 'MLB123',
          title: 'Serum Vitamina C',
          category: 'Beleza',
          priceBrl: 59.9,
          rank: 1,
        },
      ];
      assert.equal(s1.upsertMarketItems(items, '2026-12-04'), 1);
      assert.equal(s1.upsertMarketItems([{ ...items[0]!, priceBrl: 54.9 }], '2026-12-04'), 1);
      assert.equal(s1.counts().market_items, 1);

      // Different snapshot_date creates historical time series, while v_latest_market_items returns newest.
      assert.equal(s1.upsertMarketItems([{ ...items[0]!, priceBrl: 49.9 }], '2026-12-05'), 1);
      assert.equal(s1.counts().market_items, 2);
      const latest = s1.latestItems({ source: 'mercadolivre' });
      assert.equal(latest.length, 1);
      assert.equal(latest[0]?.['price_brl'], 49.9);
      assert.equal(latest[0]?.['snapshot_date'], '2026-12-05');

      // Region merge preserves previously populated fields when later update passes null.
      s1.upsertRegions([{ ibgeCode: '3550308', level: 'municipality', uf: 'SP', name: 'São Paulo', population: 11451999, source: 'ibge' }]);
      s1.upsertRegions([{ ibgeCode: '3550308', level: 'municipality', uf: 'SP', name: 'São Paulo', avgIncomeBrl: 4200, incomeTier: 'A', source: 'ibge_sidra' }]);
      const sp = s1.db.prepare("SELECT population, avg_income_brl, income_tier, name_norm FROM geo_regions WHERE ibge_code = '3550308'").get() as Record<string, unknown>;
      assert.equal(sp['population'], 11451999);
      assert.equal(sp['avg_income_brl'], 4200);
      assert.equal(sp['income_tier'], 'A');
      assert.equal(sp['name_norm'], 'sao paulo');

      // CEP normalization & idempotency.
      assert.equal(s1.upsertCeps([{ cep: '01310-100', uf: 'sp', municipality: 'São Paulo', source: 'brasilapi' }]), 1);
      assert.equal(s1.upsertCeps([{ cep: 'invalid', uf: 'sp', municipality: 'X', source: 'brasilapi' }]), 0);
      assert.equal(s1.counts().geo_cep_cache, 1);

      s1.close();

      // Re-opening runs migration checksum check cleanly without error.
      const s2 = new MarketIntelStore(dbPath);
      assert.equal(s2.counts().market_items, 2);
      s2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('isolates failing and blocked connectors and records v_source_health', async () => {
    const store = new MarketIntelStore(':memory:');
    try {
      const okConn: MarketConnector = {
        id: 'ok-source',
        label: 'OK',
        tier: 'official_api',
        defaultEnabled: true,
        async collect() {
          return {
            status: 'ok',
            macro: [{ source: 'ok-source', seriesKey: 'usd_brl', period: '2026-12-04', value: 5.85, unit: 'BRL' }],
            signals: [{ source: 'ok-source', signalType: 'rising_query', signalKey: 'serum', title: 'Serum Vitamina C', score: 95 }],
          };
        },
      };
      const blockedConn: MarketConnector = {
        id: 'blocked-source',
        label: 'Blocked',
        tier: 'public_web',
        defaultEnabled: true,
        async collect() {
          return { status: 'blocked', reason: 'cloudflare_challenge', httpStatus: 403 };
        },
      };
      const brokenConn: MarketConnector = {
        id: 'broken-source',
        label: 'Broken',
        tier: 'public_web',
        defaultEnabled: true,
        async collect() {
          throw new Error('boom');
        },
      };

      const runs = await runCollectors(store, {
        connectors: [okConn, blockedConn, brokenConn],
        snapshotDate: '2026-12-04',
        concurrency: 2,
      });

      assert.equal(runs.length, 3);
      assert.equal(runs[0]?.status, 'ok');
      assert.equal(runs[0]?.itemsUpserted, 2);
      assert.equal(runs[1]?.status, 'blocked');
      assert.equal(runs[1]?.errorCode, 'cloudflare_challenge');
      assert.equal(runs[2]?.status, 'error');
      assert.equal(runs[2]?.errorCode, 'connector_exception');

      const health = store.sourceHealth();
      assert.equal(health.length, 3);
      assert.equal(health.find(h => h.source === 'ok-source')?.last_status, 'ok');
      assert.equal(health.find(h => h.source === 'blocked-source')?.last_status, 'blocked');
      assert.equal(health.find(h => h.source === 'broken-source')?.last_status, 'error');
    } finally {
      store.close();
    }
  });

  it('normalizes helpers and detects CAPTCHA / WAF challenges without false positives', () => {
    assert.equal(normalizeName('  São  José dos Campos '), 'sao jose dos campos');
    assert.equal(normalizeCep('01310-100'), '01310100');
    assert.equal(normalizeCep('1234'), null);
    assert.equal(detectBlock(200, '{"ok":true}').blocked, false);
    assert.equal(detectBlock(403, '<html>Just a moment... cf-turnstile</html>').reason, 'cloudflare_challenge');
    assert.equal(detectBlock(200, 'Enter the characters you see below').reason, 'amazon_captcha');
    assert.equal(detectBlock(401, 'Unauthorized').reason, 'auth_required');
  });

  it('registers all 14 connectors with unique ids', () => {
    assert.equal(CONNECTORS.length, 14);
    const ids = new Set(CONNECTORS.map(c => c.id));
    assert.equal(ids.size, CONNECTORS.length);
    assert.equal(getConnector('ibge')?.id, 'ibge');
    assert.equal(getConnector('fastmoss')?.id, 'fastmoss');
    assert.equal(selectConnectors(['ibge', 'fastmoss']).length, 2);
    assert.throws(() => selectConnectors(['does_not_exist']), /unknown_connectors/);
  });
});
