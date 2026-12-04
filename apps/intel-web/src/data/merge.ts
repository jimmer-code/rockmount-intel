// Pure joins of a private overlay onto public entities by canonical keys.
// With no overlay (or a lens the tenant did not enable), every private side is null,
// so public mode renders exactly the public snapshot.
import type {
  CatalogCreator,
  CategoryPriceBand,
  GeoStateRow,
  MergedConcept,
  MergedCreator,
  MergedGeoState,
  OpportunityBoardEntry,
  PrivateAdCreativeRow,
  PrivateBuyerPainRow,
  PrivateCreatorCreditRow,
  PrivateLensId,
  PrivateOverlayBundle,
  PrivateSkuEconomicsRow,
} from './contract.ts';

export function lensEnabled(overlay: PrivateOverlayBundle | null, lens: PrivateLensId): overlay is PrivateOverlayBundle {
  return overlay !== null && overlay.availableLenses.includes(lens);
}

function byKey<T>(rows: readonly T[], key: (row: T) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const row of rows) if (!map.has(key(row))) map.set(key(row), row);
  return map;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string | undefined): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (k !== undefined) map.set(k, [...(map.get(k) ?? []), row]);
  }
  return map;
}

// TikTok handles arrive as "@Name", "name" or "Name"; one spelling per creator.
export function normalizeHandle(handle: string | null | undefined): string | undefined {
  const h = handle?.trim().replace(/^@/, '').toLowerCase();
  return h ? h : undefined;
}

// State-level join. Municipality- and CEP-level private rows do not stand in for a state.
export function mergeGeoStates(states: readonly GeoStateRow[], overlay: PrivateOverlayBundle | null): MergedGeoState[] {
  const rows = lensEnabled(overlay, 'geo_profit') ? overlay.geoProfit.filter(r => !r.ibgeCode && !r.cepPrefix) : [];
  const privateByState = byKey(rows, r => r.stateCode.toUpperCase());
  const merged: MergedGeoState[] = states.map(state => ({
    join: { stateCode: state.stateCode },
    publicState: state,
    privateGeoProfit: privateByState.get(state.stateCode) ?? null,
  }));
  const publicCodes = new Set(states.map(s => s.stateCode));
  for (const [stateCode, row] of privateByState) {
    if (!publicCodes.has(stateCode)) merged.push({ join: { stateCode }, publicState: null, privateGeoProfit: row });
  }
  return merged;
}

// Joins on creatorKey first, then on the creator's TikTok handle (v1.1 canonical key), so a
// tenant export keyed only by "@handle" still lands on the public FastMoss creator.
export function mergeCreators(
  creators: Readonly<Record<string, CatalogCreator>>,
  overlay: PrivateOverlayBundle | null,
): MergedCreator[] {
  const rows = lensEnabled(overlay, 'creator_credit') ? overlay.creatorCredit : [];
  const publicKeyByHandle = new Map<string, string>();
  for (const c of Object.values(creators)) {
    const handle = normalizeHandle(c.creatorHandle);
    if (handle && !publicKeyByHandle.has(handle)) publicKeyByHandle.set(handle, c.creatorKey);
  }
  const privateByKey = new Map<string, PrivateCreatorCreditRow>();
  for (const row of rows) {
    const handle = normalizeHandle(row.creatorHandle);
    const key = creators[row.creatorKey] ? row.creatorKey : (handle && publicKeyByHandle.get(handle)) || row.creatorKey;
    if (!privateByKey.has(key)) privateByKey.set(key, row);
  }
  const keys = new Set([...Object.keys(creators), ...privateByKey.keys()]);
  return [...keys].map(creatorKey => ({
    join: { creatorKey },
    publicCreator: creators[creatorKey] ?? null,
    privateCreatorCredit: privateByKey.get(creatorKey) ?? null,
  }));
}

