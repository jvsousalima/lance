import { createHash, timingSafeEqual } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { MatchStore } from './store.js';
import { InvalidPayload, parseChunk, parseHeader } from './validate.js';

const MAX_BODY = 4 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });
const fail = (status: number, error: string) => json(status, { error });

function authorized(request: Request, key: string): boolean {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(request.headers.get('authorization') ?? ''), digest(`Bearer ${key}`));
}

async function readBody(request: Request): Promise<unknown> {
  let bytes = Buffer.from(await request.arrayBuffer());
  try {
    // Roblox sends gzip. Some proxies decompress it first and keep the header,
    // so what counts is the signature of the bytes themselves.
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes, { maxOutputLength: MAX_BODY });
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new InvalidPayload('Body is not valid JSON or is too large.');
  }
}

/**
 * POST /api/matches                creates the match and returns { id }
 * POST /api/matches/:id/chunks     adds a chunk
 * POST /api/matches/:id/finish     finishes it
 * GET  /api/matches/:id            returns the full replay
 */
export async function handle(
  request: Request,
  path: string,
  store: MatchStore,
  ingestKey: string | undefined,
): Promise<Response> {
  const [resource, id, action, ...rest] = path.split('/').filter(Boolean);
  if (resource !== 'matches' || rest.length) return fail(404, 'Route not found.');
  if (id !== undefined && !UUID.test(id)) return fail(404, 'Match not found.');

  try {
    if (request.method === 'GET' && id && !action) {
      const match = await store.read(id);
      if (!match) return fail(404, 'Match not found.');
      return json(200, match, { 'cache-control': 'public, max-age=10' });
    }
    if (request.method !== 'POST') return fail(405, 'Method not allowed.');
    if (!ingestKey) return fail(503, 'INGEST_KEY is not configured on the server.');
    if (!authorized(request, ingestKey)) return fail(401, 'Invalid recording key.');

    if (!id) return json(201, { id: await store.create(parseHeader(await readBody(request))) });
    if (action === 'chunks') {
      const ok = await store.addChunk(id, parseChunk(await readBody(request)));
      return ok ? json(200, { ok }) : fail(404, 'Match not found.');
    }
    if (action === 'finish') {
      const ok = await store.finish(id);
      return ok ? json(200, { ok }) : fail(404, 'Match not found.');
    }
    return fail(404, 'Route not found.');
  } catch (error) {
    if (error instanceof InvalidPayload) return fail(400, error.message);
    console.error(error);
    return fail(500, 'Internal error.');
  }
}
