// Read-only polite HTTP client for public market intelligence connectors.
// Retries only transient 429/5xx/network errors; detects CAPTCHA/WAF/login walls cleanly without bypassing them.
import type { HttpClient, HttpRequestOptions, HttpResponse } from './types.ts';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface BlockDetection {
  blocked: boolean;
  reason?: string;
}

const BLOCK_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /cf-turnstile|challenges\.cloudflare\.com|just a moment\.\.\.|attention required!\s*\|\s*cloudflare/i, reason: 'cloudflare_challenge' },
  { pattern: /g-recaptcha|hcaptcha|captcha-delivery|validate\.perfdrive\.com|datadome|arkoselabs/i, reason: 'captcha_challenge' },
  { pattern: /enter the characters you see below|type the characters you see in this image|api-services-support@amazon/i, reason: 'amazon_captcha' },
  { pattern: /px-captcha|perimeterx|incapsula|imperva/i, reason: 'bot_waf_challenge' },
  { pattern: /verify to continue|human verification|access denied.*reference #/i, reason: 'waf_access_denied' },
];

export function detectBlock(status: number, body: string, headers: Record<string, string> = {}): BlockDetection {
  const cfMitigated = headers['cf-mitigated'] ?? '';
  if (cfMitigated.toLowerCase() === 'challenge') return { blocked: true, reason: 'cloudflare_challenge' };
  const sample = body.slice(0, 20_000);
  for (const { pattern, reason } of BLOCK_PATTERNS) {
    if (pattern.test(sample)) return { blocked: true, reason };
  }
  if (status === 401) return { blocked: true, reason: 'auth_required' };
  if (status === 403) return { blocked: true, reason: 'http_403_blocked' };
  if (status === 429) return { blocked: true, reason: 'rate_limited_429' };
  return { blocked: false };
}

function headerRecord(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  h.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class FetchHttpClient implements HttpClient {
  private readonly defaultTimeoutMs: number;
  private readonly defaultMaxRetries: number;
  private readonly defaultHeaders: Record<string, string>;

  constructor(opts: { timeoutMs?: number; maxRetries?: number; headers?: Record<string, string> } = {}) {
    this.defaultTimeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultMaxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.defaultHeaders = {
      'user-agent': DEFAULT_UA,
      'accept-language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
      accept: 'application/json, text/html, application/xml;q=0.9, */*;q=0.8',
      ...opts.headers,
    };
  }

  async request(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    const method = opts.method ?? 'GET';
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const maxRetries = opts.maxRetries ?? this.defaultMaxRetries;
    const headers: Record<string, string> = { ...this.defaultHeaders, ...opts.headers };

    let lastErr: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method,
          headers,
          body: opts.body,
          redirect: 'follow',
          signal: controller.signal,
        });
        const bytes = new Uint8Array(await res.arrayBuffer());
        const text = new TextDecoder('utf-8').decode(bytes);
        const resHeaders = headerRecord(res.headers);
        const shouldRetry =
          attempt < maxRetries &&
          method === 'GET' &&
          (res.status === 429 || (res.status >= 500 && res.status <= 599));
        if (shouldRetry) {
          const retryAfter = Number(resHeaders['retry-after'] ?? '');
          const base = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 5_000) : 500 * (attempt + 1);
          const jitter = Math.floor(Math.random() * 250);
          await sleep(base + jitter);
          continue;
        }
        return { url: res.url || url, status: res.status, ok: res.ok, headers: resHeaders, text, bytes };
      } catch (e) {
        lastErr = e;
        if (attempt < maxRetries && method === 'GET') {
          await sleep(400 * (attempt + 1) + Math.floor(Math.random() * 200));
          continue;
        }
        throw e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('http_request_failed');
  }

  async getText(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    return this.request(url, { ...opts, method: 'GET' });
  }

  async getJson<T = unknown>(
    url: string,
    opts: HttpRequestOptions = {},
  ): Promise<{ status: number; ok: boolean; data: T | null; text: string; headers: Record<string, string> }> {
    const res = await this.request(url, {
      ...opts,
      headers: { accept: 'application/json, */*;q=0.5', ...opts.headers },
    });
    let data: T | null = null;
    if (res.text) {
      try {
        data = JSON.parse(res.text) as T;
      } catch {
        data = null;
      }
    }
    return { status: res.status, ok: res.ok && data !== null, data, text: res.text, headers: res.headers };
  }
}
