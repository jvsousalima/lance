import { defineConfig, loadEnv, type Plugin } from 'vite';
import { handle } from './server/router.js';
import { FileStore } from './server/file-store.js';

/** In development the API runs right here, with the matches in .data/matches. */
function localApi(ingestKey: string): Plugin {
  const store = new FileStore('.data/matches');
  return {
    name: 'lance-local-api',
    configureServer(server) {
      server.middlewares.use('/api', async (req, res) => {
        const body: Buffer[] = [];
        for await (const part of req) body.push(part as Buffer);
        const url = new URL(req.url ?? '/', 'http://localhost');
        const request = new Request(url, {
          method: req.method,
          headers: { authorization: req.headers.authorization ?? '' },
          ...(req.method === 'POST' && { body: Buffer.concat(body) }),
        });
        const response = await handle(request, url.pathname, store, ingestKey);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [localApi(loadEnv(mode, process.cwd(), '').INGEST_KEY || 'dev-key')],
  server: { watch: { ignored: ['**/.data/**', '**/roblox/**'] } },
  build: { chunkSizeWarningLimit: 800 },
}));
