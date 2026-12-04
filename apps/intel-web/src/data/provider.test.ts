import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { SnapshotError, StaticPublicProvider } from './provider.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(respond: (url: string) => Response): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    return respond(url);
  }) as typeof fetch;
  return calls;
}

const manifest = { schemaVersion: '1.0', scope: 'public', editionDate: '2026-12-04', editions: [], files: {} };

describe('StaticPublicProvider', () => {
  it('fetches each slice once and shares the promise between callers', async () => {
    const calls = stubFetch(() => Response.json(manifest));
    const provider = new StaticPublicProvider('/');
    const [a, b] = await Promise.all([provider.loadPublicSnapshot('manifest'), provider.loadPublicSnapshot('manifest')]);
    assert.equal(a, b);
    assert.deepEqual(calls, ['/data/manifest.json']);
  });

  it('keeps a failed slice failed (no refetch per render) until retryFailed()', async () => {
    let status = 404;
    const calls = stubFetch(() => (status === 200 ? Response.json(manifest) : new Response('missing', { status })));
    const provider = new StaticPublicProvider('/');

    await assert.rejects(provider.loadPublicSnapshot('manifest'), (e: unknown) => e instanceof SnapshotError && e.status === 404);
    await assert.rejects(provider.loadPublicSnapshot('manifest'));
    assert.equal(calls.length, 1, 'a re-render after a failure must not start a new request');

    status = 200;
    provider.retryFailed();
    const loaded = await provider.loadPublicSnapshot('manifest');
    assert.equal(loaded.editionDate, '2026-12-04');
    assert.equal(calls.length, 2);
  });

  it('loads the Brazil reference slice from /data/reference.json', async () => {
    const reference = { ...manifest, stateFreight: [{ stateCode: 'SP', relativeFreightMultiplier: 1 }] };
    const calls = stubFetch(() => Response.json(reference));
    const loaded = await new StaticPublicProvider('/').loadPublicSnapshot('reference');
    assert.deepEqual(calls, ['/data/reference.json']);
    assert.equal(loaded.stateFreight[0]?.stateCode, 'SP');
  });

  it('rejects slices that are not the public 1.0 contract', async () => {
    stubFetch(() => Response.json({ ...manifest, scope: 'private_overlay' }));
    await assert.rejects(new StaticPublicProvider('/').loadPublicSnapshot('manifest'), /不是公开切片/);
  });

  it('refuses malformed edition dates without touching the network, and does so stably', async () => {
    const calls = stubFetch(() => Response.json(manifest));
    const provider = new StaticPublicProvider('/');
    const first = provider.loadEdition('../secrets');
    assert.equal(provider.loadEdition('../secrets'), first);
    await assert.rejects(first, /版次日期格式无效/);
    assert.equal(calls.length, 0);
  });
});
