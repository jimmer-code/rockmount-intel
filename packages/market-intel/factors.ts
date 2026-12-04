// Phase 2 quantitative multi-factor engine for market-intel.
// The calculators are deterministic, transparent, and source-honest: when a source is blocked or absent,
// its factor is omitted and the composite is re-weighted instead of inventing zero observations.
import type { MarketIntelStore } from './db.ts';
import {
  normalizeName,
  saoPauloDate,
  type EntityAliasInput,
  type FactorEntityType,
  type MarketFactorInput,
} from './types.ts';

export interface ResolvedConcept {
  entityKey: string;
  displayName: string;
}

export interface FactorRunSummary {
  snapshotDate: string;
  computedAt: number;
  aliasesSeeded: number;
  rowsComputed: number;
  rowsUpserted: number;
  byFactor: Record<string, number>;
  byEntityType: Partial<Record<FactorEntityType, number>>;
  inputCoverage: {
    latestMarketItems: number;
    latestMarketSignals: number;
    macroRows: number;
    comexNcmSeries: number;
    geoRows: number;
    reclameAquiRecords: number;
  };
}

export const DEFAULT_CONCEPT_ALIASES: readonly EntityAliasInput[] = [
  // Skincare / serum
  { entityType: 'concept', alias: 'serum', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'acido glicolico', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'acido mandelico', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'vitamina c', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'niacinamida', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'retinol', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'skincare', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'skin care', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'hidratante facial', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'contains' },
  { entityType: 'concept', alias: 'cuidados com a pele', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'category' },
  { entityType: 'concept', alias: 'facial care', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'category' },
  { entityType: 'concept', alias: '3304', entityKey: 'skincare_serum', displayName: 'Skincare / sérum facial', matchRule: 'ncm_prefix' },

  // Sunscreen
  { entityType: 'concept', alias: 'protetor solar', entityKey: 'sunscreen', displayName: 'Protetor solar', matchRule: 'contains' },
  { entityType: 'concept', alias: 'fps', entityKey: 'sunscreen', displayName: 'Protetor solar', matchRule: 'contains' },
  { entityType: 'concept', alias: 'bloqueador solar', entityKey: 'sunscreen', displayName: 'Protetor solar', matchRule: 'contains' },
  { entityType: 'concept', alias: 'sunscreen', entityKey: 'sunscreen', displayName: 'Protetor solar', matchRule: 'contains' },
  { entityType: 'concept', alias: 'sun care', entityKey: 'sunscreen', displayName: 'Protetor solar', matchRule: 'category' },
  { entityType: 'concept', alias: '3304', entityKey: 'sunscreen', displayName: 'Protetor solar', matchRule: 'ncm_prefix' },

  // Hair care
  { entityType: 'concept', alias: 'oleo capilar', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'hair oil', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'leave-in', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'reparador de pontas', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'mascara capilar', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'cabelo', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'cabelos', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'elseve', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'shampoo', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'contains' },
  { entityType: 'concept', alias: 'hair care', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'category' },
  { entityType: 'concept', alias: 'cuidados capilares', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'category' },
  { entityType: 'concept', alias: '3305', entityKey: 'hair_care', displayName: 'Cuidados capilares', matchRule: 'ncm_prefix' },

  // Oral care
  { entityType: 'concept', alias: 'pasta de dente', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'contains' },
  { entityType: 'concept', alias: 'toothpaste', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'contains' },
  { entityType: 'concept', alias: 'clareamento', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'contains' },
  { entityType: 'concept', alias: 'whitening', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'contains' },
  { entityType: 'concept', alias: 'escova eletrica', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'contains' },
  { entityType: 'concept', alias: 'bucal', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'contains' },
  { entityType: 'concept', alias: 'oral care', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'category' },
  { entityType: 'concept', alias: 'cuidados bucais', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'category' },
  { entityType: 'concept', alias: '3306', entityKey: 'oral_care', displayName: 'Cuidados bucais', matchRule: 'ncm_prefix' },

  // Supplements
  { entityType: 'concept', alias: 'magnesio', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'fibras', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'creatina', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'colageno hidrolisado', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'colageno tipo', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'multivitaminico', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'vitamina d3', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'vitamina b12', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'coenzima q10', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'omega 3', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'melatonina', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'capsula', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'comprimido', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'suplemento', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'supplement', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'whey', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'suplementos', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'category' },
  { entityType: 'concept', alias: 'vitamins supplements', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'category' },
  { entityType: 'concept', alias: '2106', entityKey: 'supplements', displayName: 'Suplementos', matchRule: 'ncm_prefix' },

  // Beauty tools
  { entityType: 'concept', alias: 'depilador', entityKey: 'beauty_tools', displayName: 'Ferramentas de beleza', matchRule: 'contains' },
  { entityType: 'concept', alias: 'aparador', entityKey: 'beauty_tools', displayName: 'Ferramentas de beleza', matchRule: 'contains' },
  { entityType: 'concept', alias: 'chapinha', entityKey: 'beauty_tools', displayName: 'Ferramentas de beleza', matchRule: 'contains' },
  { entityType: 'concept', alias: 'secador', entityKey: 'beauty_tools', displayName: 'Ferramentas de beleza', matchRule: 'contains' },
  { entityType: 'concept', alias: 'escova secadora', entityKey: 'beauty_tools', displayName: 'Ferramentas de beleza', matchRule: 'contains' },
  { entityType: 'concept', alias: 'hair dryer', entityKey: 'beauty_tools', displayName: 'Ferramentas de beleza', matchRule: 'contains' },
  { entityType: 'concept', alias: 'beauty tools', entityKey: 'beauty_tools', displayName: 'Ferramentas de beleza', matchRule: 'category' },

  // Home apparel / soft goods
  { entityType: 'concept', alias: 'lencol', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'lencois', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'fronha', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'calcinha', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'cueca', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'pijama', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'bermuda', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'toalha', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'contains' },
  { entityType: 'concept', alias: 'cama mesa e banho', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'category' },
  { entityType: 'concept', alias: 'roupas', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'category' },
  { entityType: 'concept', alias: '6302', entityKey: 'home_apparel', displayName: 'Casa e vestuário', matchRule: 'ncm_prefix' },

  // Lighting / home decor
  { entityType: 'concept', alias: 'cortina led', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'contains' },
  { entityType: 'concept', alias: 'fita led', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'contains' },
  { entityType: 'concept', alias: 'led strip', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'contains' },
  { entityType: 'concept', alias: 'luminaria', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'contains' },
  { entityType: 'concept', alias: 'ventilador de teto', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'contains' },
  { entityType: 'concept', alias: 'lampada', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'contains' },
  { entityType: 'concept', alias: 'lampadas', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'contains' },
  { entityType: 'concept', alias: '9405', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'ncm_prefix' },
  { entityType: 'concept', alias: 'iluminacao', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'category' },
  { entityType: 'concept', alias: 'decoracao', entityKey: 'home_lighting_decor', displayName: 'Iluminação e decoração', matchRule: 'category' },

  // Kitchen appliances
  { entityType: 'concept', alias: 'air fryer', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'contains' },
  { entityType: 'concept', alias: 'fritadeira', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'contains' },
  { entityType: 'concept', alias: 'liquidificador', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'contains' },
  { entityType: 'concept', alias: 'cafeteira', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'contains' },
  { entityType: 'concept', alias: 'garrafa termica', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'contains' },
  { entityType: 'concept', alias: 'casa e cozinha', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'category' },
  { entityType: 'concept', alias: 'eletrodomesticos', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'category' },
  { entityType: 'concept', alias: 'kitchen', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'category' },
  { entityType: 'concept', alias: '8509', entityKey: 'kitchen_appliance', displayName: 'Eletroportáteis de cozinha', matchRule: 'ncm_prefix' },

  // Audio / earbuds
  { entityType: 'concept', alias: 'fone', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'contains' },
  { entityType: 'concept', alias: 'bluetooth', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'contains' },
  { entityType: 'concept', alias: 'headphone', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'contains' },
  { entityType: 'concept', alias: 'headphones', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'contains' },
  { entityType: 'concept', alias: 'caixa de som', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'contains' },
  { entityType: 'concept', alias: 'earbud', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'contains' },
  { entityType: 'concept', alias: 'earbuds', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'contains' },
  { entityType: 'concept', alias: 'audio', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'category' },
  { entityType: 'concept', alias: 'eletronicos', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'category' },
  { entityType: 'concept', alias: 'electronics', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'category' },
  { entityType: 'concept', alias: '8518', entityKey: 'audio_earbuds', displayName: 'Áudio e fones', matchRule: 'ncm_prefix' },

  // Women's apparel
  { entityType: 'concept', alias: 'vestido', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'contains' },
  { entityType: 'concept', alias: 'regata', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'contains' },
  { entityType: 'concept', alias: 'blusa', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'contains' },
  { entityType: 'concept', alias: 'conjunto feminino', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'contains' },
  { entityType: 'concept', alias: 'calca legging', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'contains' },
  { entityType: 'concept', alias: 'roupa feminina', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'contains' },
  { entityType: 'concept', alias: '6109', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'ncm_prefix' },
  { entityType: 'concept', alias: '6204', entityKey: 'womens_apparel', displayName: 'Moda feminina', matchRule: 'ncm_prefix' },

  // Automotive accessories
  { entityType: 'concept', alias: 'palheta', entityKey: 'auto_accessories', displayName: 'Acessórios automotivos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'limpador parabrisa', entityKey: 'auto_accessories', displayName: 'Acessórios automotivos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'farol automotivo', entityKey: 'auto_accessories', displayName: 'Acessórios automotivos', matchRule: 'contains' },
  { entityType: 'concept', alias: 'som automotivo', entityKey: 'auto_accessories', displayName: 'Acessórios automotivos', matchRule: 'contains' },
  { entityType: 'concept', alias: '8512', entityKey: 'auto_accessories', displayName: 'Acessórios automotivos', matchRule: 'ncm_prefix' },

  // Home fitness
  { entityType: 'concept', alias: 'extensor elastico', entityKey: 'home_fitness', displayName: 'Fitness em casa', matchRule: 'contains' },
  { entityType: 'concept', alias: 'faixa elastica', entityKey: 'home_fitness', displayName: 'Fitness em casa', matchRule: 'contains' },
  { entityType: 'concept', alias: 'haltere', entityKey: 'home_fitness', displayName: 'Fitness em casa', matchRule: 'contains' },
  { entityType: 'concept', alias: 'corda pular', entityKey: 'home_fitness', displayName: 'Fitness em casa', matchRule: 'contains' },
  { entityType: 'concept', alias: 'tapete yoga', entityKey: 'home_fitness', displayName: 'Fitness em casa', matchRule: 'contains' },
  { entityType: 'concept', alias: '9506', entityKey: 'home_fitness', displayName: 'Fitness em casa', matchRule: 'ncm_prefix' },

  // Bags and backpacks
  { entityType: 'concept', alias: 'mochila', entityKey: 'bags_backpacks', displayName: 'Bolsas e mochilas', matchRule: 'contains' },
  { entityType: 'concept', alias: 'bolsa feminina', entityKey: 'bags_backpacks', displayName: 'Bolsas e mochilas', matchRule: 'contains' },
  { entityType: 'concept', alias: 'necessaire', entityKey: 'bags_backpacks', displayName: 'Bolsas e mochilas', matchRule: 'contains' },
  { entityType: 'concept', alias: 'mala viagem', entityKey: 'bags_backpacks', displayName: 'Bolsas e mochilas', matchRule: 'contains' },
  { entityType: 'concept', alias: '4202', entityKey: 'bags_backpacks', displayName: 'Bolsas e mochilas', matchRule: 'ncm_prefix' },

  // Home storage and drinkware
  { entityType: 'concept', alias: 'organizador', entityKey: 'home_storage', displayName: 'Organização e utilidades domésticas', matchRule: 'contains' },
  { entityType: 'concept', alias: 'suporte escova', entityKey: 'home_storage', displayName: 'Organização e utilidades domésticas', matchRule: 'contains' },
  { entityType: 'concept', alias: 'porta escova', entityKey: 'home_storage', displayName: 'Organização e utilidades domésticas', matchRule: 'contains' },
  { entityType: 'concept', alias: 'garrafa termica', entityKey: 'home_storage', displayName: 'Organização e utilidades domésticas', matchRule: 'contains' },
  { entityType: 'concept', alias: 'copo termico', entityKey: 'home_storage', displayName: 'Organização e utilidades domésticas', matchRule: 'contains' },
  { entityType: 'concept', alias: '3924', entityKey: 'home_storage', displayName: 'Organização e utilidades domésticas', matchRule: 'ncm_prefix' },

  // Mobile accessories
  { entityType: 'concept', alias: 'carregador turbo', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'contains' },
  { entityType: 'concept', alias: 'cabo usb', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'contains' },
  { entityType: 'concept', alias: 'power bank', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'contains' },
  { entityType: 'concept', alias: 'smartwatch', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'contains' },
  { entityType: 'concept', alias: 'relogio inteligente', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'contains' },
  { entityType: 'concept', alias: '8517', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'ncm_prefix' },
  { entityType: 'concept', alias: '8504', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'ncm_prefix' },
  { entityType: 'concept', alias: '9102', entityKey: 'mobile_accessories', displayName: 'Acessórios mobile', matchRule: 'ncm_prefix' },

  // Hair and personal-care appliances
  { entityType: 'concept', alias: 'escova secadora', entityKey: 'hair_appliances', displayName: 'Aparelhos de beleza e cabelo', matchRule: 'contains' },
  { entityType: 'concept', alias: 'chapinha', entityKey: 'hair_appliances', displayName: 'Aparelhos de beleza e cabelo', matchRule: 'contains' },
  { entityType: 'concept', alias: 'modelador cachos', entityKey: 'hair_appliances', displayName: 'Aparelhos de beleza e cabelo', matchRule: 'contains' },
  { entityType: 'concept', alias: 'barbeador eletrico', entityKey: 'hair_appliances', displayName: 'Aparelhos de beleza e cabelo', matchRule: 'contains' },
  { entityType: 'concept', alias: 'depilador', entityKey: 'hair_appliances', displayName: 'Aparelhos de beleza e cabelo', matchRule: 'contains' },
  { entityType: 'concept', alias: '8516', entityKey: 'hair_appliances', displayName: 'Aparelhos de beleza e cabelo', matchRule: 'ncm_prefix' },
  { entityType: 'concept', alias: '8510', entityKey: 'hair_appliances', displayName: 'Aparelhos de beleza e cabelo', matchRule: 'ncm_prefix' },

  // Fragrance and body care
  { entityType: 'concept', alias: 'body splash', entityKey: 'fragrance_body', displayName: 'Perfumaria e body splash', matchRule: 'contains' },
  { entityType: 'concept', alias: 'perfume', entityKey: 'fragrance_body', displayName: 'Perfumaria e body splash', matchRule: 'contains' },
  { entityType: 'concept', alias: 'colonia', entityKey: 'fragrance_body', displayName: 'Perfumaria e body splash', matchRule: 'contains' },
  { entityType: 'concept', alias: 'desodorante', entityKey: 'fragrance_body', displayName: 'Perfumaria e body splash', matchRule: 'contains' },
  { entityType: 'concept', alias: '3303', entityKey: 'fragrance_body', displayName: 'Perfumaria e body splash', matchRule: 'ncm_prefix' },

  // Toys and leisure
  { entityType: 'concept', alias: 'arminha de gel', entityKey: 'toys_leisure', displayName: 'Brinquedos e lazer', matchRule: 'contains' },
  { entityType: 'concept', alias: 'brinquedo', entityKey: 'toys_leisure', displayName: 'Brinquedos e lazer', matchRule: 'contains' },
  { entityType: 'concept', alias: 'boia infantil', entityKey: 'toys_leisure', displayName: 'Brinquedos e lazer', matchRule: 'contains' },
  { entityType: 'concept', alias: '9503', entityKey: 'toys_leisure', displayName: 'Brinquedos e lazer', matchRule: 'ncm_prefix' },

];

