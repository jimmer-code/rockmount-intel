// Pure vision backends for unattended captcha solving: image + prompt -> points.
// Intentionally excludes heavy coding-agent CLIs (codex/claude/kimi/gemini-cli);
// interactive harnesses should use the MCP server's capture -> click flow so the
// active harness inspects the image directly with zero extra API keys.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CaptchaPoint, VisionBackend } from './types.ts';

const execFileAsync = promisify(execFile);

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
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`bad point at index ${i}: ${JSON.stringify(p)}`);
    }
    return { x, y };
  });
}

function readEnv(env: NodeJS.ProcessEnv, primary: string, legacy?: string): string | undefined {
  const value = env[primary] || (legacy ? env[legacy] : undefined);
  return value ? value : undefined;
}

function binOnPath(name: string, env: NodeJS.ProcessEnv, binExists: (p: string) => boolean): string | undefined {
  for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (binExists(candidate)) return candidate;
  }
  return undefined;
}

function localBin(name: string, binExists: (p: string) => boolean): string | undefined {
  const p = path.join(os.homedir(), '.local', 'bin', name);
  return binExists(p) ? p : undefined;
}

async function runCli(bin: string, args: string[], timeoutMs: number, cwd = os.tmpdir()): Promise<string> {
  const { stdout } = await execFileAsync(bin, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, cwd });
  return stdout;
}

class GeminiApiCliVision implements VisionBackend {
  name = 'gemini-api';
  private readonly bin: string;
  private readonly model: string | undefined;

  constructor(bin: string, model: string | undefined) {
    this.bin = bin;
    this.model = model;
  }

  async locateTargets(imagePath: string, prompt: string): Promise<CaptchaPoint[]> {
    const args = ['analyze', '-i', imagePath];
    if (this.model) args.push('-m', this.model);
    args.push(prompt);
    return parsePointsJson(await runCli(this.bin, args, 90_000));
  }
}

