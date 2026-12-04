// FastMoss site session adapter: login -> probe gate -> open Tencent widget
// -> verify pass -> persist FASTMOSS_COOKIE for the market-intel connector.
// Delegates all generic visual-captcha capture/solve mechanics to packages/visual-captcha.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import {
  getSharedVisionBackend,
  solveChallenge,
  TENCENT_ICON_SELECTOR,
  tencentIconClickAdapter,
  type SiteOpenOutcome,
  type SiteSessionHandler,
} from '../../packages/visual-captcha/index.ts';
import { readFastmossEnv, writeFastmossCookie, extractFdTk, fastmossEnvPath, type FastmossEnvValues } from './credentials.ts';

const BASE_URL = 'https://www.fastmoss.com';
const GATE_PROBE_URL = `${BASE_URL}/api/goods/saleRank?page=1&pagesize=10&order=1%2C2&date_type=1&date_value=__DATE__&region=BR`;
const SALESLIST_URL = `${BASE_URL}/pt/e-commerce/saleslist`;
const TENCENT_CAPTCHA_APPID = '195941100';
const TCAPTCHA_SDK_URL = 'https://turing.captcha.qcloud.com/TJCaptcha.js';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface EnsureResult {
  status: 'verified' | 'failed';
  alreadyValid?: boolean;
  solved?: boolean;
  attempts?: number;
  reason?: string;
  cookieWritten?: boolean;
  envPath?: string;
  vision?: string;
  detail?: string;
}

function gateProbeUrl(): string {
  const d = new Date(Date.now() - 86_400_000);
  return GATE_PROBE_URL.replace('__DATE__', d.toISOString().slice(0, 10));
}

function gateHeaders(cookie?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'user-agent': UA,
    region: 'BR',
    lang: 'PT_BR',
    source: 'pc',
    referer: SALESLIST_URL,
  };
  if (cookie) headers.cookie = cookie;
  return headers;
}

interface GateProbe {
  open: boolean;
  challengeId?: number;
}

// Anonymous passes also return code 200, so require ext.is_login === 1 to prove
// the fd_tk cookie is honored (otherwise the token may be dead). The challenge
// id in a MSG_SAFE_0001 response is needed later for /api/captcha/verify.
async function probeGate(cookie: string): Promise<GateProbe> {
  try {
    const res = await fetch(gateProbeUrl(), { headers: gateHeaders(cookie), signal: AbortSignal.timeout(15_000) });
    const text = await res.text();
    try {
      const json = JSON.parse(text) as { code?: number | string; ext?: { is_login?: number }; data?: { id?: number } };
      if (json.code === 200 && json.ext?.is_login === 1) return { open: true };
      const id = typeof json.data?.id === 'number' ? json.data.id : undefined;
      return { open: false, ...(id !== undefined ? { challengeId: id } : {}) };
    } catch {
      return { open: false };
    }
  } catch {
    return { open: false };
  }
}

interface LoginResult {
  token?: string;
  reason?: string;
}

// Password login through the public API, same shape the connector uses.
async function login(account: string, password: string): Promise<LoginResult> {
  const isEmail = account.includes('@');
  try {
    const res = await fetch(`${BASE_URL}/api/user/login`, {
      method: 'POST',
      headers: { ...gateHeaders(), 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ account, password, action: 1, source: '1', type: isEmail ? '3' : '5' }),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json()) as { code?: number | string; msg?: string; data?: { token?: string } };
    if (json.code === 200 && json.data?.token) return { token: json.data.token };
    return { reason: `login_rejected:${String(json.code ?? res.status)}:${(json.msg ?? '').slice(0, 60)}` };
  } catch (error) {
    return { reason: `login_failed:${error instanceof Error ? error.message : 'network'}`.slice(0, 120) };
  }
}

