import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Chunk, MatchFile, MatchHeader } from '../shared/format.js';
import type { MatchStore } from './store.js';

const FOREIGN_KEY_VIOLATION = '23503';
/** PostgREST returns at most 1000 rows per query by default. */
const PAGE = 500;

export class SupabaseStore implements MatchStore {
  private readonly db: SupabaseClient;

  constructor(url: string, secretKey: string) {
    this.db = createClient(url, secretKey, { auth: { persistSession: false } });
  }

  async create(header: MatchHeader): Promise<string> {
    const { data, error } = await this.db.from('matches').insert({ header }).select('id').single();
    if (error) throw new Error(`Failed to create match: ${error.message}`);
    return data.id as string;
  }

  async addChunk(matchId: string, chunk: Chunk): Promise<boolean> {
    const { error } = await this.db
      .from('match_chunks')
      .upsert(
        { match_id: matchId, seq: chunk.seq, body: chunk },
        { onConflict: 'match_id,seq', ignoreDuplicates: true },
      );
    if (error?.code === FOREIGN_KEY_VIOLATION) return false;
    if (error) throw new Error(`Failed to save chunk: ${error.message}`);
    return true;
  }

  async finish(matchId: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('matches')
      .update({ finished_at: new Date().toISOString() })
      .eq('id', matchId)
      .select('id');
    if (error) throw new Error(`Failed to finish match: ${error.message}`);
    return data.length > 0;
  }

  async read(matchId: string): Promise<MatchFile | null> {
    const match = await this.db.from('matches').select('header').eq('id', matchId).maybeSingle();
    if (match.error) throw new Error(`Failed to read match: ${match.error.message}`);
    if (!match.data) return null;
    const chunks: Chunk[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.db
        .from('match_chunks')
        .select('body')
        .eq('match_id', matchId)
        .order('seq')
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`Failed to read chunks: ${error.message}`);
      chunks.push(...data.map((row) => row.body as Chunk));
      if (data.length < PAGE) break;
    }
    return { header: match.data.header as MatchHeader, chunks };
  }
}
