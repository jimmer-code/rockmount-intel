// FastMoss Brazil public-web connector.
// Implements the signed same-origin API shape used by FastMoss's public frontend without solving or bypassing CAPTCHA.
import { createHash, randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ConnectorContext,
  ConnectorOutput,
  HttpClient,
  MarketConnector,
  MarketItemInput,
  MarketSignalInput,
} from '../types.ts';

const BASE_URL = 'https://www.fastmoss.com';
const REGION = 'BR';
const LANG = 'PT_BR';
const SOURCE = 'pc';
const SIGN_SALT = 'LAA6edGHBkcc3eTiOIRfg89bu9ODA6PB';
const SUCCESS_CODE = 200;

export interface FastmossCredentials {
  cookie?: string;
  token?: string;
  account?: string;
  password?: string;
  source: 'env' | 'file';
  filePath?: string;
}

type Primitive = string | number | boolean;
type Query = Record<string, Primitive | undefined>;
type AuthState = { cookie?: string; token?: string; mode: 'cookie' | 'token' | 'password' };

interface FastmossEnvelope {
  code?: number | string;
  msg?: string;
  data?: unknown;
  [key: string]: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) out[key] = value;
  }
  return out;
}

function pickCredentials(values: Record<string, string | undefined>, source: 'env' | 'file', filePath?: string): FastmossCredentials | null {
  const cookie = values['FASTMOSS_COOKIE']?.trim();
  const token = values['FASTMOSS_TOKEN']?.trim();
  const account = values['FASTMOSS_ACCOUNT']?.trim();
  const password = values['FASTMOSS_PASSWORD'];
  if (cookie) return { cookie, source, ...(filePath ? { filePath } : {}) };
  if (token) return { token, source, ...(filePath ? { filePath } : {}) };
  if (account && password) return { account, password, source, ...(filePath ? { filePath } : {}) };
  return null;
}

export function loadFastmossEnv(env: NodeJS.ProcessEnv = process.env): FastmossCredentials | null {
  const fromEnv = pickCredentials(env, 'env');
  if (fromEnv) return fromEnv;
  const filePath = env['RM_FASTMOSS_ENV'] || path.join(env['RM_SECRETS_DIR'] || path.join(os.homedir(), '.rockmount', 'credentials'), 'fastmoss.env');
  if (!existsSync(filePath)) return null;
  try {
    return pickCredentials(parseDotEnv(readFileSync(filePath, 'utf8')), 'file', filePath);
  } catch {
    return null;
  }
}

