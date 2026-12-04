// Core types for the site-agnostic visual captcha toolkit.
import type { Page } from 'playwright-core';

export interface CaptchaPoint {
  x: number;
  y: number;
}

export interface ChallengeClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CapturedChallenge {
  status: 'captured';
  adapterId: string;
  clip: ChallengeClip;
  width: number;
  height: number;
  imageAreaTop: number;
  okCenter: CaptchaPoint | null;
  imagePng: Buffer;
  imagePath?: string;
  prompt: string;
}

export type CaptureOutcome =
  | CapturedChallenge
  | { status: 'absent' }
  | { status: 'unstable'; reason?: string };

export type ApplyOutcome = 'closed' | 'failed' | 'timeout';

// A site-agnostic widget adapter knows how to detect, screenshot, and click
// one family of visual captcha (e.g. Tencent icon-click, GeeTest, slider).
export interface ChallengeAdapter {
  readonly id: string;
  readonly minPoints: number;
  readonly maxPoints: number;
  waitForWidget(page: Page, timeoutMs?: number): Promise<boolean>;
  capture(page: Page, opts?: { debugPath?: string }): Promise<CaptureOutcome>;
  applyPoints(page: Page, capture: CapturedChallenge, points: CaptchaPoint[]): Promise<ApplyOutcome>;
  buildPrompt(capture: Pick<CapturedChallenge, 'width' | 'height' | 'imageAreaTop'>): string;
}

export interface VisionBackend {
  name: string;
  usedName?: string;
  describe?: () => string;
  locateTargets(imagePath: string, prompt: string): Promise<CaptchaPoint[]>;
}

export interface SolveResult {
  solved: boolean;
  attempts: number;
  reason?: string;
  vision?: string;
}

// Site-specific lifecycle hook registered into the MCP server so a single
// visual-captcha MCP server can serve FastMoss and any future site.
export interface SiteOpenContext {
  page: Page;
  adapter: ChallengeAdapter;
  finalize: (solved: boolean) => Promise<Record<string, unknown>>;
  close: () => Promise<void>;
}

export type SiteOpenOutcome =
  | { status: 'already_valid'; detail: Record<string, unknown> }
  | { status: 'failed'; reason: string; detail?: Record<string, unknown> }
  | { status: 'challenge_ready'; context: SiteOpenContext };

export interface SiteSessionHandler {
  readonly id: string;
  readonly description: string;
  status(): Promise<Record<string, unknown>>;
  ensure(opts?: { force?: boolean }): Promise<Record<string, unknown>>;
  openForInteractiveSolve(opts?: { force?: boolean }): Promise<SiteOpenOutcome>;
}
