// Vision-driven solver for the Tencent captcha popup FastMoss shows when an API
// call returns MSG_SAFE_0001. Handles the icon-click challenge (subcapclass 2408):
// read the target strip, click the matching icons in order, hit OK, retry on failure.
import type { Page } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VisionBackend, CaptchaPoint } from './vision.ts';

export interface SolveResult {
  solved: boolean;
  attempts: number;
  reason?: string;
}

interface CaptchaGeometry {
  clip: { x: number; y: number; width: number; height: number };
  imageAreaTop: number;
  okCenter: { x: number; y: number } | null;
}

const IMAGE_AREA_SELECTOR = '.tencent-captcha-dy__image-area, [class*="tencent-captcha"][class*="image-area"]';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Browser-side probes are passed as strings: the repo tsconfig has no DOM lib,
// and string evaluation keeps the page context free of Node type requirements.
const GEOMETRY_JS = `(() => {
  const area = document.querySelector('.tencent-captcha-dy__image-area, [class*="tencent-captcha"][class*="image-area"]');
  if (!area) return { status: 'absent' };
  const areaRect = area.getBoundingClientRect();
  // A display:none widget reports a zero rect: that means closed, not unstable.
  if (area.offsetParent === null) return { status: 'absent' };
  if (areaRect.width < 50 || areaRect.height < 50 || areaRect.bottom < 0) return { status: 'bad_rect' };

  // Walk up from the image area to the smallest ancestor containing the prompt strip.
  let root = area.parentElement;
  let promptEl = null;
  while (root) {
    promptEl = [...root.querySelectorAll('*')].find(el =>
      el.children.length === 0 && /select in order|依次点击|clique em ordem|seleccione/i.test(el.textContent || ''),
    ) ?? null;
    if (promptEl) break;
    if (root === document.body) break;
    root = root.parentElement;
  }
  const promptRect = promptEl ? promptEl.getBoundingClientRect() : null;
  // Only trust a prompt strip near the image area; page text can match too.
  const promptTop = promptRect && promptRect.top > areaRect.top - 120 && promptRect.top < areaRect.bottom
    ? promptRect.top
    : areaRect.top - 40;

  const top = Math.min(promptTop, areaRect.top) - 6;
  const left = areaRect.left;
  const width = areaRect.width;
  const clipTop = Math.max(0, top);
  const height = areaRect.bottom - clipTop + 4;
  if (height <= 0 || width <= 0) return { status: 'bad_rect' };

  let okCenter = null;
  const container = root || area.parentElement || document.body;
  const okEl = [...container.querySelectorAll('button, div, a, span')].find(el => {
    const text = (el.textContent || '').trim();
    const r = el.getBoundingClientRect();
    return /^ok$/i.test(text) && r.width > 40 && r.height > 15 && r.width < 400 && el.offsetParent !== null && r.top > areaRect.bottom - 10;
  });
  if (okEl) {
    const r = okEl.getBoundingClientRect();
    okCenter = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  return {
    status: 'ok',
    clip: { x: Math.max(0, left - 4), y: clipTop, width: width + 8, height },
    imageAreaTop: areaRect.top - clipTop,
    okCenter,
  };
})()`;

const VISIBILITY_JS = `(() => {
  const area = document.querySelector('.tencent-captcha-dy__image-area, [class*="tencent-captcha"][class*="image-area"]');
  const visible = !!area && area.offsetParent !== null;
  const text = document.body.innerText || '';
  const failed = /verification failed|verify failed|验证失败|falha na verifica/i.test(text);
  return { visible, failed };
})()`;

type GeometryState = { status: 'absent' } | { status: 'bad_rect' } | ({ status: 'ok' } & CaptchaGeometry);

// After a successful verify the frontend often reloads the page; evaluate calls
// racing that navigation throw. Treat those as the widget being gone.
function isNavigationRace(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /Execution context was destroyed|Target closed|has been closed|frame was detached/i.test(msg);
}

// Finds the captcha popup geometry: union of the prompt strip and the clickable
// image area, plus the OK button center. All in CSS pixels.
async function captchaGeometry(page: Page): Promise<GeometryState> {
  try {
    return (await page.evaluate(GEOMETRY_JS)) as GeometryState;
  } catch (error) {
    if (isNavigationRace(error)) return { status: 'absent' };
    throw error;
  }
}

async function waitForOutcome(page: Page, timeoutMs: number): Promise<'closed' | 'failed' | 'timeout'> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const state = (await page.evaluate(VISIBILITY_JS)) as { visible: boolean; failed: boolean };
      if (!state.visible) return 'closed';
      if (state.failed) return 'failed';
    } catch (error) {
      if (isNavigationRace(error)) return 'closed';
      throw error;
    }
    await sleep(250);
  }
  return 'timeout';
}

