// Tencent Cloud Captcha (TCaptcha) icon-click adapter (subcapclass 2408).
// Site-agnostic: works on any page displaying the Tencent ordered icon widget.
import type { Page } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  ApplyOutcome,
  CaptchaPoint,
  CapturedChallenge,
  CaptureOutcome,
  ChallengeAdapter,
  ChallengeClip,
} from '../types.ts';

export const TENCENT_ICON_SELECTOR = '.tencent-captcha-dy__image-area, [class*="tencent-captcha"][class*="image-area"]';

interface RawGeometry {
  clip: ChallengeClip;
  imageAreaTop: number;
  okCenter: CaptchaPoint | null;
}

type GeometryState = { status: 'absent' } | { status: 'bad_rect' } | ({ status: 'ok' } & RawGeometry);

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isNavigationRace(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /Execution context was destroyed|Target closed|has been closed|frame was detached/i.test(msg);
}

const GEOMETRY_JS = `(() => {
  const area = document.querySelector('${TENCENT_ICON_SELECTOR}');
  if (!area) return { status: 'absent' };
  const areaRect = area.getBoundingClientRect();
  if (area.offsetParent === null) return { status: 'absent' };
  if (areaRect.width < 50 || areaRect.height < 50 || areaRect.bottom < 0) return { status: 'bad_rect' };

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

export const TENCENT_FAILED_TEXT_RE = 'verification failed|verify failed|验证失败|falha na verifica';
// TCaptcha keeps the modal open on success and paints a success overlay instead
// of removing it, so callers must treat this text as a verified outcome.
export const TENCENT_SUCCEEDED_TEXT_RE =
  'verifica(?:ção|cao)\\s+conclu(?:ída|ida)|verification\\s+(?:completed|successful)|验证(?:成功|通过)|verificado\\s+com\\s+sucesso';

const VISIBILITY_JS = `(() => {
  const area = document.querySelector('${TENCENT_ICON_SELECTOR}');
  const visible = !!area && area.offsetParent !== null;
  const text = document.body.innerText || '';
  const failed = new RegExp(${JSON.stringify(TENCENT_FAILED_TEXT_RE)}, 'i').test(text);
  const succeeded = new RegExp(${JSON.stringify(TENCENT_SUCCEEDED_TEXT_RE)}, 'i').test(text);
  return { visible, failed, succeeded };
})()`;

async function probeGeometry(page: Page): Promise<GeometryState> {
  try {
    return (await page.evaluate(GEOMETRY_JS)) as GeometryState;
  } catch (error) {
    if (isNavigationRace(error)) return { status: 'absent' };
    throw error;
  }
}

async function waitForStableImage(page: Page, clip: ChallengeClip, timeoutMs = 8_000): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  let prev: Buffer | null = null;
  while (Date.now() < deadline) {
    const shot = await page.screenshot({ clip });
    if (prev && shot.equals(prev)) {
      await sleep(350);
      return page.screenshot({ clip });
    }
    prev = shot;
    await sleep(400);
  }
  return page.screenshot({ clip });
}

async function waitForOutcome(page: Page, timeoutMs: number): Promise<ApplyOutcome> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const state = (await page.evaluate(VISIBILITY_JS)) as { visible: boolean; failed: boolean; succeeded: boolean };
      if (state.succeeded) return 'closed';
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

export function buildTencentIconPrompt(capture: Pick<CapturedChallenge, 'width' | 'height' | 'imageAreaTop'>): string {
  return [
    'In the top-left of this image there is a small strip showing a sequence of icons after a label like "Select in order:".',
    'The large picture below the strip contains several small outlined icons (digits, letters, animals, buildings, faces, or symbols).',
    'Task: for each icon in the strip sequence, find the matching icon in the large picture and return its CENTER coordinates, in the strip order.',
    '',
    'Rules:',
    `- Coordinates are pixels in THIS image's coordinate space, origin top-left. The image is ${Math.round(capture.width)}x${Math.round(capture.height)} pixels.`,
    `- The clickable picture area starts at approximately y=${Math.round(capture.imageAreaTop)} (below the strip).`,
    '- Icons may be rotated, scaled, or overlapping; match by shape. Two adjacent targets can overlap.',
    '- Return ONLY a JSON array like [{"x":123,"y":45},{"x":200,"y":100}] with exactly one entry per strip icon.',
  ].join('\n');
}

export const tencentIconClickAdapter: ChallengeAdapter = {
  id: 'tencent-icon',
  minPoints: 2,
  maxPoints: 6,

  buildPrompt: buildTencentIconPrompt,

  async waitForWidget(page: Page, timeoutMs = 20_000): Promise<boolean> {
    try {
      await page.waitForSelector(TENCENT_ICON_SELECTOR, { state: 'visible', timeout: timeoutMs });
      return true;
    } catch {
      return false;
    }
  },

  async capture(page: Page, opts?: { debugPath?: string }): Promise<CaptureOutcome> {
    await sleep(700);
    const state = await probeGeometry(page);
    if (state.status === 'absent') return { status: 'absent' };
    if (state.status === 'bad_rect') return { status: 'unstable', reason: 'bad_rect' };

    const imagePng = await waitForStableImage(page, state.clip);
    if (opts?.debugPath) {
      mkdirSync(path.dirname(opts.debugPath), { recursive: true });
      writeFileSync(opts.debugPath, imagePng);
    }

    const width = state.clip.width;
    const height = state.clip.height;
    return {
      status: 'captured',
      adapterId: 'tencent-icon',
      clip: state.clip,
      width,
      height,
      imageAreaTop: state.imageAreaTop,
      okCenter: state.okCenter,
      imagePng,
      ...(opts?.debugPath ? { imagePath: opts.debugPath } : {}),
      prompt: buildTencentIconPrompt({ width, height, imageAreaTop: state.imageAreaTop }),
    };
  },

  async applyPoints(page: Page, capture: CapturedChallenge, points: CaptchaPoint[]): Promise<ApplyOutcome> {
    for (const p of points) {
      const x = capture.clip.x + p.x;
      const y = capture.clip.y + p.y;
      await page.mouse.move(x - 30 + Math.random() * 20, y - 30 + Math.random() * 20);
      await sleep(180 + Math.random() * 240);
      await page.mouse.click(x, y);
      await sleep(320 + Math.random() * 380);
    }

    if (capture.okCenter) {
      await page.mouse.click(capture.okCenter.x, capture.okCenter.y);
    } else {
      await page.mouse.click(capture.clip.x + capture.clip.width / 2, capture.clip.y + capture.clip.height + 22);
    }

    const outcome = await waitForOutcome(page, 7_000);
    if (outcome !== 'closed') {
      await sleep(1_600);
    }
    return outcome;
  },
};

const ADAPTER_REGISTRY: Record<string, ChallengeAdapter> = {
  [tencentIconClickAdapter.id]: tencentIconClickAdapter,
};

export function getChallengeAdapter(id: string): ChallengeAdapter | undefined {
  return ADAPTER_REGISTRY[id];
}

export function listChallengeAdapters(): string[] {
  return Object.keys(ADAPTER_REGISTRY);
}
