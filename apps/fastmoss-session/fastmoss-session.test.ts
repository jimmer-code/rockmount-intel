// Offline unit tests for the fastmoss-session service helpers.
// No network, no browser, no credentials required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFastmossEnv, writeFastmossCookie, extractFdTk } from './credentials.ts';
import { parsePointsJson, createVisionBackend, detectVisionBackends, ChainVision } from './vision.ts';

test('readFastmossEnv parses cookie/account/password', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fm-env-'));
  const file = path.join(dir, 'fastmoss.env');
  writeFileSync(file, 'FASTMOSS_ACCOUNT=12345678\nFASTMOSS_PASSWORD=pw-fixture\nFASTMOSS_COOKIE=fd_tk=abc123; other=1\n');
  const env = readFastmossEnv(file);
  assert.equal(env.account, '12345678');
  assert.equal(env.password, 'pw-fixture');
  assert.equal(env.cookie, 'fd_tk=abc123; other=1');
});

test('writeFastmossCookie preserves account/password and sets 0600', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fm-env-'));
  const file = path.join(dir, 'fastmoss.env');
  writeFileSync(file, 'FASTMOSS_ACCOUNT=12345678\nFASTMOSS_PASSWORD=pw-fixture\n');
  writeFastmossCookie('fd_tk=newtoken', file);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /FASTMOSS_ACCOUNT=12345678/);
  assert.match(text, /FASTMOSS_PASSWORD=pw-fixture/);
  assert.match(text, /FASTMOSS_COOKIE=fd_tk=newtoken/);
  const mode = statSync(file).mode & 0o777;
  assert.equal(mode, 0o600);
});

test('extractFdTk handles cookie strings and raw tokens', () => {
  assert.equal(extractFdTk('fd_tk=abc; other=1'), 'abc');
  assert.equal(extractFdTk('other=1; fd_tk=xyz'), 'xyz');
  assert.equal(extractFdTk('rawtoken123'), 'rawtoken123');
  assert.equal(extractFdTk(undefined), undefined);
});

test('parsePointsJson extracts point arrays from chatty output', () => {
  const pts = parsePointsJson('Here you go:\n[{"x":19,"y":66},{"x":292,"y":147},{"x":294,"y":105}]\nHope that helps');
  assert.deepEqual(pts, [
    { x: 19, y: 66 },
    { x: 292, y: 147 },
    { x: 294, y: 105 },
  ]);
});

test('parsePointsJson rejects garbage', () => {
  assert.throws(() => parsePointsJson('no array here'));
  assert.throws(() => parsePointsJson('[]'));
  assert.throws(() => parsePointsJson('[{"x":"a","y":1}]'));
});

test('createVisionBackend honors explicit pin and cmd override', () => {
  const custom = createVisionBackend({ FASTMOSS_VISION_CMD: 'cat {image}' } as NodeJS.ProcessEnv);
  assert.equal(custom.name, 'custom-cmd');
  const openai = createVisionBackend({ FASTMOSS_VISION: 'openai', FASTMOSS_VISION_BASE_URL: 'http://x', FASTMOSS_VISION_API_KEY: 'k' } as NodeJS.ProcessEnv);
  assert.equal(openai.name, 'openai');
  assert.throws(() => createVisionBackend({ FASTMOSS_VISION: 'nope' } as NodeJS.ProcessEnv));
});

test('detectVisionBackends picks up whatever harness exists', () => {
  const env = {
    PATH: '/nonexistent',
    FASTMOSS_VISION_GEMINI_BIN: '/bin/sh', // guaranteed to exist
    GEMINI_API_KEY: 'gk',
    OPENAI_API_KEY: 'ok',
  } as NodeJS.ProcessEnv;
  const names = detectVisionBackends(env, p => p === '/bin/sh').map(b => b.name);
  assert.deepEqual(names, ['gemini-api', 'gemini-rest', 'openai']);

  // codex/claude discovered on PATH
  const env2 = { PATH: '/fakebin' } as NodeJS.ProcessEnv;
  const names2 = detectVisionBackends(env2, p => p === '/fakebin/codex' || p === '/fakebin/claude').map(b => b.name);
  assert.deepEqual(names2, ['codex', 'claude']);

  // default mode is the auto chain
  const auto = createVisionBackend(env);
  assert.equal(auto.name, 'auto');

  // explicit FASTMOSS_VISION=<name> pins one backend out of the chain
  const pinned = createVisionBackend({ ...env, FASTMOSS_VISION: 'gemini-rest' } as NodeJS.ProcessEnv);
  assert.equal(pinned.name, 'gemini-rest');
});

test('ChainVision falls through dead backends and memoizes the live one', async () => {
  const chain = new ChainVision([
    { name: 'broken', build: () => ({ name: 'broken', locateTargets: () => Promise.reject(new Error('spawn ENOENT')) }) },
    { name: 'alive', build: () => ({ name: 'alive', locateTargets: () => Promise.resolve([{ x: 1, y: 2 }]) }) },
  ]);
  const pts = await chain.locateTargets('/img.png', 10, 10, 0);
  assert.deepEqual(pts, [{ x: 1, y: 2 }]);
  assert.equal(chain.usedName, 'alive');

  // Second call skips the dead backend entirely.
  let brokenBuilt = 0;
  const chain2 = new ChainVision([
    { name: 'broken', build: () => { brokenBuilt++; return { name: 'broken', locateTargets: () => Promise.reject(new Error('ENOENT')) }; } },
    { name: 'alive', build: () => ({ name: 'alive', locateTargets: () => Promise.resolve([{ x: 3, y: 4 }]) }) },
  ]);
  await chain2.locateTargets('/img.png', 10, 10, 0);
  await chain2.locateTargets('/img.png', 10, 10, 0);
  assert.equal(brokenBuilt, 1); // built once, then marked dead

  // All dead → error propagates.
  const chain3 = new ChainVision([]);
  await assert.rejects(() => chain3.locateTargets('/x', 1, 1, 0));
});
