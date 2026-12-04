// CLI for the FastMoss captcha session service.
//   node apps/fastmoss-session/cli.ts serve    # run the localhost API (default port 8737)
//   node apps/fastmoss-session/cli.ts ensure   # one-shot verify/solve, writes FASTMOSS_COOKIE
//   node apps/fastmoss-session/cli.ts status   # show credential + gate state
import { createFastmossSessionServer, DEFAULT_PORT } from './server.ts';
import { ensureFastmossSession, sessionStatus } from './browser-session.ts';

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'serve';

  if (command === 'serve') {
    const port = Number(process.env['FASTMOSS_SESSION_PORT'] || DEFAULT_PORT);
    const started = await createFastmossSessionServer(port);
    console.log(JSON.stringify({ ok: true, listening: `http://127.0.0.1:${started.port}` }));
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

  console.error('usage: node apps/fastmoss-session/cli.ts [serve|ensure|status] [--force]');
  process.exit(2);
}

void main();
