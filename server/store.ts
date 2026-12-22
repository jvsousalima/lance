import type { Chunk, MatchFile, MatchHeader } from '../shared/format.js';

export interface MatchStore {
  create(header: MatchHeader): Promise<string>;
  /** Idempotent: resending the same chunk duplicates nothing. false = the match does not exist. */
  addChunk(matchId: string, chunk: Chunk): Promise<boolean>;
  finish(matchId: string): Promise<boolean>;
  read(matchId: string): Promise<MatchFile | null>;
}

/** Used in the tests. */
export class MemoryStore implements MatchStore {
  private readonly matches = new Map<string, { header: MatchHeader; chunks: Map<number, Chunk> }>();

  async create(header: MatchHeader): Promise<string> {
    const id = crypto.randomUUID();
    this.matches.set(id, { header, chunks: new Map() });
    return id;
  }

  async addChunk(matchId: string, chunk: Chunk): Promise<boolean> {
    const match = this.matches.get(matchId);
    if (!match) return false;
    if (!match.chunks.has(chunk.seq)) match.chunks.set(chunk.seq, chunk);
    return true;
  }

  async finish(matchId: string): Promise<boolean> {
    return this.matches.has(matchId);
  }

  async read(matchId: string): Promise<MatchFile | null> {
    const match = this.matches.get(matchId);
    if (!match) return null;
    return { header: match.header, chunks: [...match.chunks.values()].sort((a, b) => a.seq - b.seq) };
  }
}