async function resolveFdTk(creds: FastmossEnvValues): Promise<{ fdTk?: string; cookie?: string; reason?: string }> {
  const existing = extractFdTk(creds.cookie) ?? creds.token;
  if (existing) return { fdTk: existing, cookie: `fd_tk=${existing}` };
  if (creds.account && creds.password) {
    const loginRes = await login(creds.account, creds.password);
    if (loginRes.token) return { fdTk: loginRes.token, cookie: `fd_tk=${loginRes.token}` };
    return { reason: loginRes.reason ?? 'login_failed' };
  }
  return { reason: 'no_credentials' };
}

function browserLaunchOptions(env: NodeJS.ProcessEnv): Parameters<typeof chromium.launch>[0] {
  // Headless Chromium is rejected by the EdgeOne edge challenge; default headed.
  const headless = env['FASTMOSS_HEADLESS'] === '1' || env['FASTMOSS_HEADLESS'] === 'true';
  const opts: Parameters<typeof chromium.launch>[0] = {
    headless,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  };
  if (env['FASTMOSS_BROWSER_EXECUTABLE']) opts.executablePath = env['FASTMOSS_BROWSER_EXECUTABLE'];
  else opts.channel = env['FASTMOSS_BROWSER_CHANNEL'] || 'chrome';
  return opts;
}

// When the site does not open its own captcha modal (rare), inject the Tencent
// SDK directly and show a challenge; the ticket is stored on window.__capRes.
async function triggerCaptchaManually(page: Page): Promise<string> {
  const res = (await page.evaluate(`(async () => {
    const w = window;
    w.__capRes = null;
    if (typeof w.TencentCaptcha !== 'function') {
      try {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = '${TCAPTCHA_SDK_URL}';
          s.onload = resolve;
          s.onerror = () => reject(new Error('sdk load failed'));
          document.head.appendChild(s);
          setTimeout(() => reject(new Error('sdk load timeout')), 10000);
        });
      } catch (e) { return 'sdk_load_error:' + (e && e.message ? e.message : 'unknown'); }
    }
    if (typeof w.TencentCaptcha !== 'function') return 'no_constructor';
    try {
      new w.TencentCaptcha('${TENCENT_CAPTCHA_APPID}', function (r) { w.__capRes = r; }, {}).show();
      return 'shown';
    } catch (e) { return 'show_error:' + String(e).slice(0, 120); }
  })()`)) as string;
  return res;
}

// Submits a captured Tencent ticket to FastMoss's own verify endpoint, mirroring
// what the frontend does after a successful solve.
async function submitCaptchaTicket(page: Page, challengeId: number | undefined): Promise<boolean> {
  if (challengeId === undefined) return false;
  type CaptchaTicket = { ticket?: string; randstr?: string; ret?: number } | null;
  let ticket: CaptchaTicket = null;
  // The TCaptcha success callback fires slightly after the success overlay paints.
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    try {
      ticket = (await page.evaluate('window.__capRes || null')) as CaptchaTicket;
    } catch {
      return false;
    }
    if (ticket?.ticket && ticket.randstr) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!ticket?.ticket || !ticket.randstr) return false;
  const body = {
    ticket: ticket.ticket,
    randstr: ticket.randstr,
    platform: 1,
    business_id: 1,
    scene_id: 1,
    id: challengeId,
    type: 1,
    lang: 'EN_US',
  };
  let res: string;
  try {
    res = (await page.evaluate(`(async () => {
      try {
        const r = await fetch('/api/captcha/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(${JSON.stringify(body)}),
        });
        return await r.text();
      } catch (e) { return 'fetch_error:' + String(e).slice(0, 100); }
    })()`)) as string;
  } catch {
    return false;
  }
  try {
    const json = JSON.parse(res) as { code?: number | string };
    return json.code === 200;
  } catch {
    return false;
  }
}

interface PreparedSession {
  envPath: string;
  fdTk: string;
  cookie: string;
  challengeId: number | undefined;
  alreadyOpen: boolean;
}

