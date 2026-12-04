// 27-state profit map for a Brazilian local seller shipping from one of four warehouse hubs.
//
// The published freight table is measured from SP. Moving the warehouse changes the last-mile
// multiplier and transit window, and (under Lucro Presumido) the interstate ICMS / DIFAL math.
// Everything here is pure: the UI can recompute the whole map on every slider move.
import type { BrazilMacroRegion, BrazilStateFreightReferenceRow, BrazilUfCode } from '../data/contract.ts';
import type { Locale } from '../i18n/types.ts';
import { buildOrderInput, type SimState } from '../pages/simulator/model.ts';
import { computeDifalPct, getInterstateIcmsPct, STATE_INTERNAL_ICMS_PCT } from './reference.ts';
import { computeOrderEconomics, type FxBasis } from './unitEconomics.ts';

export const WAREHOUSE_ORIGINS = ['SP', 'MG', 'SC', 'PR'] as const;
export type WarehouseOriginUf = (typeof WAREHOUSE_ORIGINS)[number];

export interface GeoLogisticsEstimate {
  freightMultiplier: number;
  transitDaysMin: number;
  transitDaysMax: number;
}

export type GeoStateHealth = 'loss' | 'risk' | 'healthy';

export const AD_EXCLUSION_MARGIN_PCT = 5;

const SUL_UFS: ReadonlySet<string> = new Set(['PR', 'SC', 'RS']);
// MG sits one day and roughly 0.12x closer to these than the SP reference row says.
const MG_CLOSE_UFS: ReadonlySet<string> = new Set(['MG', 'ES', 'GO', 'DF', 'BA']);

function clampMultiplier(value: number): number {
  return Math.max(1, Math.round(value * 100) / 100);
}

function transitWindow(min: number, max: number): { transitDaysMin: number; transitDaysMax: number } {
  const transitDaysMin = Math.max(1, Math.round(min));
  return { transitDaysMin, transitDaysMax: Math.max(transitDaysMin, Math.round(max)) };
}

// SP uses the published row verbatim. Every other hub applies a deterministic corridor adjustment:
// SC/PR ride the Sul corridor cheaply and pay more to the North/Northeast; MG gets a discount on its
// own neighbourhood and pays extra to the South.
export function estimateStateLogistics(
  originUf: WarehouseOriginUf,
  destRow: BrazilStateFreightReferenceRow,
): GeoLogisticsEstimate {
  const base = destRow.relativeFreightMultiplier;
  const baseMin = destRow.typicalTransitDaysMin;
  const baseMax = destRow.typicalTransitDaysMax;
  const withBaseDays = (multiplier: number) => ({
    freightMultiplier: clampMultiplier(multiplier),
    ...transitWindow(baseMin, baseMax),
  });

  if (originUf === 'SP') {
    return { freightMultiplier: base, transitDaysMin: baseMin, transitDaysMax: baseMax };
  }
  if (destRow.stateCode === originUf) {
    return { freightMultiplier: 1, transitDaysMin: 1, transitDaysMax: 2 };
  }

  if (originUf === 'SC' || originUf === 'PR') {
    if (SUL_UFS.has(destRow.stateCode)) {
      return { freightMultiplier: 1.1, transitDaysMin: 1, transitDaysMax: 3 };
    }
    if (destRow.macroRegion === 'Sudeste') {
      return { freightMultiplier: 1.25, ...transitWindow(baseMin + 1, baseMax + 1) };
    }
    if (destRow.macroRegion === 'Centro-Oeste') {
      return { freightMultiplier: 1.35, ...transitWindow(baseMin + 1, baseMax + 1) };
    }
    if (destRow.macroRegion === 'Nordeste') {
      return { freightMultiplier: clampMultiplier(base + 0.1), ...transitWindow(baseMin + 1, baseMax + 1) };
    }
    return { freightMultiplier: clampMultiplier(base + 0.15), ...transitWindow(baseMin + 1, baseMax + 1) };
  }

  // MG
  if (MG_CLOSE_UFS.has(destRow.stateCode)) {
    return {
      freightMultiplier: clampMultiplier(base - 0.12),
      ...transitWindow(baseMin - 1, baseMax - 1),
    };
  }
  if (SUL_UFS.has(destRow.stateCode)) return withBaseDays(base + 0.1);
  if (destRow.stateCode === 'SP' || destRow.stateCode === 'RJ') return withBaseDays(base);
  if (destRow.macroRegion === 'Norte') return withBaseDays(base + 0.1);
  return withBaseDays(base + 0.05);
}

