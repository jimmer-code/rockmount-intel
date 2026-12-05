// Local, zero-upload auditor for a seller's Brazilian marketplace export (Bling / Tiny / Shopee /
// Mercado Livre / planilha). Everything runs in memory: no fetch, no upload, no dependency.
//
// The file is read the way Brazilian Excel writes it: UTF-8 BOM, `;` separators, `1.234,56` numbers.
// Standard `,` files and US/CN decimal dots are accepted too, so the same screen works for a Chinese
// cross-border operator and a Brazilian CNPJ seller.
import type { BrazilUfCode } from '../data/contract.ts';
import type { Locale } from '../i18n/types.ts';
import { fmtBrl } from './format.ts';
import {
  DEFAULT_REVERSE_SHIPPING_BRL,
  THIN_MARGIN_PCT,
  cnyToBrl,
  computeOrderEconomics,
  detectPriceCliffs,
  type ChannelFeeOptions,
  type FxBasis,
  type OrderEconomicsInput,
  type PriceCliffAlert,
  type SalesChannel,
  type SellerMode,
  type TaxRegimeInput,
} from './unitEconomics.ts';
import { STATE_INTERNAL_ICMS_PCT } from './reference.ts';

export type CsvDelimiter = ';' | ',';

export interface ParsedCsvText {
  delimiter: CsvDelimiter;
  headers: string[];
  rows: string[][];
}

interface ParsedRow {
  /** 1-based physical line where the row starts (the header is line 1). */
  line: number;
  cells: string[];
}

interface ParsedDocument {
  delimiter: CsvDelimiter;
  headers: string[];
  rows: ParsedRow[];
}

function countOutsideQuotes(line: string, char: string): number {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const current = line[i];
    if (current === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
    } else if (current === char && !inQuotes) {
      count += 1;
    }
  }
  return count;
}

function headerLineOf(text: string): string {
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const current = text[i];
    if (current === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i += 1;
        continue;
      }
      inQuotes = !inQuotes;
    } else if (current === '\n' && !inQuotes) {
      return text.slice(0, i);
    }
  }
  return text;
}

