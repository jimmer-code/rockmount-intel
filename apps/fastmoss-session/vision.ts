// Pluggable vision backend used to locate captcha targets.
// Default: `gemini-api analyze` CLI (installed at ~/.local/bin/gemini-api).
// Optional: any OpenAI-compatible chat-completions endpoint with a vision model,
// or a fully custom command via FASTMOSS_VISION_CMD.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CaptchaPoint {
  x: number;
  y: number;
}

export interface VisionBackend {
  name: string;
  locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]>;
}

const CAPTCHA_PROMPT = (width: number, height: number, imageAreaTop: number) =>
  [
    'This is a Tencent click-captcha widget. The top strip shows the target icons that must be clicked, IN ORDER.',
    'The large image below the strip contains several small outlined icons (digits, letters, animals, buildings, faces, or symbols).',
    '',
    'Task: identify each target icon in the top strip, find the matching icon in the large image, and return its CENTER coordinates in the required click order.',
    '',
    'Rules:',
    `- Coordinates are pixels in THIS image's coordinate space, origin top-left. The image is ${width}x${height} pixels.`,
    `- The clickable picture area starts at approximately y=${imageAreaTop} (below the prompt strip).`,
    '- Icons may be rotated, scaled, or overlapping; match by shape. Two adjacent targets can overlap.',
    '- Return ONLY a JSON array like [{"x":123,"y":45},{"x":200,"y":100}] with exactly as many entries as there are target icons, in the required click order.',
  ].join('\n');

export function parsePointsJson(text: string): CaptchaPoint[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) throw new Error('vision response contains no JSON array');
  const parsed: unknown = JSON.parse(match[0]);
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 8) {
    throw new Error(`vision response is not a plausible point array: ${text.slice(0, 120)}`);
  }
  return parsed.map((p, i) => {
    const rec = p as Record<string, unknown>;
    const x = Number(rec?.['x']);
    const y = Number(rec?.['y']);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`bad point at index ${i}: ${JSON.stringify(p)}`);
    return { x, y };
  });
}

class GeminiCliVision implements VisionBackend {
  name = 'gemini-api-cli';
  private readonly bin: string;
  private readonly model: string | undefined;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.bin = env['FASTMOSS_VISION_GEMINI_BIN'] || path.join(os.homedir(), '.local', 'bin', 'gemini-api');
    this.model = env['FASTMOSS_VISION_MODEL'];
  }

  async locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]> {
    const args = ['analyze', '-i', imagePath];
    if (this.model) args.push('-m', this.model);
    args.push(CAPTCHA_PROMPT(width, height, imageAreaTop));
    const { stdout } = await execFileAsync(this.bin, args, { timeout: 90_000, maxBuffer: 4 * 1024 * 1024 });
    return parsePointsJson(stdout);
  }
}

class OpenAiVision implements VisionBackend {
  name = 'openai-compatible';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.baseUrl = (env['FASTMOSS_VISION_BASE_URL'] || '').replace(/\/+$/, '');
    this.apiKey = env['FASTMOSS_VISION_API_KEY'] || '';
    this.model = env['FASTMOSS_VISION_MODEL'] || 'gpt-4o';
    if (!this.baseUrl || !this.apiKey) throw new Error('FASTMOSS_VISION_BASE_URL and FASTMOSS_VISION_API_KEY are required');
  }

  async locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]> {
    const b64 = readFileSync(imagePath).toString('base64');
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: CAPTCHA_PROMPT(width, height, imageAreaTop) },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } },
            ],
          },
        ],
        temperature: 0,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`vision endpoint HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = json.choices?.[0]?.message?.content ?? '';
    return parsePointsJson(content);
  }
}

class CustomCommandVision implements VisionBackend {
  name = 'custom-cmd';
  private readonly template: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const cmd = env['FASTMOSS_VISION_CMD'] || '';
    if (!cmd) throw new Error('FASTMOSS_VISION_CMD is empty');
    this.template = cmd;
  }

  async locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]> {
    const prompt = CAPTCHA_PROMPT(width, height, imageAreaTop);
    const cmd = this.template.replaceAll('{image}', imagePath).replaceAll('{prompt}', prompt);
    const { stdout } = await execFileAsync('/bin/sh', ['-c', cmd], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
    return parsePointsJson(stdout);
  }
}

// Backend selection: FASTMOSS_VISION=gemini|openai|cmd (default: gemini).
export function createVisionBackend(env: NodeJS.ProcessEnv = process.env): VisionBackend {
  const kind = env['FASTMOSS_VISION'] || (env['FASTMOSS_VISION_CMD'] ? 'cmd' : 'gemini');
  if (kind === 'openai') return new OpenAiVision(env);
  if (kind === 'cmd') return new CustomCommandVision(env);
  return new GeminiCliVision(env);
}
