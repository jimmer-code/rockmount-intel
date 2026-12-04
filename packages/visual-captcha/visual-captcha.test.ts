// Offline unit tests for packages/visual-captcha (vision backends, generic
// solver loop, interactive session store, and stdio MCP protocol).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import type { Page } from 'playwright-core';
import {
  ChainVision,
  ChallengeSessionStore,
  createVisionBackend,
  detectVisionBackends,
  getChallengeAdapter,
  getSharedVisionBackend,
  listChallengeAdapters,
  parsePointsJson,
  resetSharedVisionBackend,
  serveVisualCaptchaMcpStdio,
  solveChallenge,
  TENCENT_FAILED_TEXT_RE,
  TENCENT_SUCCEEDED_TEXT_RE,
  VisualCaptchaMcpServer,
  type ApplyOutcome,
  type CapturedChallenge,
  type ChallengeAdapter,
  type SiteOpenContext,
  type SiteSessionHandler,
} from './index.ts';

const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FAKE_PAGE = {} as Page;

function makeCapture(tag = 'first'): CapturedChallenge {
  return {
    status: 'captured',
    adapterId: 'mock-adapter',
    clip: { x: 10, y: 20, width: 300, height: 220 },
    width: 300,
    height: 220,
    imageAreaTop: 40,
    okCenter: { x: 160, y: 260 },
    imagePng: Buffer.concat([FAKE_PNG, Buffer.from(tag)]),
    prompt: `locate icons (${tag})`,
  };
}

test('parsePointsJson extracts point arrays and rejects invalid output', () => {
  const pts = parsePointsJson('Here you go:\n[{"x":19,"y":66},{"x":292,"y":147}]\n');
  assert.deepEqual(pts, [
    { x: 19, y: 66 },
    { x: 292, y: 147 },
  ]);
  assert.throws(() => parsePointsJson('no array here'));
  assert.throws(() => parsePointsJson('[]'));
  assert.throws(() => parsePointsJson('[{"x":"a","y":1}]'));
});

test('detectVisionBackends discovers dedicated vision backends only (no heavy agent CLIs)', () => {
  const env = {
    PATH: '/fakebin',
    VISUAL_CAPTCHA_GEMINI_BIN: '/bin/sh',
    GEMINI_API_KEY: 'gk',
    OPENAI_API_KEY: 'ok',
  } as NodeJS.ProcessEnv;
  const names = detectVisionBackends(env, p => p === '/bin/sh' || p === '/fakebin/claude' || p === '/fakebin/codex').map(
    b => b.name,
  );
  assert.deepEqual(names, ['gemini-api', 'gemini-rest', 'openai']);
});

test('createVisionBackend supports both VISUAL_CAPTCHA_* and legacy FASTMOSS_VISION_* env vars', () => {
  assert.equal(createVisionBackend({ VISUAL_CAPTCHA_VISION_CMD: 'cat {image}' } as NodeJS.ProcessEnv).name, 'custom-cmd');
  assert.equal(createVisionBackend({ FASTMOSS_VISION_CMD: 'cat {image}' } as NodeJS.ProcessEnv).name, 'custom-cmd');
  assert.equal(
    createVisionBackend({
      FASTMOSS_VISION: 'openai',
      FASTMOSS_VISION_BASE_URL: 'http://x',
      FASTMOSS_VISION_API_KEY: 'k',
    } as NodeJS.ProcessEnv).name,
    'openai',
  );
  assert.throws(() => createVisionBackend({ VISUAL_CAPTCHA_VISION: 'nope' } as NodeJS.ProcessEnv));
});

test('getSharedVisionBackend reuses one instance across calls until env signature changes', () => {
  resetSharedVisionBackend();
  const envA = { OPENAI_API_KEY: 'k1' } as NodeJS.ProcessEnv;
  const envB = { OPENAI_API_KEY: 'k2' } as NodeJS.ProcessEnv;
  const first = getSharedVisionBackend(envA);
  const second = getSharedVisionBackend(envA);
  const third = getSharedVisionBackend(envB);
  assert.equal(first, second);
  assert.notEqual(first, third);
  resetSharedVisionBackend();
});

