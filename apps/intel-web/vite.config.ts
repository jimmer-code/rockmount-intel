import { createReadStream, existsSync, statSync } from 'node:fs';
import { resolve, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// Serves an exporter output directory (data/ + llms.txt) at the same paths Caddy uses in
// production, so `vite` and `vite preview` run against a real snapshot without copying it
// into public/ or dist/. Set RM_INTEL_DATA_DIR to the exporter --out directory.
function snapshotMount(): Plugin {
  const root = process.env['RM_INTEL_DATA_DIR'];
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    if (!root || !req.url) return next();
    const path = decodeURIComponent(req.url.split('?')[0] ?? '');
    if (!path.startsWith('/data/') && path !== '/llms.txt') return next();
    const file = normalize(resolve(root, `.${path}`));
    if (!file.startsWith(resolve(root) + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    res.setHeader('Content-Type', path.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    createReadStream(file).pipe(res);
  };
  return {
    name: 'rockmount-snapshot-mount',
    configureServer: server => void server.middlewares.use(middleware),
    configurePreviewServer: server => void server.middlewares.use(middleware),
  };
}

export default defineConfig({
  plugins: [react(), snapshotMount()],
  server: { fs: { allow: [repoRoot] } },
  build: {
    target: 'es2022',
    cssCodeSplit: true,
    sourcemap: false,
  },
});
