// Private tenant overlay: the boundary where a tenant's own analytics enter the app.
// The public site never ships or fetches one. A store hands the app a validated bundle,
// and everything downstream joins it by canonical entity keys (see merge.ts).
import {
  PRIVATE_OVERLAY_SCHEMA_VERSION,
  type CommerceChannel,
  type FulfillmentMode,
  type PrivateLensId,
  type PrivateOverlayBundle,
} from './contract.ts';

export interface PrivateOverlayStore {
  readonly kind: 'none' | 'local_file' | 'tenant_api';
  load(): Promise<PrivateOverlayBundle | null>;
}

export const NO_OVERLAY: PrivateOverlayStore = { kind: 'none', load: async () => null };

// Holds a bundle the viewer chose from their own disk. It lives only in this tab's memory:
// nothing is uploaded, persisted, or shared.
export function localFileOverlay(bundle: PrivateOverlayBundle): PrivateOverlayStore {
  return { kind: 'local_file', load: async () => bundle };
}

export const LENS_IDS: readonly PrivateLensId[] = ['geo_profit', 'creator_credit', 'sku_economics', 'buyer_pain', 'ad_creative_economics'];

const CHANNELS: readonly CommerceChannel[] = ['tiktok_shop_br', 'mercadolivre', 'shopee_br', 'amazon_br', 'other'];
const FULFILLMENT: readonly FulfillmentMode[] = ['cross_border_rc', 'local_cnpj_self', 'local_platform_full'];

export type OverlayParseResult = { ok: true; bundle: PrivateOverlayBundle } | { ok: false; errors: string[] };

type Row = Record<string, unknown>;
type Kind = 'string' | 'number' | 'boolean' | 'array';
type FieldCheck = [field: string, kind: Kind | `${Kind}?`, allowed?: readonly string[]];

// Dimensions every v1.1 row may carry.
const DIMENSIONS: readonly FieldCheck[] = [
  ['shopKey', 'string?'],
  ['channel', 'string?', CHANNELS],
  ['fulfillmentMode', 'string?', FULFILLMENT],
];

const ROW_SPECS = {
  geoProfit: [
    ['stateCode', 'string'], ['ibgeCode', 'string?'], ['cepPrefix', 'string?'], ['orderCount', 'number'], ['gmvBrl', 'number'],
    ['netMarginPct', 'number'], ['returnRatePct', 'number'], ['avgShippingBrl', 'number'], ['roas', 'number?'],
    ['adAction', 'string', ['scale', 'hold', 'exclude', 'insufficient_data']],
    ['deliverySuccessRatePct', 'number?'], ['rtoRatePct', 'number?'], ['carrierLossRatePct', 'number?'], ['avgTransitDays', 'number?'],
    ['freightToGmvPct', 'number?'], ['icmsDifalPct', 'number?'], ['primaryCarrier', 'string?'],
  ],
  creatorCredit: [
    ['creatorKey', 'string'], ['creatorHandle', 'string?'], ['samplesSent', 'number'], ['videosPublished', 'number'],
    ['fulfillmentRatePct', 'number'], ['avgReplyHours', 'number'], ['netRoas', 'number?'],
    ['creditTier', 'string', ['trusted', 'watch', 'blacklist', 'new']],
    ['samplesDelivered', 'number?'], ['pendingWithinWindow', 'number?'], ['avgDaysToPublish', 'number?'], ['sampleCostBrl', 'number?'],
    ['gmvGeneratedBrl', 'number?'], ['netGmvAfterReturnsBrl', 'number?'], ['commissionPaidBrl', 'number?'],
    ['contentFormat', 'string?', ['video', 'live', 'both']], ['sparkAdsAuthorized', 'boolean?'],
  ],
  skuEconomics: [
    ['conceptKey', 'string'], ['productKey', 'string?'], ['sellerSku', 'string?'], ['platformItemId', 'string?'], ['gtin', 'string?'],
    ['ncmCode', 'string?'], ['landedCostRmb', 'number'], ['actualReturnRatePct', 'number'], ['actualCommissionPct', 'number'],
    ['netMarginPct', 'number'], ['stockDays', 'number'],
    ['unitsSold', 'number?'], ['gmvBrl', 'number?'], ['avgSellingPriceBrl', 'number?'], ['adSpendBrl', 'number?'], ['adGmvBrl', 'number?'],
    ['affiliateGmvBrl', 'number?'], ['organicGmvBrl', 'number?'], ['paidRoas', 'number?'], ['blendedRoas', 'number?'],
    ['breakevenRoas', 'number?'], ['cogsRmb', 'number?'], ['landedCostBrl', 'number?'], ['platformFeePct', 'number?'],
    ['affiliateCommissionPct', 'number?'], ['effectiveTaxPct', 'number?'], ['avgFreightCostBrl', 'number?'],
    ['reorderLeadDays', 'number?'], ['settlementDays', 'number?'],
  ],
  buyerPain: [['conceptKey', 'string'], ['topObjections', 'array'], ['returnReasons', 'array'], ['sampleCount', 'number']],
  adCreatives: [
    ['creativeId', 'string'], ['videoKey', 'string?'], ['productKey', 'string?'], ['sellerSku', 'string?'], ['creatorKey', 'string?'],
    ['creatorHandle', 'string?'], ['spendBrl', 'number'], ['gmvBrl', 'number'], ['roas', 'number'], ['ctrPct', 'number'],
    ['hook3sRatePct', 'number'], ['daysActive', 'number'], ['fatigueStatus', 'string', ['scaling', 'stable', 'fatiguing', 'kill']],
  ],
} satisfies Record<string, readonly FieldCheck[]>;

