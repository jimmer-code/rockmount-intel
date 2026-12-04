// Orchestrator and standalone CLI for running market intelligence collectors into SQLite.
// Usage:
//   node packages/market-intel/runner.ts --db /tmp/market-intel.db [--sources ibge,bcb] [--limit 20]
//   node packages/market-intel/runner.ts --db /tmp/market-intel.db --factors
//   node packages/market-intel/runner.ts --db /tmp/market-intel.db --with-factors
//   node packages/market-intel/runner.ts --db /tmp/market-intel.db --health
//   node packages/market-intel/runner.ts --list
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONNECTORS, selectConnectors } from './connectors/index.ts';
import { MarketIntelStore } from './db.ts';
import { computeAndStoreFactors } from './factors.ts';
import { opportunityBoard, topFactors, type MarketFactorRow, type OpportunityBoardRow } from './query.ts';
import { FetchHttpClient } from './http.ts';
import {
  saoPauloDate,
  type ConnectorContext,
  type ConnectorRunSummary,
  type HttpClient,
  type MarketConnector,
} from './types.ts';

export const DEFAULT_KEYWORDS = ['skincare', 'serum facial', 'protetor solar', 'air fryer', 'fone bluetooth'];
export const DEFAULT_CEPS = ['01310100', '22041001', '30130110', '80010010', '40015000'];

export interface RunOptions {
  sources?: string[];
  connectors?: readonly MarketConnector[];
  http?: HttpClient;
  now?: () => Date;
  snapshotDate?: string;
  limit?: number;
  keywords?: string[];
  ceps?: string[];
  concurrency?: number;
}

export async function runOneConnector(
  store: MarketIntelStore,
  connector: MarketConnector,
  ctx: ConnectorContext,
): Promise<ConnectorRunSummary> {
  const startedAt = ctx.now().getTime();
  const runId = store.startRun(connector.id, ctx.snapshotDate, 'default', startedAt);
  try {
    const out = await connector.collect(ctx);
    const { fetched, upserted } = store.applyOutput(out, ctx.snapshotDate, ctx.now().getTime());
    const finishedAt = ctx.now().getTime();
    store.finishRun(runId, {
      status: out.status,
      itemsFetched: fetched,
      itemsUpserted: upserted,
      httpStatus: out.httpStatus ?? null,
      errorCode: out.status === 'ok' ? null : (out.reason ?? out.status),
      errorDetail: out.status === 'ok' ? null : (out.reason ?? null),
      meta: out.meta,
      finishedAt,
    });
    return {
      runId,
      source: connector.id,
      status: out.status,
      snapshotDate: ctx.snapshotDate,
      itemsFetched: fetched,
      itemsUpserted: upserted,
      httpStatus: out.httpStatus ?? null,
      errorCode: out.status === 'ok' ? null : (out.reason ?? out.status),
      errorDetail: out.status === 'ok' ? null : (out.reason ?? null),
      durationMs: finishedAt - startedAt,
      meta: out.meta,
    };
  } catch (e) {
    const finishedAt = ctx.now().getTime();
    const detail = e instanceof Error ? e.message : String(e);
    store.finishRun(runId, {
      status: 'error',
      itemsFetched: 0,
      itemsUpserted: 0,
      errorCode: 'connector_exception',
      errorDetail: detail,
      finishedAt,
    });
    return {
      runId,
      source: connector.id,
      status: 'error',
      snapshotDate: ctx.snapshotDate,
      itemsFetched: 0,
      itemsUpserted: 0,
      errorCode: 'connector_exception',
      errorDetail: detail.slice(0, 500),
      durationMs: finishedAt - startedAt,
    };
  }
}

