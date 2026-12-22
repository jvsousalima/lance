import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Chunk, MatchFile, MatchHeader } from '../shared/format.js';
import type { MatchStore } from './store.js';

/** For development: one match per file, one chunk per line. */
export class FileStore implements MatchStore {
  constructor(private readonly folder: string) {}

  private path(id: string): string {
    return join(this.folder, `${id}.jsonl`); // the router already guaranteed that id is a UUID
  }

  async create(header: MatchHeader): Promise<string> {
    const id = crypto.randomUUID();
    await mkdir(this.folder, { recursive: true });
    await writeFile(this.path(id), JSON.stringify(header) + '\n');
    return id;
  }

  async addChunk(id: string, chunk: Chunk): Promise<boolean> {
    if (!existsSync(this.path(id))) return false;
    await appendFile(this.path(id), JSON.stringify(chunk) + '\n');
    return true;
  }

  async finish(id: string): Promise<boolean> {
    return existsSync(this.path(id));
  }

  async read(id: string): Promise<MatchFile | null> {
    if (!existsSync(this.path(id))) return null;
    const [header, ...lines] = (await readFile(this.path(id), 'utf8')).trimEnd().split('\n');
    // A resent chunk appears twice in the file: the first one counts.
    const chunks = new Map<number, Chunk>();
    for (const line of lines) {
      const chunk = JSON.parse(line) as Chunk;
      if (!chunks.has(chunk.seq)) chunks.set(chunk.seq, chunk);
    }
    return {
      header: JSON.parse(header!) as MatchHeader,
      chunks: [...chunks.values()].sort((a, b) => a.seq - b.seq),
    };
  }
}