// One merged concept per conceptKey. A concept-level SKU row (no productKey or sellerSku)
// represents the concept; otherwise the first SKU row does, and its productKey is kept on the
// join. Every SKU and buyer-pain row of the concept stays reachable through the lists.
export function mergeConcepts(
  board: readonly OpportunityBoardEntry[],
  bands: readonly CategoryPriceBand[],
  overlay: PrivateOverlayBundle | null,
): MergedConcept[] {
  const skuRows = groupBy(lensEnabled(overlay, 'sku_economics') ? overlay.skuEconomics : [], r => r.conceptKey);
  const painRows = groupBy(lensEnabled(overlay, 'buyer_pain') ? overlay.buyerPain : [], r => r.conceptKey);
  const boardByKey = byKey(board, e => e.conceptKey);
  const bandByKey = byKey(bands, b => b.conceptKey);

  const keys = new Set([...boardByKey.keys(), ...bandByKey.keys(), ...skuRows.keys(), ...painRows.keys()]);
  return [...keys].map(conceptKey => {
    const skus = skuRows.get(conceptKey) ?? [];
    const pains = painRows.get(conceptKey) ?? [];
    const sku = skus.find(r => !r.productKey && !r.sellerSku) ?? skus[0] ?? null;
    return {
      join: sku?.productKey ? { conceptKey, productKey: sku.productKey } : { conceptKey },
      publicOpportunity: boardByKey.get(conceptKey) ?? null,
      publicPriceBand: bandByKey.get(conceptKey) ?? null,
      privateSkuEconomics: sku,
      privateSkuEconomicsList: skus,
      privateBuyerPain: pains[0] ?? null,
      privateBuyerPainList: pains,
    };
  });
}

// Ad creatives keyed by the public videoKey they ran on.
export function adCreativesByVideo(overlay: PrivateOverlayBundle | null): Map<string, PrivateAdCreativeRow[]> {
  return groupBy(lensEnabled(overlay, 'ad_creative_economics') ? overlay.adCreatives ?? [] : [], r => r.videoKey);
}

export interface SimulatorPrefill {
  purchaseCostRmb: number;
  returnRatePct: number;
  affiliateCommissionPct: number;
  platformFeePct: number | null;
  source: { tenantLabel: string; productKey: string | null; sellerSku: string | null };
}

// The simulator's private hook: a tenant's measured SKU economics replace the editable
// assumptions for landed cost, return rate, commission and (when measured) the platform fee.
export function simulatorPrefill(conceptKey: string, overlay: PrivateOverlayBundle | null): SimulatorPrefill | null {
  const sku = mergeConcepts([], [], overlay).find(c => c.join.conceptKey === conceptKey)?.privateSkuEconomics;
  if (!sku || !overlay) return null;
  return {
    purchaseCostRmb: sku.landedCostRmb,
    returnRatePct: sku.actualReturnRatePct,
    affiliateCommissionPct: sku.affiliateCommissionPct ?? sku.actualCommissionPct,
    platformFeePct: sku.platformFeePct ?? null,
    source: { tenantLabel: overlay.tenantLabel, productKey: sku.productKey ?? null, sellerSku: sku.sellerSku ?? null },
  };
}

export interface OverlayCoverage {
  lens: PrivateLensId;
  rows: number;
  joined: number;
}

export function overlayCoverage(
  overlay: PrivateOverlayBundle,
  publicKeys: {
    stateCodes: ReadonlySet<string>;
    creatorKeys: ReadonlySet<string>;
    creatorHandles: ReadonlySet<string>;
    conceptKeys: ReadonlySet<string>;
    videoKeys: ReadonlySet<string>;
  },
): OverlayCoverage[] {
  const creatorJoins = (r: PrivateCreatorCreditRow) => {
    const handle = normalizeHandle(r.creatorHandle);
    return publicKeys.creatorKeys.has(r.creatorKey) || (handle !== undefined && publicKeys.creatorHandles.has(handle));
  };
  const count = <T>(rows: readonly T[], joins: (row: T) => boolean) => ({ rows: rows.length, joined: rows.filter(joins).length });
  const byLens: Record<PrivateLensId, { rows: number; joined: number }> = {
    geo_profit: count(overlay.geoProfit, r => publicKeys.stateCodes.has(r.stateCode.toUpperCase())),
    creator_credit: count(overlay.creatorCredit, creatorJoins),
    sku_economics: count<PrivateSkuEconomicsRow>(overlay.skuEconomics, r => publicKeys.conceptKeys.has(r.conceptKey)),
    buyer_pain: count<PrivateBuyerPainRow>(overlay.buyerPain, r => publicKeys.conceptKeys.has(r.conceptKey)),
    ad_creative_economics: count(overlay.adCreatives ?? [], r => r.videoKey !== undefined && publicKeys.videoKeys.has(r.videoKey)),
  };
  return overlay.availableLenses.map(lens => ({ lens, ...byLens[lens] }));
}