class GeminiRestVision implements VisionBackend {
  name = 'gemini-rest';
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model: string) {
    this.apiKey = apiKey;
    this.model = model;
  }

  async locateTargets(imagePath: string, prompt: string): Promise<CaptchaPoint[]> {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inline_data: { mime_type: 'image/png', data: readFileSync(imagePath).toString('base64') } },
              ],
            },
          ],
          generationConfig: { temperature: 0 },
        }),
        signal: AbortSignal.timeout(90_000),
      },
    );
    if (!res.ok) throw new Error(`gemini REST HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
    const json = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const text = (json.candidates?.[0]?.content?.parts ?? []).map(p => p.text ?? '').join('\n');
    return parsePointsJson(text);
  }
}

class OpenAiVision implements VisionBackend {
  name = 'openai';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.baseUrl = (readEnv(env, 'VISUAL_CAPTCHA_VISION_BASE_URL', 'FASTMOSS_VISION_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.apiKey = readEnv(env, 'VISUAL_CAPTCHA_VISION_API_KEY', 'FASTMOSS_VISION_API_KEY') || env['OPENAI_API_KEY'] || '';
    this.model = readEnv(env, 'VISUAL_CAPTCHA_VISION_MODEL', 'FASTMOSS_VISION_MODEL') || 'gpt-4o';
    if (!this.apiKey) throw new Error('OPENAI_API_KEY (or VISUAL_CAPTCHA_VISION_API_KEY) is required');
  }

  async locateTargets(imagePath: string, prompt: string): Promise<CaptchaPoint[]> {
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
              { type: 'text', text: prompt },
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
    return parsePointsJson(json.choices?.[0]?.message?.content ?? '');
  }
}

class CustomCommandVision implements VisionBackend {
  name = 'custom-cmd';
  private readonly template: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const cmd = readEnv(env, 'VISUAL_CAPTCHA_VISION_CMD', 'FASTMOSS_VISION_CMD') || '';
    if (!cmd) throw new Error('VISUAL_CAPTCHA_VISION_CMD is empty');
    this.template = cmd;
  }

  async locateTargets(imagePath: string, prompt: string): Promise<CaptchaPoint[]> {
    const cmd = this.template.replaceAll('{image}', imagePath).replaceAll('{prompt}', prompt.replaceAll("'", "'\\''"));
    const { stdout } = await execFileAsync('/bin/sh', ['-c', cmd], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
    return parsePointsJson(stdout);
  }
}

export interface DetectedBackend {
  name: string;
  build: () => VisionBackend;
}

export function detectVisionBackends(
  env: NodeJS.ProcessEnv = process.env,
  binExists: (p: string) => boolean = existsSync,
): DetectedBackend[] {
  const out: DetectedBackend[] = [];
  const find = (name: string): string | undefined => binOnPath(name, env, binExists) ?? localBin(name, binExists);

  const geminiApiBin = readEnv(env, 'VISUAL_CAPTCHA_GEMINI_BIN', 'FASTMOSS_VISION_GEMINI_BIN') || find('gemini-api');
  if (geminiApiBin && binExists(geminiApiBin)) {
    const model = readEnv(env, 'VISUAL_CAPTCHA_VISION_MODEL', 'FASTMOSS_VISION_MODEL');
    out.push({ name: 'gemini-api', build: () => new GeminiApiCliVision(geminiApiBin, model) });
  }

  const geminiKey = env['GEMINI_API_KEY'] || env['GOOGLE_API_KEY'];
  if (geminiKey) {
    const model = readEnv(env, 'VISUAL_CAPTCHA_VISION_MODEL', 'FASTMOSS_VISION_MODEL') || 'gemini-2.5-flash';
    out.push({ name: 'gemini-rest', build: () => new GeminiRestVision(geminiKey, model) });
  }

  const hasOpenAi = Boolean(
    env['OPENAI_API_KEY'] ||
      (readEnv(env, 'VISUAL_CAPTCHA_VISION_BASE_URL', 'FASTMOSS_VISION_BASE_URL') &&
        readEnv(env, 'VISUAL_CAPTCHA_VISION_API_KEY', 'FASTMOSS_VISION_API_KEY')),
  );
  if (hasOpenAi) {
    out.push({ name: 'openai', build: () => new OpenAiVision(env) });
  }

  return out;
}

export class ChainVision implements VisionBackend {
  name = 'auto';
  usedName: string | undefined;
  private cursor = 0;
  private readonly dead = new Set<number>();
  private readonly backends: DetectedBackend[];

  constructor(backends: DetectedBackend[]) {
    this.backends = backends;
  }

  describe(): string {
    return this.backends.map((b, i) => (this.dead.has(i) ? `${b.name}(dead)` : b.name)).join(' > ') || 'none';
  }

  async locateTargets(imagePath: string, prompt: string): Promise<CaptchaPoint[]> {
    let lastError: unknown = new Error('no_vision_backend');
    const n = this.backends.length;
    for (let step = 0; step < n; step++) {
      const idx = (this.cursor + step) % n;
      if (this.dead.has(idx)) continue;
      try {
        const backend = this.backends[idx]!.build();
        const points = await backend.locateTargets(imagePath, prompt);
        this.cursor = idx;
        this.usedName = this.backends[idx]!.name;
        return points;
      } catch (error) {
        lastError = error;
        const msg = error instanceof Error ? error.message : String(error);
        if (!/JSON array|plausible point array|bad point/i.test(msg)) this.dead.add(idx);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

export function createVisionBackend(env: NodeJS.ProcessEnv = process.env): VisionBackend {
  if (readEnv(env, 'VISUAL_CAPTCHA_VISION_CMD', 'FASTMOSS_VISION_CMD')) {
    return new CustomCommandVision(env);
  }

  const kind = readEnv(env, 'VISUAL_CAPTCHA_VISION', 'FASTMOSS_VISION') || 'auto';
  if (kind === 'auto') {
    return new ChainVision(detectVisionBackends(env));
  }

  const pinned = detectVisionBackends(env).find(b => b.name === kind || b.name.startsWith(`${kind}-`));
  if (pinned) return pinned.build();
  if (kind === 'openai') return new OpenAiVision(env);
  throw new Error(`unknown or unavailable vision backend: ${kind}`);
}

let sharedBackend: VisionBackend | null = null;
let sharedConfigKey = '';

function visionEnvSignature(env: NodeJS.ProcessEnv): string {
  return [
    env['VISUAL_CAPTCHA_VISION'] ?? '',
    env['FASTMOSS_VISION'] ?? '',
    env['VISUAL_CAPTCHA_VISION_CMD'] ?? '',
    env['FASTMOSS_VISION_CMD'] ?? '',
    env['VISUAL_CAPTCHA_VISION_MODEL'] ?? '',
    env['FASTMOSS_VISION_MODEL'] ?? '',
    env['VISUAL_CAPTCHA_VISION_BASE_URL'] ?? '',
    env['FASTMOSS_VISION_BASE_URL'] ?? '',
    env['VISUAL_CAPTCHA_VISION_API_KEY'] ?? '',
    env['FASTMOSS_VISION_API_KEY'] ?? '',
    env['VISUAL_CAPTCHA_GEMINI_BIN'] ?? '',
    env['FASTMOSS_VISION_GEMINI_BIN'] ?? '',
    env['GEMINI_API_KEY'] ?? '',
    env['GOOGLE_API_KEY'] ?? '',
    env['OPENAI_API_KEY'] ?? '',
  ].join('|');
}

// Reuses one ChainVision instance across requests in long-lived services so
// dead-backend skips and last-good-backend memoization actually persist.
export function getSharedVisionBackend(env: NodeJS.ProcessEnv = process.env): VisionBackend {
  const sig = visionEnvSignature(env);
  if (!sharedBackend || sharedConfigKey !== sig) {
    sharedBackend = createVisionBackend(env);
    sharedConfigKey = sig;
  }
  return sharedBackend;
}

export function resetSharedVisionBackend(): void {
  sharedBackend = null;
  sharedConfigKey = '';
}