export interface GeoStateProfitRow {
  stateCode: BrazilUfCode;
  stateName: string;
  macroRegion: BrazilMacroRegion;
  freightMultiplier: number;
  transitDaysMin: number;
  transitDaysMax: number;
  estimatedFreightBrl: number;
  difalPct: number;
  interstateIcmsPct: 4 | 7 | 12 | null;
  netProfitBrl: number;
  netMarginPct: number | null;
  health: GeoStateHealth;
  adExcludeRecommended: boolean;
}

export interface GeoProfitParams {
  originUf: WarehouseOriginUf;
  stateFreightRows: readonly BrazilStateFreightReferenceRow[];
  stateNames?: ReadonlyMap<string, string>;
  simState: SimState;
  fx: FxBasis | null;
  usdBrl: number | null;
}

export interface GeoProfitSummary {
  originUf: WarehouseOriginUf;
  rows: GeoStateProfitRow[];
  excludedStates: GeoStateProfitRow[];
  profitableCount: number;
  lossCount: number;
  riskCount: number;
  bestState: GeoStateProfitRow | null;
  worstState: GeoStateProfitRow | null;
  avgNetProfitBrl: number;
}

export interface GeoCepProfit {
  uf: BrazilUfCode;
  originUf: WarehouseOriginUf;
  estimatedFreightBrl: number;
  transitDaysMin: number;
  transitDaysMax: number;
  difalPct: number;
  interstateIcmsPct: 4 | 7 | 12 | null;
  netProfitBrl: number;
  netMarginPct: number | null;
  health: GeoStateHealth;
}

function isBrazilUf(value: string): value is BrazilUfCode {
  return Object.prototype.hasOwnProperty.call(STATE_INTERNAL_ICMS_PCT, value);
}

function classifyHealth(netProfitBrl: number, netMarginPct: number | null): GeoStateHealth {
  if (netProfitBrl <= 0) return 'loss';
  return (netMarginPct ?? 0) < AD_EXCLUSION_MARGIN_PCT ? 'risk' : 'healthy';
}

function roundBrl(value: number): number {
  return Math.round(value * 100) / 100;
}

function evaluateState(
  originUf: WarehouseOriginUf,
  freightRow: BrazilStateFreightReferenceRow,
  simState: SimState,
  fx: FxBasis | null,
  usdBrl: number | null,
): GeoStateProfitRow | null {
  const logistics = estimateStateLogistics(originUf, freightRow);
  const inputFreightBrl = roundBrl(simState.lastMileBrl * logistics.freightMultiplier);
  const state: SimState = {
    ...simState,
    originUf,
    destUf: freightRow.stateCode as BrazilUfCode,
    lastMileBrl: inputFreightBrl,
  };
  const input = buildOrderInput(state, fx, usdBrl);
  if (input === null) return null;
  const result = computeOrderEconomics(simState.channel, input);
  if (result === null) return null;

  const difalPct = simState.taxKind === 'local_lucro_presumido' || simState.taxKind === 'local_lucro_real'
    ? computeDifalPct(originUf, state.destUf, simState.goodsOrigin)
    : 0;
  const estimatedFreightBrl = roundBrl(result.costStack.lastMileBrl);
  const health = classifyHealth(result.netProfitBrl, result.netMarginPct);

  return {
    stateCode: state.destUf,
    stateName: freightRow.stateName,
    macroRegion: freightRow.macroRegion,
    freightMultiplier: logistics.freightMultiplier,
    transitDaysMin: logistics.transitDaysMin,
    transitDaysMax: logistics.transitDaysMax,
    estimatedFreightBrl,
    difalPct,
    interstateIcmsPct: getInterstateIcmsPct(originUf, state.destUf, simState.goodsOrigin),
    netProfitBrl: result.netProfitBrl,
    netMarginPct: result.netMarginPct,
    health,
    adExcludeRecommended: health !== 'healthy',
  };
}

export function computeGeoProfitMap(params: GeoProfitParams): GeoProfitSummary {
  const seen = new Set<string>();
  const rows: GeoStateProfitRow[] = [];

  for (const freightRow of params.stateFreightRows) {
    if (!isBrazilUf(freightRow.stateCode) || seen.has(freightRow.stateCode)) continue;
    seen.add(freightRow.stateCode);
    const evaluated = evaluateState(params.originUf, freightRow, params.simState, params.fx, params.usdBrl);
    if (evaluated === null) continue;
    const overrideName = params.stateNames?.get(evaluated.stateCode);
    rows.push(overrideName ? { ...evaluated, stateName: overrideName } : evaluated);
  }

  const excludedStates = rows.filter(row => row.adExcludeRecommended);
  const profitableCount = rows.filter(row => row.netProfitBrl > 0).length;
  const lossCount = rows.filter(row => row.health === 'loss').length;
  const riskCount = rows.filter(row => row.health === 'risk').length;
  const bestState = rows.reduce<GeoStateProfitRow | null>(
    (best, row) => (best === null || row.netProfitBrl > best.netProfitBrl ? row : best),
    null,
  );
  const worstState = rows.reduce<GeoStateProfitRow | null>(
    (worst, row) => (worst === null || row.netProfitBrl < worst.netProfitBrl ? row : worst),
    null,
  );
  const avgNetProfitBrl = rows.length === 0
    ? 0
    : rows.reduce((sum, row) => sum + row.netProfitBrl, 0) / rows.length;

  return {
    originUf: params.originUf,
    rows,
    excludedStates,
    profitableCount,
    lossCount,
    riskCount,
    bestState,
    worstState,
    avgNetProfitBrl,
  };
}