async function prepareSession(opts: { force?: boolean }): Promise<PreparedSession | { error: EnsureResult }> {
  const envPath = fastmossEnvPath();
  const creds = readFastmossEnv(envPath);
  const resolved = await resolveFdTk(creds);
  if (!resolved.cookie || !resolved.fdTk) {
    return { error: { status: 'failed', reason: resolved.reason ?? 'no_credentials', envPath } };
  }
  let fdTk = resolved.fdTk;
  let cookie = resolved.cookie;

  let probe = await probeGate(cookie);
  if (!opts.force && probe.open) {
    writeFastmossCookie(cookie, envPath);
    return { envPath, fdTk, cookie, challengeId: probe.challengeId, alreadyOpen: true };
  }

  if (creds.account && creds.password) {
    const fresh = await login(creds.account, creds.password);
    if (fresh.token && fresh.token !== fdTk) {
      fdTk = fresh.token;
      cookie = `fd_tk=${fdTk}`;
      probe = await probeGate(cookie);
      if (!opts.force && probe.open) {
        writeFastmossCookie(cookie, envPath);
        return { envPath, fdTk, cookie, challengeId: probe.challengeId, alreadyOpen: true };
      }
    }
  }

  return { envPath, fdTk, cookie, challengeId: probe.challengeId, alreadyOpen: false };
}

interface OpenedBrowser {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  close: () => Promise<void>;
}

async function openSaleslistWithChallenge(fdTk: string): Promise<OpenedBrowser | { reason: string }> {
  const launchOpts = browserLaunchOptions(process.env);
  const browser = await chromium.launch(launchOpts);
  let context: BrowserContext | null = null;
  const closeAll = async () => {
    if (context) {
      await context.close().catch(() => undefined);
      context = null;
    }
    await browser.close().catch(() => undefined);
  };

  try {
    context = await browser.newContext({
      viewport: { width: 1360, height: 820 },
      deviceScaleFactor: 1,
      locale: 'pt-BR',
    });
    await context.addCookies([{ name: 'fd_tk', value: fdTk, domain: '.fastmoss.com', path: '/' }]);
    const page: Page = await context.newPage();
    await page.goto(SALESLIST_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 });

    try {
      await page.waitForSelector(TENCENT_ICON_SELECTOR, { state: 'visible', timeout: 25_000 });
    } catch {
      const triggered = await triggerCaptchaManually(page);
      if (triggered !== 'shown') {
        await closeAll();
        return { reason: `captcha_trigger_failed:${triggered}` };
      }
    }

    return { browser, context, page, close: closeAll };
  } catch (error) {
    await closeAll();
    return { reason: `browser_error: ${error instanceof Error ? error.message : 'unknown'}`.slice(0, 200) };
  }
}

async function finalizeFastmossPass(
  page: Page,
  session: Pick<PreparedSession, 'cookie' | 'challengeId' | 'envPath'>,
  solved: boolean,
  extra: { attempts?: number; reason?: string; vision?: string } = {},
): Promise<EnsureResult> {
  if (solved && session.challengeId !== undefined) {
    await submitCaptchaTicket(page, session.challengeId);
  }
  await page.waitForTimeout(2_000).catch(() => undefined);

  if (!(await probeGate(session.cookie)).open) {
    return {
      status: 'failed',
      solved,
      ...(extra.attempts !== undefined ? { attempts: extra.attempts } : {}),
      reason: solved ? 'gate_still_blocked_after_solve' : (extra.reason ?? 'captcha_not_solved'),
      ...(extra.vision ? { vision: extra.vision } : {}),
      envPath: session.envPath,
    };
  }

  writeFastmossCookie(session.cookie, session.envPath);
  return {
    status: 'verified',
    solved,
    ...(extra.attempts !== undefined ? { attempts: extra.attempts } : {}),
    cookieWritten: true,
    ...(extra.vision ? { vision: extra.vision } : {}),
    envPath: session.envPath,
  };
}

let inflight: Promise<EnsureResult> | null = null;

export function ensureFastmossSession(opts: { force?: boolean } = {}): Promise<EnsureResult> {
  if (inflight && !opts.force) return inflight;
  inflight = runEnsure(opts).finally(() => {
    inflight = null;
  });
  return inflight;
}

