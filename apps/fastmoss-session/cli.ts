// CLI for the FastMoss session & visual-captcha MCP service.
//   node apps/fastmoss-session/cli.ts serve    # run the localhost HTTP API (default port 8737)
//   node apps/fastmoss-session/cli.ts mcp      # run the stdio MCP server (for any AI harness)
//   node apps/fastmoss-session/cli.ts ensure   # one-shot verify/solve, writes FASTMOSS_COOKIE
//   node apps/fastmoss-session/cli.ts status   # show credential + gate state
import { serveVisualCaptchaMcpStdio, VisualCaptchaMcpServer } from '../../packages/visual-captcha/index.ts';
import { createFastmossSessionServer, DEFAULT_PORT } from './server.ts';
import { ensureFastmossSession, fastmossSiteHandler, sessionStatus } from './browser-session.ts';

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'serve';

  if (command === 'serve') {
    const port = Number(process.env['FASTMOSS_SESSION_PORT'] || DEFAULT_PORT);
    const started = await createFastmossSessionServer(port);
    console.log(JSON.stringify({ ok: true, listening: `http://127.0.0.1:${started.port}` }));
    return;
  }

  if (command === 'mcp') {
    const server = new VisualCaptchaMcpServer({
      serverName: 'rockmount-visual-captcha',
      serverVersion: '1.0.0',
      sites: [fastmossSiteHandler],
    });
    await serveVisualCaptchaMcpStdio(server);
    return;
  }

  if (command === 'ensure') {
    const force = process.argv.includes('--force');
    const result = await ensureFastmossSession({ force });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.status === 'verified' ? 0 : 1);
  }

  if (command === 'status') {
    console.log(JSON.stringify(await sessionStatus(), null, 2));
    return;
  }

  console.error('usage: node apps/fastmoss-session/cli.ts [serve|mcp|ensure|status] [--force]');
  process.exit(2);
}

void main();
