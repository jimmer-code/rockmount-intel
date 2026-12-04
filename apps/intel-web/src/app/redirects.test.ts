import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveLegacyRedirect } from './redirects.ts';

describe('resolveLegacyRedirect', () => {
  it('redirects legacy paths while preserving query strings where configured', () => {
    assert.equal(resolveLegacyRedirect('/simulator', new URLSearchParams('c=skincare_serum')), '/?c=skincare_serum');
    assert.equal(resolveLegacyRedirect('/pipeline', new URLSearchParams('source=bcb')), '/internal/health?source=bcb');
    assert.equal(resolveLegacyRedirect('/radar', new URLSearchParams('c=skincare_serum')), '/pulse');
  });

  it('redirects legacy V1 root edition archive URLs (/?ed=...) to /pulse', () => {
    assert.equal(resolveLegacyRedirect('/', new URLSearchParams('ed=2026-12-03')), '/pulse?ed=2026-12-03');
    assert.equal(resolveLegacyRedirect('/', new URLSearchParams('c=skincare_serum')), null);
    assert.equal(resolveLegacyRedirect('/', new URLSearchParams()), null);
    assert.equal(resolveLegacyRedirect('/pulse', new URLSearchParams('ed=2026-12-03')), null);
  });
});
