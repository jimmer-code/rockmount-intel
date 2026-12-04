// Site-agnostic automatic solve loop built on top of ChallengeAdapter + VisionBackend.
import type { Page } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CaptchaPoint, ChallengeAdapter, SolveResult, VisionBackend } from './types.ts';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export interface SolveChallengeOptions {
  maxAttempts?: number;
  debugDir?: string;
  waitTimeoutMs?: number;
  visionRetries?: number;
}

export async function solveChallenge(
  page: Page,
  adapter: ChallengeAdapter,
  vision: VisionBackend,
  opts: SolveChallengeOptions = {},
): Promise<SolveResult> {
  const maxAttempts = opts.maxAttempts ?? 5;
  const visionRetries = opts.visionRetries ?? 3;
  const debugDir = opts.debugDir ?? process.env['VISUAL_CAPTCHA_DEBUG_DIR'] ?? process.env['FASTMOSS_DEBUG_DIR'] ?? path.join(os.tmpdir(), 'visual-captcha-debug');
  mkdirSync(debugDir, { recursive: true });

  const shown = await adapter.waitForWidget(page, opts.waitTimeoutMs ?? 20_000);
  if (!shown) {
    return { solved: false, attempts: 0, reason: 'captcha_not_shown' };
  }

  let attempts = 0;
  let unstableRetries = 0;
  while (attempts < maxAttempts) {
    const debugPath = path.join(debugDir, `${adapter.id}-attempt-${attempts + 1}.png`);
    const captured = await adapter.capture(page, { debugPath });
    if (captured.status === 'absent') {
      return { solved: true, attempts, vision: vision.usedName ?? vision.name };
    }
    if (captured.status === 'unstable') {
      if (attempts > 0) {
        return { solved: true, attempts, vision: vision.usedName ?? vision.name };
      }
      unstableRetries++;
      if (unstableRetries > 10) {
        return { solved: false, attempts, reason: 'captcha_geometry_unstable' };
      }
      continue;
    }

    attempts++;
    let points: CaptchaPoint[] | null = null;
    let lastVisionError = '';
    for (let vi = 0; vi < visionRetries && !points; vi++) {
      try {
        points = await vision.locateTargets(captured.imagePath ?? debugPath, captured.prompt);
      } catch (error) {
        lastVisionError = error instanceof Error ? error.message : 'unknown';
      }
      if (!points && vi + 1 < visionRetries) {
        await sleep(600 + Math.random() * 800);
      }
    }

    if (!points) {
      if (attempts >= maxAttempts) {
        return {
          solved: false,
          attempts,
          reason: `vision_error: ${lastVisionError}`.slice(0, 200),
          vision: vision.usedName ?? vision.name,
        };
      }
      continue;
    }

    if (points.length < adapter.minPoints || points.length > adapter.maxPoints) {
      return {
        solved: false,
        attempts,
        reason: `implausible_target_count_${points.length}`,
        vision: vision.usedName ?? vision.name,
      };
    }

    const outcome = await adapter.applyPoints(page, captured, points);
    if (outcome === 'closed') {
      return { solved: true, attempts, vision: vision.usedName ?? vision.name };
    }
  }

  return {
    solved: false,
    attempts,
    reason: 'max_attempts_exceeded',
    vision: vision.usedName ?? vision.name,
  };
}