export function computeCepProfit(
  uf: BrazilUfCode,
  originUf: WarehouseOriginUf,
  stateFreightRows: readonly BrazilStateFreightReferenceRow[],
  simState: SimState,
  fx: FxBasis | null,
  usdBrl: number | null,
): GeoCepProfit | null {
  if (!isBrazilUf(uf)) return null;
  const freightRow = stateFreightRows.find(row => row.stateCode === uf);
  if (!freightRow) return null;
  const evaluated = evaluateState(originUf, freightRow, simState, fx, usdBrl);
  if (evaluated === null) return null;
  return {
    uf: evaluated.stateCode,
    originUf,
    estimatedFreightBrl: evaluated.estimatedFreightBrl,
    transitDaysMin: evaluated.transitDaysMin,
    transitDaysMax: evaluated.transitDaysMax,
    difalPct: evaluated.difalPct,
    interstateIcmsPct: evaluated.interstateIcmsPct,
    netProfitBrl: evaluated.netProfitBrl,
    netMarginPct: evaluated.netMarginPct,
    health: evaluated.health,
  };
}

function formatDecimal(value: number, digits: number, locale: Locale): string {
  const sign = value < 0 ? '-' : '';
  const fixed = Math.abs(value).toFixed(digits);
  const [integerPart = '0', fractionPart = ''] = fixed.split('.');
  const decimalSeparator = locale === 'pt-BR' ? ',' : '.';
  return fractionPart ? `${sign}${integerPart}${decimalSeparator}${fractionPart}` : `${sign}${integerPart}`;
}

function formatBrl(value: number, locale: Locale): string {
  return `${value < 0 ? '-' : ''}R$ ${formatDecimal(Math.abs(value), 2, locale)}`;
}

const HEALTH_LABELS: Readonly<Record<Locale, Readonly<Record<GeoStateHealth, string>>>> = {
  'zh-CN': { loss: '亏损', risk: '薄利风险', healthy: '健康' },
  'pt-BR': { loss: 'perda', risk: 'margem fina', healthy: 'saudável' },
};

// Ready to paste into TikTok Ads / Meta Ads location exclusion: one state per line with both the
// full name and the UF code, because each platform wants a different one.
export function formatAdExclusionList(
  excludedStates: readonly GeoStateProfitRow[],
  locale: Locale,
): string {
  if (locale === 'pt-BR') {
    if (excludedStates.length === 0) {
      return 'Nenhum estado precisa ser excluído: os 27 estados estão saudáveis para anúncios.';
    }
    const lines = [
      'Exclusão geográfica de anúncios (TikTok Ads / Meta Ads)',
      `Exclua ${excludedStates.length} estado(s) no painel de localização:`,
      ...excludedStates.map((row, index) => (
        `${index + 1}. ${row.stateName} (${row.stateCode}) · ${HEALTH_LABELS['pt-BR'][row.health]} · lucro ${formatBrl(row.netProfitBrl, locale)} · margem ${formatDecimal(row.netMarginPct ?? 0, 1, locale)}%`
      )),
      'Copie os nomes ou os códigos UF acima para a lista de exclusão.',
    ];
    return lines.join('\n');
  }

  if (excludedStates.length === 0) {
    return '巴西 27 州均可投放：没有需要排除的亏损或薄利州。';
  }
  const lines = [
    '广告地域排除清单（TikTok Ads / Meta Ads）',
    `建议排除 ${excludedStates.length} 个州：`,
    ...excludedStates.map((row, index) => (
      `${index + 1}. ${row.stateName} (${row.stateCode}) · ${HEALTH_LABELS['zh-CN'][row.health]} · 净利 ${formatBrl(row.netProfitBrl, locale)} · 净利率 ${formatDecimal(row.netMarginPct ?? 0, 1, locale)}%`
    )),
    '复制上方州名或 UF 代码到广告后台的地域排除栏即可。',
  ];
  return lines.join('\n');
}
