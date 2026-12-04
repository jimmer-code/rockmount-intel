// Concept-level reading of the factor snapshot: which factors carry weight, how the composite
// is rebuilt from its parts, and every public signal keyed to one concept.
import type {
  AnvisaSample,
  CatalogProduct,
  CatalogSnapshot,
  CategoryPriceBand,
  ComexNcmSeries,
  FactorCrossSectionRow,
  FactorDefinition,
  FactorsSnapshot,
  MacroSnapshot,
  OpportunityBoardEntry,
  OpportunityFactorBreakdown,
  ViralVideoSignal,
} from '../data/contract.ts';
import { foldName } from './cep.ts';

export const COMPOSITE_FACTOR = 'F_composite_opportunity';

// Factors that feed the composite, largest weight first. The weight is the one the engine scored
// with, read from the board's breakdown: a published definition can lag behind the engine, and a
// factor the engine weights at zero does not move the composite.
export function weightedFactors(definitions: readonly FactorDefinition[], board: readonly OpportunityBoardEntry[]): FactorDefinition[] {
  const scored = new Map<string, number | null>();
  for (const entry of board) for (const [name, cell] of Object.entries(entry.breakdown)) if (!scored.has(name)) scored.set(name, cell.weight);
  return definitions
    .filter(d => d.factorName !== COMPOSITE_FACTOR)
    .map(d => (scored.has(d.factorName) ? { ...d, weight: scored.get(d.factorName) ?? null } : d))
    .filter(d => d.weight !== null && d.weight !== 0)
    .sort((a, b) => Math.abs(b.weight ?? 0) - Math.abs(a.weight ?? 0));
}

// composite = Σ contribution / Σ |weight| over present factors — the engine re-normalises
// weights across the factors it actually observed instead of filling gaps with zeros.
export function recomputeComposite(breakdown: Record<string, OpportunityFactorBreakdown>): number | null {
  let contribution = 0;
  let weight = 0;
  for (const cell of Object.values(breakdown)) {
    if (!cell.present || cell.weight === null || cell.contribution === null) continue;
    contribution += cell.contribution;
    weight += Math.abs(cell.weight);
  }
  return weight > 0 ? contribution / weight : null;
}

export function coverage(entry: OpportunityBoardEntry, factors: readonly FactorDefinition[]): { present: number; total: number } {
  return { present: factors.filter(f => entry.breakdown[f.factorName]?.present).length, total: factors.length };
}

export interface ShelfEvidence {
  tiktokIntensity: number | null;
  shelfSaturation: number | null;
  sources: Array<{ source: string; itemCount: number; signalCount: number; avgPriceBrl: number | null }>;
}

export interface FactorEvidence {
  definition: FactorDefinition;
  cell: OpportunityFactorBreakdown;
  row: FactorCrossSectionRow | null;
}

export interface ConceptDossier {
  entry: OpportunityBoardEntry;
  rank: number;
  total: number;
  recomputed: number | null;
  factors: FactorEvidence[];
  priceBand: CategoryPriceBand | null;
  products: CatalogProduct[];
  videos: ViralVideoSignal[];
  importSeries: ComexNcmSeries[];
  shelf: ShelfEvidence | null;
  anvisa: { items: number; active: number; statuses: Record<string, number> } | null;
  anvisaSamples: AnvisaSample[];
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const obj = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function crossSectionRow(factors: FactorsSnapshot, factorName: string, conceptKey: string): FactorCrossSectionRow | null {
  return factors.crossSections[factorName]?.find(r => r.entityType === 'concept' && r.entityKey === conceptKey) ?? null;
}

function shelfEvidence(row: FactorCrossSectionRow | null): ShelfEvidence | null {
  if (!row) return null;
  const breakdown = obj(row.inputs['sourceBreakdown']) ?? {};
  return {
    tiktokIntensity: num(row.inputs['tiktokIntensity']),
    shelfSaturation: num(row.inputs['shelfSaturation']),
    sources: Object.entries(breakdown).map(([source, raw]) => {
      const value = obj(raw) ?? {};
      return {
        source,
        itemCount: num(value['itemCount']) ?? 0,
        signalCount: num(value['signalCount']) ?? 0,
        avgPriceBrl: num(value['avgPriceBrl']),
      };
    }),
  };
}

function importSeriesFor(conceptKey: string, supplyRow: FactorCrossSectionRow | null, macro: MacroSnapshot): ComexNcmSeries[] {
  const keys = new Set(
    Array.isArray(supplyRow?.inputs['seriesKeys']) ? (supplyRow.inputs['seriesKeys'] as unknown[]).filter(k => typeof k === 'string') : [],
  );
  return macro.series.ncmImports.filter(s => s.conceptKey === conceptKey || keys.has(s.seriesKey));
}

const SOURCE_ORDER = ['fastmoss', 'amazon_br', 'buscape'];

export function buildDossier(
  conceptKey: string,
  factors: FactorsSnapshot,
  catalog: CatalogSnapshot,
  macro: MacroSnapshot,
): ConceptDossier | null {
  const index = factors.opportunityBoard.findIndex(e => e.conceptKey === conceptKey);
  const entry = factors.opportunityBoard[index];
  if (!entry) return null;

  const evidence = weightedFactors(factors.factorDefinitions, factors.opportunityBoard).map(definition => ({
    definition,
    cell: entry.breakdown[definition.factorName] ?? {
      present: false, weight: definition.weight, zscore: null, contribution: null, rawValue: null, rankPct: null,
    },
    row: crossSectionRow(factors, definition.factorName, conceptKey),
  }));

  const products = catalog.products
    .filter(p => p.conceptKey === conceptKey)
    .sort((a, b) => SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) || (a.rank ?? 999) - (b.rank ?? 999));
  const productKeys = new Set(catalog.products.filter(p => p.conceptKey === conceptKey).map(p => p.productKey));

