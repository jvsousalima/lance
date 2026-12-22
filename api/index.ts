import { handle } from '../server/router.js';
import { SupabaseStore } from '../server/supabase-store.js';

let store: SupabaseStore | undefined;

/** vercel.json sends /api/* here, with the original path in ?path=. */
async function serve(request: Request): Promise<Response> {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY, INGEST_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    return Response.json({ error: 'Database not configured.' }, { status: 503 });
  }
  store ??= new SupabaseStore(SUPABASE_URL, SUPABASE_SECRET_KEY);
  const path = new URL(request.url).searchParams.get('path') ?? '';
  return handle(request, path, store, INGEST_KEY);
}

export const GET = serve;
export const POST = serve;