type RowKey = keyof typeof ROW_SPECS;

function checkField(row: Row, [field, kind, allowed]: FieldCheck): string | null {
  const value = row[field];
  const optional = kind.endsWith('?');
  if (value === undefined || value === null) return optional ? null : `缺少字段 ${field}`;
  const base = kind.replace('?', '');
  if (base === 'array') return Array.isArray(value) ? null : `${field} 应为数组`;
  if (base === 'number' && !(typeof value === 'number' && Number.isFinite(value))) return `${field} 应为数字`;
  if (base === 'string' && typeof value !== 'string') return `${field} 应为字符串`;
  if (base === 'boolean' && typeof value !== 'boolean') return `${field} 应为布尔值`;
  if (allowed && !allowed.includes(value as string)) return `${field} 取值 ${String(value)} 不在 ${allowed.join(' / ')} 中`;
  return null;
}

function checkRows(bundle: Row, key: RowKey, optional: boolean, errors: string[]): void {
  const rows = bundle[key];
  if (rows === undefined && optional) return;
  if (!Array.isArray(rows)) {
    errors.push(`${key} 应为数组`);
    return;
  }
  rows.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') {
      errors.push(`${key}[${i}] 不是对象`);
      return;
    }
    for (const spec of [...ROW_SPECS[key], ...DIMENSIONS]) {
      const problem = checkField(raw as Row, spec);
      if (problem) errors.push(`${key}[${i}]：${problem}`);
    }
  });
}

function checkObject(bundle: Row, key: string, specs: readonly FieldCheck[], errors: string[]): void {
  const value = bundle[key];
  if (value === undefined || value === null) return;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${key} 应为对象`);
    return;
  }
  for (const spec of specs) {
    const problem = checkField(value as Row, spec);
    if (problem) errors.push(`${key}：${problem}`);
  }
}

export function parsePrivateOverlay(raw: unknown): OverlayParseResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['文件顶层应为 JSON 对象'] };
  const bundle = raw as Row;
  const errors: string[] = [];
  if (bundle['schemaVersion'] !== PRIVATE_OVERLAY_SCHEMA_VERSION) errors.push(`schemaVersion 应为 "${PRIVATE_OVERLAY_SCHEMA_VERSION}"`);
  if (bundle['scope'] !== 'private_overlay') errors.push('scope 应为 "private_overlay"');
  if (typeof bundle['market'] !== 'string') errors.push('缺少 market');
  if (typeof bundle['tenantLabel'] !== 'string' || !bundle['tenantLabel']) errors.push('缺少 tenantLabel');
  if (typeof bundle['generatedAt'] !== 'string') errors.push('缺少 generatedAt');
  const lenses = bundle['availableLenses'];
  if (!Array.isArray(lenses) || lenses.some(l => !LENS_IDS.includes(l as PrivateLensId))) {
    errors.push(`availableLenses 只能包含 ${LENS_IDS.join(' / ')}`);
  }
  checkObject(bundle, 'period', [['startDate', 'string'], ['endDate', 'string'], ['windowDays', 'number'], ['currency', 'string', ['BRL']]], errors);
  checkObject(bundle, 'fxAnchor', [['usdBrl', 'number?'], ['cnyBrl', 'number?']], errors);
  checkRows(bundle, 'geoProfit', false, errors);
  checkRows(bundle, 'creatorCredit', false, errors);
  checkRows(bundle, 'skuEconomics', false, errors);
  checkRows(bundle, 'buyerPain', false, errors);
  checkRows(bundle, 'adCreatives', true, errors);
  return errors.length ? { ok: false, errors: errors.slice(0, 12) } : { ok: true, bundle: raw as PrivateOverlayBundle };
}

// A structure-only template: every collection empty, so nothing here can be mistaken for data.
export function emptyOverlayTemplate(market: string): PrivateOverlayBundle {
  return {
    schemaVersion: PRIVATE_OVERLAY_SCHEMA_VERSION,
    scope: 'private_overlay',
    market,
    generatedAt: '',
    tenantLabel: '',
    period: { startDate: '', endDate: '', windowDays: 0, currency: 'BRL' },
    fxAnchor: { usdBrl: null, cnyBrl: null },
    availableLenses: [],
    geoProfit: [],
    creatorCredit: [],
    skuEconomics: [],
    buyerPain: [],
    adCreatives: [],
  };
}
