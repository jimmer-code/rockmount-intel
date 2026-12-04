// SQLite persistence layer for packages/market-intel.
// Uses Node 24 built-in node:sqlite (DatabaseSync), STRICT schema, versioned checksummed migrations,
// 0700/0600 file permissions, WAL mode, and fully idempotent transactional upserts.
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeCep,
  normalizeName,
  type ConnectorOutput,
  type EntityAliasInput,
  type GeoCepInput,
  type GeoRegionInput,
  type MacroSeriesInput,
  type MarketFactorInput,
  type MarketItemInput,
  type MarketSignalInput,
  type RunStatus,
} from './types.ts';

const MIGRATIONS_DIR = path.join(import.meta.dirname, 'migrations');

interface Migration {
  version: number;
  sql: string;
  checksum: string;
}

function loadMigrations(dir = MIGRATIONS_DIR): Migration[] {
  const files = readdirSync(dir)
    .filter(f => /^\d+_.+\.sql$/.test(f))
    .sort();
  return files.map(file => {
    const version = Number(file.split('_')[0]);
    const sql = readFileSync(path.join(dir, file), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    return { version, sql, checksum };
  });
}

function toJson(v: Record<string, unknown> | undefined): string {
  return JSON.stringify(v ?? {});
}

export interface SourceHealthRow {
  source: string;
  last_status: RunStatus;
  last_snapshot_date: string;
  last_started_at: number;
  last_finished_at: number | null;
  last_items_fetched: number;
  last_items_upserted: number;
  last_http_status: number | null;
  last_error_code: string | null;
  last_error_detail: string | null;
}

export interface TableCounts {
  geo_regions: number;
  geo_cep_cache: number;
  macro_series: number;
  market_items: number;
  market_signals: number;
  fetch_runs: number;
  entity_aliases: number;
  market_factors: number;
}

export class MarketIntelStore {
  readonly dbPath: string;
  readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(dbPath: string, opts: { migrationsDir?: string } = {}) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
      try {
        chmodSync(path.dirname(dbPath), 0o700);
      } catch {
        // Ignore if directory is owned by another user in shared temp dirs like /tmp.
      }
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      try {
        chmodSync(dbPath, 0o600);
      } catch {
        // File might not exist until first write; re-applied after migration.
      }
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
    this.migrate(opts.migrationsDir ?? MIGRATIONS_DIR);
    if (dbPath !== ':memory:') {
      try {
        chmodSync(dbPath, 0o600);
      } catch {
        // Best-effort on non-POSIX filesystems.
      }
    }
  }

  private migrate(dir: string): void {
    const migrations = loadMigrations(dir);
    const hasTable = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    const applied = new Map<number, string>();
    if (hasTable) {
      const rows = this.db
        .prepare('SELECT version, checksum FROM schema_migrations ORDER BY version')
        .all() as Array<{ version: number; checksum: string }>;
      for (const r of rows) applied.set(r.version, r.checksum);
    }

    for (const m of migrations) {
      const existing = applied.get(m.version);
      if (existing !== undefined) {
        if (existing !== m.checksum) {
          throw new Error(`migration_checksum_mismatch:v${m.version}`);
        }
        continue;
      }
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        this.db.exec(m.sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?, ?, ?)')
          .run(m.version, m.checksum, Date.now());
        this.db.exec('COMMIT;');
      } catch (e) {
        this.db.exec('ROLLBACK;');
        throw e;
      }
    }
  }

  startRun(source: string, snapshotDate: string, scopeKey = 'default', nowMs = Date.now()): string {
    const runId = randomUUID().replaceAll('-', '');
    this.db
      .prepare(
        `INSERT INTO fetch_runs (run_id, source, scope_key, snapshot_date, status, started_at)
         VALUES (?, ?, ?, ?, 'running', ?)`,
      )
      .run(runId, source, scopeKey, snapshotDate, nowMs);
    return runId;
  }

  finishRun(
    runId: string,
    update: {
      status: Exclude<RunStatus, 'running'>;
      itemsFetched: number;
      itemsUpserted: number;
      httpStatus?: number | null;
      errorCode?: string | null;
      errorDetail?: string | null;
      meta?: Record<string, unknown>;
      finishedAt?: number;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE fetch_runs
         SET status = ?, finished_at = ?, items_fetched = ?, items_upserted = ?,
             http_status = ?, error_code = ?, error_detail = ?, meta_json = ?
         WHERE run_id = ?`,
      )
      .run(
        update.status,
        update.finishedAt ?? Date.now(),
        update.itemsFetched,
        update.itemsUpserted,
        update.httpStatus ?? null,
        update.errorCode ?? null,
        update.errorDetail ? update.errorDetail.slice(0, 500) : null,
        toJson(update.meta),
        runId,
      );
  }

  private withTx<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE;');
    this.txDepth++;
    try {
      const out = fn();
      this.db.exec('COMMIT;');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK;');
      throw e;
    } finally {
      this.txDepth--;
    }
  }

  upsertRegions(rows: GeoRegionInput[], nowMs = Date.now()): number {
    if (!rows.length) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO geo_regions (
         ibge_code, level, uf, name, name_norm, parent_code,
         population, gdp_per_capita_brl, avg_income_brl, income_tier,
         source, updated_at, extra_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ibge_code) DO UPDATE SET
         level = excluded.level,
         uf = COALESCE(excluded.uf, geo_regions.uf),
         name = excluded.name,
         name_norm = excluded.name_norm,
         parent_code = COALESCE(excluded.parent_code, geo_regions.parent_code),
         population = COALESCE(excluded.population, geo_regions.population),
         gdp_per_capita_brl = COALESCE(excluded.gdp_per_capita_brl, geo_regions.gdp_per_capita_brl),
         avg_income_brl = COALESCE(excluded.avg_income_brl, geo_regions.avg_income_brl),
         income_tier = COALESCE(excluded.income_tier, geo_regions.income_tier),
         source = excluded.source,
         updated_at = excluded.updated_at,
         extra_json = CASE WHEN excluded.extra_json = '{}' THEN geo_regions.extra_json ELSE excluded.extra_json END`,
    );
    return this.withTx(() => {
      let n = 0;
      for (const r of rows) {
        if (!r.ibgeCode || !r.name) continue;
        stmt.run(
          String(r.ibgeCode).trim(),
          r.level,
          r.uf ? r.uf.toUpperCase().trim() : null,
          r.name.trim(),
          normalizeName(r.name),
          r.parentCode ?? null,
          r.population ?? null,
          r.gdpPerCapitaBrl ?? null,
          r.avgIncomeBrl ?? null,
          r.incomeTier ?? null,
          r.source,
          nowMs,
          toJson(r.extra),
        );
        n++;
      }
      return n;
    });
  }

  upsertCeps(rows: GeoCepInput[], nowMs = Date.now()): number {
    if (!rows.length) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO geo_cep_cache (
         cep, uf, municipality, ibge_code, neighborhood, street, lat, lng, source, updated_at, extra_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cep) DO UPDATE SET
         uf = excluded.uf,
         municipality = excluded.municipality,
         ibge_code = COALESCE(excluded.ibge_code, geo_cep_cache.ibge_code),
         neighborhood = COALESCE(excluded.neighborhood, geo_cep_cache.neighborhood),
         street = COALESCE(excluded.street, geo_cep_cache.street),
         lat = COALESCE(excluded.lat, geo_cep_cache.lat),
         lng = COALESCE(excluded.lng, geo_cep_cache.lng),
         source = excluded.source,
         updated_at = excluded.updated_at,
         extra_json = excluded.extra_json`,
    );
    return this.withTx(() => {
      let n = 0;
      for (const r of rows) {
        const cep = normalizeCep(r.cep);
        if (!cep || !r.uf || !r.municipality) continue;
        stmt.run(
          cep,
          r.uf.toUpperCase().trim(),
          r.municipality.trim(),
          r.ibgeCode ?? null,
          r.neighborhood ?? null,
          r.street ?? null,
          r.lat ?? null,
          r.lng ?? null,
          r.source,
          nowMs,
          toJson(r.extra),
        );
        n++;
      }
      return n;
    });
  }

  upsertMacroSeries(rows: MacroSeriesInput[], nowMs = Date.now()): number {
    if (!rows.length) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO macro_series (source, series_key, period, region_key, value, unit, fetched_at, extra_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, series_key, period, region_key) DO UPDATE SET
         value = excluded.value,
         unit = excluded.unit,
         fetched_at = excluded.fetched_at,
         extra_json = excluded.extra_json`,
    );
    return this.withTx(() => {
      let n = 0;
      for (const r of rows) {
        if (!r.source || !r.seriesKey || !r.period || !Number.isFinite(r.value)) continue;
        stmt.run(r.source, r.seriesKey, r.period, r.regionKey ?? 'BR', r.value, r.unit, nowMs, toJson(r.extra));
        n++;
      }
      return n;
    });
  }

  upsertMarketItems(rows: MarketItemInput[], defaultSnapshotDate: string, nowMs = Date.now()): number {
    if (!rows.length) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO market_items (
         source, item_type, external_id, snapshot_date, title, category, brand, url,
         region, rank, price_brl, metric_value, metric_unit, status_label, published_at, fetched_at, extra_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, item_type, external_id, snapshot_date) DO UPDATE SET
         title = excluded.title,
         category = COALESCE(excluded.category, market_items.category),
         brand = COALESCE(excluded.brand, market_items.brand),
         url = COALESCE(excluded.url, market_items.url),
         region = excluded.region,
         rank = COALESCE(excluded.rank, market_items.rank),
         price_brl = COALESCE(excluded.price_brl, market_items.price_brl),
         metric_value = COALESCE(excluded.metric_value, market_items.metric_value),
         metric_unit = COALESCE(excluded.metric_unit, market_items.metric_unit),
         status_label = COALESCE(excluded.status_label, market_items.status_label),
         published_at = COALESCE(excluded.published_at, market_items.published_at),
         fetched_at = excluded.fetched_at,
         extra_json = excluded.extra_json`,
    );
    return this.withTx(() => {
      let n = 0;
      for (const r of rows) {
        if (!r.source || !r.externalId || !r.title) continue;
        stmt.run(
          r.source,
          r.itemType,
          String(r.externalId).trim(),
          r.snapshotDate ?? defaultSnapshotDate,
          r.title.trim(),
          r.category ?? null,
          r.brand ?? null,
          r.url ?? null,
          r.region ?? 'BR',
          r.rank ?? null,
          r.priceBrl ?? null,
          r.metricValue ?? null,
          r.metricUnit ?? null,
          r.statusLabel ?? null,
          r.publishedAt ?? null,
          nowMs,
          toJson(r.extra),
        );
        n++;
      }
      return n;
    });
  }

  upsertMarketSignals(rows: MarketSignalInput[], defaultSnapshotDate: string, nowMs = Date.now()): number {
    if (!rows.length) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO market_signals (
         source, signal_type, signal_key, snapshot_date, title, category, region,
         score, volume, url, summary, fetched_at, extra_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source, signal_type, signal_key, snapshot_date) DO UPDATE SET
         title = excluded.title,
         category = COALESCE(excluded.category, market_signals.category),
         region = excluded.region,
         score = COALESCE(excluded.score, market_signals.score),
         volume = COALESCE(excluded.volume, market_signals.volume),
         url = COALESCE(excluded.url, market_signals.url),
         summary = COALESCE(excluded.summary, market_signals.summary),
         fetched_at = excluded.fetched_at,
         extra_json = excluded.extra_json`,
    );
    return this.withTx(() => {
      let n = 0;
      for (const r of rows) {
        if (!r.source || !r.signalKey || !r.title) continue;
        stmt.run(
          r.source,
          r.signalType,
          String(r.signalKey).trim(),
          r.snapshotDate ?? defaultSnapshotDate,
          r.title.trim(),
          r.category ?? null,
          r.region ?? 'BR',
          r.score ?? null,
          r.volume ?? null,
          r.url ?? null,
          r.summary ?? null,
          nowMs,
          toJson(r.extra),
        );
        n++;
      }
      return n;
    });
  }

  upsertAliases(rows: EntityAliasInput[], nowMs = Date.now()): number {
    if (!rows.length) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO entity_aliases (
         entity_type, alias_norm, entity_key, display_name, source, match_rule, confidence, updated_at, extra_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(entity_type, alias_norm, match_rule) DO UPDATE SET
         entity_key = excluded.entity_key,
         display_name = excluded.display_name,
         source = excluded.source,
         confidence = excluded.confidence,
         updated_at = excluded.updated_at,
         extra_json = excluded.extra_json`,
    );
    return this.withTx(() => {
      let n = 0;
      for (const r of rows) {
        const aliasNorm = normalizeName(r.alias);
        if (!aliasNorm || !r.entityKey || !r.displayName) continue;
        stmt.run(
          r.entityType,
          aliasNorm,
          r.entityKey.trim(),
          r.displayName.trim(),
          r.source ?? 'builtin',
          r.matchRule,
          r.confidence ?? 1.0,
          nowMs,
          toJson(r.extra),
        );
        n++;
      }
      return n;
    });
  }

  upsertFactors(rows: MarketFactorInput[], defaultSnapshotDate: string, nowMs = Date.now()): number {
    if (!rows.length) return 0;
    const stmt = this.db.prepare(
      `INSERT INTO market_factors (
         entity_type, entity_key, entity_label, factor_name, snapshot_date,
         raw_value, zscore, rank_pct, sample_size, direction, inputs_json, computed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(entity_type, entity_key, factor_name, snapshot_date) DO UPDATE SET
         entity_label = excluded.entity_label,
         raw_value = excluded.raw_value,
         zscore = excluded.zscore,
         rank_pct = excluded.rank_pct,
         sample_size = excluded.sample_size,
         direction = excluded.direction,
         inputs_json = excluded.inputs_json,
         computed_at = excluded.computed_at`,
    );
    return this.withTx(() => {
      let n = 0;
      for (const r of rows) {
        if (!r.entityKey || !r.entityLabel || !r.factorName || !Number.isFinite(r.rawValue)) continue;
        stmt.run(
          r.entityType,
          r.entityKey.trim(),
          r.entityLabel.trim(),
          r.factorName.trim(),
          r.snapshotDate ?? defaultSnapshotDate,
          r.rawValue,
          r.zscore !== undefined && r.zscore !== null && Number.isFinite(r.zscore) ? r.zscore : null,
          r.rankPct !== undefined && r.rankPct !== null && Number.isFinite(r.rankPct) ? Math.max(0, Math.min(100, r.rankPct)) : null,
          Math.max(0, Math.trunc(r.sampleSize ?? 1)),
          r.direction ?? 1,
          toJson(r.inputs),
          nowMs,
        );
        n++;
      }
      return n;
    });
  }

  replaceFactorsForDate(snapshotDate: string, rows: MarketFactorInput[], nowMs = Date.now()): number {
    return this.withTx(() => {
      this.db.prepare('DELETE FROM market_factors WHERE snapshot_date = ?').run(snapshotDate);
      return this.upsertFactors(rows, snapshotDate, nowMs);
    });
  }

  applyOutput(out: ConnectorOutput, snapshotDate: string, nowMs = Date.now()): { fetched: number; upserted: number } {
    const fetched =
      (out.regions?.length ?? 0) +
      (out.ceps?.length ?? 0) +
      (out.macro?.length ?? 0) +
      (out.items?.length ?? 0) +
      (out.signals?.length ?? 0);
    const upserted = this.withTx(() => {
      let n = 0;
      if (out.regions?.length) n += this.upsertRegions(out.regions, nowMs);
      if (out.ceps?.length) n += this.upsertCeps(out.ceps, nowMs);
      if (out.macro?.length) n += this.upsertMacroSeries(out.macro, nowMs);
      if (out.items?.length) n += this.upsertMarketItems(out.items, snapshotDate, nowMs);
      if (out.signals?.length) n += this.upsertMarketSignals(out.signals, snapshotDate, nowMs);
      return n;
    });
    return { fetched, upserted };
  }

  sourceHealth(): SourceHealthRow[] {
    return this.db.prepare('SELECT * FROM v_source_health ORDER BY source').all() as unknown as SourceHealthRow[];
  }

  latestItems(filter: { source?: string; itemType?: string; limit?: number } = {}): Record<string, unknown>[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter.source) {
      clauses.push('source = ?');
      params.push(filter.source);
    }
    if (filter.itemType) {
      clauses.push('item_type = ?');
      params.push(filter.itemType);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, filter.limit ?? 50));
    params.push(limit);
    return this.db
      .prepare(`SELECT * FROM v_latest_market_items ${where} ORDER BY snapshot_date DESC, COALESCE(rank, 999999), source LIMIT ?`)
      .all(...params) as Record<string, unknown>[];
  }

  counts(): TableCounts {
    const count = (table: string) =>
      ((this.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c?: number } | undefined)?.c ?? 0);
    return {
      geo_regions: count('geo_regions'),
      geo_cep_cache: count('geo_cep_cache'),
      macro_series: count('macro_series'),
      market_items: count('market_items'),
      market_signals: count('market_signals'),
      fetch_runs: count('fetch_runs'),
      entity_aliases: count('entity_aliases'),
      market_factors: count('market_factors'),
    };
  }

  close(): void {
    this.db.close();
  }
}
