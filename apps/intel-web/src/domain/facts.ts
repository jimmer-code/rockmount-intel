import type { BriefingFact } from '../data/contract.ts';

const MONEY_PREFIX: Record<string, string> = { BRL: 'R$ ', USD: 'US$ ', USD_FOB: 'US$ ' };
const UNIT_SUFFIX: Record<string, string> = { day: ' 天' };

// A fact's formatted value as a reader sees it in a tile or a table: money gets its currency,
// percentages and ratios are already self-describing.
export function factValue(fact: BriefingFact): string {
  return `${MONEY_PREFIX[fact.unit] ?? ''}${fact.formatted}${UNIT_SUFFIX[fact.unit] ?? ''}`;
}

const SOURCE_LABELS: Record<string, string> = {
  bcb_macro: '巴西央行 BCB',
  comex_stat: 'MDIC Comex Stat',
  market_factors: 'Rockmount 因子引擎',
  market_items: '跨平台商品库',
  market_signals: '跨平台信号库',
  geo_regions: 'IBGE 地理与收入',
  v_source_health: '管线心跳',
  briefing_model: '情景参数',
  ibge: 'IBGE',
  fastmoss: 'FastMoss',
  amazon_br: 'Amazon BR',
  buscape: 'Buscapé',
  mercadolivre: 'Mercado Livre',
  shopee_br: 'Shopee BR',
  google_trends_br: 'Google Trends BR',
  anvisa: 'ANVISA',
  reclame_aqui: 'Reclame Aqui',
  tiktok_creative_center: 'TikTok Creative Center',
  meta_ad_library: 'Meta 广告库',
  brasilapi_cep: 'BrasilAPI CEP',
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? SOURCE_LABELS[source.replace(/^derived:/, '')] ?? source;
}