export async function runCollectors(
  store: MarketIntelStore,
  opts: RunOptions = {},
): Promise<ConnectorRunSummary[]> {
  const now = opts.now ?? (() => new Date());
  const snapshotDate = opts.snapshotDate ?? saoPauloDate(now());
  const selected = selectConnectors(opts.sources, opts.connectors ?? CONNECTORS);
  const ctx: ConnectorContext = {
    http: opts.http ?? new FetchHttpClient(),
    now,
    snapshotDate,
    limit: Math.max(1, Math.min(200, opts.limit ?? 20)),
    keywords: opts.keywords?.length ? opts.keywords : DEFAULT_KEYWORDS,
    ceps: opts.ceps?.length ? opts.ceps : DEFAULT_CEPS,
  };

  const concurrency = Math.max(1, Math.min(6, opts.concurrency ?? 3));
  const results: ConnectorRunSummary[] = [];
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < selected.length) {
      const idx = cursor++;
      const connector = selected[idx];
      if (!connector) break;
      const summary = await runOneConnector(store, connector, ctx);
      results[idx] = summary;
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, selected.length) }, () => worker()));
  return results;
}


export interface FactorHighlights {
  topConcepts: OpportunityBoardRow[];
  topStatesByAddressablePool: MarketFactorRow[];
  topCreators: MarketFactorRow[];
  topShops: MarketFactorRow[];
}

export function factorHighlights(store: MarketIntelStore): FactorHighlights {
  return {
    topConcepts: opportunityBoard(store, 10),
    topStatesByAddressablePool: topFactors(store, {
      entityType: 'region',
      factorName: 'F_geo_addressable_pool',
      limit: 5,
    }),
    topCreators: topFactors(store, {
      entityType: 'creator',
      factorName: 'F_creator_efficiency',
      limit: 5,
    }),
    topShops: topFactors(store, {
      entityType: 'shop',
      factorName: 'F_shop_momentum',
      limit: 5,
    }),
  };
}

export function defaultDbPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env['RM_MARKET_INTEL_DB']) return env['RM_MARKET_INTEL_DB'];
  const opsDir = env['RM_OPS_STATE_DIR'] || path.join(os.homedir(), '.rockmount', 'ops');
  return path.join(opsDir, 'analytics', 'market-intel.db');
}

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else if (argv[i + 1] && !(argv[i + 1] as string).startsWith('--')) {
      out[arg.slice(2)] = argv[++i] as string;
    } else {
      out[arg.slice(2)] = true;
    }
  }
  return out;
}

async function main(): Promise<void> {
  const flags = parseCliArgs(process.argv.slice(2));
  if (flags['list']) {
    console.log(
      JSON.stringify(
        CONNECTORS.map(c => ({ id: c.id, label: c.label, tier: c.tier, defaultEnabled: c.defaultEnabled })),
        null,
        2,
      ),
    );
    return;
  }

  const dbPath = typeof flags['db'] === 'string' ? flags['db'] : defaultDbPath();
  const store = new MarketIntelStore(dbPath);
  try {
    if (flags['health']) {
      console.log(JSON.stringify({ dbPath, counts: store.counts(), health: store.sourceHealth() }, null, 2));
      return;
    }
    const sources = typeof flags['sources'] === 'string'
      ? flags['sources'].split(',').map(s => s.trim()).filter(Boolean)
      : undefined;
    const keywords = typeof flags['keywords'] === 'string'
      ? flags['keywords'].split(',').map(s => s.trim()).filter(Boolean)
      : undefined;
    const ceps = typeof flags['ceps'] === 'string'
      ? flags['ceps'].split(',').map(s => s.trim()).filter(Boolean)
      : undefined;
    const limit = typeof flags['limit'] === 'string' ? Number(flags['limit']) : undefined;
    const concurrency = typeof flags['concurrency'] === 'string' ? Number(flags['concurrency']) : undefined;

    const factorsOnly = Boolean(flags['factors']);
    const withFactors = Boolean(flags['with-factors']);
    const shouldCollect = withFactors || !factorsOnly;
    const runs = shouldCollect ? await runCollectors(store, { sources, keywords, ceps, limit, concurrency }) : [];
    const factorRun = factorsOnly || withFactors ? computeAndStoreFactors(store) : null;
    const highlights = factorRun ? factorHighlights(store) : null;
    console.log(JSON.stringify({ dbPath, runs, factorRun, factorHighlights: highlights, counts: store.counts() }, null, 2));
    if (runs.some(r => r.status === 'error')) process.exitCode = 1;
  } finally {
    store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