  const anvisaRow = crossSectionRow(factors, 'F_anvisa_compliance_density', conceptKey);
  // ANVISA samples carry no concept key; show them only under a concept the engine counted
  // registrations for, and only those whose title names the concept.
  const labelNeedle = foldName(entry.label);
  const anvisaSamples = anvisaRow
    ? catalog.anvisaSamples.filter(s => foldName(s.title).includes(labelNeedle))
    : [];

  return {
    entry,
    rank: index + 1,
    total: factors.opportunityBoard.length,
    recomputed: recomputeComposite(entry.breakdown),
    factors: evidence,
    priceBand: catalog.categoryPriceBands.find(b => b.conceptKey === conceptKey) ?? null,
    products,
    videos: catalog.viralVideos.filter(v => v.productKey !== null && productKeys.has(v.productKey)),
    importSeries: importSeriesFor(conceptKey, crossSectionRow(factors, 'F_import_supply_wave', conceptKey), macro),
    shelf: shelfEvidence(crossSectionRow(factors, 'F_cross_platform_gap', conceptKey)),
    anvisa: anvisaRow
      ? {
          items: num(anvisaRow.inputs['itemCount']) ?? anvisaRow.rawValue,
          active: num(anvisaRow.inputs['activeRegistrationCount']) ?? 0,
          statuses: Object.fromEntries(Object.entries(obj(anvisaRow.inputs['statuses']) ?? {}).flatMap(([k, v]) => (num(v) === null ? [] : [[k, num(v)!]]))),
        }
      : null,
    anvisaSamples,
  };
}

// Flattens a factor's `inputs` into displayable rows: scalars first, nested objects summarised.
export function inputRows(inputs: Record<string, unknown>): Array<{ key: string; value: string }> {
  return Object.entries(inputs)
    .filter(([key]) => key !== 'formula')
    .map(([key, value]) => {
      if (value === null) return { key, value: '—' };
      if (typeof value === 'number') return { key, value: Number.isInteger(value) ? value.toLocaleString('zh-CN') : value.toFixed(4).replace(/0+$/, '') };
      if (typeof value === 'string' || typeof value === 'boolean') return { key, value: String(value) };
      if (Array.isArray(value)) return { key, value: value.length ? value.map(v => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ') : '[]' };
      return { key, value: JSON.stringify(value) };
    });
}

// The exporter names untitled FastMoss videos "FastMoss Brazil rising video N"; that is not a title.
const PLACEHOLDER_VIDEO_TITLE = /^FastMoss Brazil rising video \d+$/i;

// What a seller reads a video as: the product it sells when FastMoss linked one, else its own title.
export function videoTitle(video: ViralVideoSignal, product: CatalogProduct | undefined): string {
  if (product) return product.title;
  return PLACEHOLDER_VIDEO_TITLE.test(video.title) ? `TikTok 视频 ${video.videoKey.slice(-6)}` : video.title;
}