const COMPOSITE_WEIGHTS = {
  F_tiktok_velocity: 0.35,
  F_cross_platform_gap: 0.25,
  F_import_supply_wave: 0.2,
  F_price_premium: 0.1,
  F_anvisa_compliance_density: 0,
  F_reclame_risk: -0.15,
} as const;

const SHELF_SOURCES = ['amazon_br', 'buscape', 'mercadolivre', 'shopee_br'] as const;
const PRICE_BENCHMARK_SOURCES = ['amazon_br', 'buscape'] as const;

function rows(value: unknown): Array<Record<string, unknown>> {
  return value as Array<Record<string, unknown>>;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : String(v ?? '');
}

function nullableText(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

function numberOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function nonNegative(v: number | null): number {
  return v !== null && v > 0 ? v : 0;
}

function jsonObject(v: unknown): Record<string, unknown> {
  if (typeof v !== 'string' || !v) return {};
  try {
    const parsed: unknown = JSON.parse(v);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function sortedNumbers(values: Iterable<number>): number[] {
  return [...values].sort((a, b) => a - b);
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function entitySlug(raw: string): string {
  return normalizeName(raw).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'unknown';
}

export function seedDefaultAliases(store: MarketIntelStore): number {
  const seen = new Set<string>();
  const rowsToUpsert = DEFAULT_CONCEPT_ALIASES.map(alias => {
    const key = [alias.entityType, normalizeName(alias.alias), alias.matchRule].join('\u001f');
    if (!seen.has(key)) {
      seen.add(key);
      return alias;
    }
    return { ...alias, alias: `${alias.alias}::${alias.entityKey}` };
  });
  return store.upsertAliases(rowsToUpsert);
}

export function resolveConcepts(
  aliases: readonly EntityAliasInput[],
  textValue: string,
  ncmCode?: string | null,
): ResolvedConcept[] {
  const normalizedText = normalizeName(textValue);
  const normalizedNcm = (ncmCode ?? '').replace(/\D/g, '');
  const out: ResolvedConcept[] = [];
  const seen = new Set<string>();

  for (const alias of aliases) {
    if (alias.entityType !== 'concept') continue;
    const needle = normalizeName(alias.alias);
    if (!needle) continue;
    let matched = false;
    if (alias.matchRule === 'exact') {
      matched = normalizedText === needle;
    } else if (alias.matchRule === 'contains' || alias.matchRule === 'category') {
      matched = normalizedText.includes(needle);
    } else if (alias.matchRule === 'ncm_prefix') {
      const prefix = needle.replace(/\D/g, '');
      matched = Boolean(prefix && normalizedNcm && normalizedNcm.startsWith(prefix));
    }
    if (matched && alias.entityKey === 'supplements') {
      const topicalContext = /\b(serum|creme|protetor|mascara|cabelo|shampoo|condicionador|sabonete|hidratante|facial|labial|olhos)\b/.test(normalizedText);
      const supplementFormContext = /\b(suplemento|capsula|comprimido|em po|sache|oral|tablete|goma)\b/.test(normalizedText);
      if (topicalContext && !supplementFormContext) matched = false;
    }
    if (!matched || seen.has(alias.entityKey)) continue;
    seen.add(alias.entityKey);
    out.push({ entityKey: alias.entityKey, displayName: alias.displayName });
  }
  return out;
}

export function normalizeCrossSection(rowsInput: MarketFactorInput[]): MarketFactorInput[] {
  interface GroupStats {
    mean: number;
    std: number;
    pctByRaw: Map<number, number>;
  }

  const validRows = rowsInput.filter(row => Number.isFinite(row.rawValue));
  const groups = new Map<string, MarketFactorInput[]>();
  for (const row of validRows) {
    const key = [row.entityType, row.factorName, row.snapshotDate ?? ''].join('\u001f');
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const stats = new Map<string, GroupStats>();
  for (const [key, group] of groups) {
    const n = group.length;
    const mean = group.reduce((sum, row) => sum + row.rawValue, 0) / n;
    const variance = group.reduce((sum, row) => sum + (row.rawValue - mean) ** 2, 0) / n;
    const std = Math.sqrt(variance);
    const frequencies = new Map<number, number>();
    for (const row of group) frequencies.set(row.rawValue, (frequencies.get(row.rawValue) ?? 0) + 1);
    const pctByRaw = new Map<number, number>();
    let below = 0;
    for (const value of sortedNumbers(frequencies.keys())) {
      const count = frequencies.get(value) ?? 0;
      const positivePct = n === 1 ? 50 : ((below + (count - 1) / 2) / (n - 1)) * 100;
      pctByRaw.set(value, positivePct);
      below += count;
    }
    stats.set(key, { mean, std, pctByRaw });
  }

  return validRows.map(row => {
    const key = [row.entityType, row.factorName, row.snapshotDate ?? ''].join('\u001f');
    const stat = stats.get(key);
    const direction = row.direction ?? 1;
    const positivePct = stat?.pctByRaw.get(row.rawValue) ?? 50;
    const directionalPct = direction === -1 ? 100 - positivePct : positivePct;
    // Zero-variance or singleton cohorts have no cross-sectional dispersion; keep zscore null so
    // F_composite_opportunity does not dilute scores with an uncomparable 0.
    const zscore = stat && stat.std > 0 ? Number(((row.rawValue - stat.mean) / stat.std).toFixed(4)) : null;
    return {
      ...row,
      zscore,
      rankPct: Number(Math.max(0, Math.min(100, directionalPct)).toFixed(4)),
      sampleSize: row.sampleSize ?? 1,
      direction,
    };
  });
}

interface CanonicalItem {
  source: string;
  itemType: string;
  externalId: string;
  snapshotDate: string;
  title: string;
  category: string | null;
  brand: string | null;
  priceBrl: number | null;
  metricValue: number | null;
  metricUnit: string | null;
  statusLabel: string | null;
  extra: Record<string, unknown>;
}

interface CanonicalSignal {
  source: string;
  signalType: string;
  signalKey: string;
  snapshotDate: string;
  title: string;
  category: string | null;
  score: number | null;
  volume: number | null;
  summary: string | null;
  extra: Record<string, unknown>;
}

interface CanonicalMacro {
  source: string;
  seriesKey: string;
  period: string;
  value: number;
  unit: string;
}

interface CanonicalGeo {
  ibgeCode: string;
  level: string;
  uf: string | null;
  name: string;
  population: number | null;
  avgIncomeBrl: number | null;
}

interface ShelfSourceStats {
  itemCount: number;
  signalCount: number;
  signalVolume: number;
  priceSum: number;
  priceCount: number;
}

interface ConceptAggregate {
  entityKey: string;
  displayName: string;
  fastmossItemCount: number;
  totalEstUnits: number;
  totalEstGmv: number;
  derivations: Set<string>;
  fastmossPriceSum: number;
  fastmossPriceCount: number;
  videoSignalCount: number;
  totalVideoViews: number;
  shelfItemCount: number;
  shelfSignalCount: number;
  shelfSignalVolume: number;
  shelfSources: Set<string>;
  shelfBySource: Map<string, ShelfSourceStats>;
  benchmarkPriceSum: number;
  benchmarkPriceCount: number;
  benchmarkPriceBySource: Map<string, { sum: number; count: number }>;
  anvisaItemCount: number;
  anvisaActiveCount: number;
  anvisaStatuses: Map<string, number>;
  reclameComplaintCount: number;
  reclameThemeVolume: number;
  reclameBrands: Set<string>;
}

interface BrandAggregate {
  entityKey: string;
  displayName: string;
  complaintCount: number;
  themeVolume: number;
  reputationScoreSum: number;
  reputationScoreCount: number;
  reputationGrades: Set<string>;
}

function emptyShelfSourceStats(): ShelfSourceStats {
  return { itemCount: 0, signalCount: 0, signalVolume: 0, priceSum: 0, priceCount: 0 };
}

function emptyConcept(entityKey: string, displayName: string): ConceptAggregate {
  return {
    entityKey,
    displayName,
    fastmossItemCount: 0,
    totalEstUnits: 0,
    totalEstGmv: 0,
    derivations: new Set<string>(),
    fastmossPriceSum: 0,
    fastmossPriceCount: 0,
    videoSignalCount: 0,
    totalVideoViews: 0,
    shelfItemCount: 0,
    shelfSignalCount: 0,
    shelfSignalVolume: 0,
    shelfSources: new Set<string>(),
    shelfBySource: new Map<string, ShelfSourceStats>(),
    benchmarkPriceSum: 0,
    benchmarkPriceCount: 0,
    benchmarkPriceBySource: new Map<string, { sum: number; count: number }>(),
    anvisaItemCount: 0,
    anvisaActiveCount: 0,
    anvisaStatuses: new Map<string, number>(),
    reclameComplaintCount: 0,
    reclameThemeVolume: 0,
    reclameBrands: new Set<string>(),
  };
}

function ensureConcept(map: Map<string, ConceptAggregate>, match: ResolvedConcept): ConceptAggregate {
  const existing = map.get(match.entityKey);
  if (existing) return existing;
  const created = emptyConcept(match.entityKey, match.displayName);
  map.set(match.entityKey, created);
  return created;
}

function shelfStatsFor(aggregate: ConceptAggregate, source: string): ShelfSourceStats {
  const existing = aggregate.shelfBySource.get(source);
  if (existing) return existing;
  const created = emptyShelfSourceStats();
  aggregate.shelfBySource.set(source, created);
  return created;
}

function loadLatestItems(store: MarketIntelStore): CanonicalItem[] {
  return rows(store.db
    .prepare(
      `SELECT source, item_type, external_id, snapshot_date, title, category, brand,
              price_brl, metric_value, metric_unit, status_label, extra_json
       FROM v_latest_market_items`,
    )
    .all())
    .map(row => ({
      source: text(row['source']),
      itemType: text(row['item_type']),
      externalId: text(row['external_id']),
      snapshotDate: text(row['snapshot_date']),
      title: text(row['title']),
      category: nullableText(row['category']),
      brand: nullableText(row['brand']),
      priceBrl: numberOrNull(row['price_brl']),
      metricValue: numberOrNull(row['metric_value']),
      metricUnit: nullableText(row['metric_unit']),
      statusLabel: nullableText(row['status_label']),
      extra: jsonObject(row['extra_json']),
    }));
}

function loadLatestSignals(store: MarketIntelStore): CanonicalSignal[] {
  return rows(store.db
    .prepare(
      `SELECT source, signal_type, signal_key, snapshot_date, title, category,
              score, volume, summary, extra_json
       FROM (
         SELECT
           source, signal_type, signal_key, snapshot_date, title, category,
           score, volume, summary, extra_json, fetched_at,
           ROW_NUMBER() OVER (
             PARTITION BY source, signal_type, signal_key
             ORDER BY snapshot_date DESC, fetched_at DESC
           ) AS row_num
         FROM market_signals
       )
       WHERE row_num = 1`,
    )
    .all())
    .map(row => ({
      source: text(row['source']),
      signalType: text(row['signal_type']),
      signalKey: text(row['signal_key']),
      snapshotDate: text(row['snapshot_date']),
      title: text(row['title']),
      category: nullableText(row['category']),
      score: numberOrNull(row['score']),
      volume: numberOrNull(row['volume']),
      summary: nullableText(row['summary']),
      extra: jsonObject(row['extra_json']),
    }));
}

function loadMacroRows(store: MarketIntelStore): CanonicalMacro[] {
  return rows(store.db
    .prepare('SELECT source, series_key, period, value, unit FROM macro_series')
    .all())
    .map(row => ({
      source: text(row['source']),
      seriesKey: text(row['series_key']),
      period: text(row['period']),
      value: numberOrNull(row['value']) ?? 0,
      unit: text(row['unit']),
    }));
}

function loadGeoRows(store: MarketIntelStore): CanonicalGeo[] {
  return rows(store.db
    .prepare('SELECT ibge_code, level, uf, name, population, avg_income_brl FROM geo_regions')
    .all())
    .map(row => ({
      ibgeCode: text(row['ibge_code']),
      level: text(row['level']),
      uf: nullableText(row['uf'])?.toUpperCase() ?? null,
      name: text(row['name']),
      population: numberOrNull(row['population']),
      avgIncomeBrl: numberOrNull(row['avg_income_brl']),
    }));
}

function loadConceptAliases(store: MarketIntelStore): EntityAliasInput[] {
  return rows(store.db
    .prepare(
      `SELECT alias_norm, entity_key, display_name, match_rule, confidence
       FROM entity_aliases
       WHERE entity_type = ?
       ORDER BY rowid`,
    )
    .all('concept'))
    .map(row => ({
      entityType: 'concept' as const,
      alias: text(row['alias_norm']),
      entityKey: text(row['entity_key']),
      displayName: text(row['display_name']),
      matchRule: text(row['match_rule']) as EntityAliasInput['matchRule'],
      confidence: numberOrNull(row['confidence']) ?? 1,
    }));
}

function extractNcmCode(extra: Record<string, unknown>): string | null {
  for (const key of ['ncm', 'ncmCode', 'ncm_code', 'ncmPrefix']) {
    const value = extra[key];
    if (typeof value === 'string' || typeof value === 'number') {
      const digits = String(value).replace(/\D/g, '');
      if (digits) return digits;
    }
  }
  return null;
}

function itemMatchText(item: CanonicalItem): string {
  return [item.title, item.category ?? ''].filter(Boolean).join(' | ');
}

function signalMatchText(signal: CanonicalSignal): string {
  return [signal.title, signal.category ?? '', signal.summary ?? ''].filter(Boolean).join(' | ');
}

function sourceBreakdown(map: Map<string, ShelfSourceStats>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const source of [...map.keys()].sort()) {
    const stats = map.get(source);
    if (!stats) continue;
    out[source] = {
      itemCount: stats.itemCount,
      signalCount: stats.signalCount,
      signalVolume: round6(stats.signalVolume),
      avgPriceBrl: stats.priceCount > 0 ? round6(stats.priceSum / stats.priceCount) : null,
      priceCount: stats.priceCount,
    };
  }
  return out;
}

function benchmarkBreakdown(map: Map<string, { sum: number; count: number }>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const source of [...map.keys()].sort()) {
    const stats = map.get(source);
    if (!stats) continue;
    out[source] = {
      avgPriceBrl: stats.count > 0 ? round6(stats.sum / stats.count) : null,
      priceCount: stats.count,
    };
  }
  return out;
}

function addFactor(
  target: MarketFactorInput[],
  input: {
    entityType: FactorEntityType;
    entityKey: string;
    entityLabel: string;
    factorName: string;
    snapshotDate: string;
    rawValue: number;
    sampleSize: number;
    direction?: -1 | 1;
    inputs: Record<string, unknown>;
  },
): void {
  if (!Number.isFinite(input.rawValue)) return;
  target.push({
    entityType: input.entityType,
    entityKey: input.entityKey,
    entityLabel: input.entityLabel,
    factorName: input.factorName,
    snapshotDate: input.snapshotDate,
    rawValue: input.rawValue,
    sampleSize: Math.max(0, Math.trunc(input.sampleSize)),
    direction: input.direction ?? 1,
    inputs: input.inputs,
  });
}

function latestBcbFx(macroRows: CanonicalMacro[]): { value: number; period: string; unit: string } | null {
  const rowsForSeries = macroRows
    .filter(row => (row.source === 'bcb_macro' || row.source === 'bcb') && row.seriesKey === 'usd_brl_ptax_sell')
    .sort((a, b) => a.period.localeCompare(b.period));
  const latest = rowsForSeries.at(-1);
  return latest ? { value: latest.value, period: latest.period, unit: latest.unit } : null;
}

function ncmSeries(macroRows: CanonicalMacro[]): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const row of macroRows) {
    if (row.source !== 'comex_stat' || !row.seriesKey.startsWith('comex_import_usd_ncm_')) continue;
    const ncm = row.seriesKey.slice('comex_import_usd_ncm_'.length).replace(/\D/g, '');
    if (!ncm) continue;
    let periods = out.get(ncm);
    if (!periods) {
      periods = new Map<string, number>();
      out.set(ncm, periods);
    }
    periods.set(row.period, (periods.get(row.period) ?? 0) + row.value);
  }
  return out;
}


function shiftMonthKey(period: string, deltaMonths: number): string {
  const [yearRaw, monthRaw] = period.split('-');
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  if (!Number.isInteger(year) || !Number.isInteger(month)) return period;
  return new Date(Date.UTC(year, month - 1 + deltaMonths, 1)).toISOString().slice(0, 7);
}

function brandIdentity(
  brand: string | null,
  extra: Record<string, unknown>,
  fallback: string,
): { key: string; label: string } {
  const extraBrand = typeof extra['brand'] === 'string' ? extra['brand'] : null;
  const shortname = typeof extra['shortname'] === 'string' ? extra['shortname'] : null;
  const label = brand ?? shortname ?? extraBrand ?? fallback;
  const keySource = shortname ?? extraBrand ?? label;
  return { key: entitySlug(keySource), label };
}

function ensureBrand(map: Map<string, BrandAggregate>, identity: { key: string; label: string }): BrandAggregate {
  const existing = map.get(identity.key);
  if (existing) return existing;
  const created: BrandAggregate = {
    entityKey: identity.key,
    displayName: identity.label,
    complaintCount: 0,
    themeVolume: 0,
    reputationScoreSum: 0,
    reputationScoreCount: 0,
    reputationGrades: new Set<string>(),
  };
  map.set(identity.key, created);
  return created;
}

export function computeAndStoreFactors(
  store: MarketIntelStore,
  opts: { snapshotDate?: string; now?: () => Date } = {},
): FactorRunSummary {
  const now = opts.now ?? (() => new Date());
  const computedAt = now().getTime();
  const snapshotDate = opts.snapshotDate ?? saoPauloDate(now());
  const aliasesSeeded = seedDefaultAliases(store);
  const aliases = loadConceptAliases(store);
  const items = loadLatestItems(store);
  const signals = loadLatestSignals(store);
  const macroRows = loadMacroRows(store);
  const geoRows = loadGeoRows(store);

  const concepts = new Map<string, ConceptAggregate>();
  const brands = new Map<string, BrandAggregate>();
  const isShelfSource = (source: string): boolean => (SHELF_SOURCES as readonly string[]).includes(source);
  const isBenchmarkSource = (source: string): boolean => (PRICE_BENCHMARK_SOURCES as readonly string[]).includes(source);

  for (const item of items) {
    const matches = resolveConcepts(aliases, itemMatchText(item), extractNcmCode(item.extra));
    for (const match of matches) {
      const aggregate = ensureConcept(concepts, match);
      if (item.source === 'fastmoss') {
        aggregate.fastmossItemCount += 1;
        if (item.metricUnit === 'est_units') aggregate.totalEstUnits += nonNegative(item.metricValue);
        if (item.metricUnit === 'est_gmv') aggregate.totalEstGmv += nonNegative(item.metricValue);
        const derivation = typeof item.extra['derivation'] === 'string' && item.extra['derivation']
          ? item.extra['derivation']
          : 'unspecified';
        aggregate.derivations.add(derivation);
        if (item.priceBrl !== null && item.priceBrl > 0) {
          aggregate.fastmossPriceSum += item.priceBrl;
          aggregate.fastmossPriceCount += 1;
        }
      }
      if (isShelfSource(item.source)) {
        const stats = shelfStatsFor(aggregate, item.source);
        stats.itemCount += 1;
        aggregate.shelfItemCount += 1;
        aggregate.shelfSources.add(item.source);
        if (item.priceBrl !== null && item.priceBrl > 0) {
          stats.priceSum += item.priceBrl;
          stats.priceCount += 1;
          if (isBenchmarkSource(item.source)) {
            aggregate.benchmarkPriceSum += item.priceBrl;
            aggregate.benchmarkPriceCount += 1;
            const benchmark = aggregate.benchmarkPriceBySource.get(item.source) ?? { sum: 0, count: 0 };
            benchmark.sum += item.priceBrl;
            benchmark.count += 1;
            aggregate.benchmarkPriceBySource.set(item.source, benchmark);
          }
        }
      }
      if (item.source === 'anvisa' && item.itemType === 'regulation') {
        aggregate.anvisaItemCount += 1;
        const isExpired = item.extra['isExpired'] === true || item.statusLabel === 'vencido';
        if (item.extra['registered'] === true && !isExpired) aggregate.anvisaActiveCount += 1;
        const status = isExpired
          ? 'vencido'
          : typeof item.extra['registered'] === 'boolean'
            ? (item.extra['registered'] ? 'registered' : 'not_registered')
            : 'unknown';
        aggregate.anvisaStatuses.set(status, (aggregate.anvisaStatuses.get(status) ?? 0) + 1);
      }
      if (item.source === 'reclame_aqui' && item.itemType === 'complaint') {
        aggregate.reclameComplaintCount += 1;
        const identity = brandIdentity(item.brand, item.extra, item.externalId.split(':')[0] ?? 'unknown');
        aggregate.reclameBrands.add(identity.key);
      }
    }

    if (item.source === 'reclame_aqui') {
      const identity = brandIdentity(item.brand, item.extra, item.externalId.split(':')[0] ?? 'unknown');
      const brand = ensureBrand(brands, identity);
      if (item.itemType === 'complaint') brand.complaintCount += 1;
      if (item.itemType === 'brand_reputation' && item.metricValue !== null) {
        brand.reputationScoreSum += item.metricValue;
        brand.reputationScoreCount += 1;
      }
      const grade = item.extra['grade'];
      if (typeof grade === 'string' && grade) brand.reputationGrades.add(grade);
    }
  }

  for (const signal of signals) {
    const matches = resolveConcepts(aliases, signalMatchText(signal), extractNcmCode(signal.extra));
    for (const match of matches) {
      const aggregate = ensureConcept(concepts, match);
      if (signal.source === 'fastmoss' && signal.signalKey.startsWith('video:')) {
        aggregate.videoSignalCount += 1;
        aggregate.totalVideoViews += nonNegative(signal.volume);
      }
      if (isShelfSource(signal.source)) {
        const stats = shelfStatsFor(aggregate, signal.source);
        stats.signalCount += 1;
        stats.signalVolume += nonNegative(signal.volume);
        aggregate.shelfSignalCount += 1;
        aggregate.shelfSignalVolume += nonNegative(signal.volume);
        aggregate.shelfSources.add(signal.source);
      }
      if (signal.source === 'reclame_aqui' && signal.signalType === 'complaint_theme') {
        aggregate.reclameThemeVolume += nonNegative(signal.volume ?? signal.score);
        const identity = brandIdentity(null, signal.extra, signal.signalKey.split(':')[0] ?? 'unknown');
        aggregate.reclameBrands.add(identity.key);
      }
    }

    if (signal.source === 'reclame_aqui') {
      const identity = brandIdentity(null, signal.extra, signal.signalKey.split(':')[0] ?? 'unknown');
      const brand = ensureBrand(brands, identity);
      if (signal.signalType === 'complaint_theme') brand.themeVolume += nonNegative(signal.volume ?? signal.score);
    }
  }

  const baseFactors: MarketFactorInput[] = [];
  for (const aggregate of concepts.values()) {
    if (aggregate.fastmossItemCount > 0 || aggregate.videoSignalCount > 0) {
      const multiListCount = aggregate.fastmossItemCount > 0 ? Math.max(1, aggregate.derivations.size) : 0;
      const rawValue =
        Math.log1p(aggregate.totalEstUnits) +
        0.5 * multiListCount +
        0.15 * Math.log1p(aggregate.totalVideoViews);
      addFactor(baseFactors, {
        entityType: 'concept',
        entityKey: aggregate.entityKey,
        entityLabel: aggregate.displayName,
        factorName: 'F_tiktok_velocity',
        snapshotDate,
        rawValue,
        sampleSize: aggregate.fastmossItemCount + aggregate.videoSignalCount,
        inputs: {
          formula: 'log1p(totalEstUnits) + 0.5 * multiListCount + 0.15 * log1p(totalVideoViews)',
          fastmossItemCount: aggregate.fastmossItemCount,
          totalEstUnits: round6(aggregate.totalEstUnits),
          totalEstGmvNotUsed: round6(aggregate.totalEstGmv),
          multiListCount,
          derivations: [...aggregate.derivations].sort(),
          videoSignalCount: aggregate.videoSignalCount,
          totalVideoViews: round6(aggregate.totalVideoViews),
        },
      });
    }

    if (
      aggregate.fastmossItemCount > 0 ||
      aggregate.videoSignalCount > 0 ||
      aggregate.shelfItemCount > 0 ||
      aggregate.shelfSignalCount > 0
    ) {
      const tiktokPresence = aggregate.fastmossItemCount + 0.5 * aggregate.videoSignalCount + aggregate.derivations.size;
      const tiktokIntensity = Math.log1p(tiktokPresence) + 0.1 * Math.log1p(aggregate.totalVideoViews);
      const shelfObservationCount = aggregate.shelfItemCount + 0.5 * aggregate.shelfSignalCount;
      const shelfCoverageKnown = aggregate.shelfSources.size > 0;
      const shelfSmoothingApplied = shelfObservationCount === 0;
      const smoothedShelfObservationCount = shelfObservationCount + (shelfSmoothingApplied ? 0.5 : 0);
      const shelfSaturation = aggregate.shelfSources.size + Math.log1p(smoothedShelfObservationCount);
      addFactor(baseFactors, {
        entityType: 'concept',
        entityKey: aggregate.entityKey,
        entityLabel: aggregate.displayName,
        factorName: 'F_cross_platform_gap',
        snapshotDate,
        rawValue: tiktokIntensity - shelfSaturation,
        sampleSize: aggregate.fastmossItemCount + aggregate.videoSignalCount + aggregate.shelfItemCount + aggregate.shelfSignalCount,
        inputs: {
          formula: 'tiktokIntensity - shelfSaturation; tiktokIntensity=log1p(fastmossItems+0.5*videoSignals+listCount)+0.1*log1p(videoViews); shelfSaturation=shelfSourceCount+log1p(shelfItems+0.5*shelfSignals)',
          tiktokPresence: round6(tiktokPresence),
          tiktokIntensity: round6(tiktokIntensity),
          shelfSaturation: round6(shelfSaturation),
          shelfSourceCount: aggregate.shelfSources.size,
          shelfItemCount: aggregate.shelfItemCount,
          shelfSignalCount: aggregate.shelfSignalCount,
          shelfSignalVolume: round6(aggregate.shelfSignalVolume),
          shelfSources: [...aggregate.shelfSources].sort(),
          shelfCoverageKnown,
          shelfSmoothingApplied,
          shelfSmoothingUnits: shelfSmoothingApplied ? 0.5 : 0,
          sourceBreakdown: sourceBreakdown(aggregate.shelfBySource),
        },
      });
    }

    if (aggregate.fastmossPriceCount > 0 && aggregate.benchmarkPriceCount > 0) {
      const fastmossAvgPriceBrl = aggregate.fastmossPriceSum / aggregate.fastmossPriceCount;
      const shelfBenchmarkAvgPriceBrl = aggregate.benchmarkPriceSum / aggregate.benchmarkPriceCount;
      addFactor(baseFactors, {
        entityType: 'concept',
        entityKey: aggregate.entityKey,
        entityLabel: aggregate.displayName,
        factorName: 'F_price_premium',
        snapshotDate,
        rawValue: fastmossAvgPriceBrl / shelfBenchmarkAvgPriceBrl,
        sampleSize: aggregate.fastmossPriceCount + aggregate.benchmarkPriceCount,
        inputs: {
          formula: 'fastmossAvgPriceBrl / shelfBenchmarkAvgPriceBrl',
          fastmossAvgPriceBrl: round6(fastmossAvgPriceBrl),
          fastmossPriceCount: aggregate.fastmossPriceCount,
          shelfBenchmarkAvgPriceBrl: round6(shelfBenchmarkAvgPriceBrl),
          shelfBenchmarkPriceCount: aggregate.benchmarkPriceCount,
          benchmarkSources: benchmarkBreakdown(aggregate.benchmarkPriceBySource),
          usdBrlPtaxSell: latestBcbFx(macroRows),
        },
      });
    }

    if (aggregate.anvisaItemCount > 0) {
      const statuses: Record<string, number> = {};
      for (const [status, count] of [...aggregate.anvisaStatuses.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        statuses[status] = count;
      }
      addFactor(baseFactors, {
        entityType: 'concept',
        entityKey: aggregate.entityKey,
        entityLabel: aggregate.displayName,
        factorName: 'F_anvisa_compliance_density',
        snapshotDate,
        rawValue: aggregate.anvisaItemCount,
        direction: -1,
        sampleSize: aggregate.anvisaItemCount,
        inputs: {
          formula: 'count(anvisa regulation items matching concept)',
          itemCount: aggregate.anvisaItemCount,
          activeRegistrationCount: aggregate.anvisaActiveCount,
          statuses,
        },
      });
    }

    if (aggregate.reclameComplaintCount > 0 || aggregate.reclameThemeVolume > 0) {
      addFactor(baseFactors, {
        entityType: 'concept',
        entityKey: aggregate.entityKey,
        entityLabel: aggregate.displayName,
        factorName: 'F_reclame_risk',
        snapshotDate,
        rawValue: Math.log1p(aggregate.reclameComplaintCount) + 0.5 * Math.log1p(aggregate.reclameThemeVolume),
        sampleSize: aggregate.reclameComplaintCount + Math.trunc(aggregate.reclameThemeVolume),
        direction: -1,
        inputs: {
          formula: 'log1p(complaintCount) + 0.5 * log1p(complaintThemeVolume); only emitted when Reclame Aqui observations exist',
          complaintCount: aggregate.reclameComplaintCount,
          complaintThemeVolume: round6(aggregate.reclameThemeVolume),
          brands: [...aggregate.reclameBrands].sort(),
        },
      });
    }
  }

  const ncmAliasesByConcept = new Map<string, { displayName: string; prefixes: Set<string> }>();
  for (const alias of aliases) {
    if (alias.matchRule !== 'ncm_prefix' || alias.entityType !== 'concept') continue;
    const prefix = normalizeName(alias.alias).replace(/\D/g, '');
    if (!prefix) continue;
    const entry = ncmAliasesByConcept.get(alias.entityKey) ?? { displayName: alias.displayName, prefixes: new Set<string>() };
    entry.prefixes.add(prefix);
    ncmAliasesByConcept.set(alias.entityKey, entry);
  }
  const comexByNcm = ncmSeries(macroRows);
  for (const [entityKey, info] of ncmAliasesByConcept) {
    const matchingSeries = [...comexByNcm.keys()]
      .filter(ncm => [...info.prefixes].some(prefix => ncm.startsWith(prefix)))
      .sort();
    if (!matchingSeries.length) continue;
    const periodTotals = new Map<string, number>();
    const seriesKeys: string[] = [];
    let pointCount = 0;
    for (const ncm of matchingSeries) {
      seriesKeys.push(`comex_import_usd_ncm_${ncm}`);
      const periods = comexByNcm.get(ncm);
      if (!periods) continue;
      for (const [period, value] of periods) {
        periodTotals.set(period, (periodTotals.get(period) ?? 0) + value);
        pointCount += 1;
      }
    }
    const periods = [...periodTotals.keys()].sort();
    const latestPeriod = periods.at(-1);
    const previousPeriod = latestPeriod ? shiftMonthKey(latestPeriod, -1) : undefined;
    if (!latestPeriod || !previousPeriod || !periodTotals.has(previousPeriod)) continue;
    const latestValue = periodTotals.get(latestPeriod) ?? 0;
    const previousValue = periodTotals.get(previousPeriod) ?? 0;
    if (previousValue <= 0) continue;
    addFactor(baseFactors, {
      entityType: 'concept',
      entityKey,
      entityLabel: info.displayName,
      factorName: 'F_import_supply_wave',
      snapshotDate,
      rawValue: ((latestValue - previousValue) / previousValue) * 100,
      sampleSize: pointCount,
      inputs: {
        formula: '((latest - prev) / prev) * 100 over monthly comex_stat FOB USD series',
        ncmPrefixes: [...info.prefixes].sort(),
        seriesKeys,
        latestPeriod,
        latestValueUsdFob: round6(latestValue),
        previousPeriod,
        previousValueUsdFob: round6(previousValue),
      },
    });
  }

  for (const brand of brands.values()) {
    const avgReputationScore = brand.reputationScoreCount > 0
      ? brand.reputationScoreSum / brand.reputationScoreCount
      : null;
    const reputationRisk = avgReputationScore === null
      ? 0
      : Math.max(0, 10 - Math.min(10, avgReputationScore)) / 10;
    addFactor(baseFactors, {
      entityType: 'brand',
      entityKey: brand.entityKey,
      entityLabel: brand.displayName,
      factorName: 'F_reclame_risk',
      snapshotDate,
      rawValue: Math.log1p(brand.complaintCount) + 0.5 * Math.log1p(brand.themeVolume) + reputationRisk,
      sampleSize: brand.complaintCount + Math.trunc(brand.themeVolume) + brand.reputationScoreCount,
      direction: -1,
      inputs: {
        formula: 'log1p(complaintCount) + 0.5 * log1p(themeVolume) + max(0, 10 - min(10, avgReputationScore)) / 10',
        complaintCount: brand.complaintCount,
        themeVolume: round6(brand.themeVolume),
        avgReputationScore: avgReputationScore === null ? null : round6(avgReputationScore),
        reputationRisk: round6(reputationRisk),
        reputationGrades: [...brand.reputationGrades].sort(),
      },
    });
  }

  interface GeoAggregate {
    uf: string;
    stateName: string;
    ibgeCode: string | null;
    statePopulation: number | null;
    stateIncome: number | null;
    municipalityCount: number;
    totalPopulation: number;
    incomeWeightedSum: number;
    incomePopulationWeight: number;
    municipalitiesWithIncome: number;
  }

  const geoByUf = new Map<string, GeoAggregate>();
  for (const row of geoRows) {
    if (!row.uf) continue;
    if (row.level === 'state') {
      const existing = geoByUf.get(row.uf);
      if (existing) {
        existing.stateName = row.name;
        existing.ibgeCode = row.ibgeCode;
        existing.statePopulation = row.population;
        existing.stateIncome = row.avgIncomeBrl;
      } else {
        geoByUf.set(row.uf, {
          uf: row.uf,
          stateName: row.name,
          ibgeCode: row.ibgeCode,
          statePopulation: row.population,
          stateIncome: row.avgIncomeBrl,
          municipalityCount: 0,
          totalPopulation: 0,
          incomeWeightedSum: 0,
          incomePopulationWeight: 0,
          municipalitiesWithIncome: 0,
        });
      }
    }
  }
  for (const row of geoRows) {
    if (!row.uf || row.level !== 'municipality') continue;
    const aggregate = geoByUf.get(row.uf) ?? {
      uf: row.uf,
      stateName: row.uf,
      ibgeCode: null,
      statePopulation: null,
      stateIncome: null,
      municipalityCount: 0,
      totalPopulation: 0,
      incomeWeightedSum: 0,
      incomePopulationWeight: 0,
      municipalitiesWithIncome: 0,
    };
    aggregate.municipalityCount += 1;
    aggregate.totalPopulation += nonNegative(row.population);
    if (row.population !== null && row.population > 0 && row.avgIncomeBrl !== null && row.avgIncomeBrl > 0) {
      aggregate.incomeWeightedSum += row.population * row.avgIncomeBrl;
      aggregate.incomePopulationWeight += row.population;
      aggregate.municipalitiesWithIncome += 1;
    }
    geoByUf.set(row.uf, aggregate);
  }

  for (const aggregate of [...geoByUf.values()].sort((a, b) => a.uf.localeCompare(b.uf))) {
    const weightedAvgIncomeBrl = aggregate.incomePopulationWeight > 0
      ? aggregate.incomeWeightedSum / aggregate.incomePopulationWeight
      : aggregate.stateIncome;
    const totalPopulation = aggregate.totalPopulation > 0 ? aggregate.totalPopulation : aggregate.statePopulation;
    if (weightedAvgIncomeBrl === null || weightedAvgIncomeBrl <= 0) continue;
    const geoInputs = {
      totalPopulation: totalPopulation ?? null,
      weightedAvgIncomeBrl: round6(weightedAvgIncomeBrl),
      municipalityCount: aggregate.municipalityCount,
      municipalitiesWithIncome: aggregate.municipalitiesWithIncome,
      incomePopulationWeight: round6(aggregate.incomePopulationWeight),
      ibgeCode: aggregate.ibgeCode,
      basis: aggregate.incomePopulationWeight > 0 ? 'municipality_population_weighted' : 'state_row_fallback',
    };
    addFactor(baseFactors, {
      entityType: 'region',
      entityKey: aggregate.uf,
      entityLabel: aggregate.stateName,
      factorName: 'F_geo_income_index',
      snapshotDate,
      rawValue: weightedAvgIncomeBrl,
      sampleSize: aggregate.municipalitiesWithIncome || (aggregate.stateIncome !== null ? 1 : 0),
      inputs: { ...geoInputs, formula: 'population-weighted average monthly income BRL' },
    });
    if (totalPopulation !== null && totalPopulation > 0) {
      addFactor(baseFactors, {
        entityType: 'region',
        entityKey: aggregate.uf,
        entityLabel: aggregate.stateName,
        factorName: 'F_geo_addressable_pool',
        snapshotDate,
        rawValue: Math.log10(totalPopulation * weightedAvgIncomeBrl),
        sampleSize: aggregate.municipalitiesWithIncome || 1,
        inputs: { ...geoInputs, formula: 'log10(totalPopulation * weightedAvgIncomeBrl)' },
      });
    }
  }

  for (const signal of signals) {
    if (signal.source !== 'fastmoss') continue;
    const entityType: FactorEntityType | null = signal.signalKey.startsWith('creator:')
      ? 'creator'
      : signal.signalKey.startsWith('shop:')
        ? 'shop'
        : null;
    if (!entityType) continue;
    const hasVolume = typeof signal.volume === 'number' && Number.isFinite(signal.volume);
    const hasScore = typeof signal.score === 'number' && Number.isFinite(signal.score);
    if (!hasVolume && !hasScore) continue;
    const volume = nonNegative(signal.volume);
    const score = nonNegative(signal.score);
    const signalBasis = hasVolume ? (hasScore ? 'volume_and_score' : 'volume_only') : 'score_only';
    addFactor(baseFactors, {
      entityType,
      entityKey: signal.signalKey,
      entityLabel: signal.title,
      factorName: entityType === 'creator' ? 'F_creator_efficiency' : 'F_shop_momentum',
      snapshotDate,
      rawValue: Math.log1p(volume) + 0.5 * Math.log1p(score),
      sampleSize: 1,
      inputs: {
        formula: 'log1p(volume) + 0.5 * log1p(score); rows with neither volume nor score are omitted',
        signalBasis,
        signalKey: signal.signalKey,
        signalSnapshotDate: signal.snapshotDate,
        volume: hasVolume ? round6(volume) : null,
        score: hasScore ? round6(score) : null,
        rank: numberOrNull(signal.extra['rank']),
        kind: nullableText(signal.extra['kind']),
      },
    });
  }

  const normalizedBase = normalizeCrossSection(baseFactors);
  const factorLookup = new Map<string, MarketFactorInput>();
  for (const row of normalizedBase) {
    factorLookup.set([row.entityType, row.entityKey, row.factorName, row.snapshotDate ?? snapshotDate].join('\u001f'), row);
  }

  const conceptKeys = new Map<string, string>();
  for (const row of normalizedBase) {
    if (row.entityType === 'concept' && !conceptKeys.has(row.entityKey)) conceptKeys.set(row.entityKey, row.entityLabel);
  }
  for (const [entityKey, info] of ncmAliasesByConcept) {
    if (!conceptKeys.has(entityKey) && baseFactors.some(row => row.entityType === 'concept' && row.entityKey === entityKey)) {
      conceptKeys.set(entityKey, info.displayName);
    }
  }

  const compositeFactors: MarketFactorInput[] = [];
  for (const [entityKey, entityLabel] of [...conceptKeys.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    let numerator = 0;
    let denominator = 0;
    let presentCount = 0;
    const breakdown: Record<string, unknown> = {};
    const missingFactors: string[] = [];
    for (const [factorName, weight] of Object.entries(COMPOSITE_WEIGHTS)) {
      const row = factorLookup.get(['concept', entityKey, factorName, snapshotDate].join('\u001f'));
      const zscore = row?.zscore;
      const present = typeof zscore === 'number' && Number.isFinite(zscore);
      if (present) {
        const contribution = weight * zscore;
        numerator += contribution;
        denominator += Math.abs(weight);
        if (weight !== 0) presentCount += 1;
        breakdown[factorName] = {
          present: true,
          informational: weight === 0,
          weight,
          zscore,
          contribution: round6(contribution),
          rawValue: row?.rawValue ?? null,
          rankPct: row?.rankPct ?? null,
        };
      } else {
        missingFactors.push(factorName);
        breakdown[factorName] = { present: false, informational: weight === 0, weight, zscore: null, contribution: 0 };
      }
    }
    if (denominator <= 0 || presentCount <= 0) continue;
    const confidenceTier = presentCount >= 3 ? 'high' : 'low';
    const shrinkageFactor = Math.min(1, presentCount / 3);
    compositeFactors.push({
      entityType: 'concept',
      entityKey,
      entityLabel,
      factorName: 'F_composite_opportunity',
      snapshotDate,
      rawValue: (numerator / denominator) * shrinkageFactor,
      sampleSize: presentCount,
      direction: 1,
      inputs: {
        formula: '(sum(weight_i * zscore_i) / sum(abs(weight_i) for present factors)) * min(1, presentFactorCount / 3)',
        weights: { ...COMPOSITE_WEIGHTS },
        numerator: round6(numerator),
        denominator: round6(denominator),
        presentFactorCount: presentCount,
        confidenceTier,
        shrinkageFactor,
        missingFactors,
        breakdown,
      },
    });
  }

  const normalizedComposite = normalizeCrossSection(compositeFactors);
  const allFactors = [...normalizedBase, ...normalizedComposite];
  const rowsUpserted = store.replaceFactorsForDate(snapshotDate, allFactors, computedAt);

  const byFactor: Record<string, number> = {};
  const byEntityType: Partial<Record<FactorEntityType, number>> = {};
  for (const row of allFactors) {
    byFactor[row.factorName] = (byFactor[row.factorName] ?? 0) + 1;
    byEntityType[row.entityType] = (byEntityType[row.entityType] ?? 0) + 1;
  }

  return {
    snapshotDate,
    computedAt,
    aliasesSeeded,
    rowsComputed: allFactors.length,
    rowsUpserted,
    byFactor,
    byEntityType,
    inputCoverage: {
      latestMarketItems: items.length,
      latestMarketSignals: signals.length,
      macroRows: macroRows.length,
      comexNcmSeries: comexByNcm.size,
      geoRows: geoRows.length,
      reclameAquiRecords:
        items.filter(item => item.source === 'reclame_aqui').length +
        signals.filter(signal => signal.source === 'reclame_aqui').length,
    },
  };
}
