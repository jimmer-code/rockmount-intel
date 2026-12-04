// Localhost HTTP API for the FastMoss captcha session service.
// The market-intel connector and ops jobs call POST /ensure when a gated
// endpoint starts returning MSG_SAFE_0001; the service re-verifies the session
// in a real browser using the vision solver and refreshes FASTMOSS_COOKIE.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { ensureFastmossSession, sessionStatus } from './browser-session.ts';

export const DEFAULT_PORT = 8737;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (!chunks.length) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createFastmossSessionServer(port = Number(process.env['FASTMOSS_SESSION_PORT'] || DEFAULT_PORT)) {
  const server = createServer((req, res) => {
    void handleRequest(req, res).catch(error => {
      sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : 'internal' });
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/session') {
      sendJson(res, 200, await sessionStatus());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/ensure') {
      const body = await readBody(req);
      const result = await ensureFastmossSession({ force: body['force'] === true });
      sendJson(res, result.status === 'verified' ? 200 : 502, result);
      return;
    }
    sendJson(res, 404, { ok: false, error: 'not_found' });
  }

  return new Promise<{ port: number; close: () => Promise<void> }>(resolve => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: typeof address === 'object' && address ? address.port : port,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}