function parseDocument(text: string): ParsedDocument {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const headerLine = headerLineOf(normalized);
  const delimiter: CsvDelimiter = countOutsideQuotes(headerLine, ';') > countOutsideQuotes(headerLine, ',') ? ';' : ',';

  const rows: ParsedRow[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let rowStartLine = 1;

  for (let i = 0; i < normalized.length; i += 1) {
    const current = normalized[i]!;
    if (inQuotes) {
      if (current === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else if (current === '\n') {
        field += '\n';
        line += 1;
      } else {
        field += current;
      }
    } else if (current === '"' && field === '') {
      inQuotes = true;
    } else if (current === delimiter) {
      cells.push(field);
      field = '';
    } else if (current === '\n') {
      cells.push(field);
      field = '';
      rows.push({ line: rowStartLine, cells });
      cells = [];
      line += 1;
      rowStartLine = line;
    } else {
      field += current;
    }
  }
  if (field !== '' || cells.length > 0) {
    cells.push(field);
    rows.push({ line: rowStartLine, cells });
  }

  const nonEmpty = rows.filter(row => row.cells.some(cell => cell.trim() !== ''));
  const header = nonEmpty.shift();
  return {
    delimiter,
    headers: (header?.cells ?? []).map(cell => cell.trim()),
    rows: nonEmpty,
  };
}

export function parseCsvText(text: string): ParsedCsvText {
  const document = parseDocument(text);
  return {
    delimiter: document.delimiter,
    headers: document.headers,
    rows: document.rows.map(row => row.cells),
  };
}

const CURRENCY_NOISE = /(?:us\$|r\$|brl|cny|rmb|usd|eur|¥|\$)/gi;

function countOccurrences(value: string, char: string): number {
  return value.split(char).length - 1;
}

// Accepts `49,90`, `1.234,56`, `49.90`, `1,234.56` and currency decorations. A lone dot with a
// three-digit tail (`1.234`) reads as Brazilian thousands; everything else with one separator is a
// decimal. Returns null for empty or non-numeric input so a bad cell can be reported, not guessed.
export function parseLocalizedNumber(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  let text = raw.replace(/[\u00A0\u2007\u202F]/g, ' ').trim();
  if (!text) return null;
  const parensNegative = /^\(.*\)$/.test(text);
  if (parensNegative) text = text.slice(1, -1);
  text = text.replace(CURRENCY_NOISE, '').replace(/%/g, '').replace(/\s+/g, '');
  if (!text || !/[0-9]/.test(text) || !/^[+-]?[0-9.,]+$/.test(text)) return null;

  let sign = 1;
  if (text.startsWith('-')) {
    sign = -1;
    text = text.slice(1);
  } else if (text.startsWith('+')) {
    text = text.slice(1);
  }
  if (text.endsWith('.') || text.endsWith(',') || !text) return null;
  if (parensNegative) sign = -1;

  const dots = countOccurrences(text, '.');
  const commas = countOccurrences(text, ',');
  let decimal: '.' | ',' | null = null;

  if (dots > 0 && commas > 0) {
    decimal = text.lastIndexOf(',') > text.lastIndexOf('.') ? ',' : '.';
  } else if (commas > 0) {
    if (commas === 1) {
      decimal = ',';
    } else {
      const groups = text.split(',');
      decimal = groups.slice(1).every(group => group.length === 3) ? null : ',';
    }
  } else if (dots > 0) {
    const groups = text.split('.');
    if (dots === 1) {
      const integerPart = groups[0] ?? '';
      const fractionPart = groups[1] ?? '';
      const looksLikeThousands = fractionPart.length === 3
        && integerPart.length >= 1
        && integerPart.length <= 3
        && !integerPart.startsWith('0');
      decimal = looksLikeThousands ? null : '.';
    } else {
      decimal = groups.slice(1).every(group => group.length === 3) ? null : '.';
    }
  }

  let normalized: string;
  if (decimal === null) {
    normalized = text.replace(/[.,]/g, '');
  } else {
    const last = text.lastIndexOf(decimal);
    const integerPart = text.slice(0, last).replace(/[.,]/g, '');
    const fractionPart = text.slice(last + 1).replace(/[.,]/g, '');
    normalized = `${integerPart || '0'}.${fractionPart}`;
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? sign * value : null;
}

export type CsvAuditStatus = 'loss' | 'cliff' | 'thin' | 'healthy';

export const DEFAULT_MONTHLY_UNITS = 30;

export type CsvRowErrorReason =
  | 'invalid_price'
  | 'invalid_cost'
  | 'invalid_channel'
  | 'invalid_tax_kind'
  | 'invalid_origin_uf'
  | 'invalid_dest_uf'
  | 'remessa_channel_unsupported'
  | 'missing_fx'
  | 'missing_usd_brl'
  | 'not_computable';

export interface CsvRowError {
  line: number;
  sku: string;
  reason: CsvRowErrorReason;
  message: string;
}

export interface CsvAuditSummary {
  totalRows: number;
  auditedCount: number;
  lossCount: number;
  cliffCount: number;
  thinCount: number;
  healthyCount: number;
  errorCount: number;
  lossOrThinCount: number;
  bleedingSkuCount: number;
  totalMonthlyBleedBrl: number;
  totalMonthlyUnits: number;
  hasVolumeColumn: boolean;
  defaultMonthlyUnits: number;
  mappedFields: CsvField[];
}

export interface CsvAuditRow {
  line: number;
  sku: string;
  channel: SalesChannel;
  originUf: BrazilUfCode;
  destUf: BrazilUfCode;
  taxKind: TaxRegimeInput['kind'];
  sellingPriceBrl: number;
  /** Goods plus international first mile, in BRL. Tax, platform fees and last mile are separate. */
  landedCostBrl: number;
  lastMileBrl: number;
  taxBrl: number;
  platformAndAffiliateFeeBrl: number;
  adSpendBrl: number;
  returnsLossBrl: number;
  totalCostBrl: number;
  netProfitBrl: number;
  netMarginPct: number | null;
  breakEvenPriceBrl: number | null;
  recommendedSafePriceBrl: number | null;
  monthlyUnits: number;
  monthlyUnitsSource: 'csv' | 'default';
  unitBleedBrl: number;
  monthlyBleedBrl: number;
  escapePriceBrl: number | null;
  status: CsvAuditStatus;
  /** Populated whenever the current price sits inside a cliff dead zone, even on a loss row. */
  cliffAlert: PriceCliffAlert | null;
}

export interface CsvAuditBatchResult {
  delimiter: CsvDelimiter;
  rows: CsvAuditRow[];
  errors: CsvRowError[];
  summary: CsvAuditSummary;
}

export interface CsvAuditContext {
  sellerMode: SellerMode;
  fx: FxBasis | null;
  usdBrl: number | null;
  defaultChannel?: SalesChannel;
  defaultTaxKind?: TaxRegimeInput['kind'];
  defaultOriginUf?: BrazilUfCode;
  defaultDestUf?: BrazilUfCode;
  defaultLastMileBrl?: number;
  defaultSimplesRatePct?: number;
  defaultVetSpreadPct?: number;
  defaultMonthlyUnits?: number;
  defaultReverseShippingBrl?: number;
  defaultAffiliateCommissionPct?: number;
  channelFeeOptions?: ChannelFeeOptions;
}

export type CsvField =
  | 'sku'
  | 'cost'
  | 'firstMile'
  | 'sellingPriceBrl'
  | 'channel'
  | 'originUf'
  | 'destUf'
  | 'lastMileBrl'
  | 'returnRatePct'
  | 'taxKind'
  | 'affiliateCommissionPct'
  | 'acosPct'
  | 'monthlyUnits'
  | 'fulfillment'
  | 'reverseShippingBrl';

type ResolvedColumns = Partial<Record<CsvField, number>>;

const COLUMN_SPECS: readonly { field: CsvField; aliases: readonly string[] }[] = [
  { field: 'firstMile', aliases: ['头程', '国际头程', 'frete internacional', 'first_mile', 'firstmile'] },
  {
    field: 'reverseShippingBrl',
    aliases: ['逆向运费', '退货运费', '退货成本', 'frete reverso', 'custo devolucao', 'custo devolução', 'reverse_shipping', 'reverse shipping'],
  },
  { field: 'lastMileBrl', aliases: ['尾程', '尾程运费', '运费', 'frete', 'frete envio', 'last_mile', 'shipping'] },
  {
    field: 'cost',
    aliases: [
      '成本',
      '采购成本',
      '进货成本',
      '采购',
      'custo',
      'custo do produto',
      'preco de custo',
      'preço de custo',
      'custo medio',
      'custo médio',
      'custo unitario',
      'custo unitário',
      'cost',
      'cogs',
      'cost_brl',
      'cost_rmb',
    ],
  },
  {
    field: 'sellingPriceBrl',
    aliases: [
      '售价',
      '价格',
      '零售价',
      'preço',
      'preco',
      'preço de venda',
      'preco de venda',
      'valor unitario',
      'valor unitário',
      'preco unitario',
      'preço unitário',
      'valor de venda',
      'price',
      'selling_price',
    ],
  },
  { field: 'originUf', aliases: ['发货州', '发货仓', 'uf origem', 'origem', 'origin_uf', 'origin'] },
  { field: 'destUf', aliases: ['目的州', '收货州', 'uf destino', 'destino', 'dest_uf', 'uf', 'estado'] },
  { field: 'taxKind', aliases: ['税制', '税务', 'regime', 'tax', 'imposto'] },
  { field: 'returnRatePct', aliases: ['退货率', 'devolução', 'devolucao', 'return_rate', 'returns'] },
  { field: 'affiliateCommissionPct', aliases: ['达人佣金', 'afiliado', 'comissão afiliado', 'comissao afiliado', 'affiliate'] },
  { field: 'acosPct', aliases: ['广告', 'acos', 'ads', 'publicidade'] },
  {
    field: 'monthlyUnits',
    aliases: [
      '月销量',
      '月销',
      '销量',
      '30天销量',
      '月单量',
      'vendas mes',
      'vendas mês',
      'vendas 30d',
      'vendas',
      'qtd mes',
      'quantidade',
      'orders 30d',
      'orders_30d',
      'monthly units',
      'monthly_units',
      'units',
      'qty',
      'volume',
    ],
  },
  { field: 'fulfillment', aliases: ['发货方式', '履约方式', '物流方式', '配送方式', 'fulfillment', 'envio', 'logistica', 'logística', 'modalidade'] },
  { field: 'channel', aliases: ['平台', '渠道', 'plataforma', 'canal', 'channel', 'marketplace'] },
  {
    field: 'sku',
    aliases: ['sku', '商品', '商品名', '产品', 'produto', 'nome', 'product', 'title', 'item', 'codigo', 'código', 'cod', 'referencia', 'referência', 'anuncio', 'anúncio'],
  },
];

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const COLUMN_INDEX: readonly { field: CsvField; aliases: readonly string[] }[] = COLUMN_SPECS.map(spec => ({
  field: spec.field,
  aliases: spec.aliases.map(fold),
}));

const ASCII_ALIAS = /^[a-z0-9 ]+$/;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

function aliasMatches(header: string, alias: string): boolean {
  if (header === alias) return true;
  if (ASCII_ALIAS.test(alias)) {
    const pattern = new RegExp(`(^| )${alias.replace(REGEX_SPECIALS, '\\$&')}( |$)`);
    return pattern.test(header);
  }
  return header.includes(alias);
}

function matchSpecificity(header: string, alias: string): number {
  if (!aliasMatches(header, alias)) return 0;
  return (header === alias ? 10_000 : 0) + alias.length;
}

function resolveColumns(headers: readonly string[]): ResolvedColumns {
  const resolved: ResolvedColumns = {};
  for (const [index, rawHeader] of headers.entries()) {
    const header = fold(rawHeader);
    if (!header) continue;
    let bestField: CsvField | null = null;
    let bestScore = 0;
    for (const spec of COLUMN_INDEX) {
      if (resolved[spec.field] !== undefined) continue;
      for (const alias of spec.aliases) {
        const score = matchSpecificity(header, alias);
        if (score > bestScore) {
          bestScore = score;
          bestField = spec.field;
        }
      }
    }
    if (bestField !== null) resolved[bestField] = index;
  }
  return resolved;
}

const CHANNEL_ALIASES: Readonly<Record<string, SalesChannel>> = {
  shopee: 'shopee_br',
  'shopee br': 'shopee_br',
  'shopee brasil': 'shopee_br',
  tiktok: 'tiktok_shop_br',
  'tiktok shop': 'tiktok_shop_br',
  'tiktok shop br': 'tiktok_shop_br',
  tts: 'tiktok_shop_br',
  ml: 'mercadolivre',
  meli: 'mercadolivre',
  'mercado livre': 'mercadolivre',
  mercadolivre: 'mercadolivre',
  'mercado libre': 'mercadolivre',
  amazon: 'amazon_br',
  amz: 'amazon_br',
  'amazon br': 'amazon_br',
};

const TAX_KIND_ALIASES: Readonly<Record<string, TaxRegimeInput['kind']>> = {
  simples: 'local_simples',
  'simples nacional': 'local_simples',
  'local simples': 'local_simples',
  presumido: 'local_lucro_presumido',
  'lucro presumido': 'local_lucro_presumido',
  'lucro resumido': 'local_lucro_presumido',
  'local lucro presumido': 'local_lucro_presumido',
  remessa: 'remessa_conforme',
  'remessa conforme': 'remessa_conforme',
};

function normalizeKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseChannel(raw: string | undefined, fallback: SalesChannel): SalesChannel | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return fallback;
  return CHANNEL_ALIASES[normalizeKey(trimmed)] ?? null;
}

function parseTaxKind(raw: string | undefined, fallback: TaxRegimeInput['kind']): TaxRegimeInput['kind'] | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return fallback;
  return TAX_KIND_ALIASES[normalizeKey(trimmed)] ?? null;
}

type FulfillmentOverride = Pick<ChannelFeeOptions, 'mlFulfillment' | 'amazonFulfillment'>;

function parseFulfillmentOverride(raw: string | undefined): FulfillmentOverride {
  const value = fold(raw ?? '');
  switch (value) {
    case 'full':
    case 'coleta':
    case 'agencia':
      return { mlFulfillment: value };
    case 'flex':
      return { mlFulfillment: 'flex' };
    case 'fba':
    case 'dba':
      return { amazonFulfillment: value };
    case 'self':
    case 'proprio':
    case 'envio proprio':
    case 'self fulfillment':
    case 'seller fulfillment':
    case '自发货':
      return { mlFulfillment: 'self', amazonFulfillment: 'self' };
    default:
      return {};
  }
}

function isBrazilUf(value: string): value is BrazilUfCode {
  return Object.prototype.hasOwnProperty.call(STATE_INTERNAL_ICMS_PCT, value);
}

function parseUf(raw: string | undefined, fallback: BrazilUfCode): BrazilUfCode | null {
  const value = (raw ?? '').trim().toUpperCase();
  if (!value) return fallback;
  return isBrazilUf(value) ? value : null;
}

function cellAt(row: ParsedRow, index: number | undefined): string {
  if (index === undefined) return '';
  return row.cells[index] ?? '';
}

function optionalNumber(raw: string | undefined, fallback: number): number {
  const value = parseLocalizedNumber(raw ?? '');
  return value === null ? fallback : value;
}

function currencyHint(header: string | undefined): 'rmb' | 'brl' | null {
  if (!header) return null;
  const lower = header.toLowerCase();
  if (/rmb|cny|¥/.test(lower)) return 'rmb';
  if (/brl|r\$/.test(lower)) return 'brl';
  return null;
}

type InputBuild = { kind: 'ok'; input: OrderEconomicsInput } | { kind: 'error'; reason: CsvRowErrorReason };

interface RowBuildParams {
  ctx: CsvAuditContext;
  originUf: BrazilUfCode;
  destUf: BrazilUfCode;
  taxKind: TaxRegimeInput['kind'];
  sellingPriceBrl: number;
  cost: number;
  costCurrency: 'rmb' | 'brl';
  firstMileRmb: number;
  lastMileBrl: number;
  returnRatePct: number;
  reverseShippingBrl: number;
  affiliateCommissionPct: number;
  acosPct: number;
  channelFeeOptions: ChannelFeeOptions;
}

function buildRowInput(params: RowBuildParams): InputBuild {
  const { ctx } = params;
  const simplesRatePct = ctx.defaultSimplesRatePct !== undefined && Number.isFinite(ctx.defaultSimplesRatePct) && ctx.defaultSimplesRatePct > 0
    ? ctx.defaultSimplesRatePct
    : undefined;
  const withSimples = simplesRatePct === undefined ? {} : { simplesRatePct };

  const fx = ctx.fx;
  const cnyBrl = fx === null ? null : cnyToBrl(fx);

  if (ctx.sellerMode === 'br_local') {
    let localCostBrl = params.cost;
    if (params.costCurrency === 'rmb') {
      if (cnyBrl === null) return { kind: 'error', reason: 'missing_fx' };
      localCostBrl = params.cost * cnyBrl;
    }
    const tax: TaxRegimeInput = params.taxKind === 'local_lucro_presumido'
      ? { kind: 'local_lucro_presumido', originUf: params.originUf, destUf: params.destUf, goodsOrigin: 'domestic' }
      : { kind: 'local_simples', ...withSimples };
    return {
      kind: 'ok',
      input: {
        sellerMode: 'br_local',
        localCostBrl,
        tax,
        sellingPriceBrl: params.sellingPriceBrl,
        baseLastMileBrl: params.lastMileBrl,
        returnRatePct: params.returnRatePct,
        reverseShippingCostBrl: params.reverseShippingBrl,
        affiliateCommissionPct: params.affiliateCommissionPct,
        acosPct: params.acosPct,
        channelFeeOptions: params.channelFeeOptions,
      },
    };
  }

  if (fx === null || cnyBrl === null) return { kind: 'error', reason: 'missing_fx' };
  let purchaseCostRmb = params.cost;
  if (params.costCurrency === 'brl') purchaseCostRmb = params.cost / cnyBrl;

  let tax: TaxRegimeInput;
  if (params.taxKind === 'remessa_conforme') {
    if (ctx.usdBrl === null || !Number.isFinite(ctx.usdBrl) || ctx.usdBrl <= 0) {
      return { kind: 'error', reason: 'missing_usd_brl' };
    }
    tax = {
      kind: 'remessa_conforme',
      destUf: params.destUf,
      usdBrl: ctx.usdBrl,
      priceBasis: 'tax_exclusive',
    };
  } else if (params.taxKind === 'local_lucro_presumido') {
    tax = { kind: 'local_lucro_presumido', originUf: params.originUf, destUf: params.destUf, goodsOrigin: 'imported' };
  } else {
    tax = { kind: 'local_simples', ...withSimples };
  }

  const vetSpreadPct = ctx.defaultVetSpreadPct !== undefined && Number.isFinite(ctx.defaultVetSpreadPct)
    ? ctx.defaultVetSpreadPct
    : undefined;

  return {
    kind: 'ok',
    input: {
      sellerMode: 'cn_crossborder',
      fx,
      purchaseCostRmb,
      firstMileRmb: params.firstMileRmb,
      tax,
      sellingPriceBrl: params.sellingPriceBrl,
      baseLastMileBrl: params.lastMileBrl,
      returnRatePct: params.returnRatePct,
      reverseShippingCostBrl: params.reverseShippingBrl,
      affiliateCommissionPct: params.affiliateCommissionPct,
      acosPct: params.acosPct,
      channelFeeOptions: params.channelFeeOptions,
      ...(vetSpreadPct === undefined ? {} : { vetSpreadPct }),
    },
  };
}

const ERROR_MESSAGES: Readonly<Record<CsvRowErrorReason, string>> = {
  invalid_price: 'missing or invalid selling price',
  invalid_cost: 'missing or invalid cost',
  invalid_channel: 'unrecognized marketplace/channel value',
  invalid_tax_kind: 'unrecognized tax regime value',
  invalid_origin_uf: 'unrecognized origin UF state code',
  invalid_dest_uf: 'unrecognized destination UF state code',
  remessa_channel_unsupported: 'Remessa Conforme is not supported on this local-CNPJ channel',
  missing_fx: 'CNY/BRL exchange rate unavailable for this row',
  missing_usd_brl: 'USD/BRL rate unavailable for Remessa Conforme',
  not_computable: 'row could not be computed with the current settings',
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundSafePrice(value: number): number {
  return Math.ceil(value * 100) / 100;
}

export function auditCsvBatch(csvText: string, ctx: CsvAuditContext): CsvAuditBatchResult {
  const document = parseDocument(csvText);
  const columns = resolveColumns(document.headers);
  const costHint = currencyHint(columns.cost === undefined ? undefined : document.headers[columns.cost]);
  const defaultCostCurrency = ctx.sellerMode === 'br_local' ? 'brl' : 'rmb';
  const defaultMonthlyUnits = ctx.defaultMonthlyUnits !== undefined && Number.isFinite(ctx.defaultMonthlyUnits)
    ? Math.max(0, ctx.defaultMonthlyUnits)
    : DEFAULT_MONTHLY_UNITS;
  const defaultReverseShippingBrl = ctx.defaultReverseShippingBrl !== undefined && Number.isFinite(ctx.defaultReverseShippingBrl)
    ? Math.max(0, ctx.defaultReverseShippingBrl)
    : DEFAULT_REVERSE_SHIPPING_BRL;
  const defaultAffiliateCommissionPct = ctx.defaultAffiliateCommissionPct !== undefined && Number.isFinite(ctx.defaultAffiliateCommissionPct)
    ? Math.max(0, ctx.defaultAffiliateCommissionPct)
    : 0;
  const mappedFields = (Object.entries(columns) as [CsvField, number][])
    .sort(([, left], [, right]) => left - right)
    .map(([field]) => field);

  const rows: CsvAuditRow[] = [];
  const errors: CsvRowError[] = [];

  for (const parsedRow of document.rows) {
    const sku = cellAt(parsedRow, columns.sku).trim();
    const price = parseLocalizedNumber(cellAt(parsedRow, columns.sellingPriceBrl));
    if (price === null || price <= 0) {
      errors.push({ line: parsedRow.line, sku, reason: 'invalid_price', message: ERROR_MESSAGES.invalid_price });
      continue;
    }
    const cost = parseLocalizedNumber(cellAt(parsedRow, columns.cost));
    if (cost === null || cost < 0) {
      errors.push({ line: parsedRow.line, sku, reason: 'invalid_cost', message: ERROR_MESSAGES.invalid_cost });
      continue;
    }

    const channel = parseChannel(cellAt(parsedRow, columns.channel), ctx.defaultChannel ?? 'shopee_br');
    if (channel === null) {
      errors.push({ line: parsedRow.line, sku, reason: 'invalid_channel', message: ERROR_MESSAGES.invalid_channel });
      continue;
    }
    const originUf = parseUf(cellAt(parsedRow, columns.originUf), ctx.defaultOriginUf ?? 'SP');
    if (originUf === null) {
      errors.push({ line: parsedRow.line, sku, reason: 'invalid_origin_uf', message: ERROR_MESSAGES.invalid_origin_uf });
      continue;
    }
    const destUf = parseUf(cellAt(parsedRow, columns.destUf), ctx.defaultDestUf ?? 'SP');
    if (destUf === null) {
      errors.push({ line: parsedRow.line, sku, reason: 'invalid_dest_uf', message: ERROR_MESSAGES.invalid_dest_uf });
      continue;
    }
    const taxKind = parseTaxKind(cellAt(parsedRow, columns.taxKind), ctx.defaultTaxKind ?? 'local_simples');
    if (taxKind === null) {
      errors.push({ line: parsedRow.line, sku, reason: 'invalid_tax_kind', message: ERROR_MESSAGES.invalid_tax_kind });
      continue;
    }
    if (taxKind === 'remessa_conforme' && (ctx.sellerMode === 'br_local' || channel !== 'shopee_br')) {
      errors.push({
        line: parsedRow.line,
        sku,
        reason: 'remessa_channel_unsupported',
        message: ERROR_MESSAGES.remessa_channel_unsupported,
      });
      continue;
    }

    const defaultLastMile = ctx.defaultLastMileBrl !== undefined && Number.isFinite(ctx.defaultLastMileBrl) && ctx.defaultLastMileBrl >= 0
      ? ctx.defaultLastMileBrl
      : 6;
    const lastMileBrl = optionalNumber(cellAt(parsedRow, columns.lastMileBrl), defaultLastMile);
    const returnRatePct = optionalNumber(cellAt(parsedRow, columns.returnRatePct), 5);
    const reverseShippingBrl = optionalNumber(cellAt(parsedRow, columns.reverseShippingBrl), defaultReverseShippingBrl);
    const affiliateCommissionPct = optionalNumber(cellAt(parsedRow, columns.affiliateCommissionPct), defaultAffiliateCommissionPct);
    const acosPct = optionalNumber(cellAt(parsedRow, columns.acosPct), 0);
    const firstMileRmb = optionalNumber(cellAt(parsedRow, columns.firstMile), 0);
    const parsedMonthlyUnits = parseLocalizedNumber(cellAt(parsedRow, columns.monthlyUnits));
    const usableMonthlyUnits = parsedMonthlyUnits !== null && parsedMonthlyUnits >= 0 ? parsedMonthlyUnits : null;
    const monthlyUnits = usableMonthlyUnits ?? defaultMonthlyUnits;
    const monthlyUnitsSource: CsvAuditRow['monthlyUnitsSource'] = usableMonthlyUnits === null ? 'default' : 'csv';
    const fulfillmentOverride = parseFulfillmentOverride(cellAt(parsedRow, columns.fulfillment));
    const rowChannelFeeOptions: ChannelFeeOptions = { ...(ctx.channelFeeOptions ?? {}), ...fulfillmentOverride };

    const built = buildRowInput({
      ctx,
      originUf,
      destUf,
      taxKind,
      sellingPriceBrl: price,
      cost,
      costCurrency: costHint ?? defaultCostCurrency,
      firstMileRmb: Math.max(0, firstMileRmb),
      lastMileBrl: Math.max(0, lastMileBrl),
      returnRatePct,
      reverseShippingBrl: Math.max(0, reverseShippingBrl),
      affiliateCommissionPct: Math.max(0, affiliateCommissionPct),
      acosPct: Math.max(0, acosPct),
      channelFeeOptions: rowChannelFeeOptions,
    });
    if (built.kind === 'error') {
      errors.push({ line: parsedRow.line, sku, reason: built.reason, message: ERROR_MESSAGES[built.reason] });
      continue;
    }

    const result = computeOrderEconomics(channel, built.input);
    if (result === null) {
      errors.push({ line: parsedRow.line, sku, reason: 'not_computable', message: ERROR_MESSAGES.not_computable });
      continue;
    }
    if (taxKind === 'remessa_conforme' && !result.channelSupportsRemessa) {
      errors.push({
        line: parsedRow.line,
        sku,
        reason: 'remessa_channel_unsupported',
        message: ERROR_MESSAGES.remessa_channel_unsupported,
      });
      continue;
    }

    const cliffAlert = detectPriceCliffs(channel, built.input).find(alert => alert.severity === 'in_dead_zone') ?? null;
    const status: CsvAuditStatus = result.netProfitBrl <= 0
      ? 'loss'
      : cliffAlert !== null
        ? 'cliff'
        : (result.netMarginPct ?? 0) < THIN_MARGIN_PCT
          ? 'thin'
          : 'healthy';

    const recommendedSafePriceBrl = cliffAlert !== null && cliffAlert.recommendedProfitBrl > 0
      ? cliffAlert.recommendedPriceBrl
      : result.netProfitBrl <= 0 && result.breakEvenPriceBrl !== null
        ? roundSafePrice(result.breakEvenPriceBrl)
        : null;
    const cashLoss = result.netProfitBrl < 0 ? -result.netProfitBrl : 0;
    const cliffDelta = cliffAlert !== null && cliffAlert.profitDeltaBrl > 0 ? cliffAlert.profitDeltaBrl : 0;
    const unitBleedBrl = Math.max(cashLoss, cliffDelta);
    const monthlyBleedBrl = round2(unitBleedBrl * monthlyUnits);

    rows.push({
      line: parsedRow.line,
      sku,
      channel,
      originUf,
      destUf,
      taxKind,
      sellingPriceBrl: result.sellingPriceBrl,
      landedCostBrl: result.costStack.goodsBrl + result.costStack.firstMileBrl,
      lastMileBrl: result.costStack.lastMileBrl,
      taxBrl: result.costStack.taxBrl,
      platformAndAffiliateFeeBrl: result.costStack.platformFeeBrl + result.costStack.affiliateFeeBrl,
      adSpendBrl: result.costStack.adSpendBrl,
      returnsLossBrl: result.costStack.returnsLossBrl,
      totalCostBrl: result.totalCostBrl,
      netProfitBrl: result.netProfitBrl,
      netMarginPct: result.netMarginPct,
      breakEvenPriceBrl: result.breakEvenPriceBrl,
      recommendedSafePriceBrl,
      monthlyUnits,
      monthlyUnitsSource,
      unitBleedBrl,
      monthlyBleedBrl,
      escapePriceBrl: cliffAlert?.escapePriceBrl ?? null,
      status,
      cliffAlert,
    });
  }

  const lossCount = rows.filter(row => row.status === 'loss').length;
  const thinCount = rows.filter(row => row.status === 'thin').length;
  const summary: CsvAuditSummary = {
    totalRows: rows.length + errors.length,
    auditedCount: rows.length,
    lossCount,
    cliffCount: rows.filter(row => row.status === 'cliff').length,
    thinCount,
    healthyCount: rows.filter(row => row.status === 'healthy').length,
    errorCount: errors.length,
    lossOrThinCount: lossCount + thinCount,
    bleedingSkuCount: rows.filter(row => row.monthlyBleedBrl > 0).length,
    totalMonthlyBleedBrl: round2(rows.reduce((sum, row) => sum + row.monthlyBleedBrl, 0)),
    totalMonthlyUnits: rows.reduce((sum, row) => sum + row.monthlyUnits, 0),
    hasVolumeColumn: columns.monthlyUnits !== undefined,
    defaultMonthlyUnits,
    mappedFields,
  };

  return { delimiter: document.delimiter, rows, errors, summary };
}

function formatDecimal(value: number, digits: number, locale: Locale): string {
  const sign = value < 0 ? '-' : '';
  const fixed = Math.abs(value).toFixed(digits);
  const [integerPart = '0', fractionPart = ''] = fixed.split('.');
  const groupSeparator = locale === 'pt-BR' ? '.' : '';
  const decimalSeparator = locale === 'pt-BR' ? ',' : '.';
  const grouped = groupSeparator ? integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, groupSeparator) : integerPart;
  return fractionPart ? `${sign}${grouped}${decimalSeparator}${fractionPart}` : `${sign}${grouped}`;
}

interface TemplateCopy {
  headers: readonly string[];
  rows: readonly (readonly string[])[];
}

function ptTemplate(): TemplateCopy {
  return {
    headers: [
      'SKU', 'Produto', 'Plataforma', 'Preço (BRL)', 'Custo (BRL)', 'Frete último trecho (BRL)',
      'Origem', 'Destino', 'Regime', 'Devolução (%)', 'Afiliado (%)', 'ACOS (%)', 'Vendas/mês', 'Fulfillment',
    ],
    rows: [
      ['SHOPEE-82-PENHASCO', 'Kit organizador', 'Shopee', '82,00', '40,00', '5,00', 'SP', 'SP', 'Simples', '5', '0', '0', '80', ''],
      ['ML-79-PENHASCO', 'Fone bluetooth', 'Mercado Livre', '79,00', '30,00', '6,00', 'SP', 'RJ', 'Simples', '5', '0', '0', '60', 'Full'],
      ['AMZ-82-PENHASCO', 'Garrafa térmica', 'Amazon', '82,00', '30,00', '6,00', 'SP', 'SP', 'Simples', '5', '0', '0', '50', 'FBA'],
      ['SHOPEE-49-SAUDAVEL', 'Luminária LED', 'Shopee', '49,90', '15,00', '4,00', 'SP', 'SP', 'Simples', '4', '0', '0', '120', ''],
      ['ML-119-LUCRO', 'Aspirador portátil', 'Mercado Livre', '119,90', '40,00', '6,00', 'SP', 'RS', 'Lucro Presumido', '4', '0', '0', '40', 'Full'],
      ['TIKTOK-29-PERDA', 'Organizador de gaveta', 'TikTok Shop', '29,90', '25,00', '5,00', 'SP', 'SP', 'Simples', '8', '10', '0', '70', ''],
    ],
  };
}

function zhTemplate(): TemplateCopy {
  return {
    headers: [
      'SKU', '商品', '平台', '售价 (BRL)', '采购成本 (RMB)', '头程 (RMB)', '尾程 (BRL)',
      '发货州', '目的州', '税制', '退货率 (%)', '达人佣金 (%)', '广告 (%)', '月销量', '发货方式',
    ],
    rows: [
      ['SHOPEE-82-CLIFF', '收纳套装', 'Shopee', '82.00', '40.00', '0.00', '5.00', 'SP', 'SP', 'Simples', '5', '0', '0', '80', ''],
      ['ML-79-CLIFF', '蓝牙耳机', 'Mercado Livre', '79.00', '24.00', '0.00', '6.00', 'SP', 'RJ', 'Simples', '5', '0', '0', '60', 'Full'],
      ['AMZ-82-CLIFF', '保温杯', 'Amazon', '82.00', '24.00', '0.00', '6.00', 'SP', 'SP', 'Simples', '5', '0', '0', '50', 'FBA'],
      ['SHOPEE-49-HEALTHY', 'LED 灯', 'Shopee', '49.90', '12.00', '0.00', '4.00', 'SP', 'SP', 'Simples', '4', '0', '0', '120', ''],
      ['ML-119-HEALTHY', '便携吸尘器', 'Mercado Livre', '119.90', '32.00', '0.00', '6.00', 'SP', 'RS', 'Lucro Presumido', '4', '0', '0', '40', 'Full'],
      ['TIKTOK-29-LOSS', '抽屉收纳盒', 'TikTok Shop', '29.90', '20.00', '0.00', '5.00', 'SP', 'SP', 'Simples', '8', '10', '0', '70', ''],
    ],
  };
}

function renderTemplateCell(value: string, delimiter: CsvDelimiter): string {
  if (value.includes('"') || value.includes(delimiter) || /[\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

// Starts with a BOM so Excel (pt-BR locale) and Google Sheets read the accents, then `;` + comma
// decimals for Brazil or `,` + dot decimals for China.
export function generateCsvTemplate(locale: Locale): string {
  const delimiter: CsvDelimiter = locale === 'pt-BR' ? ';' : ',';
  const copy = locale === 'pt-BR' ? ptTemplate() : zhTemplate();
  const lines = [copy.headers, ...copy.rows].map(cells => cells.map(cell => renderTemplateCell(cell, delimiter)).join(delimiter));
  return `\uFEFF${lines.join('\n')}\n`;
}

interface ReportCell {
  value: string;
  numeric: boolean;
}

function textCell(value: string): ReportCell {
  return { value, numeric: false };
}

function numberCell(value: number | null, digits: number, locale: Locale): ReportCell {
  return { value: value === null ? '' : formatDecimal(value, digits, locale), numeric: true };
}

function renderReportCell(cell: ReportCell, delimiter: CsvDelimiter): string {
  let value = cell.value;
  if (!cell.numeric && /^[=+\-@\t\r]/.test(value)) value = `'${value}`;
  if (value.includes('"') || value.includes(delimiter) || /[\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

const STATUS_LABELS: Readonly<Record<Locale, Readonly<Record<CsvAuditStatus, string>>>> = {
  'zh-CN': { loss: '亏损', cliff: '悬崖', thin: '薄利', healthy: '健康' },
  'pt-BR': { loss: 'Perda', cliff: 'Penhasco', thin: 'Margem fina', healthy: 'Saudável' },
};

const CHANNEL_LABELS: Readonly<Record<SalesChannel, string>> = {
  shopee_br: 'Shopee',
  tiktok_shop_br: 'TikTok Shop',
  mercadolivre: 'Mercado Livre',
  amazon_br: 'Amazon',
};

function reportMoney(value: number, locale: Locale): string {
  return `R$ ${formatDecimal(value, 2, locale)}`;
}

function diagnosticNote(row: CsvAuditRow, locale: Locale): string {
  if (row.cliffAlert) {
    const cliff = reportMoney(row.cliffAlert.cliffPriceBrl, locale);
    const below = reportMoney(row.cliffAlert.recommendedPriceBrl, locale);
    const escape = reportMoney(row.cliffAlert.escapePriceBrl, locale);
    return locale === 'pt-BR'
      ? `No degrau de ${cliff}: baixe para ${below} ou suba para ${escape}`
      : `踩中 ${cliff} 悬崖：降到 ${below} 或涨到 ${escape}`;
  }
  if (row.status === 'loss') {
    if (row.breakEvenPriceBrl === null) return locale === 'pt-BR' ? 'Sem preço de equilíbrio com estes custos' : '当前成本下无保本价';
    return locale === 'pt-BR' ? `Equilíbrio em ${reportMoney(row.breakEvenPriceBrl, locale)}` : `保本价 ${reportMoney(row.breakEvenPriceBrl, locale)}`;
  }
  if (row.status === 'thin') return locale === 'pt-BR' ? 'Margem abaixo de 15%' : '净利率低于 15%';
  return '';
}

function formatThresholdTag(value: number, locale: Locale): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? `R$${rounded}` : `R$${formatDecimal(rounded, 2, locale)}`;
}

export function describeAuditCliffLabel(rows: readonly CsvAuditRow[], locale: Locale): string {
  const thresholds = [...new Set(
    rows
      .map(row => row.cliffAlert?.cliffPriceBrl)
      .filter((value): value is number => value !== undefined && Number.isFinite(value))
      .map(value => Math.round(value * 100) / 100),
  )].sort((a, b) => a - b);
  if (thresholds.length === 0) return locale === 'pt-BR' ? 'degrau de preço' : '价格悬崖';
  const joined = thresholds.map(value => formatThresholdTag(value, locale)).join('/');
  return locale === 'pt-BR' ? `degrau de ${joined}` : `${joined} 悬崖`;
}

export function formatAuditDiagnosticShareText(result: CsvAuditBatchResult, locale: Locale): string {
  const summary = result.summary;
  const bleed = fmtBrl(summary.totalMonthlyBleedBrl, 2, locale);
  const cliffLabel = describeAuditCliffLabel(result.rows, locale);
  if (locale === 'pt-BR') {
    return `Resumo Rockmount da auditoria de SKUs: ${summary.totalRows} SKUs analisados, ${summary.cliffCount} no ${cliffLabel}, ${summary.lossOrThinCount} em prejuízo ou margem fina, vazamento estimado de ${bleed}/mês. Quero um plano de reprecificação e diagnóstico profundo.`;
  }
  return `Rockmount SKU 体检摘要：共扫描 ${summary.totalRows} 个 SKU，踩中${cliffLabel} ${summary.cliffCount} 个，亏损或薄利 ${summary.lossOrThinCount} 个，预计每月失血 ${bleed}。请帮我制定调价与自动巡检方案。`;
}

export function exportAuditReportCsv(result: CsvAuditBatchResult, locale: Locale): string {
  const delimiter: CsvDelimiter = locale === 'pt-BR' ? ';' : ',';
  const headers = locale === 'pt-BR'
    ? ['Linha', 'SKU', 'Canal', 'Preço (BRL)', 'Vendas/mês', 'Lucro líquido (BRL)', 'Margem líquida (%)', 'Status', 'Vazamento mensal (BRL)', 'Preço seguro (BRL)', 'Preço de escape (BRL)', 'Nota de diagnóstico']
    : ['行号', 'SKU', '平台', '售价 (BRL)', '月销量', '单件净利 (BRL)', '净利率 (%)', '状态', '月失血 (BRL)', '建议安全价 (BRL)', '逃逸价 (BRL)', '诊断提示'];

  const lines: string[] = [headers.map(header => renderReportCell(textCell(header), delimiter)).join(delimiter)];
  for (const row of result.rows) {
    const cells: ReportCell[] = [
      numberCell(row.line, 0, locale),
      textCell(row.sku),
      textCell(CHANNEL_LABELS[row.channel]),
      numberCell(row.sellingPriceBrl, 2, locale),
      numberCell(row.monthlyUnits, Number.isInteger(row.monthlyUnits) ? 0 : 2, locale),
      numberCell(row.netProfitBrl, 2, locale),
      numberCell(row.netMarginPct, 2, locale),
      textCell(STATUS_LABELS[locale][row.status]),
      numberCell(row.monthlyBleedBrl, 2, locale),
      numberCell(row.recommendedSafePriceBrl, 2, locale),
      numberCell(row.escapePriceBrl, 2, locale),
      textCell(diagnosticNote(row, locale)),
    ];
    lines.push(cells.map(cell => renderReportCell(cell, delimiter)).join(delimiter));
  }
  return `\uFEFF${lines.join('\n')}\n`;
}