function phpUrlencode(value: Primitive): string {
  return encodeURIComponent(String(value))
    .replace(/[!'()*~]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
}

function cleanParams(params: Query): Record<string, Primitive> {
  const out: Record<string, Primitive> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') out[key] = value;
  }
  return out;
}

function sortedQuery(params: Record<string, Primitive>): string {
  return Object.keys(params)
    .sort()
    .map(key => `${phpUrlencode(key)}=${phpUrlencode(params[key] as Primitive)}`)
    .join('&');
}

function shaUnsignedRight(x: number, bits: number): number {
  return (x >>> 0) >>> bits;
}

class FastmossApiSign {
  private entropy = 12648430;
  private seq = 0;

  gen(url: string, options: Record<string, unknown> = {}): string {
    this.entropy = 12648430;
    this.seq = 1;
    const seed = this.strToSeed('asjdajgo3it4398t98a');
    const normalized = this.normalizeOptions(options);
    const bytes = this.pseudoHash(url, normalized, seed);
    let out = '';
    for (const b of bytes) out += (b % 36).toString(36);
    out = out.substring(0, 96);
    const chunks = this.chunks();
    const offset = (255 & seed) % chunks.length;
    return (out + chunks.slice(offset).concat(chunks.slice(0, offset)).join('')).substring(0, 64);
  }

  private normalizeOptions(options: Record<string, unknown>): string {
    return Object.keys(options)
      .sort()
      .map(key => `${key}=${String(options[key])}`)
      .join('&');
  }

  private chunks(): string[] {
    return ['3bq8z5f4e1', '1k9x0r7m6j', '4m1s7r2b9o', '2p9d5y1u7g', '7t0q3v6n8y', '5f2c8h6k1z', '0n4v7t3c8s', '3wq1l9p0a2'];
  }

  private table(x: number): number {
    x >>>= 0;
    return ((73 * x) ^ (x << 1) ^ shaUnsignedRight(x, 3) ^ 90) & 255;
  }

  private decoyE(x: number): number {
    let n = x >>> 0;
    for (let i = 0; i < 3; i++) {
      n = (((Math.imul(n, 1664525) + 1013904223) >>> 0) ^ shaUnsignedRight(n, 7)) >>> 0;
    }
    this.seq = (this.seq ^ (255 & n)) >>> 0;
    return n;
  }

  private decoyM(values: number[]): number {
    if (!values.length) return 13;
    let out = 0;
    for (let i = 0; i < values.length; i++) out = ((out ^ (values[i] ?? 0)) + 7 * i) & 255;
    return out;
  }

  private q17(x: number): number {
    let n = x >>> 0;
    for (let i = 0; i < 3; i++) n = (((n << 5) | shaUnsignedRight(n, 3)) >>> 0) ^ (97 * i);
    return n >>> 0;
  }

  private bump(step = 1): number {
    this.seq += step;
    if ((this.seq & 7) === 3) this.entropy = ((this.entropy << 1) ^ 4660) >>> 0;
    return this.seq;
  }

  private parseProto(text: string): void {
    let cursor = 0;
    let firstLength = 0;
    while (cursor < text.length) {
      const slot = text.charCodeAt(cursor) % 5;
      cursor++;
      const len = (text.charCodeAt(cursor) || 0) % 7;
      cursor++;
      const value = text.substring(cursor, cursor + len);
      if (slot === 0) firstLength = value.length;
      cursor += len;
    }
    this.entropy = (this.entropy ^ firstLength) >>> 0;
  }

  private utf8(text: string): number[] {
    return Array.from(new TextEncoder().encode(text));
  }

  private mixer(text: string, options: string, seed: number): number[] {
    const textBytes = this.utf8(text);
    const optionBytes = this.utf8(options);
    const textLen = textBytes.length;
    const optionLen = optionBytes.length;
    const maxLen = Math.max(textLen, optionLen) || 1;
    const out: number[] = [];
    for (let i = 0; i < maxLen; i++) {
      let value =
        ((31 * (textLen > 0 ? (textBytes[i % textLen] ?? 0) : 0)) ^
          (17 * (optionLen > 0 ? (optionBytes[i % optionLen] ?? 0) : 0)) ^
          ((seed >> ((i % 5) + 1)) & 255)) &
        255;
      value = ((value = ((value << 3) | (value >> 5)) ^ ((7 * i) & 255)) + ((this.table(i) ^ this.decoyE(seed + i)) & 255)) & 255;
      if (i % 6 === 0) this.bump(i);
      out.push(value);
    }
    return out;
  }

  private pseudoHash(text: string, options: string, seed: number): number[] {
    const mixed = this.mixer(text, options, seed);
    const len = mixed.length;
    let hash = 2166136261;
    for (let i = 0; i < len; i++) {
      // The browser's generic __SIG__ implementation intentionally uses ordinary JS multiplication here (not Math.imul).
      hash = ((hash ^ (mixed[i] ?? 0)) * 16777619) & 4294967295;
      if (i % 7 === 0) this.parseProto(String.fromCharCode(mixed[i % len] ?? 0));
    }
    let left = 0;
    let right = 0;
    for (let i = 0; i < len; i += 2) {
      left = ((left << 5) ^ (mixed[i] ?? 0)) >>> 0;
      right = ((right << 3) ^ (i + 1 < len ? (mixed[i + 1] ?? 0) : 0)) >>> 0;
    }
    const combined = (left ^ right ^ this.q17(left)) >>> 0;
    const out = new Array<number>(64);
    for (let i = 0; i < 64; i++) {
      let value = (255 & shaUnsignedRight(combined, i % 32)) ^ (mixed[i % len] || 0) ^ this.table((i + seed) & 255);
      value = ((value = ((value << ((i % 5) + 1)) | shaUnsignedRight(value, 8 - ((i % 5) + 1))) & 255) + this.decoyM([value, i, 255 & seed])) & 255;
      out[i] = value;
    }
    for (let i = 0; i < out.length; i++) {
      out[i] = (out[i] ?? 0) ^ (255 & shaUnsignedRight(this.entropy, i % 8));
      out[i] = ((out[i] ?? 0) + ((131 * i) & 255)) & 255;
    }
    return out;
  }

  private strToSeed(text: string): number {
    let seed = 0;
    for (const byte of this.utf8(text)) seed = (Math.imul(seed, 31) + byte) >>> 0;
    if (seed & 2147483648) seed -= 4294967296;
    return seed;
  }
}

const signer = new FastmossApiSign();

function encryptFmSign(params: Record<string, Primitive>, bodyString: string): string {
  const input = Object.keys(params)
    .sort()
    .map(key => `${key}${params[key]}${SIGN_SALT}`)
    .join('') + bodyString;
  const hex = createHash('md5').update(input).digest('hex');
  let mixed = '';
  let left = 0;
  let right = hex.length - 1;
  while (left < hex.length && left < right) {
    mixed += (parseInt(hex[left] ?? '0', 16) ^ parseInt(hex[right] ?? '0', 16)).toString(16);
    left++;
    right--;
  }
  return mixed + hex.substring(left);
}

function withSignedParams(pathname: string, params: Query, bodyString: string, nowSeconds: number): { url: string; fmSign: string; fmSig: string } {
  const signedParams = cleanParams({
    ...params,
    _time: nowSeconds,
    cnonce: randomInt(10_000_000, 100_000_000),
  });
  const query = sortedQuery(signedParams);
  const signUrl = query ? `${pathname}?${query}` : pathname;
  return {
    url: `${BASE_URL}${signUrl}`,
    fmSign: encryptFmSign(signedParams, bodyString),
    fmSig: signer.gen(signUrl, { source: SOURCE }),
  };
}

function firstArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return [];
  for (const key of ['list', 'rank_list', 'product_list', 'author_list', 'video_list', 'shop_list', 'items', 'data', 'rows', 'rank', 'records']) {
    const nested = value[key];
    if (Array.isArray(nested)) return nested.filter(isRecord);
  }
  return [];
}