// The widget shows a spinner while the sprite loads; screenshotting then gives
// the vision model an unusable frame. Poll screenshots until pixels stabilize.
async function waitForStableImage(page: Page, clip: CaptchaGeometry['clip'], timeoutMs = 8_000): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  let prev: Buffer | null = null;
  while (Date.now() < deadline) {
    const shot = await page.screenshot({ clip });
    if (prev && shot.equals(prev)) {
      await sleep(350); // one more beat to catch a just-finished fade-in
      return page.screenshot({ clip });
    }
    prev = shot;
    await sleep(400);
  }
  return page.screenshot({ clip });
}

// Solves the captcha currently visible (or about to appear) on the page.
// Screenshots land in FASTMOSS_DEBUG_DIR when set, otherwise the system temp dir.
export async function solveTencentCaptcha(
  page: Page,
  vision: VisionBackend,
  opts: { maxAttempts?: number; debugDir?: string } = {},
): Promise<SolveResult> {
  const maxAttempts = opts.maxAttempts ?? 5;
  const debugDir = opts.debugDir ?? process.env['FASTMOSS_DEBUG_DIR'] ?? path.join(os.tmpdir(), 'fastmoss-session-debug');
  mkdirSync(debugDir, { recursive: true });

  // Wait for the challenge image to render.
  try {
    await page.waitForSelector(IMAGE_AREA_SELECTOR, { state: 'visible', timeout: 20_000 });
  } catch {
    return { solved: false, attempts: 0, reason: 'captcha_not_shown' };
  }

  let attempts = 0;
  let geometryRetries = 0;
  while (attempts < maxAttempts) {
    await sleep(700); // let the image finish rendering

    const state = await captchaGeometry(page);
    if (state.status === 'absent') return { solved: true, attempts }; // popup vanished on its own
    if (state.status === 'bad_rect') {
      // Post-attempt bad_rect usually means the success animation collapsed the
      // widget (scale/transform keeps offsetParent but degenerates the rect):
      // treat as closed. Before any attempt it means still animating in.
      if (attempts > 0) return { solved: true, attempts };
      geometryRetries++;
      if (geometryRetries > 10) return { solved: false, attempts, reason: 'captcha_geometry_unstable' };
      continue;
    }
    const geo = state;
    attempts++;

    const shotPath = path.join(debugDir, `captcha-attempt-${attempts}.png`);
    const buf = await waitForStableImage(page, geo.clip);
    writeFileSync(shotPath, buf);

    let points: CaptchaPoint[] | null = null;
    let lastVisionError = '';
    // Vision backends occasionally answer with prose instead of JSON; retry within the attempt.
    for (let vi = 0; vi < 3 && !points; vi++) {
      try {
        points = await vision.locateTargets(shotPath, geo.clip.width, geo.clip.height, geo.imageAreaTop);
      } catch (error) {
        lastVisionError = error instanceof Error ? error.message : 'unknown';
      }
      if (!points) await sleep(600 + Math.random() * 800);
    }
    if (!points) {
      // Don't abandon the whole run: the widget may just have given a bad frame.
      // Retry the loop (re-screenshots the same challenge); last resort = exhausted attempts.
      if (attempts >= maxAttempts) {
        return { solved: false, attempts, reason: `vision_error: ${lastVisionError}`.slice(0, 200) };
      }
      continue;
    }
    if (points.length < 2 || points.length > 6) {
      return { solved: false, attempts, reason: `implausible_target_count_${points.length}` };
    }

    // Click the targets in order with human-ish pacing.
    for (const p of points) {
      const x = geo.clip.x + p.x;
      const y = geo.clip.y + p.y;
      await page.mouse.move(x - 30 + Math.random() * 20, y - 30 + Math.random() * 20);
      await sleep(180 + Math.random() * 240);
      await page.mouse.click(x, y);
      await sleep(320 + Math.random() * 380);
    }

    if (geo.okCenter) {
      await page.mouse.click(geo.okCenter.x, geo.okCenter.y);
    } else {
      // Fallback: the OK bar sits right below the image area.
      await page.mouse.click(geo.clip.x + geo.clip.width / 2, geo.clip.y + geo.clip.height + 22);
    }

    const outcome = await waitForOutcome(page, 7_000);
    if (outcome === 'closed') return { solved: true, attempts };
    // failure or timeout: the widget auto-refreshes; wait for the new image before retrying
    await sleep(1_600);
  }
  return { solved: false, attempts, reason: 'max_attempts_exceeded' };
}
