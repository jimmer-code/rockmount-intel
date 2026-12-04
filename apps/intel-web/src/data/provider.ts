// The only place the app touches the network for snapshot data. Every file is fetched once,
// checked at the boundary, and memoised as a promise so React's `use()` can suspend on it.
import {
  PUBLIC_DATA_FILES,
  PUBLIC_SCHEMA_VERSION,
  type EditionArchiveSnapshot,
  type IntelDataProvider,
  type PrivateOverlayBundle,
  type PublicSnapshotFileKey,
  type PublicSnapshotFileMap,
} from './contract.ts';
import { NO_OVERLAY, type PrivateOverlayStore } from './overlay.ts';

export class SnapshotError extends Error {
  readonly file: string;
  readonly status: number | null;

  constructor(file: string, status: number | null, message: string) {
    super(message);
    this.name = 'SnapshotError';
    this.file = file;
    this.status = status;
  }
}

function checkPublicEnvelope(path: string, json: unknown): void {
  if (!json || typeof json !== 'object') throw new SnapshotError(path, null, `${path} 不是 JSON 对象`);
  const envelope = json as Record<string, unknown>;
  if (envelope['schemaVersion'] !== PUBLIC_SCHEMA_VERSION) {
    throw new SnapshotError(path, null, `${path} 的 schemaVersion 为 ${String(envelope['schemaVersion'])}，前端只认 ${PUBLIC_SCHEMA_VERSION}`);
  }
  if (envelope['scope'] !== 'public') throw new SnapshotError(path, null, `${path} 不是公开切片（scope=${String(envelope['scope'])}）`);
}

export class StaticPublicProvider implements IntelDataProvider {
  private readonly baseUrl: string;
  private readonly overlayStore: PrivateOverlayStore;
  private readonly cache = new Map<string, Promise<unknown>>();
  private readonly failed = new Set<string>();

  constructor(baseUrl = '/', overlayStore: PrivateOverlayStore = NO_OVERLAY) {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    this.overlayStore = overlayStore;
  }

  // One promise per path for the life of the page. A rejected promise stays cached too: React's
  // `use()` re-renders on settle, and a fresh request on every render would loop forever.
  // `retryFailed()` is the only way a failed path is fetched again.
  private memo<T>(path: string, load: () => Promise<T>): Promise<T> {
    const cached = this.cache.get(path);
    if (cached) return cached as Promise<T>;
    const request = load();
    request.catch(() => this.failed.add(path));
    this.cache.set(path, request);
    return request;
  }

  private fetchJson<T>(path: string): Promise<T> {
    return this.memo(path, async () => {
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}`);
      } catch {
        throw new SnapshotError(path, null, `无法连接数据源（${path}）`);
      }
      if (!response.ok) throw new SnapshotError(path, response.status, `${path} 返回 HTTP ${response.status}`);
      let json: unknown;
      try {
        json = await response.json();
      } catch {
        throw new SnapshotError(path, response.status, `${path} 不是合法 JSON`);
      }
      checkPublicEnvelope(path, json);
      return json as T;
    });
  }

  retryFailed(): void {
    for (const path of this.failed) this.cache.delete(path);
    this.failed.clear();
  }

  loadPublicSnapshot<K extends PublicSnapshotFileKey>(file: K): Promise<PublicSnapshotFileMap[K]> {
    return this.fetchJson<PublicSnapshotFileMap[K]>(PUBLIC_DATA_FILES[file]);
  }

  loadEdition(date: string): Promise<EditionArchiveSnapshot> {
    const path = `data/editions/${date}.json`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return this.memo(path, () => Promise.reject(new SnapshotError(path, null, `版次日期格式无效：${date}`)));
    }
    return this.fetchJson<EditionArchiveSnapshot>(path);
  }

  loadPrivateOverlay(): Promise<PrivateOverlayBundle | null> {
    return this.overlayStore.load();
  }
}