function parseLocalizedNumber(text: string, compact: boolean): number | null {
  let cleaned = text.trim().replace(/\s/g, '');
  if (!cleaned) return null;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    else cleaned = cleaned.replace(/,/g, '');
  } else if (lastComma !== -1) {
    const decimals = cleaned.length - lastComma - 1;
    cleaned = compact || (decimals > 0 && decimals < 3) ? cleaned.replace(',', '.') : cleaned.replace(/,/g, '');
  } else if (lastDot !== -1) {
    const decimals = cleaned.length - lastDot - 1;
    if (!compact && decimals === 3) cleaned = cleaned.replace(/\./g, '');
  }
  const parsed = Number(cleaned);
  return cleaned && Number.isFinite(parsed) ? parsed : null;
}

function parseCompactNumber(value: string): number | null {
  const match = value.trim().match(/^(-?[\d.,]+)\s*(milh(?:ões|oes|ão|ao)?|mi|mil|k|m)?\s*$/i);
  if (!match) return null;
  const numeric = parseLocalizedNumber(match[1] ?? '', !!match[2]);
  if (numeric === null) return null;
  const suffix = (match[2] ?? '').toLowerCase();
  if (/^(milh(?:ões|oes|ão|ao)?|mi)$/.test(suffix)) return numeric * 1_000_000;
  if (suffix === 'mil' || suffix === 'k') return numeric * 1_000;
  if (suffix === 'm') return numeric * 1_000_000;
  return numeric;
}

function numberValue(row: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const parsed = parseCompactNumber(value);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}


