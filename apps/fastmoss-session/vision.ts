// Pluggable vision backend used to locate captcha targets.
// Default mode is `auto`: detect whatever harness already exists on this
// machine (dedicated vision CLIs, API keys in env, or agent CLIs) and use it
// without any model configuration. Explicit selection stays available via
// FASTMOSS_VISION=<name> for pinning a single backend.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
  /** Name of the backend that produced the last successful answer (chain backends only). */
  usedName?: string;
  locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]>;
}

// Deliberately captcha-agnostic: this is a pure visual matching task and some
// models refuse on the word "captcha". The strip IS the question, so it must
// stay in the screenshot — we just describe it neutrally.
const LOCATE_PROMPT = (width: number, height: number, imageAreaTop: number) =>
  [
    'In the top-left of this image there is a small strip showing a sequence of icons after a label like "Select in order:".',
    'The large picture below the strip contains several small outlined icons (digits, letters, animals, buildings, faces, or symbols).',
    'Task: for each icon in the strip sequence, find the matching icon in the large picture and return its CENTER coordinates, in the strip order.',
    '',
    'Rules:',
    `- Coordinates are pixels in THIS image's coordinate space, origin top-left. The image is ${width}x${height} pixels.`,
    `- The clickable picture area starts at approximately y=${imageAreaTop} (below the strip).`,
    '- Icons may be rotated, scaled, or overlapping; match by shape. Two adjacent targets can overlap.',
    '- Return ONLY a JSON array like [{"x":123,"y":45},{"x":200,"y":100}] with exactly one entry per strip icon.',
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

// ---------------------------------------------------------------------------
// Concrete backends
// ---------------------------------------------------------------------------

class GeminiApiCliVision implements VisionBackend {
  name = 'gemini-api';
  private readonly bin: string;
  private readonly model: string | undefined;
  constructor(bin: string, model: string | undefined) {
    this.bin = bin;
    this.model = model;
  }

  async locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]> {
    const args = ['analyze', '-i', imagePath];
    if (this.model) args.push('-m', this.model);
    args.push(LOCATE_PROMPT(width, height, imageAreaTop));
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

  async locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]> {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: LOCATE_PROMPT(width, height, imageAreaTop) },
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
    this.baseUrl = (env['FASTMOSS_VISION_BASE_URL'] || 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.apiKey = env['FASTMOSS_VISION_API_KEY'] || env['OPENAI_API_KEY'] || '';
    this.model = env['FASTMOSS_VISION_MODEL'] || 'gpt-4o';
    if (!this.apiKey) throw new Error('OPENAI_API_KEY (or FASTMOSS_VISION_API_KEY) is required');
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
              { type: 'text', text: LOCATE_PROMPT(width, height, imageAreaTop) },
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

// Generic one-shot agent CLI: the prompt references the image path and the CLI
// reads it with its own file tooling.
class AgentCliVision implements VisionBackend {
  readonly name: string;
  private readonly bin: string;
  private readonly argsFor: (imagePath: string, prompt: string) => string[];
  private readonly timeoutMs: number;
  constructor(name: string, bin: string, argsFor: (imagePath: string, prompt: string) => string[], timeoutMs = 150_000) {
    this.name = name;
    this.bin = bin;
    this.argsFor = argsFor;
    this.timeoutMs = timeoutMs;
  }

  async locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]> {
    return parsePointsJson(await runCli(this.bin, this.argsFor(imagePath, LOCATE_PROMPT(width, height, imageAreaTop)), this.timeoutMs));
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
    const prompt = LOCATE_PROMPT(width, height, imageAreaTop);
    const cmd = this.template.replaceAll('{image}', imagePath).replaceAll('{prompt}', prompt.replaceAll("'", "'\\''"));
    const { stdout } = await execFileAsync('/bin/sh', ['-c', cmd], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
    return parsePointsJson(stdout);
  }
}

// ---------------------------------------------------------------------------
// Auto-detection
// ---------------------------------------------------------------------------

export interface DetectedBackend {
  name: string;
  build: () => VisionBackend;
}

// Ordered candidates. Dedicated vision endpoints first (fast, cheap); general
// agent CLIs last (slow but almost always present). claude is kept last because
// Anthropic models frequently refuse captcha-style tasks on sight.
export function detectVisionBackends(env: NodeJS.ProcessEnv = process.env, binExists: (p: string) => boolean = existsSync): DetectedBackend[] {
  const out: DetectedBackend[] = [];
  const find = (name: string): string | undefined => binOnPath(name, env, binExists) ?? localBin(name, binExists);

  const geminiApiBin = env['FASTMOSS_VISION_GEMINI_BIN'] || find('gemini-api');
  if (geminiApiBin && binExists(geminiApiBin)) {
    out.push({ name: 'gemini-api', build: () => new GeminiApiCliVision(geminiApiBin, env['FASTMOSS_VISION_MODEL']) });
  }

  const geminiKey = env['GEMINI_API_KEY'] || env['GOOGLE_API_KEY'];
  if (geminiKey) {
    out.push({ name: 'gemini-rest', build: () => new GeminiRestVision(geminiKey, env['FASTMOSS_VISION_MODEL'] || 'gemini-2.5-flash') });
  }

  if (env['OPENAI_API_KEY'] || (env['FASTMOSS_VISION_BASE_URL'] && env['FASTMOSS_VISION_API_KEY'])) {
    out.push({ name: 'openai', build: () => new OpenAiVision(env) });
  }

  const agentSpecs: Array<{ name: string; binNames: string[]; argsFor: (img: string, prompt: string) => string[] }> = [
    {
      name: 'codex',
      binNames: ['codex'],
      argsFor: (img, prompt) => ['exec', '-i', img, '--skip-git-repo-check', prompt],
    },
    {
      name: 'gemini-cli',
      binNames: ['gemini'],
      argsFor: (img, prompt) => ['-p', `@${img} ${prompt}`],
    },
    {
      name: 'kimi',
      binNames: ['kimi'],
      argsFor: (img, prompt) => ['-p', `Read the image file ${img} and answer this about it. ${prompt}`],
    },
    {
      name: 'claude',
      binNames: ['claude'],
      argsFor: (img, prompt) => ['-p', `Read the image file ${img} and answer this about it. ${prompt}`, '--allowedTools', 'Read'],
    },
  ];
  for (const spec of agentSpecs) {
    const bin = spec.binNames.map(find).find(Boolean);
    if (bin) out.push({ name: spec.name, build: () => new AgentCliVision(spec.name, bin, spec.argsFor) });
  }
  return out;
}

// Tries backends in order; memoizes the last working one and permanently drops
// backends that hard-fail (missing binary, nonzero exit) for this process.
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

  async locateTargets(imagePath: string, width: number, height: number, imageAreaTop: number): Promise<CaptchaPoint[]> {
    let lastError: unknown = new Error('no_vision_backend');
    const n = this.backends.length;
    for (let step = 0; step < n; step++) {
      const idx = (this.cursor + step) % n;
      if (this.dead.has(idx)) continue;
      try {
        const backend = this.backends[idx]!.build();
        const points = await backend.locateTargets(imagePath, width, height, imageAreaTop);
        this.cursor = idx;
        this.usedName = this.backends[idx]!.name;
        return points;
      } catch (error) {
        lastError = error;
        // Parse/prose errors are flaky (model mood); exec/transport errors mean the
        // backend is broken on this machine — drop it for the rest of the run.
        const msg = error instanceof Error ? error.message : String(error);
        if (!/JSON array|plausible point array|bad point/i.test(msg)) this.dead.add(idx);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}

// Backend selection:
//   FASTMOSS_VISION=auto (default) → auto-detect chain
//   FASTMOSS_VISION=<backend name> → pin that one backend
//   FASTMOSS_VISION_CMD            → custom shell template, exclusive
export function createVisionBackend(env: NodeJS.ProcessEnv = process.env): VisionBackend {
  if (env['FASTMOSS_VISION_CMD']) return new CustomCommandVision(env);

  const kind = env['FASTMOSS_VISION'] || 'auto';
  if (kind === 'auto') {
    return new ChainVision(detectVisionBackends(env));
  }

  const pinned = detectVisionBackends(env).find(b => b.name === kind || b.name.startsWith(`${kind}-`));
  if (pinned) return pinned.build();
  // Names that don't require an installed binary still build on demand.
  if (kind === 'openai') return new OpenAiVision(env);
  throw new Error(`unknown or unavailable FASTMOSS_VISION backend: ${kind}`);
}
