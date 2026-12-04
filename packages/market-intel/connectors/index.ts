// Registry of all public market intelligence connectors.
// To add a new source, create packages/market-intel/connectors/<name>.ts and register it here.
import type { MarketConnector } from '../types.ts';
import { amazonBrConnector } from './amazon-br.ts';
import { anvisaConnector } from './anvisa.ts';
import { bcbMacroConnector } from './bcb.ts';
import { brasilApiCepConnector } from './brasilapi.ts';
import { buscapeConnector } from './buscape.ts';
import { comexStatConnector } from './comex-stat.ts';
import { fastmossConnector } from './fastmoss.ts';
import { googleTrendsBrConnector } from './google-trends.ts';
import { ibgeConnector } from './ibge.ts';
import { mercadoLivreConnector } from './mercadolivre.ts';
import { metaAdLibraryConnector } from './meta-ads.ts';
import { reclameAquiConnector } from './reclame-aqui.ts';
import { shopeeBrConnector } from './shopee-br.ts';
import { tiktokCreativeCenterConnector } from './tiktok-cc.ts';

export const CONNECTORS: readonly MarketConnector[] = [
  // Official Brazil government & open APIs
  ibgeConnector,
  brasilApiCepConnector,
  bcbMacroConnector,
  comexStatConnector,
  anvisaConnector,
  // E-commerce rankings & price benchmarks
  mercadoLivreConnector,
  amazonBrConnector,
  buscapeConnector,
  shopeeBrConnector,
  // TikTok, trends & ad libraries
  fastmossConnector,
  googleTrendsBrConnector,
  tiktokCreativeCenterConnector,
  metaAdLibraryConnector,
  // Consumer sentiment
  reclameAquiConnector,
];

export function getConnector(id: string): MarketConnector | undefined {
  return CONNECTORS.find(c => c.id === id);
}

export function selectConnectors(ids?: string[], connectors: readonly MarketConnector[] = CONNECTORS): MarketConnector[] {
  if (!ids || ids.length === 0) return connectors.filter(c => c.defaultEnabled);
  const wanted = new Set(ids.map(s => s.trim()).filter(Boolean));
  const missing = [...wanted].filter(id => !connectors.some(c => c.id === id));
  if (missing.length) throw new Error(`unknown_connectors:${missing.join(',')}`);
  return connectors.filter(c => wanted.has(c.id));
}
