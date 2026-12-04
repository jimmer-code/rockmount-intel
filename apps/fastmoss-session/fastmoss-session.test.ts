// Offline unit tests for FastMoss credential helpers and site handler metadata.
// Generic visual-captcha tests live in packages/visual-captcha/visual-captcha.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFastmossEnv, writeFastmossCookie, extractFdTk } from './credentials.ts';
import { fastmossSiteHandler } from './browser-session.ts';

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

test('fastmossSiteHandler registers with expected site id', () => {
  assert.equal(fastmossSiteHandler.id, 'fastmoss');
  assert.equal(typeof fastmossSiteHandler.openForInteractiveSolve, 'function');
  assert.equal(typeof fastmossSiteHandler.ensure, 'function');
  assert.equal(typeof fastmossSiteHandler.status, 'function');
});
