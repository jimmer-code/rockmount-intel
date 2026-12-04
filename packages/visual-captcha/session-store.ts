// In-memory store for active interactive captcha sessions (open -> inspect -> click).
// Keeps Playwright contexts bounded with a TTL so abandoned sessions never leak browsers.
import { randomUUID } from 'node:crypto';
import type { CaptchaPoint, CapturedChallenge, SiteOpenContext } from './types.ts';

export interface InteractiveSessionRecord {
  id: string;
  siteId: string;
  context: SiteOpenContext;
  lastCapture: CapturedChallenge;
  attempts: number;
  createdAt: number;
  expiresAt: number;
}

export type OpenInteractiveResult =
  | { status: 'captured'; sessionId: string; capture: CapturedChallenge; attempts: number }
  | { status: 'solved_on_open'; detail: Record<string, unknown> }
  | { status: 'failed'; reason: string };

export type SubmitPointsResult =
  | { status: 'solved'; attempts: number; detail: Record<string, unknown> }
  | { status: 'retry'; sessionId: string; attempts: number; reason: string; capture: CapturedChallenge }
  | { status: 'failed'; attempts: number; reason: string };

export class ChallengeSessionStore {
  private readonly sessions = new Map<string, InteractiveSessionRecord>();
  private readonly ttlMs: number;
  private readonly maxCaptureRetries: number;

  constructor(opts: { ttlMs?: number; maxCaptureRetries?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? 5 * 60_000;
    this.maxCaptureRetries = opts.maxCaptureRetries ?? 6;
  }

  get size(): number {
    return this.sessions.size;
  }

  async sweepExpired(now = Date.now()): Promise<number> {
    let closed = 0;
    for (const [id, rec] of this.sessions.entries()) {
      if (rec.expiresAt <= now) {
        this.sessions.delete(id);
        await rec.context.close().catch(() => undefined);
        closed++;
      }
    }
    return closed;
  }

  private async captureStable(context: SiteOpenContext): Promise<CapturedChallenge | { status: 'absent' } | { status: 'unstable' }> {
    for (let i = 0; i < this.maxCaptureRetries; i++) {
      const outcome = await context.adapter.capture(context.page);
      if (outcome.status === 'captured') return outcome;
      if (outcome.status === 'absent') return { status: 'absent' };
    }
    return { status: 'unstable' };
  }

  async register(siteId: string, context: SiteOpenContext): Promise<OpenInteractiveResult> {
    await this.sweepExpired();
    const shown = await context.adapter.waitForWidget(context.page, 20_000);
    if (!shown) {
      await context.close().catch(() => undefined);
      return { status: 'failed', reason: 'captcha_not_shown' };
    }

    const captured = await this.captureStable(context);
    if (captured.status === 'absent') {
      const detail = await context.finalize(true);
      await context.close().catch(() => undefined);
      return { status: 'solved_on_open', detail };
    }
    if (captured.status === 'unstable') {
      await context.close().catch(() => undefined);
      return { status: 'failed', reason: 'captcha_geometry_unstable' };
    }

    const id = randomUUID();
    const now = Date.now();
    this.sessions.set(id, {
      id,
      siteId,
      context,
      lastCapture: captured,
      attempts: 0,
      createdAt: now,
      expiresAt: now + this.ttlMs,
    });
    return { status: 'captured', sessionId: id, capture: captured, attempts: 0 };
  }

  async submitPoints(sessionId: string, points: CaptchaPoint[]): Promise<SubmitPointsResult> {
    await this.sweepExpired();
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      return { status: 'failed', attempts: 0, reason: 'session_not_found_or_expired' };
    }

    const { adapter } = rec.context;
    if (points.length < adapter.minPoints || points.length > adapter.maxPoints) {
      return {
        status: 'failed',
        attempts: rec.attempts,
        reason: `implausible_target_count_${points.length}_expected_${adapter.minPoints}_to_${adapter.maxPoints}`,
      };
    }

    rec.attempts++;
    rec.expiresAt = Date.now() + this.ttlMs;
    const outcome = await adapter.applyPoints(rec.context.page, rec.lastCapture, points);

    if (outcome === 'closed') {
      this.sessions.delete(sessionId);
      const detail = await rec.context.finalize(true);
      await rec.context.close().catch(() => undefined);
      return { status: 'solved', attempts: rec.attempts, detail };
    }

    const next = await this.captureStable(rec.context);
    if (next.status === 'absent') {
      this.sessions.delete(sessionId);
      const detail = await rec.context.finalize(true);
      await rec.context.close().catch(() => undefined);
      return { status: 'solved', attempts: rec.attempts, detail };
    }
    if (next.status === 'unstable') {
      this.sessions.delete(sessionId);
      await rec.context.close().catch(() => undefined);
      return { status: 'failed', attempts: rec.attempts, reason: 'captcha_geometry_unstable_after_retry' };
    }

    rec.lastCapture = next;
    return {
      status: 'retry',
      sessionId,
      attempts: rec.attempts,
      reason: outcome === 'failed' ? 'verification_failed' : 'verification_timeout',
      capture: next,
    };
  }

  async close(sessionId: string): Promise<boolean> {
    const rec = this.sessions.get(sessionId);
    if (!rec) return false;
    this.sessions.delete(sessionId);
    await rec.context.close().catch(() => undefined);
    return true;
  }

  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(all.map(rec => rec.context.close().catch(() => undefined)));
  }
}
