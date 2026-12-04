import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MarketIntelStore } from '../db.ts';
import { defaultDbPath } from '../runner.ts';
import { exportPublicSnapshot } from './exporter.ts';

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

function usage(): string {
  return [
    'Usage: node packages/market-intel/publish/cli.ts --out <dir> [options]',
    '',
    'Options:',
    '  --db <path>           SQLite database path (default: RM_MARKET_INTEL_DB or Rockmount ops path)',
    '  --out <dir>           Static output directory',
    '  --date <YYYY-MM-DD>   Edition date (default: latest data date)',
    '  --no-llm              Use deterministic briefing generation',
    '  --editions-dir <dir>  Existing data/editions directory to merge into manifest history',
    '  --dry-run             Build and validate without writing files',
    '  --precompress         Write .gz sidecars for exported JSON and llms.txt',
  ].join('\n');
}

async function main(): Promise<void> {
  const flags = parseCliArgs(process.argv.slice(2));
  if (flags['help'] || flags['h']) {
    console.log(usage());
    return;
  }
  const outDir = typeof flags['out'] === 'string' ? flags['out'] : '';
  if (!outDir) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  const dbPath = typeof flags['db'] === 'string' ? flags['db'] : defaultDbPath();
  const editionDate = typeof flags['date'] === 'string' ? flags['date'] : undefined;
  const editionsDir = typeof flags['editions-dir'] === 'string' ? flags['editions-dir'] : undefined;
  const useLlm = !flags['no-llm'];
  const apiKey = process.env['RM_INTEL_LLM_API_KEY'] ?? process.env['OPENCODE_API_KEY'];
  const store = new MarketIntelStore(dbPath);
  try {
    const result = await exportPublicSnapshot(store, {
      outDir: path.resolve(outDir),
      ...(editionDate ? { editionDate } : {}),
      ...(editionsDir ? { existingEditionsDir: editionsDir } : {}),
      useLlm,
      llm: {
        ...(apiKey ? { apiKey } : {}),
        ...(process.env['RM_INTEL_LLM_BASE_URL'] ? { baseUrl: process.env['RM_INTEL_LLM_BASE_URL'] } : {}),
        ...(process.env['RM_INTEL_LLM_MODEL'] ? { model: process.env['RM_INTEL_LLM_MODEL'] } : {}),
      },
      dryRun: flags['dry-run'] === true,
      precompress: flags['precompress'] === true,
    });
    console.log(JSON.stringify({
      dbPath,
      outDir: path.resolve(outDir),
      editionDate: result.bundle.edition.editionDate,
      generatorMode: result.bundle.briefing.generatorMode,
      factGatePassed: result.bundle.briefing.factGatePassed,
      validationOk: result.validation.ok,
      geoMunicipalitiesGzipBytes: result.validation.geoMunicipalitiesGzipBytes,
      dryRun: result.dryRun,
      files: Object.keys(result.serializedFiles).sort(),
      writtenFiles: result.writtenFiles.length,
    }, null, 2));
  } finally {
    store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