function moneyValue(row: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    if (typeof value !== 'string' || !value.trim()) continue;
    let cleaned = value.trim().replace(/[A-Za-z$€£\s]/g, '');
    if (!cleaned) continue;
    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');
    if (lastComma !== -1 && lastDot !== -1) {
      if (lastComma > lastDot) cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      else cleaned = cleaned.replace(/,/g, '');
    } else if (lastComma !== -1) {
      const decimals = cleaned.length - lastComma - 1;
      cleaned = decimals > 0 && decimals <= 2 ? cleaned.replace(',', '.') : cleaned.replace(/,/g, '');
    }
    cleaned = cleaned.replace(/[^0-9.\-]/g, '');
    const parsed = Number(cleaned);
    if (cleaned && Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function stringValue(row: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return null;
}

function categoryValue(row: Record<string, unknown>): string | null {
  const value = row['category_name'] ?? row['category'] ?? row['categoryName'];
  if (Array.isArray(value)) return value.filter(v => typeof v === 'string').join(' / ') || null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function scanToken(value: unknown, depth = 0): string | null {
  if (depth > 4 || !isRecord(value)) return null;
  for (const [key, nested] of Object.entries(value)) {
    if (/token|fd_tk|access/i.test(key) && typeof nested === 'string' && nested.length > 8) return nested;
  }
  for (const nested of Object.values(value)) {
    if (isRecord(nested)) {
      const found = scanToken(nested, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function extractCookie(headers: Record<string, string>): string | undefined {
  const setCookie = headers['set-cookie'];
  if (!setCookie) return undefined;
  return setCookie
    .split(/,(?=[^;,\s]+=)/)
    .map(part => part.split(';')[0]?.trim())
    .filter((part): part is string => !!part && part.includes('='))
    .join('; ') || undefined;
}

function isCaptchaLike(text: string): boolean {
  return /captcha|slider|turnstile|cf-chl|human verification|verify to continue|EO_Bot_Ssid|__tst_status|MSG_SAFE_0001/i.test(text);
}

function blocked(reason: string, httpStatus?: number, meta?: Record<string, unknown>): ConnectorOutput {
  return { status: 'blocked', reason, ...(httpStatus ? { httpStatus } : {}), ...(meta ? { meta } : {}) };
}

async function requestApi(
  http: HttpClient,
  method: 'GET' | 'POST',
  pathname: string,
  params: Query,
  auth: AuthState,
  body?: Record<string, unknown>,
  refererPath = '/pt/e-commerce/saleslist',
): Promise<{ status: number; envelope: FastmossEnvelope | null; text: string; headers: Record<string, string> }> {
  const bodyString = body ? JSON.stringify(body) : '';
  const signed = withSignedParams(pathname, params, bodyString, Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    region: REGION,
    lang: LANG,
    source: SOURCE,
    'fm-sign': signed.fmSign,
    'fm-sig': signed.fmSig,
    referer: `${BASE_URL}${refererPath}`,
  };
  if (body) {
    headers['content-type'] = 'application/json';
    headers.origin = BASE_URL;
  }
  const cookie = auth.cookie ?? (auth.token ? `fd_tk=${auth.token}` : undefined);
  if (cookie) headers.cookie = cookie;
  const res = await http.request(signed.url, {
    method,
    headers,
    ...(body ? { body: bodyString } : {}),
    timeoutMs: 15_000,
    maxRetries: 0,
  });
  let envelope: FastmossEnvelope | null = null;
  try {
    const parsed = JSON.parse(res.text) as unknown;
    if (isRecord(parsed)) envelope = parsed as FastmossEnvelope;
  } catch {
    envelope = null;
  }
  return { status: res.status, envelope, text: res.text, headers: res.headers };
}

function dateDaysBefore(snapshotDate: string, days: number): string {
  const date = new Date(`${snapshotDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return snapshotDate;
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function previousDate(snapshotDate: string): string {
  return dateDaysBefore(snapshotDate, 1);
}

function mapProduct(row: Record<string, unknown>, index: number, snapshotDate: string, derivation = 'sale_rank'): MarketItemInput | null {
  const id = stringValue(row, ['product_id', 'productId', 'goods_id', 'id']);
  const title = stringValue(row, ['title', 'product_title', 'name']);
  if (!id || !title) return null;
  const shop = isRecord(row['shop_info']) ? row['shop_info'] : undefined;
  const sales = numberValue(row, ['sold_count', 'sold_count_show', 'sale_count', 'units_sold']);
  const gmv = numberValue(row, ['sale_amount', 'sale_amount_show', 'gmv', 'sale_amount_value']);
  return {
    source: 'fastmoss',
    itemType: 'product',
    externalId: id,
    snapshotDate,
    title,
    category: categoryValue(row),
    brand: stringValue(row, ['brand', 'brand_name']) ?? (shop ? stringValue(shop, ['name']) : null),
    url: `${BASE_URL}/pt/e-commerce/detail/${encodeURIComponent(id)}`,
    region: REGION,
    rank: index + 1,
    priceBrl: moneyValue(row, ['real_price', 'price', 'price_brl', 'min_price']),
    metricValue: sales ?? gmv,
    metricUnit: sales !== null ? 'est_units' : (gmv !== null ? 'est_gmv' : null),
    statusLabel: stringValue(row, ['status', 'status_label']),
    extra: {
      derivation,
      fastmossRegion: stringValue(row, ['region']) ?? REGION,
      soldCountShow: stringValue(row, ['sold_count_show']),
      saleAmountShow: stringValue(row, ['sale_amount_show']),
      totalSoldCountShow: stringValue(row, ['total_sold_count_show']),
      totalSaleAmountShow: stringValue(row, ['total_sale_amount_show']),
      commissionRate: stringValue(row, ['commission_rate']),
      shopName: shop ? stringValue(shop, ['name']) : null,
      rawMetricGuess: { sales, gmv },
    },
  };
}


function mapVideoProduct(row: Record<string, unknown>, index: number, snapshotDate: string): MarketItemInput | null {
  const product = row['product_info'];
  if (!isRecord(product)) return null;
  const id = stringValue(product, ['product_id', 'productId', 'goods_id', 'id']);
  const title = stringValue(product, ['title', 'product_title', 'name']);
  if (!id || !title) return null;
  const sales = numberValue(product, ['sold_count', 'sale_count', 'units_sold']);
  const gmv = numberValue(product, ['sale_amount', 'gmv']);
  return {
    source: 'fastmoss',
    itemType: 'product',
    externalId: id,
    snapshotDate,
    title,
    category: categoryValue(product),
    url: `${BASE_URL}/pt/e-commerce/detail/${encodeURIComponent(id)}`,
    region: REGION,
    rank: index + 1,
    priceBrl: moneyValue(product, ['price', 'real_price', 'price_brl']),
    metricValue: sales ?? gmv,
    metricUnit: sales !== null ? 'est_units' : (gmv !== null ? 'est_gmv' : null),
    extra: {
      fastmossRegion: REGION,
      derivation: 'rising_video_product_info',
      videoId: stringValue(row, ['video_id', 'aweme_id', 'id']),
      currency: stringValue(product, ['currency']),
      soldCountShow: stringValue(product, ['sold_count_show']),
      saleAmountShow: stringValue(product, ['sale_amount_show']),
    },
  };
}

function mapVideoSignal(row: Record<string, unknown>, index: number, snapshotDate: string): MarketSignalInput | null {
  const id = stringValue(row, ['video_id', 'videoId', 'aweme_id', 'id']) ?? `video-${index + 1}`;
  const productInfo = isRecord(row['product_info']) ? row['product_info'] : null;
  const fallbackProductTitle = productInfo ? stringValue(productInfo, ['title', 'product_name', 'name']) : null;
  const title =
    stringValue(row, ['video_desc', 'title', 'desc', 'description', 'video_title'])
    ?? fallbackProductTitle
    ?? `TikTok 视频 #${id.slice(-6)}`;
  const plays = numberValue(row, ['play_count', 'play_count_show', 'plays', 'view_count']);
  const likes = numberValue(row, ['digg_count', 'like_count', 'digg_count_show']);
  const urlId = stringValue(row, ['video_id', 'aweme_id', 'id']);
  return {
    source: 'fastmoss',
    signalType: 'top_ad_hook',
    signalKey: `video:${id}`,
    snapshotDate,
    title,
    category: categoryValue(row),
    region: REGION,
    score: numberValue(row, ['score', 'hot_score', 'rank_score']),
    volume: plays ?? likes,
    url: urlId ? `${BASE_URL}/pt/media-source/videoDetail/${encodeURIComponent(urlId)}` : null,
    summary: stringValue(row, ['summary', 'hook', 'desc']),
    extra: {
      kind: 'rising_video',
      rank: index + 1,
      playCountShow: stringValue(row, ['play_count_show']),
      diggCountShow: stringValue(row, ['digg_count_show']),
      commentCountShow: stringValue(row, ['comment_count_show']),
      shareCountShow: stringValue(row, ['share_count_show']),
    },
  };
}

function mapCreatorSignal(row: Record<string, unknown>, index: number, snapshotDate: string): MarketSignalInput | null {
  const id = stringValue(row, ['author_id', 'creator_id', 'uid', 'id']) ?? `creator-${index + 1}`;
  const title = stringValue(row, ['nickname', 'author_name', 'name', 'title']) ?? `FastMoss Brazil creator ${index + 1}`;
  const sales = numberValue(row, ['last_sold_count', 'last_sold_count_show', 'sold_count', 'sold_count_show', 'sale_count', 'd28_sold_count']);
  const followers = numberValue(row, ['follower_count', 'follower_count_show', 'fans_count']);
  const uniqueId = stringValue(row, ['unique_id', 'uniqueId']);
  const handle = uniqueId ? (uniqueId.startsWith('@') ? uniqueId : `@${uniqueId}`) : null;
  return {
    source: 'fastmoss',
    signalType: 'top_ad_hook',
    signalKey: `creator:${id}`,
    snapshotDate,
    title,
    category: categoryValue(row),
    region: REGION,
    score: numberValue(row, ['score', 'gmv', 'sale_amount', 'sale_amount_show', 'd28_sale_amount', 'd28_sale_amount_show']),
    volume: sales,
    url: `${BASE_URL}/pt/influencer/detail/${encodeURIComponent(id)}`,
    summary: 'FastMoss Brazil commerce creator ranking entry',
    extra: {
      kind: 'top_creator',
      rank: index + 1,
      followers,
      handle,
      followerCountShow: stringValue(row, ['follower_count_show']),
      soldCountShow: stringValue(row, ['last_sold_count_show', 'sold_count_show']),
      saleAmountShow: stringValue(row, ['sale_amount_show', 'd28_sale_amount_show']),
      uniqueId,
    },
  };
}

function mapShopSignal(row: Record<string, unknown>, index: number, snapshotDate: string, derivation: string): MarketSignalInput | null {
  const shop = isRecord(row['shop_info']) ? row['shop_info'] : row;
  const id = stringValue(shop, ['seller_id', 'shop_id', 'id']) ?? `shop-${index + 1}`;
  const title = stringValue(shop, ['name', 'shop_name', 'title']) ?? `FastMoss Brazil shop ${index + 1}`;
  const sales = numberValue(row, ['last_sold_count', 'sold_count', 'sale_count']) ?? numberValue(shop, ['sold_count', 'sale_count']);
  const gmv = numberValue(row, ['last_sale_amount', 'sale_amount', 'gmv']) ?? numberValue(shop, ['sale_amount', 'gmv']);
  const categoryList = shop['category_list'];
  const category = Array.isArray(categoryList)
    ? categoryList.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(' / ') || null
    : categoryValue(shop);
  return {
    source: 'fastmoss',
    signalType: 'top_ad_hook',
    signalKey: `shop:${id}`,
    snapshotDate,
    title,
    category,
    region: stringValue(shop, ['region']) ?? REGION,
    score: gmv,
    volume: sales ?? numberValue(row, ['day7_product_count', 'product_count']),
    url: `${BASE_URL}/pt/shop-marketing/detail/${encodeURIComponent(id)}`,
    summary: 'FastMoss Brazil shop ranking/search entry',
    extra: {
      kind: 'top_shop',
      derivation,
      rank: index + 1,
      shopType: stringValue(row, ['shop_type']) ?? stringValue(shop, ['shop_type']),
      soldCountShow: stringValue(row, ['last_sold_count_show', 'sold_count_show']) ?? stringValue(shop, ['sold_count_show']),
      saleAmountShow: stringValue(row, ['last_sale_amount_show', 'sale_amount_show']) ?? stringValue(shop, ['sale_amount_show']),
      productCountShow: stringValue(row, ['day7_product_count_show', 'product_count_show']),
      isFullyManagedShop: stringValue(shop, ['is_sshop']),
    },
  };
}

function fastmossDf(): string {
  // The public creator-search page derives df with btoa('fs_' + window.location.origin + '_ps').
  return Buffer.from(`fs_${BASE_URL}_ps`, 'utf8').toString('base64');
}

function dedupeSignals(rows: MarketSignalInput[]): MarketSignalInput[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    if (seen.has(row.signalKey)) return false;
    seen.add(row.signalKey);
    return true;
  });
}

function resultMeta(loginMode: string, statuses: Record<string, number | string>): Record<string, unknown> {
  return { region: REGION, authMode: loginMode, endpointStatuses: statuses, signedPublicWebApi: true };
}

// Local session service (apps/fastmoss-session): re-verifies the session in a
// real browser with a vision solver when the WAF starts issuing MSG_SAFE_0001,
// then refreshes FASTMOSS_COOKIE. Disabled via FASTMOSS_SESSION_DISABLE=1.
const SESSION_SERVICE_URL = 'http://127.0.0.1:8737';

async function ensureViaSessionService(ctx: ConnectorContext): Promise<'verified' | 'unavailable' | string> {
  if ((process.env['FASTMOSS_SESSION_DISABLE'] ?? '') === '1') return 'unavailable';
  const base = (process.env['FASTMOSS_SESSION_URL'] || SESSION_SERVICE_URL).replace(/\/+$/, '');
  try {
    const health = await ctx.http.request(`${base}/health`, { method: 'GET', timeoutMs: 3_000, maxRetries: 0 });
    if (health.status !== 200) return 'unavailable';
  } catch {
    return 'unavailable';
  }
  try {
    const res = await ctx.http.request(`${base}/ensure`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      timeoutMs: 240_000,
      maxRetries: 0,
    });
    const parsed = JSON.parse(res.text) as { status?: string; reason?: string };
    return parsed.status === 'verified' ? 'verified' : `failed:${(parsed.reason ?? 'unknown').slice(0, 80)}`;
  } catch (error) {
    return `failed:${error instanceof Error ? error.name : 'network'}`;
  }
}

function captchaBlocked(out: ConnectorOutput): boolean {
  if (out.status === 'blocked' && /captcha/i.test(out.reason ?? '')) return true;
  const eps = out.meta?.['captchaOrWafEndpoints'];
  return Array.isArray(eps) && eps.length > 0;
}

export const fastmossConnector: MarketConnector = {
  id: 'fastmoss',
  label: 'FastMoss Brazil',
  tier: 'public_web',
  defaultEnabled: true,
  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    try {
      let credentials = loadFastmossEnv();
      if (!credentials) return blocked('fastmoss_credentials_missing');

      let out = await collectOnce(ctx, credentials);
      if (captchaBlocked(out)) {
        const ensured = await ensureViaSessionService(ctx);
        if (ensured === 'verified') {
          const refreshed = loadFastmossEnv();
          out = await collectOnce(ctx, refreshed ?? credentials);
          out.meta = { ...(out.meta ?? {}), sessionServiceEnsure: 'verified', captchaBypassAttempted: true };
        } else {
          out.meta = { ...(out.meta ?? {}), sessionServiceEnsure: ensured };
        }
      }
      return out;
    } catch (error) {
      return blocked('fastmoss_connector_exception', undefined, { error: error instanceof Error ? error.name : 'unknown' });
    }
  },
};

async function collectOnce(ctx: ConnectorContext, credentials: FastmossCredentials): Promise<ConnectorOutput> {
    try {
      let auth: AuthState;
      if (credentials.cookie) auth = { cookie: credentials.cookie, mode: 'cookie' };
      else if (credentials.token) auth = { token: credentials.token, mode: 'token' };
      else {
        const account = credentials.account ?? '';
        const password = credentials.password ?? '';
        const isEmail = account.includes('@');
        const loginBody: Record<string, unknown> = {
          ...(isEmail ? { email: account } : {}),
          account,
          password,
          action: 1,
          source: '1',
          // FastMoss login types: 3 = international email/password, 5 = numeric UID/password.
          type: isEmail ? '3' : '5',
        };
        const login = await requestApi(ctx.http, 'POST', '/api/user/login', {}, { mode: 'password' }, loginBody);
        if (isCaptchaLike(login.text)) {
          return blocked('fastmoss_login_captcha_required', login.status, {
            hint: 'Log in once in browser and set FASTMOSS_COOKIE in ~/.rockmount/credentials/fastmoss.env',
          });
        }
        if (login.status === 401 || login.status === 403) {
          return blocked('fastmoss_login_http_blocked', login.status);
        }
        if (!login.envelope || login.envelope.code !== SUCCESS_CODE) {
          const msg = login.envelope?.msg ?? 'login_failed';
          if (isCaptchaLike(msg) || login.envelope?.code === 'MSG_SAFE_0001') {
            return blocked('fastmoss_login_captcha_required', login.status, {
              hint: 'Log in once in browser and set FASTMOSS_COOKIE in ~/.rockmount/credentials/fastmoss.env',
            });
          }
          return blocked('fastmoss_login_failed', login.status, { businessCode: login.envelope?.code ?? null });
        }
        const token = scanToken(login.envelope.data) ?? scanToken(login.envelope);
        const cookie = extractCookie(login.headers);
        auth = cookie ? { cookie, mode: 'password' } : token ? { token, mode: 'password' } : { mode: 'password' };
      }

      const limit = Math.max(1, Math.min(50, ctx.limit));
      const rankedParams: Query = {
        page: 1,
        pagesize: limit,
        order: '1,2',
        date_type: 1,
        date_value: previousDate(ctx.snapshotDate),
        region: REGION,
      };
      // Evidence: /pt/media-source/top-ai-videos calls /api/video/V2/aiVideoRank with rank_type=2 and date_value.
      const videoParams: Query = {
        page: 1,
        pagesize: Math.min(limit, 24),
        rank_type: '2',
        date_value: previousDate(ctx.snapshotDate),
        region: REGION,
      };
      // Evidence: /pt/influencer/search calls /api/author/search with last_date_type=28, shop_window=1, is_shop=0 and df.
      const authorSearchParams: Query = {
        page: 1,
        pagesize: limit,
        last_date_type: '28',
        shop_window: 1,
        is_shop: 0,
        order: '12,2',
        df: fastmossDf(),
        region: REGION,
      };
      // Evidence: /pt/shop-marketing/search calls /api/shop/v3/search without date filters.
      const shopSearchParams: Query = { page: 1, pagesize: limit, order: '1,2', region: REGION };
      const newProductParams: Query = {
        page: 1,
        pagesize: limit,
        order: '1,2',
        start_date: dateDaysBefore(ctx.snapshotDate, 7),
        end_date: previousDate(ctx.snapshotDate),
        region: REGION,
      };

      const endpointStatuses: Record<string, number | string> = {};
      type ApiResponse = Awaited<ReturnType<typeof requestApi>>;
      const responsesByKey = new Map<string, ApiResponse>();
      async function fetchKey(key: string, pathname: string, params: Query, refererPath: string) {
        const res = await requestApi(ctx.http, 'GET', pathname, params, auth, undefined, refererPath);
        endpointStatuses[pathname] = res.envelope?.code ?? res.status;
        responsesByKey.set(key, res);
        return res;
      }

      // Keep requests sequential like the browser page flow; parallel bursts are more likely to be classified as unsafe traffic.
      const videosRes = await fetchKey('aiVideoRank', '/api/video/V2/aiVideoRank', videoParams, '/pt/media-source/top-ai-videos');
      const hotGoodsVideosRes = await fetchKey('hotGoodsVideos', '/api/video/hotGoodsVideoGroupByProduct', rankedParams, '/pt/e-commerce/saleslist');
      const creatorsRes = await fetchKey('ecommerceRank', '/api/ecommerce/rank', rankedParams, '/pt/influencer/tiktok/commerceTop');
      const authorSearchRes = await fetchKey('authorSearch', '/api/author/search', authorSearchParams, '/pt/influencer/search');
      const shopSearchRes = await fetchKey('shopSearch', '/api/shop/v3/search', shopSearchParams, '/pt/shop-marketing/search');
      const shopRankRes = await fetchKey('shopRank', '/api/shop/v3/shopList', rankedParams, '/pt/shop-marketing/tiktok');
      const productsRes = await fetchKey('saleRank', '/api/goods/saleRank', rankedParams, '/pt/e-commerce/saleslist');
      const newProductsRes = await fetchKey('newProduct', '/api/goods/newProduct', newProductParams, '/pt/e-commerce/saleslist');
      const popProductsRes = await fetchKey('popRank', '/api/goods/popRank', rankedParams, '/pt/e-commerce/saleslist');

      const responses = [...responsesByKey.values()];
      if (responses.every(r => isCaptchaLike(r.text))) {
        return blocked('fastmoss_data_captcha_or_waf', responses.find(r => isCaptchaLike(r.text))?.status, resultMeta(auth.mode, endpointStatuses));
      }
      if (responses.every(r => r.status === 401 || r.status === 403 || r.envelope?.code === 401)) {
        return blocked('fastmoss_auth_rejected', responses[0]?.status, resultMeta(auth.mode, endpointStatuses));
      }

      const productSources: Array<[string, ApiResponse]> = [
        ['sale_rank', productsRes],
        ['new_product', newProductsRes],
        ['popularity_rank', popProductsRes],
        ['hot_goods_video_product', hotGoodsVideosRes],
      ];
      const directItems = productSources.flatMap(([derivation, res]) =>
        firstArray(res.envelope?.data)
          .map((row, index) => mapProduct(row, index, ctx.snapshotDate, derivation))
          .filter((row): row is MarketItemInput => row !== null),
      );
      const videoRows = firstArray(videosRes.envelope?.data);
      const fallbackItems = videoRows
        .map((row, index) => mapVideoProduct(row, index, ctx.snapshotDate))
        .filter((row): row is MarketItemInput => row !== null);
      const seenItemIds = new Set<string>();
      const items = [...directItems, ...fallbackItems].filter(item => {
        if (seenItemIds.has(item.externalId)) return false;
        seenItemIds.add(item.externalId);
        return true;
      });
      const videoSignals = videoRows
        .map((row, index) => mapVideoSignal(row, index, ctx.snapshotDate))
        .filter((row): row is MarketSignalInput => row !== null);
      const creatorSignals = dedupeSignals(
        [creatorsRes, authorSearchRes].flatMap(res =>
          firstArray(res.envelope?.data)
            .map((row, index) => mapCreatorSignal(row, index, ctx.snapshotDate))
            .filter((row): row is MarketSignalInput => row !== null),
        ),
      );
      const shopSignals = dedupeSignals([
        ...firstArray(shopSearchRes.envelope?.data)
          .map((row, index) => mapShopSignal(row, index, ctx.snapshotDate, 'shop_search'))
          .filter((row): row is MarketSignalInput => row !== null),
        ...firstArray(shopRankRes.envelope?.data)
          .map((row, index) => mapShopSignal(row, index, ctx.snapshotDate, 'shop_sales_rank'))
          .filter((row): row is MarketSignalInput => row !== null),
      ]);
      const signals = [...videoSignals, ...creatorSignals, ...shopSignals];

      const successful = responses.filter(r => r.status >= 200 && r.status < 300 && r.envelope?.code === SUCCESS_CODE).length;
      const hasRows = items.length + signals.length > 0;
      const authCookie = auth.cookie ?? (auth.token ? `fd_tk=${auth.token}` : '');
      const captchaOrWafEndpoints = Object.entries(endpointStatuses)
        .filter(([, code]) => code === 'MSG_SAFE_0001')
        .map(([pathname]) => pathname);
      const endpointRowCounts = {
        '/api/video/V2/aiVideoRank': firstArray(videosRes.envelope?.data).length,
        '/api/video/hotGoodsVideoGroupByProduct': firstArray(hotGoodsVideosRes.envelope?.data).length,
        '/api/ecommerce/rank': firstArray(creatorsRes.envelope?.data).length,
        '/api/author/search': firstArray(authorSearchRes.envelope?.data).length,
        '/api/shop/v3/search': firstArray(shopSearchRes.envelope?.data).length,
        '/api/shop/v3/shopList': firstArray(shopRankRes.envelope?.data).length,
        '/api/goods/saleRank': firstArray(productsRes.envelope?.data).length,
        '/api/goods/newProduct': firstArray(newProductsRes.envelope?.data).length,
        '/api/goods/popRank': firstArray(popProductsRes.envelope?.data).length,
      };
      const meta = {
        ...resultMeta(auth.mode, endpointStatuses),
        endpointRowCounts,
        captchaOrWafEndpoints,
        captchaBypassAttempted: false,
        sessionCookieNames: authCookie ? authCookie.split(';').map(part => part.split('=')[0]?.trim()).filter(Boolean) : [],
        sessionTokenPresent: Boolean(auth.token),
      };
      if (successful === responses.length && hasRows) return { status: 'ok', items, signals, meta, httpStatus: productsRes.status };
      if (successful > 0 && hasRows) return { status: 'partial', reason: 'fastmoss_some_endpoints_failed', items, signals, meta, httpStatus: productsRes.status };
      const firstBusiness = responses.find(r => r.envelope?.code !== SUCCESS_CODE)?.envelope?.msg;
      return blocked('fastmoss_no_data', productsRes.status, { ...meta, firstBusinessMessage: firstBusiness ? firstBusiness.slice(0, 120) : null });
    } catch (error) {
      return blocked('fastmoss_connector_exception', undefined, { error: error instanceof Error ? error.name : 'unknown' });
    }
}
