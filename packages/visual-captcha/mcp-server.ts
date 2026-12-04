// Zero-dependency MCP stdio server (JSON-RPC 2.0 over newline-delimited stdio)
// exposing visual captcha capture/click tools to any AI harness.
//
// Inversion-of-control flow:
//   1. Harness calls `captcha_open` -> receives the widget PNG as native MCP
//      image content plus coordinate metadata and `sessionId`.
//   2. Active harness inspects the image with its own multimodal model.
//   3. Harness calls `captcha_click` with `points` -> Playwright clicks, verifies,
//      runs the site finalize hook, or returns the refreshed PNG for retry.
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
import { getChallengeAdapter, listChallengeAdapters } from './adapters/tencent-icon.ts';
import { ChallengeSessionStore } from './session-store.ts';
import type { CaptchaPoint, CapturedChallenge, SiteOpenContext, SiteSessionHandler } from './types.ts';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

interface McpToolResult {
  content: McpContent[];
  isError?: boolean;
}

export interface VisualCaptchaMcpOptions {
  serverName?: string;
  serverVersion?: string;
  sites?: SiteSessionHandler[];
  store?: ChallengeSessionStore;
  openGenericUrl?: (url: string, adapterId: string) => Promise<SiteOpenContext>;
}

function captureToMcpContent(meta: Record<string, unknown>, capture: CapturedChallenge): McpContent[] {
  return [
    {
      type: 'image',
      data: capture.imagePng.toString('base64'),
      mimeType: 'image/png',
    },
    {
      type: 'text',
      text: JSON.stringify(
        {
          ...meta,
          adapter: capture.adapterId,
          width: Math.round(capture.width),
          height: Math.round(capture.height),
          imageAreaTop: Math.round(capture.imageAreaTop),
          instruction: capture.prompt,
        },
        null,
        2,
      ),
    },
  ];
}

function textResult(payload: unknown, isError = false): McpToolResult {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function parsePointsArg(raw: unknown): CaptchaPoint[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: CaptchaPoint[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) return null;
    const rec = item as Record<string, unknown>;
    const x = Number(rec['x']);
    const y = Number(rec['y']);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    out.push({ x, y });
  }
  return out;
}