async function runEnsure(opts: { force?: boolean }): Promise<EnsureResult> {
  const prepared = await prepareSession(opts);
  if ('error' in prepared) return prepared.error;
  if (prepared.alreadyOpen) {
    return { status: 'verified', alreadyValid: true, cookieWritten: true, envPath: prepared.envPath };
  }

  const opened = await openSaleslistWithChallenge(prepared.fdTk);
  if ('reason' in opened) {
    const open = await probeGate(prepared.cookie).then(p => p.open).catch(() => false);
    if (open) {
      writeFastmossCookie(prepared.cookie, prepared.envPath);
      return { status: 'verified', cookieWritten: true, envPath: prepared.envPath };
    }
    return { status: 'failed', reason: opened.reason, envPath: prepared.envPath };
  }

  try {
    const vision = getSharedVisionBackend();
    const solved = await solveChallenge(opened.page, tencentIconClickAdapter, vision, { maxAttempts: 5 });
    const result = await finalizeFastmossPass(opened.page, prepared, solved.solved, {
      attempts: solved.attempts,
      ...(solved.reason ? { reason: solved.reason } : {}),
      vision: solved.vision ?? vision.usedName ?? vision.name,
    });
    return result;
  } catch (error) {
    const open = await probeGate(prepared.cookie).then(p => p.open).catch(() => false);
    if (open) {
      writeFastmossCookie(prepared.cookie, prepared.envPath);
      return { status: 'verified', cookieWritten: true, envPath: prepared.envPath };
    }
    return {
      status: 'failed',
      reason: `browser_error: ${error instanceof Error ? error.message : 'unknown'}`.slice(0, 200),
      envPath: prepared.envPath,
    };
  } finally {
    await opened.close();
  }
}

export async function openFastmossInteractive(opts: { force?: boolean } = {}): Promise<SiteOpenOutcome> {
  const prepared = await prepareSession(opts);
  if ('error' in prepared) {
    return { status: 'failed', reason: prepared.error.reason ?? 'prepare_failed', detail: { ...prepared.error } };
  }
  if (prepared.alreadyOpen) {
    return {
      status: 'already_valid',
      detail: { status: 'verified', alreadyValid: true, cookieWritten: true, envPath: prepared.envPath },
    };
  }

  const opened = await openSaleslistWithChallenge(prepared.fdTk);
  if ('reason' in opened) {
    return { status: 'failed', reason: opened.reason, detail: { envPath: prepared.envPath } };
  }

  return {
    status: 'challenge_ready',
    context: {
      page: opened.page,
      adapter: tencentIconClickAdapter,
      finalize: async solved => {
        const res = await finalizeFastmossPass(opened.page, prepared, solved, { vision: 'mcp-harness' });
        return { ...res };
      },
      close: opened.close,
    },
  };
}

export interface SessionInfo {
  envPath: string;
  hasCookie: boolean;
  hasCredentials: boolean;
  gateOpen: boolean;
  visionBackends: string;
}

export async function sessionStatus(): Promise<SessionInfo> {
  const envPath = fastmossEnvPath();
  const creds = readFastmossEnv(envPath);
  const cookie = extractFdTk(creds.cookie) ?? creds.token;
  const vision = getSharedVisionBackend();
  const visionBackends = typeof vision.describe === 'function' ? vision.describe() : vision.name;
  return {
    envPath,
    hasCookie: Boolean(creds.cookie),
    hasCredentials: Boolean((creds.account && creds.password) || creds.token || creds.cookie),
    gateOpen: cookie ? (await probeGate(`fd_tk=${cookie}`)).open : false,
    visionBackends,
  };
}

export const fastmossSiteHandler: SiteSessionHandler = {
  id: 'fastmoss',
  description: 'FastMoss Brazil login gate (Tencent icon-click captcha) with automatic fd_tk cookie persistence.',
  status: async () => ({ ...(await sessionStatus()) }),
  ensure: async opts => ({ ...(await ensureFastmossSession(opts)) }),
  openForInteractiveSolve: openFastmossInteractive,
};