test('ChainVision falls through dead backends and memoizes the live one', async () => {
  let brokenBuilt = 0;
  const chain = new ChainVision([
    {
      name: 'broken',
      build: () => {
        brokenBuilt++;
        return { name: 'broken', locateTargets: () => Promise.reject(new Error('spawn ENOENT')) };
      },
    },
    { name: 'alive', build: () => ({ name: 'alive', locateTargets: () => Promise.resolve([{ x: 3, y: 4 }]) }) },
  ]);
  const pts1 = await chain.locateTargets('/img.png', 'find icons');
  const pts2 = await chain.locateTargets('/img.png', 'find icons');
  assert.deepEqual(pts1, [{ x: 3, y: 4 }]);
  assert.deepEqual(pts2, [{ x: 3, y: 4 }]);
  assert.equal(chain.usedName, 'alive');
  assert.equal(brokenBuilt, 1);
  assert.equal(chain.describe(), 'broken(dead) > alive');
});

test('adapter registry exposes tencent-icon', () => {
  assert.ok(listChallengeAdapters().includes('tencent-icon'));
  assert.equal(getChallengeAdapter('tencent-icon')?.id, 'tencent-icon');
  assert.equal(getChallengeAdapter('does-not-exist'), undefined);
});

test('tencent outcome text detects the real success overlay and failure banner', () => {
  const succeeded = (text: string) => new RegExp(TENCENT_SUCCEEDED_TEXT_RE, 'i').test(text);
  const failed = (text: string) => new RegExp(TENCENT_FAILED_TEXT_RE, 'i').test(text);
  assert.equal(succeeded('Clique na seguinte ordem: Verificação concluída'), true);
  assert.equal(succeeded('Select in order: Verification completed'), true);
  assert.equal(succeeded('验证成功'), true);
  assert.equal(succeeded('verificado com sucesso'), true);
  assert.equal(succeeded('Clique na seguinte ordem:'), false);
  assert.equal(failed('Falha na verificação, tente novamente'), true);
  assert.equal(failed('Verification failed'), true);
  assert.equal(failed('Verificação concluída'), false);
});

test('solveChallenge retries on failed outcome and succeeds when adapter closes', async () => {
  let applyCount = 0;
  const adapter: ChallengeAdapter = {
    id: 'mock-adapter',
    minPoints: 2,
    maxPoints: 4,
    buildPrompt: () => 'locate icons',
    waitForWidget: async () => true,
    capture: async () => makeCapture(`round-${applyCount + 1}`),
    applyPoints: async (): Promise<ApplyOutcome> => {
      applyCount++;
      return applyCount === 1 ? 'failed' : 'closed';
    },
  };
  const res = await solveChallenge(
    FAKE_PAGE,
    adapter,
    {
      name: 'stub',
      locateTargets: async () => [
        { x: 10, y: 60 },
        { x: 90, y: 120 },
      ],
    },
    { maxAttempts: 3 },
  );
  assert.equal(res.solved, true);
  assert.equal(res.attempts, 2);
  assert.equal(res.vision, 'stub');
});