async function defaultOpenGenericUrl(url: string, adapterId: string): Promise<SiteOpenContext> {
  const adapter = getChallengeAdapter(adapterId);
  if (!adapter) {
    throw new Error(`unknown_adapter:${adapterId} (available: ${listChallengeAdapters().join(', ')})`);
  }
  const headless = process.env['VISUAL_CAPTCHA_HEADLESS'] === '1' || process.env['VISUAL_CAPTCHA_HEADLESS'] === 'true';
  const launchOpts: Parameters<typeof chromium.launch>[0] = {
    headless,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  };
  if (process.env['VISUAL_CAPTCHA_BROWSER_EXECUTABLE']) {
    launchOpts.executablePath = process.env['VISUAL_CAPTCHA_BROWSER_EXECUTABLE'];
  } else {
    launchOpts.channel = process.env['VISUAL_CAPTCHA_BROWSER_CHANNEL'] || 'chrome';
  }
  const browser = await chromium.launch(launchOpts);
  const context = await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  return {
    page,
    adapter,
    finalize: async solved => ({ status: solved ? 'verified' : 'failed', url, adapter: adapter.id }),
    close: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}

export class VisualCaptchaMcpServer {
  private readonly serverName: string;
  private readonly serverVersion: string;
  private readonly sites = new Map<string, SiteSessionHandler>();
  private readonly store: ChallengeSessionStore;
  private readonly openGenericUrl: (url: string, adapterId: string) => Promise<SiteOpenContext>;

  constructor(opts: VisualCaptchaMcpOptions = {}) {
    this.serverName = opts.serverName ?? 'visual-captcha';
    this.serverVersion = opts.serverVersion ?? '1.0.0';
    for (const site of opts.sites ?? []) {
      this.sites.set(site.id, site);
    }
    this.store = opts.store ?? new ChallengeSessionStore();
    this.openGenericUrl = opts.openGenericUrl ?? defaultOpenGenericUrl;
  }

  private siteIds(): string[] {
    return [...this.sites.keys()];
  }

  listTools() {
    const siteList = this.siteIds();
    const siteHint = siteList.length ? `Registered sites: ${siteList.join(', ')}.` : 'No site handlers registered.';
    const adapterHint = `Available adapters: ${listChallengeAdapters().join(', ')}.`;

    return [
      {
        name: 'captcha_open',
        description: `Open a captcha challenge and return its PNG screenshot directly to the active harness so you can inspect it and return click coordinates without extra API keys. Provide either a registered site (${siteHint}) or a generic url + adapter (${adapterHint}).`,
        inputSchema: {
          type: 'object',
          properties: {
            site: { type: 'string', description: `Registered site id. ${siteHint}` },
            force: { type: 'boolean', description: 'Force opening a new challenge even if the site session gate is already open.' },
            url: { type: 'string', description: 'Generic page URL to open when not using a registered site handler.' },
            adapter: { type: 'string', description: `Widget adapter id for generic URLs (default: tencent-icon). ${adapterHint}` },
          },
        },
      },
      {
        name: 'captcha_click',
        description: 'Submit ordered target center coordinates (in the returned PNG pixel space) for an open captcha session. Returns verified status on success, or the refreshed PNG screenshot for the next attempt.',
        inputSchema: {
          type: 'object',
          required: ['sessionId', 'points'],
          properties: {
            sessionId: { type: 'string', description: 'Session id returned by captcha_open.' },
            points: {
              type: 'array',
              description: 'Ordered [{x, y}] coordinates in the screenshot coordinate space.',
              items: {
                type: 'object',
                required: ['x', 'y'],
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                },
              },
            },
          },
        },
      },
      {
        name: 'captcha_close',
        description: 'Close an open interactive captcha session and release its browser.',
        inputSchema: {
          type: 'object',
          required: ['sessionId'],
          properties: {
            sessionId: { type: 'string' },
          },
        },
      },
      {
        name: 'site_session_status',
        description: `Inspect credential, gate, and configured unattended vision backends for a registered site. ${siteHint}`,
        inputSchema: {
          type: 'object',
          required: ['site'],
          properties: {
            site: { type: 'string' },
          },
        },
      },
      {
        name: 'site_session_ensure',
        description: `Fallback automatic solver using configured Vision HTTP APIs (for unattended runs or models that refuse visual widgets). ${siteHint}`,
        inputSchema: {
          type: 'object',
          required: ['site'],
          properties: {
            site: { type: 'string' },
            force: { type: 'boolean' },
          },
        },
      },
    ];
  }

  private async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if (name === 'captcha_open') {
      const siteId = typeof args['site'] === 'string' && args['site'] ? args['site'] : undefined;
      const url = typeof args['url'] === 'string' && args['url'] ? args['url'] : undefined;
      const force = args['force'] === true;

      if (siteId) {
        const handler = this.sites.get(siteId);
        if (!handler) {
          return textResult({ status: 'failed', reason: `unknown_site:${siteId}`, availableSites: this.siteIds() }, true);
        }
        const opened = await handler.openForInteractiveSolve({ force });
        if (opened.status === 'already_valid') return textResult(opened.detail);
        if (opened.status === 'failed') return textResult({ status: 'failed', reason: opened.reason, ...(opened.detail ?? {}) }, true);
        const reg = await this.store.register(siteId, opened.context);
        if (reg.status === 'solved_on_open') return textResult(reg.detail);
        if (reg.status === 'failed') return textResult({ status: 'failed', reason: reg.reason }, true);
        return {
          content: captureToMcpContent({ status: 'challenge_ready', site: siteId, sessionId: reg.sessionId, attempts: reg.attempts }, reg.capture),
        };
      }

      if (url) {
        const adapterId = typeof args['adapter'] === 'string' && args['adapter'] ? args['adapter'] : 'tencent-icon';
        const ctx = await this.openGenericUrl(url, adapterId);
        const reg = await this.store.register(`url:${adapterId}`, ctx);
        if (reg.status === 'solved_on_open') return textResult(reg.detail);
        if (reg.status === 'failed') return textResult({ status: 'failed', reason: reg.reason }, true);
        return {
          content: captureToMcpContent({ status: 'challenge_ready', url, sessionId: reg.sessionId, attempts: reg.attempts }, reg.capture),
        };
      }

      return textResult({ status: 'failed', reason: 'either_site_or_url_is_required', availableSites: this.siteIds() }, true);
    }

    if (name === 'captcha_click') {
      const sessionId = typeof args['sessionId'] === 'string' ? args['sessionId'] : '';
      const points = parsePointsArg(args['points']);
      if (!sessionId || !points) {
        return textResult({ status: 'failed', reason: 'invalid_sessionId_or_points' }, true);
      }
      const res = await this.store.submitPoints(sessionId, points);
      if (res.status === 'solved') {
        return textResult({ ...res.detail, solved: true, attempts: res.attempts });
      }
      if (res.status === 'retry') {
        return {
          content: captureToMcpContent(
            { status: 'retry', sessionId: res.sessionId, attempts: res.attempts, reason: res.reason },
            res.capture,
          ),
        };
      }
      return textResult({ status: 'failed', attempts: res.attempts, reason: res.reason }, true);
    }

    if (name === 'captcha_close') {
      const sessionId = typeof args['sessionId'] === 'string' ? args['sessionId'] : '';
      const closed = sessionId ? await this.store.close(sessionId) : false;
      return textResult({ ok: true, closed });
    }

    if (name === 'site_session_status') {
      const siteId = typeof args['site'] === 'string' ? args['site'] : '';
      const handler = this.sites.get(siteId);
      if (!handler) return textResult({ status: 'failed', reason: `unknown_site:${siteId}`, availableSites: this.siteIds() }, true);
      return textResult(await handler.status());
    }

    if (name === 'site_session_ensure') {
      const siteId = typeof args['site'] === 'string' ? args['site'] : '';
      const handler = this.sites.get(siteId);
      if (!handler) return textResult({ status: 'failed', reason: `unknown_site:${siteId}`, availableSites: this.siteIds() }, true);
      const res = await handler.ensure({ force: args['force'] === true });
      return textResult(res, res['status'] === 'failed');
    }

    return textResult({ error: `unknown_tool:${name}` }, true);
  }

  async handleMessage(msg: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = msg.id ?? null;
    const method = msg.method;

    // Notifications (no id) require no response.
    if (msg.id === undefined && typeof method === 'string' && method.startsWith('notifications/')) {
      return null;
    }

    if (method === 'initialize') {
      const clientVersion = typeof msg.params?.['protocolVersion'] === 'string' ? msg.params['protocolVersion'] : '2024-11-05';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: { tools: {} },
          serverInfo: { name: this.serverName, version: this.serverVersion },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: this.listTools() } };
    }

    if (method === 'tools/call') {
      const toolName = typeof msg.params?.['name'] === 'string' ? msg.params['name'] : '';
      const toolArgs =
        typeof msg.params?.['arguments'] === 'object' && msg.params['arguments'] !== null
          ? (msg.params['arguments'] as Record<string, unknown>)
          : {};
      try {
        const result = await this.callTool(toolName, toolArgs);
        return { jsonrpc: '2.0', id, result };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          result: textResult({ status: 'failed', reason: error instanceof Error ? error.message : String(error) }, true),
        };
      }
    }

    if (msg.id === undefined) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    };
  }

  async close(): Promise<void> {
    await this.store.closeAll();
  }
}

export function serveVisualCaptchaMcpStdio(
  server: VisualCaptchaMcpServer,
  io: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream } = {},
): Promise<void> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const rl = createInterface({ input, crlfDelay: Infinity });

  return new Promise(resolve => {
    let pending = Promise.resolve();

    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      pending = pending.then(async () => {
        let req: JsonRpcRequest;
        try {
          req = JSON.parse(trimmed) as JsonRpcRequest;
        } catch {
          const err: JsonRpcResponse = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
          output.write(JSON.stringify(err) + '\n');
          return;
        }
        const res = await server.handleMessage(req);
        if (res) output.write(JSON.stringify(res) + '\n');
      });
    });

    rl.on('close', () => {
      void pending.finally(async () => {
        await server.close();
        resolve();
      });
    });
  });
}
