// Reads and writes the local FastMoss credential file.
// The file lives outside git: ~/.rockmount/credentials/fastmoss.env (or RM_FASTMOSS_ENV).
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface FastmossEnvValues {
  account?: string;
  password?: string;
  cookie?: string;
  token?: string;
}

export function fastmossEnvPath(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env['RM_FASTMOSS_ENV'] ||
    path.join(env['RM_SECRETS_DIR'] || path.join(os.homedir(), '.rockmount', 'credentials'), 'fastmoss.env')
  );
}

export function readFastmossEnv(filePath = fastmossEnvPath()): FastmossEnvValues {
  if (!existsSync(filePath)) return {};
  const out: FastmossEnvValues = {};
  try {
    for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key === 'FASTMOSS_ACCOUNT') out.account = value;
      else if (key === 'FASTMOSS_PASSWORD') out.password = value;
      else if (key === 'FASTMOSS_COOKIE') out.cookie = value;
      else if (key === 'FASTMOSS_TOKEN') out.token = value;
    }
  } catch {
    return {};
  }
  return out;
}

// Rewrites the env file preserving account/password and adding/replacing FASTMOSS_COOKIE.
export function writeFastmossCookie(cookie: string, filePath = fastmossEnvPath()): void {
  const existing = readFastmossEnv(filePath);
  const lines: string[] = [];
  if (existing.account) lines.push(`FASTMOSS_ACCOUNT=${existing.account}`);
  if (existing.password) lines.push(`FASTMOSS_PASSWORD=${existing.password}`);
  if (existing.token) lines.push(`FASTMOSS_TOKEN=${existing.token}`);
  lines.push(`FASTMOSS_COOKIE=${cookie}`);
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, lines.join('\n') + '\n', { mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // best effort on platforms without chmod
  }
}

export function extractFdTk(cookieOrToken: string | undefined): string | undefined {
  if (!cookieOrToken) return undefined;
  for (const part of cookieOrToken.split(';')) {
    const [k, ...rest] = part.split('=');
    if (k?.trim() === 'fd_tk') return rest.join('=').trim();
  }
  return cookieOrToken.includes('=') ? undefined : cookieOrToken.trim();
}