test('ChallengeSessionStore supports open -> failed retry -> solved -> close lifecycle and TTL sweep', async () => {
  const store = new ChallengeSessionStore({ ttlMs: 1_000 });
  let closedCount = 0;
  let finalizeArgs: boolean[] = [];
  let clicks = 0;

  const adapter: ChallengeAdapter = {
    id: 'mock-adapter',
    minPoints: 2,
    maxPoints: 4,
    buildPrompt: () => 'locate',
    waitForWidget: async () => true,
    capture: async () => makeCapture(`frame-${clicks}`),
    applyPoints: async (): Promise<ApplyOutcome> => {
      clicks++;
      return clicks === 1 ? 'failed' : 'closed';
    },
  };

  const ctx: SiteOpenContext = {
    page: FAKE_PAGE,
    adapter,
    finalize: async solved => {
      finalizeArgs.push(solved);
      return { status: 'verified', cookieWritten: true };
    },
    close: async () => {
      closedCount++;
    },
  };

  const opened = await store.register('demo', ctx);
  assert.equal(opened.status, 'captured');
  if (opened.status !== 'captured') return;
  assert.equal(store.size, 1);

  const firstClick = await store.submitPoints(opened.sessionId, [
    { x: 10, y: 50 },
    { x: 20, y: 80 },
  ]);
  assert.equal(firstClick.status, 'retry');
  assert.equal(store.size, 1);

  const secondClick = await store.submitPoints(opened.sessionId, [
    { x: 30, y: 60 },
    { x: 40, y: 90 },
  ]);
  assert.equal(secondClick.status, 'solved');
  assert.deepEqual(finalizeArgs, [true]);
  assert.equal(closedCount, 1);
  assert.equal(store.size, 0);

  // Verify TTL sweep closes abandoned sessions.
  const abandoned = await store.register('demo', ctx);
  assert.equal(abandoned.status, 'captured');
  const swept = await store.sweepExpired(Date.now() + 10_000);
  assert.equal(swept, 1);
  assert.equal(store.size, 0);
  assert.equal(closedCount, 2);
});

test('VisualCaptchaMcpServer runs full stdio JSON-RPC flow returning native image content', async () => {
  let closed = false;
  const mockSite: SiteSessionHandler = {
    id: 'demo-site',
    description: 'Demo site',
    status: async () => ({ gateOpen: false, hasCookie: true }),
    ensure: async () => ({ status: 'verified', vision: 'openai' }),
    openForInteractiveSolve: async () => ({
      status: 'challenge_ready',
      context: {
        page: FAKE_PAGE,
        adapter: {
          id: 'tencent-icon',
          minPoints: 2,
          maxPoints: 6,
          buildPrompt: () => 'prompt',
          waitForWidget: async () => true,
          capture: async () => makeCapture('mcp-1'),
          applyPoints: async () => 'closed',
        },
        finalize: async () => ({ status: 'verified', cookieWritten: true }),
        close: async () => {
          closed = true;
        },
      },
    }),
  };

  const server = new VisualCaptchaMcpServer({ sites: [mockSite] });
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on('data', chunk => {
    for (const line of String(chunk).split('\n')) {
      if (line.trim()) lines.push(line);
    }
  });

  const done = serveVisualCaptchaMcpStdio(server, { input, output });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  input.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'captcha_open', arguments: { site: 'demo-site' } },
    }) + '\n',
  );

  // Wait briefly for responses to flush, then extract sessionId and submit click.
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(lines.length, 3);
  const initRes = JSON.parse(lines[0]!) as { result: { serverInfo: { name: string } } };
  assert.equal(initRes.result.serverInfo.name, 'visual-captcha');

  const openRes = JSON.parse(lines[2]!) as {
    result: { content: Array<{ type: string; data?: string; mimeType?: string; text?: string }> };
  };
  assert.equal(openRes.result.content[0]?.type, 'image');
  assert.equal(openRes.result.content[0]?.mimeType, 'image/png');
  const meta = JSON.parse(openRes.result.content[1]?.text ?? '{}') as { sessionId: string; status: string };
  assert.equal(meta.status, 'challenge_ready');
  assert.ok(meta.sessionId);

  input.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'captcha_click',
        arguments: {
          sessionId: meta.sessionId,
          points: [
            { x: 50, y: 100 },
            { x: 150, y: 120 },
          ],
        },
      },
    }) + '\n',
  );
  input.end();
  await done;

  assert.equal(lines.length, 4);
  const clickRes = JSON.parse(lines[3]!) as { result: { content: Array<{ text: string }> } };
  const clickPayload = JSON.parse(clickRes.result.content[0]!.text) as { status: string; solved: boolean; cookieWritten: boolean };
  assert.equal(clickPayload.status, 'verified');
  assert.equal(clickPayload.solved, true);
  assert.equal(clickPayload.cookieWritten, true);
  assert.equal(closed, true);
});
