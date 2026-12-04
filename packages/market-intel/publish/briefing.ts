import { CONNECTORS } from '../connectors/index.ts';
import type { MarketIntelStore } from '../db.ts';
import { opportunityBoard, topFactors } from '../query.ts';
import {
  PUBLIC_SCHEMA_VERSION,
  type BriefingEvidencePack,
  type BriefingFact,
  type BriefingInsight,
  type DailyBriefingSnapshot,
} from './contract.ts';
import { scanPublicSafety, verifyBriefingFacts, type GateViolation } from './fact-gate.ts';
import { resolveCnyBrlCrossRate } from './fx-cross.ts';

interface MacroPointRow {
  seriesKey: string;
  period: string;
  value: number;
  unit: string;
  source: string;
  extra: Record<string, unknown>;
}

interface FactInput {
  category: string;
  label: string;
  value: number;
  unit: string;
  source: string;
  period: string;
  formatted?: string;
}

export interface GenerateBriefingOptions {
  now?: () => Date;
}

export interface LlmBriefingOptions extends GenerateBriefingOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

function rows(value: unknown): Array<Record<string, unknown>> {
  return value as Array<Record<string, unknown>>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '');
}

function numeric(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecordValue(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function trimFixed(value: number, digits: number): string {
  const fixed = value.toFixed(digits);
  if (!fixed.includes('.')) return fixed;
  return fixed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

function formatFactValue(value: number, unit: string): string {
  const abs = Math.abs(value);
  if (unit.includes('%')) return `${trimFixed(value, 2)}%`;
  if (abs >= 100_000_000) return `${trimFixed(value / 100_000_000, 2)}亿`;
  if (abs >= 1_000_000) return `${trimFixed(value / 10_000, 0)}万`;
  if (abs >= 10_000) return `${trimFixed(value / 10_000, 2)}万`;
  if (abs >= 1_000) return trimFixed(value, 0);
  if (abs >= 100) return trimFixed(value, 1);
  return trimFixed(value, 2);
}

function addFact(facts: BriefingFact[], input: FactInput): BriefingFact {
  const fact: BriefingFact = {
    factId: `F${String(facts.length + 1).padStart(2, '0')}`,
    category: input.category,
    label: input.label,
    value: input.value,
    formatted: input.formatted ?? formatFactValue(input.value, input.unit),
    unit: input.unit,
    source: input.source,
    period: input.period,
  };
  facts.push(fact);
  return fact;
}

function loadMacroRows(store: MarketIntelStore, editionDate: string): MacroPointRow[] {
  return rows(store.db
    .prepare(
      `SELECT series_key, period, value, unit, source, extra_json
       FROM macro_series
       WHERE period <= ?
       ORDER BY series_key ASC, period ASC`,
    )
    .all(editionDate))
    .map(row => ({
      seriesKey: text(row['series_key']),
      period: text(row['period']),
      value: numeric(row['value']) ?? 0,
      unit: text(row['unit']),
      source: text(row['source']),
      extra: jsonObject(row['extra_json']),
    }));
}

function groupSeries(rowsInput: MacroPointRow[]): Map<string, MacroPointRow[]> {
  const out = new Map<string, MacroPointRow[]>();
  for (const row of rowsInput) {
    const existing = out.get(row.seriesKey);
    if (existing) existing.push(row);
    else out.set(row.seriesKey, [row]);
  }
  return out;
}

function latestTwo(series: MacroPointRow[] | undefined): { latest: MacroPointRow; previous: MacroPointRow | null } | null {
  if (!series?.length) return null;
  const latest = series.at(-1);
  if (!latest) return null;
  return { latest, previous: series.at(-2) ?? null };
}

function pctChange(latest: number, previous: number | null): number | null {
  if (previous === null || previous === 0) return null;
  return round2(((latest - previous) / previous) * 100);
}

function countRows(store: MarketIntelStore, sql: string): number {
  const row = store.db.prepare(sql).get() as { c?: number } | undefined;
  return typeof row?.c === 'number' ? row.c : 0;
}

function priorMonthPeriod(period: string): string | null {
  const match = /^(\d{4})-(\d{2})/.exec(period);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const priorYear = month === 1 ? year - 1 : year;
  const priorMonth = month === 1 ? 12 : month - 1;
  return `${priorYear}-${String(priorMonth).padStart(2, '0')}`;
}

function priorYearPeriod(period: string): string | null {
  const match = /^(\d{4})-(\d{2})/.exec(period);
  if (!match) return null;
  return `${Number(match[1]) - 1}-${match[2]}`;
}

function monthlyPctChange(latest: MacroPointRow, series: MacroPointRow[]): number | null {
  const priorPeriod = priorMonthPeriod(latest.period);
  const previous = priorPeriod ? series.find(row => row.period === priorPeriod) ?? null : null;
  return pctChange(latest.value, previous?.value ?? null);
}

function median(values: readonly number[]): number | null {
  const sorted = values.filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  const medianValue = sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return medianValue === undefined ? null : round2(medianValue);
}

function usdBrlWindow(series: MacroPointRow[] | undefined): { windowDays: 30; high: number; low: number; swingPct: number; swingAmount: number } | null {
  const latest = series?.at(-1);
  if (!latest) return null;
  const latestTime = Date.parse(`${latest.period}T00:00:00.000Z`);
  if (!Number.isFinite(latestTime)) return null;
  const windowStart = latestTime - 30 * 24 * 60 * 60_000;
  const values = (series ?? [])
    .filter(row => {
      const time = Date.parse(`${row.period}T00:00:00.000Z`);
      return Number.isFinite(time) && time >= windowStart && time <= latestTime;
    })
    .map(row => row.value)
    .filter(value => Number.isFinite(value) && value > 0);
  if (values.length < 2) return null;
  const high = Math.max(...values);
  const low = Math.min(...values);
  if (low === 0) return null;
  return { windowDays: 30, high, low, swingPct: round2(((high - low) / low) * 100), swingAmount: round2(high - low) };
}

function addPriceGapFacts(store: MarketIntelStore, facts: BriefingFact[], editionDate: string): void {
  const priceRows = rows(store.db
    .prepare(
      `SELECT source, price_brl
       FROM v_latest_market_items
       WHERE item_type = 'product' AND price_brl IS NOT NULL AND price_brl > 0`,
    )
    .all())
    .map(row => ({ source: text(row['source']), priceBrl: numeric(row['price_brl']) }))
    .filter((row): row is { source: string; priceBrl: number } => row.priceBrl !== null);
  const tiktokPrices = priceRows.filter(row => row.source === 'fastmoss').map(row => row.priceBrl);
  const shelfSources = new Set(['amazon_br', 'buscape', 'mercadolivre', 'shopee_br']);
  const shelfPrices = priceRows.filter(row => shelfSources.has(row.source)).map(row => row.priceBrl);
  const tiktokMedian = median(tiktokPrices);
  const shelfMedian = median(shelfPrices);
  if (tiktokMedian === null || shelfMedian === null) return;
  addFact(facts, {
    category: 'price_gap',
    label: 'TikTok/FastMoss样本价格中位数',
    value: tiktokMedian,
    unit: 'BRL',
    source: 'market_items',
    period: editionDate,
  });
  addFact(facts, {
    category: 'price_gap',
    label: '货架电商样本价格中位数',
    value: shelfMedian,
    unit: 'BRL',
    source: 'market_items',
    period: editionDate,
  });
  addFact(facts, {
    category: 'price_gap',
    label: 'TikTok/FastMoss样本数',
    value: tiktokPrices.length,
    unit: 'count',
    source: 'market_items',
    period: editionDate,
  });
  addFact(facts, {
    category: 'price_gap',
    label: '货架电商样本数',
    value: shelfPrices.length,
    unit: 'count',
    source: 'market_items',
    period: editionDate,
  });
  if (shelfMedian !== 0) {
    addFact(facts, {
      category: 'price_gap',
      label: '货架电商相对TikTok/FastMoss价格差',
      value: round2(((shelfMedian - tiktokMedian) / shelfMedian) * 100),
      unit: '%',
      source: 'market_items',
      period: editionDate,
    });
  }
}

export function buildBriefingEvidencePack(store: MarketIntelStore, editionDate: string): BriefingEvidencePack {
  const facts: BriefingFact[] = [];
  const series = groupSeries(loadMacroRows(store, editionDate));

  const usd = latestTwo(series.get('usd_brl_ptax_sell'));
  if (usd) {
    addFact(facts, {
      category: 'macro_fx',
      label: 'USD/BRL PTAX 最新值',
      value: usd.latest.value,
      unit: 'BRL',
      source: usd.latest.source,
      period: usd.latest.period,
      formatted: trimFixed(usd.latest.value, 4),
    });
    const delta = pctChange(usd.latest.value, usd.previous?.value ?? null);
    if (delta !== null) {
      addFact(facts, {
        category: 'macro_fx',
        label: 'USD/BRL PTAX 日环比',
        value: delta,
        unit: '%',
        source: usd.latest.source,
        period: usd.latest.period,
      });
    }
  }

  const usdWindow = usdBrlWindow(series.get('usd_brl_ptax_sell'));
  if (usd && usdWindow) {
    addFact(facts, {
      category: 'macro_fx',
      label: '汇率波动观察窗口',
      value: usdWindow.windowDays,
      unit: 'day',
      source: 'briefing_model',
      period: usd.latest.period,
    });
    addFact(facts, {
      category: 'macro_fx',
      label: 'USD/BRL 30日高低振幅',
      value: usdWindow.swingPct,
      unit: '%',
      source: usd.latest.source,
      period: usd.latest.period,
    });
    const usdScenarioBase = 1000;
    addFact(facts, {
      category: 'macro_fx',
      label: '美元采购情景基准',
      value: usdScenarioBase,
      unit: 'USD',
      source: 'briefing_model',
      period: usd.latest.period,
    });
    addFact(facts, {
      category: 'macro_fx',
      label: '1000美元采购额当前BRL成本',
      value: round2(usdScenarioBase * usd.latest.value),
      formatted: trimFixed(round2(usdScenarioBase * usd.latest.value), 2),
      unit: 'BRL',
      source: 'derived:bcb_macro',
      period: usd.latest.period,
    });
    addFact(facts, {
      category: 'macro_fx',
      label: '1000美元采购额30天高低成本差',
      value: round2(usdScenarioBase * usdWindow.swingAmount),
      formatted: trimFixed(round2(usdScenarioBase * usdWindow.swingAmount), 2),
      unit: 'BRL',
      source: 'derived:bcb_macro',
      period: usd.latest.period,
    });
  }

  const cnyCross = resolveCnyBrlCrossRate({
    usdBrlSeries: series.get('usd_brl_ptax_sell') ?? [],
    usdCnySeries: series.get('usd_cny') ?? [],
    directCnySeries: [...(series.get('cny_brl') ?? []), ...(series.get('cny_brl_estimate') ?? [])],
  });
  const cnyBrlEstimate = cnyCross.cnyBrlEstimate;
  const cnyPeriod = cnyCross.cnyBrlDate ?? usd?.latest.period ?? editionDate;
  const cnySource = cnyCross.cnyBrlSource ?? 'derived:bcb_macro';
  if (cnyBrlEstimate !== null) {
    addFact(facts, {
      category: 'macro_fx',
      label: '人民币兑巴西雷亚尔估算',
      value: cnyBrlEstimate,
      unit: 'BRL_per_CNY',
      source: cnySource,
      period: cnyPeriod,
      formatted: trimFixed(cnyBrlEstimate, 6),
    });
    const cnyScenarioBase = 10_000;
    addFact(facts, {
      category: 'macro_fx',
      label: '人民币采购情景基准',
      value: cnyScenarioBase,
      formatted: String(cnyScenarioBase),
      unit: 'RMB',
      source: 'briefing_model',
      period: cnyPeriod,
    });
    addFact(facts, {
      category: 'macro_fx',
      label: '10000元人民币采购额折算BRL成本',
      value: round2(cnyScenarioBase * cnyBrlEstimate),
      formatted: trimFixed(round2(cnyScenarioBase * cnyBrlEstimate), 2),
      unit: 'BRL',
      source: 'derived:bcb_macro',
      period: cnyPeriod,
    });
  }

  const selic = latestTwo(series.get('meta_selic'));
  if (selic) {
    addFact(facts, {
      category: 'macro_rates',
      label: 'Selic 基准利率',
      value: selic.latest.value,
      unit: '% a.a.',
      source: selic.latest.source,
      period: selic.latest.period,
    });
  }

  const ipca = latestTwo(series.get('ipca_monthly'));
  if (ipca) {
    addFact(facts, {
      category: 'macro_rates',
      label: 'IPCA 月度通胀',
      value: ipca.latest.value,
      unit: '% a.m.',
      source: ipca.latest.source,
      period: ipca.latest.period,
    });
  }

  const chinaTotal = latestTwo(series.get('comex_import_usd_china_total'));
  if (chinaTotal) {
    addFact(facts, {
      category: 'macro_import',
      label: '中国对巴西进口总额',
      value: chinaTotal.latest.value,
      unit: 'USD_FOB',
      source: chinaTotal.latest.source,
      period: chinaTotal.latest.period,
    });
    const mom = monthlyPctChange(chinaTotal.latest, series.get('comex_import_usd_china_total') ?? []);
    if (mom !== null) {
      addFact(facts, {
        category: 'macro_import',
        label: '中国对巴西进口总额环比',
        value: mom,
        unit: '%',
        source: chinaTotal.latest.source,
        period: chinaTotal.latest.period,
      });
    }
  }

  const ncmCandidates: Array<{
    ncmCode: string;
    categoryLabel: string;
    latest: MacroPointRow;
    momPct: number | null;
    yoyPct: number | null;
  }> = [];
  for (const [seriesKey, rowsForSeries] of series.entries()) {
    if (!seriesKey.startsWith('comex_import_usd_ncm_')) continue;
    const pair = latestTwo(rowsForSeries);
    if (!pair) continue;
    const priorPeriod = priorYearPeriod(pair.latest.period);
    const priorYear = priorPeriod ? rowsForSeries.find(row => row.period === priorPeriod) ?? null : null;
    const momPct = monthlyPctChange(pair.latest, rowsForSeries);
    const yoyPct = priorYear ? pctChange(pair.latest.value, priorYear.value) : null;
    if (momPct === null && yoyPct === null) continue;
    const ncmCode = seriesKey.slice('comex_import_usd_ncm_'.length);
    const categoryLabel = typeof pair.latest.extra['ncmChapterLabel'] === 'string' ? pair.latest.extra['ncmChapterLabel'] : '未分类商品';
    ncmCandidates.push({ ncmCode, categoryLabel, latest: pair.latest, momPct, yoyPct });
  }
  const topNcm = ncmCandidates.sort((a, b) => (b.momPct ?? b.yoyPct ?? -Infinity) - (a.momPct ?? a.yoyPct ?? -Infinity))[0];
  if (topNcm) {
    if (topNcm.momPct !== null) {
      addFact(facts, {
        category: 'supply_wave',
        label: `NCM ${topNcm.ncmCode} ${topNcm.categoryLabel} 进口环比`,
        value: topNcm.momPct,
        unit: '%',
        source: topNcm.latest.source,
        period: topNcm.latest.period,
      });
    }
    if (topNcm.yoyPct !== null) {
      addFact(facts, {
        category: 'supply_wave',
        label: `NCM ${topNcm.ncmCode} ${topNcm.categoryLabel} 进口同比`,
        value: topNcm.yoyPct,
        unit: '%',
        source: topNcm.latest.source,
        period: topNcm.latest.period,
      });
    }
  }

  const topOpportunity = opportunityBoard(store, 1)[0];
  if (topOpportunity && topOpportunity.entityType === 'concept') {
    addFact(facts, {
      category: 'opportunity',
      label: `综合机会分：${topOpportunity.entityLabel}`,
      value: topOpportunity.compositeScore,
      unit: 'score',
      source: 'market_factors',
      period: topOpportunity.snapshotDate,
    });
    if (topOpportunity.rankPct !== null) {
      addFact(facts, {
        category: 'opportunity',
        label: `综合机会分位：${topOpportunity.entityLabel}`,
        value: topOpportunity.rankPct,
        unit: '%',
        source: 'market_factors',
        period: topOpportunity.snapshotDate,
      });
    }
    const presentFactorCount = numeric(topOpportunity.inputs['presentFactorCount']);
    if (presentFactorCount !== null) {
      addFact(facts, {
        category: 'opportunity',
        label: `在场因子数：${topOpportunity.entityLabel}`,
        value: presentFactorCount,
        unit: 'count',
        source: 'market_factors',
        period: topOpportunity.snapshotDate,
      });
    }
  }

  const importWave = topFactors(store, { factorName: 'F_import_supply_wave', limit: 1 })[0];
  if (importWave) {
    addFact(facts, {
      category: 'supply_wave',
      label: `进口供给波环比：${importWave.entityLabel}`,
      value: importWave.rawValue,
      unit: '%',
      source: 'market_factors',
      period: importWave.snapshotDate,
    });
  }

  const creator = topFactors(store, { factorName: 'F_creator_efficiency', limit: 1 })[0];
  if (creator) {
    addFact(facts, {
      category: 'creator',
      label: `达人效率分：${creator.entityLabel}`,
      value: creator.rawValue,
      unit: 'score',
      source: 'market_factors',
      period: creator.snapshotDate,
    });
  }

  const shop = topFactors(store, { factorName: 'F_shop_momentum', limit: 1 })[0];
  if (shop) {
    addFact(facts, {
      category: 'shop',
      label: `店铺动量分：${shop.entityLabel}`,
      value: shop.rawValue,
      unit: 'score',
      source: 'market_factors',
      period: shop.snapshotDate,
    });
  }

  const productCount = countRows(store, "SELECT COUNT(*) AS c FROM v_latest_market_items WHERE item_type = 'product'");
  if (productCount > 0) {
    addFact(facts, {
      category: 'catalog',
      label: '最新商品样本数',
      value: productCount,
      unit: 'count',
      source: 'market_items',
      period: editionDate,
    });
  }

  const risingQueryCount = countRows(store, "SELECT COUNT(*) AS c FROM market_signals WHERE signal_type = 'rising_query'");
  if (risingQueryCount > 0) {
    addFact(facts, {
      category: 'catalog',
      label: '上升搜索词样本数',
      value: risingQueryCount,
      unit: 'count',
      source: 'market_signals',
      period: editionDate,
    });
  }

  const municipalityCount = countRows(store, "SELECT COUNT(*) AS c FROM geo_regions WHERE level = 'municipality'");
  if (municipalityCount > 0) {
    addFact(facts, {
      category: 'geo',
      label: 'IBGE 市镇覆盖数',
      value: municipalityCount,
      unit: 'count',
      source: 'geo_regions',
      period: editionDate,
    });
  }

  addPriceGapFacts(store, facts, editionDate);

  const health = store.sourceHealth();
  const healthBySource = new Map(health.map(row => [row.source, row]));
  const connectorStatuses = CONNECTORS.map(connector => ({
    source: connector.id,
    status: healthBySource.get(connector.id)?.last_status ?? 'never_run' as const,
  }));
  const attentionConnectors = connectorStatuses.filter(row => row.status === 'partial' || row.status === 'blocked' || row.status === 'error' || row.status === 'never_run');
  if (connectorStatuses.length > 0) {
    const okCount = connectorStatuses.filter(row => row.status === 'ok').length;
    const attentionCount = attentionConnectors.length;
    addFact(facts, {
      category: 'health',
      label: '状态正常的连接器数',
      value: okCount,
      unit: 'count',
      source: 'v_source_health',
      period: editionDate,
    });
    addFact(facts, {
      category: 'health',
      label: '需要关注的连接器数',
      value: attentionCount,
      unit: 'count',
      source: 'v_source_health',
      period: editionDate,
    });
  }

  return { market: 'BR', editionDate, facts, attentionConnectors, cnyBrlStatus: cnyCross.cnyBrlStatus, cnyBrlWarning: cnyCross.cnyBrlWarning };
}

function labelTail(label: string): string {
  return label.split('：').at(-1)?.trim() || label;
}

function firstFact(facts: BriefingFact[], category: string, unit?: string): BriefingFact | undefined {
  return facts.find(fact => fact.category === category && (unit === undefined || fact.unit === unit));
}

function factsByCategory(facts: BriefingFact[], category: string): BriefingFact[] {
  return facts.filter(fact => fact.category === category);
}

function factIds(...facts: Array<BriefingFact | undefined>): string[] {
  return [...new Set(facts.filter((fact): fact is BriefingFact => fact !== undefined).map(fact => fact.factId))];
}

function pushInsight(insights: BriefingInsight[], insight: BriefingInsight): void {
  if (insight.factIds.length > 0) insights.push(insight);
}

export function generateDeterministicBriefing(
  pack: BriefingEvidencePack,
  opts: GenerateBriefingOptions = {},
): DailyBriefingSnapshot {
  const generatedAt = (opts.now?.() ?? new Date()).toISOString();
  const facts = pack.facts;
  const opportunityFacts = factsByCategory(facts, 'opportunity');
  const composite = opportunityFacts.find(fact => fact.unit === 'score');
  const opportunityRank = opportunityFacts.find(fact => fact.unit === '%');
  const presentFactors = opportunityFacts.find(fact => fact.unit === 'count');
  const ncmMom = facts.find(fact => fact.category === 'supply_wave' && fact.label.includes('NCM') && fact.label.includes('环比'));
  const ncmYoy = facts.find(fact => fact.category === 'supply_wave' && fact.label.includes('NCM') && fact.label.includes('同比'));
  const fallbackSupplyWave = facts.find(fact => fact.category === 'supply_wave' && fact.unit === '%' && !fact.label.includes('NCM'));
  const usd = facts.find(fact => fact.category === 'macro_fx' && fact.unit === 'BRL');
  const usdDelta = facts.find(fact => fact.category === 'macro_fx' && fact.label === 'USD/BRL PTAX 日环比');
  const fxWindow = facts.find(fact => fact.label === '汇率波动观察窗口');
  const fxVolatility = facts.find(fact => fact.label === 'USD/BRL 30日高低振幅');
  const usdBase = facts.find(fact => fact.label === '美元采购情景基准');
  const usdCurrentCost = facts.find(fact => fact.label === '1000美元采购额当前BRL成本');
  const usdSwingCost = facts.find(fact => fact.label === '1000美元采购额30天高低成本差');
  const cnyRate = facts.find(fact => fact.label === '人民币兑巴西雷亚尔估算');
  const cnyBase = facts.find(fact => fact.label === '人民币采购情景基准');
  const cnyCost = facts.find(fact => fact.label === '10000元人民币采购额折算BRL成本');
  const selic = facts.find(fact => fact.category === 'macro_rates' && fact.label.includes('Selic'));
  const chinaTotal = facts.find(fact => fact.category === 'macro_import' && fact.unit === 'USD_FOB');
  const chinaMom = facts.find(fact => fact.category === 'macro_import' && fact.unit === '%');
  const tiktokMedian = facts.find(fact => fact.label === 'TikTok/FastMoss样本价格中位数');
  const shelfMedian = facts.find(fact => fact.label === '货架电商样本价格中位数');
  const priceGap = facts.find(fact => fact.label === '货架电商相对TikTok/FastMoss价格差');
  const tiktokSamples = facts.find(fact => fact.label === 'TikTok/FastMoss样本数');
  const shelfSamples = facts.find(fact => fact.label === '货架电商样本数');
  const creator = firstFact(facts, 'creator', 'score');
  const shop = firstFact(facts, 'shop', 'score');
  const attentionConnectors = facts.find(fact => fact.category === 'health' && fact.label.includes('需要关注'));

  const conceptLabel = composite ? labelTail(composite.label) : '';
  const headline = composite
    ? `巴西商情脉搏：${conceptLabel} 领跑跨源机会雷达`
    : '巴西商情脉搏：公开数据覆盖不足，今日保持观察';

  const insights: BriefingInsight[] = [];
  if (composite) {
    const confidenceTier = presentFactors && presentFactors.value >= 4 ? 'high' : 'low';
    const coverageText = confidenceTier === 'high' ? '多因子互证' : '覆盖偏低';
    const summaryParts = [`${conceptLabel} 的综合机会分为 ${composite.formatted}`, `confidenceTier 为 ${confidenceTier}，${coverageText}`];
    if (opportunityRank) summaryParts.push(`跨概念分位为 ${opportunityRank.formatted}`);
    if (presentFactors) summaryParts.push(`presentFactorCount 为 ${presentFactors.formatted}`);
    pushInsight(insights, {
      id: 'I-opportunity',
      title: `${conceptLabel} 是当前综合机会首位`,
      summary: `${summaryParts.join('，')}。`,
      signalType: 'opportunity',
      implication: confidenceTier === 'high'
        ? '优先进入选品复核队列，再用跨平台价格带、合规密度与买家风险信号做二次确认。'
        : '先补关键因子覆盖再放大投入，低覆盖信号只进入观察和小样验证。',
      factIds: factIds(composite, opportunityRank, presentFactors),
    });
  }

  if (usd || fxVolatility) {
    const summaryParts: string[] = [];
    if (usd) summaryParts.push(`USD/BRL 最新为 ${usd.formatted}`);
    if (usdDelta) summaryParts.push(`日环比为 ${usdDelta.formatted}`);
    if (fxWindow && fxVolatility) summaryParts.push(`${fxWindow.formatted}天高低振幅为 ${fxVolatility.formatted}`);
    if (usdBase && usdCurrentCost && usdSwingCost) {
      summaryParts.push(`按 ${usdBase.formatted} 美元采购基准，当前约 ${usdCurrentCost.formatted} BRL，窗口高低成本差约 ${usdSwingCost.formatted} BRL`);
    }
    if (cnyBase && cnyCost && cnyRate) summaryParts.push(`${cnyBase.formatted} 元人民币采购额按 ${cnyRate.formatted} 折算约 ${cnyCost.formatted} BRL`);
    pushInsight(insights, {
      id: 'I-fx-margin',
      title: '汇率波动直接改变补货成本',
      summary: `${summaryParts.join('，')}。`,
      signalType: 'macro',
      implication: '用当日汇率重算采购价、保本售价和广告保本 ROAS；已有库存报价不要沿用上月汇率。',
      factIds: factIds(usd, usdDelta, fxWindow, fxVolatility, usdBase, usdCurrentCost, usdSwingCost, cnyRate, cnyBase, cnyCost, selic),
    });
  }

  if (ncmMom || ncmYoy || fallbackSupplyWave || chinaTotal) {
    const subject = ncmMom || ncmYoy
      ? (ncmMom ?? ncmYoy)?.label.replace(/进口(环比|同比)$/, '').trim() ?? 'NCM 进口'
      : '中国进口供给';
    const summaryParts: string[] = [];
    if (ncmMom) summaryParts.push(`${subject} 进口环比为 ${ncmMom.formatted}`);
    if (ncmYoy) summaryParts.push(`同比为 ${ncmYoy.formatted}`);
    if (!ncmMom && fallbackSupplyWave) summaryParts.push(`${labelTail(fallbackSupplyWave.label)} 相关进口环比为 ${fallbackSupplyWave.formatted}`);
    if (chinaTotal) summaryParts.push(`中国对巴西进口总额为 ${chinaTotal.formatted} 美元`);
    if (chinaMom) summaryParts.push(`总额环比为 ${chinaMom.formatted}`);
    pushInsight(insights, {
      id: 'I-customs-supply',
      title: '海关供给波给出具体备货方向',
      summary: `${summaryParts.join('，')}。`,
      signalType: 'supply',
      implication: '供给上行先于零售端扩散时，按该 NCM 核对海运 cutoff、履约费、库存深度和合规边界。',
      factIds: factIds(ncmMom, ncmYoy, fallbackSupplyWave, chinaTotal, chinaMom),
    });
  }

  if (tiktokMedian && shelfMedian && priceGap) {
    const direction = priceGap.value >= 0 ? '货架电商高于 TikTok/FastMoss' : 'TikTok/FastMoss 高于货架电商';
    pushInsight(insights, {
      id: 'I-price-tier-gap',
      title: '跨平台价格带存在可套利落差',
      summary: `TikTok/FastMoss 价格中位数为 ${tiktokMedian.formatted}，货架电商为 ${shelfMedian.formatted}，${direction}，差距为 ${priceGap.formatted}。`,
      signalType: 'demand',
      implication: '先按同概念商品复核规格和运费，再决定用 TikTok 低价引流还是用货架高价做利润锚。',
      factIds: factIds(tiktokMedian, shelfMedian, priceGap, tiktokSamples, shelfSamples),
    });
  }

  if (creator || shop) {
    const summaryParts: string[] = [];
    if (creator) summaryParts.push(`头部达人效率分为 ${creator.formatted}`);
    if (shop) summaryParts.push(`头部店铺动量分为 ${shop.formatted}`);
    pushInsight(insights, {
      id: 'I-commerce-channel',
      title: '社媒商业化通道保持可跟踪',
      summary: `${summaryParts.join('，')}。`,
      signalType: 'creator',
      implication: '达人合作与店铺跟进应优先使用履约与动量数据分层，避免只按粉丝量或单次播放量决策。',
      factIds: factIds(creator, shop),
    });
  }

  const summaryFragments: string[] = [];
  if (composite) summaryFragments.push(`机会雷达首位是 ${conceptLabel}`);
  if (fxVolatility) summaryFragments.push(`USD/BRL ${fxWindow?.formatted ?? ''}天振幅为 ${fxVolatility.formatted}`);
  if (ncmMom) summaryFragments.push(`${subjectText(ncmMom)} 进口环比为 ${ncmMom.formatted}`);
  if (priceGap) summaryFragments.push(`跨平台价格差为 ${priceGap.formatted}`);
  if (!summaryFragments.length) summaryFragments.push('今日可用公开数据有限，保持观察且不补写缺失维度');
  const executiveSummary = `${summaryFragments.join('；')}。以上判断只引用已入库事实，缺失维度按数据缺口处理。`;

  const riskNotes = ['FastMoss 的销量与 GMV 是平台估算口径，不能当作真实成交。'];
  if (pack.cnyBrlStatus === 'invalid') {
    riskNotes.push('人民币兑雷亚尔汇率未通过交叉校验，本轮不展示 CNY/BRL 折算，采购测算请改用 USD/BRL 或直接询价。');
  } else if (pack.cnyBrlStatus === 'degraded' && pack.cnyBrlWarning === 'cny_brl_series_missing') {
    riskNotes.push('人民币兑雷亚尔汇率缺少可用的 USD/CNY 或直连报价，本轮不展示 CNY/BRL 折算。');
  } else if (pack.cnyBrlStatus === 'degraded') {
    riskNotes.push('人民币兑雷亚尔汇率来自交叉推算，存在数据日期或来源差异，使用前请按当日牌价复核。');
  }
  if (attentionConnectors) {
    riskNotes.push(`有 ${attentionConnectors.formatted} 个连接器处于 partial、blocked、error 或 never_run，相关维度应按缺口处理。`);
    const attentionSources = pack.attentionConnectors ?? [];
    const neverRunSources = attentionSources.filter(row => row.status === 'never_run').map(row => row.source);
    const otherSources = attentionSources.filter(row => row.status !== 'never_run').map(row => row.source);
    const prioritized = [...new Set([...neverRunSources.filter(source => source === 'meta_ad_library'), ...neverRunSources.filter(source => source !== 'meta_ad_library'), ...otherSources])].slice(0, 4);
    if (prioritized.length) riskNotes.push(`当前连接器缺口包括 ${prioritized.join('、')} 等，不使用估算值补齐这些维度。`);
  } else {
    riskNotes.push('连接器覆盖不足时，界面与简报应如实降级，不用估算值补齐。');
  }

  const unchecked: DailyBriefingSnapshot = {
    schemaVersion: PUBLIC_SCHEMA_VERSION,
    scope: 'public',
    market: pack.market,
    editionDate: pack.editionDate,
    generatedAt,
    headline,
    executiveSummary,
    generatorMode: 'deterministic',
    factGatePassed: false,
    facts,
    insights: insights.slice(0, 5),
    riskNotes,
  };
  const verification = verifyBriefingFacts(unchecked, pack);
  return { ...unchecked, factGatePassed: verification.ok };
}

function subjectText(fact: BriefingFact): string {
  return fact.label.replace(/进口(环比|同比)$/, '').trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim()) : [];
}

function parseLlmJson(content: string): {
  headline: string;
  executiveSummary: string;
  insights: BriefingInsight[];
  riskNotes: string[];
} {
  const parsed: unknown = JSON.parse(content);
  if (!isRecord(parsed)) throw new Error('llm_json_not_object');
  const headline = stringValue(parsed['headline']);
  const executiveSummary = stringValue(parsed['executiveSummary']);
  if (!headline || !executiveSummary) throw new Error('llm_missing_required_text');
  const rawInsights = Array.isArray(parsed['insights']) ? parsed['insights'] : null;
  if (!rawInsights?.length) throw new Error('llm_missing_insights');
  const insights: BriefingInsight[] = rawInsights.slice(0, 5).map((raw, index) => {
    if (!isRecord(raw)) throw new Error('llm_insight_not_object');
    const title = stringValue(raw['title']);
    const summary = stringValue(raw['summary']);
    const implication = stringValue(raw['implication']);
    if (!title || !summary || !implication) throw new Error('llm_insight_missing_text');
    const relatedConceptKey = stringValue(raw['relatedConceptKey']);
    const relatedStateCode = stringValue(raw['relatedStateCode']);
    return {
      id: stringValue(raw['id']) ?? `I${index + 1}`,
      title,
      summary,
      signalType: stringValue(raw['signalType']) ?? 'opportunity',
      implication,
      factIds: stringArray(raw['factIds']),
      ...(relatedConceptKey ? { relatedConceptKey } : {}),
      ...(relatedStateCode ? { relatedStateCode } : {}),
    };
  });
  return {
    headline,
    executiveSummary,
    insights,
    riskNotes: stringArray(parsed['riskNotes']).slice(0, 8),
  };
}

function violationFeedback(violations: GateViolation[]): string {
  return violations.slice(0, 12).map(violation => `${violation.code}: ${violation.message}`).join('\n');
}

function llmUserPrompt(pack: BriefingEvidencePack, feedback: string | null): string {
  const correction = feedback
    ? `\n上一次输出未通过发布闸门。请只修正违规内容并重新输出完整 JSON：\n${feedback}\n`
    : '';
  return `你是 Rockmount 巴西市场情报编辑。请根据给定 evidencePack 写简体中文每日商情。\n` +
    `硬性要求：只输出一个 JSON 对象，不要 Markdown；不得编造任何数字；每个数字必须能在 facts 的 value 中找到（允许常规四舍五入与万/百万缩放）；每条 insight 必须列出使用的 factIds；输出字段为 headline, executiveSummary, insights, riskNotes；insights 每条字段为 id,title,summary,signalType,implication,factIds，可选 relatedConceptKey,relatedStateCode；写 3 到 5 条高信号跨源判断，优先覆盖机会雷达置信层级、汇率采购成本、具体 NCM 海关供给波、跨平台价格差和连接器缺口；不要复述静态人口或收入常识。${correction}\n` +
    `evidencePack=${JSON.stringify(pack)}`;
}

function extractChatContent(payload: unknown): string {
  if (!isRecord(payload)) throw new Error('llm_response_not_object');
  const choices = payload['choices'];
  if (!Array.isArray(choices) || !choices.length) throw new Error('llm_response_missing_choices');
  const first = choices[0];
  if (!isRecord(first)) throw new Error('llm_response_invalid_choice');
  const message = first['message'];
  if (!isRecord(message)) throw new Error('llm_response_missing_message');
  const content = message['content'];
  if (typeof content !== 'string' || !content.trim()) throw new Error('llm_response_empty_content');
  return content;
}

export async function generateLlmBriefing(pack: BriefingEvidencePack, opts: LlmBriefingOptions = {}): Promise<DailyBriefingSnapshot> {
  const fallback = () => generateDeterministicBriefing(pack, opts);
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  if (!opts.apiKey || !fetchImpl) return fallback();

  const baseUrl = (opts.baseUrl ?? 'https://opencode.ai/zen/go/v1').replace(/\/+$/, '');
  const model = opts.model ?? 'deepseek-v4.1-flash';
  const timeoutMs = opts.timeoutMs ?? 60_000;
  let feedback: string | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${opts.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 8000,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: '你是严谨的中文市场情报编辑。你只使用给定事实，绝不编造数字。' },
            { role: 'user', content: llmUserPrompt(pack, feedback) },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`llm_http_${response.status}`);
      const payload: unknown = await response.json();
      const generated = parseLlmJson(extractChatContent(payload));
      const generatedAt = (opts.now?.() ?? new Date()).toISOString();
      const unchecked: DailyBriefingSnapshot = {
        schemaVersion: PUBLIC_SCHEMA_VERSION,
        scope: 'public',
        market: pack.market,
        editionDate: pack.editionDate,
        generatedAt,
        headline: generated.headline,
        executiveSummary: generated.executiveSummary,
        generatorMode: 'llm',
        factGatePassed: false,
        facts: pack.facts,
        insights: generated.insights,
        riskNotes: generated.riskNotes,
      };
      const factResult = verifyBriefingFacts(unchecked, pack);
      if (!factResult.ok) {
        feedback = violationFeedback(factResult.violations);
        continue;
      }
      const candidate = { ...unchecked, factGatePassed: true };
      const safety = scanPublicSafety(JSON.stringify(candidate));
      if (!safety.ok) {
        feedback = violationFeedback(safety.violations);
        continue;
      }
      return candidate;
    } catch (error) {
      feedback = error instanceof Error ? error.message : 'llm_request_failed';
    }
  }

  return fallback();
}
