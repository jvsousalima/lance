import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { handle } from '../server/router.js';
import { MemoryStore } from '../server/store.js';

const header = { v: 1, title: 'Final', hz: 10, teams: [], map: { name: 'm', parts: [] } };
const chunk = {
  seq: 0, f0: 0, n: 2, players: [{ id: 1, name: 'Player 1', team: -1 }],
  objects: [{ id: 2, name: 'Ball ⚽', auto: false, parts: [{ k: 's', p: [0, 0, 0], r: [0, 0, 0], d: [4, 4, 4], c: 'ffffff' }] }],
  tracks: [{ p: 1, s: 0, d: [0, 30, 0, 0, 5, 0, 0, 0] }],
  events: [{ f: 0, k: 'death', p: 1, by: null }, { f: 1, k: 'mark', p: null, text: 'Started' }],
  stats: [{ f: 0, p: 1, n: 'Stage', v: 3 }, { f: 0, p: 1, n: 'Cash', v: '' }],
  teams: [{ f: 1, p: 1, team: 0 }],
  gone: [[2, 1]],
  health: [{ f: 0, p: 1, v: 100 }],
  held: [{ f: 0, p: 1, v: 'Rifle' }, { f: 1, p: 1, v: null }],
  shots: [[0, 1, 100, 30, -50]],
  uses: [[1, 1]],
  map: { add: [{ i: 0, f: 1, k: 'b', p: [0, 0, 0], d: [1, 1, 1], c: '00ff00' }], del: [[0, 1]] },
  shapes: [{ i: 0, a: 1, u: 2, v: 1, d: [4, 4, 4], h: '~(  ' }],
};
const terrain = { x: 0, z: 0, step: 8, n: 2, h: [0, 10, -99999, 5], c: [0, 0, 0, 0], colors: ['00ff00'] };

let store: MemoryStore;
beforeEach(() => { store = new MemoryStore(); });

function call(method: string, path: string, body?: unknown, { key = 'k', gzip = false } = {}) {
  const text = JSON.stringify(body);
  return handle(
    new Request('http://x/', {
      method,
      headers: { authorization: `Bearer ${key}` },
      ...(body !== undefined && { body: gzip ? gzipSync(text) : text }),
    }),
    path, store, 'k',
  );
}
const create = async () => ((await (await call('POST', 'matches', header)).json()) as { id: string }).id;

describe('API', () => {
  it('saves and returns a match, with a gzip body', async () => {
    const id = await create();
    expect((await call('POST', `matches/${id}/chunks`, chunk, { gzip: true })).status).toBe(200);
    expect((await call('POST', `matches/${id}/finish`, {})).status).toBe(200);
    const res = await call('GET', `matches/${id}`);
    expect(await res.json()).toEqual({ header, chunks: [chunk] });
  });

  it('rejects malformed shots, health and parts', async () => {
    const id = await create();
    for (const bad of [
      { shots: [[0, 1, 2]] }, { uses: [[0, 1.5]] }, { health: [{ f: 0, p: 1, v: 101 }] },
      { shapes: [{ i: 0, a: 1, u: 2, v: 1, d: [4, 4, 4], h: '~(' }] }, { shapes: [{ i: 0, a: 1, u: 1, v: 1, d: [4, 4, 4], h: '"(' }] },
      { shapes: [{ i: 0, a: 3, u: 1, v: 1, d: [4, 4, 4], h: '~(' }] },
      { map: { add: [{ i: 0, f: 0, k: 'x', p: [0, 0, 0], d: [1, 1, 1], c: '00ff00' }], del: [] } },
      { objects: [{ id: 2, name: 'Ball', auto: false }] }, { objects: [{ id: 2, name: 'Ball', auto: true, parts: [] }] },
    ]) {
      expect((await call('POST', `matches/${id}/chunks`, { ...chunk, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('ignora trecho reenviado', async () => {
    const id = await create();
    await call('POST', `matches/${id}/chunks`, chunk);
    await call('POST', `matches/${id}/chunks`, chunk);
    expect((await store.read(id))!.chunks).toHaveLength(1);
  });

  it('rejects recording without the right key', async () => {
    expect((await call('POST', 'matches', header, { key: 'errada' })).status).toBe(401);
  });

  it('treats a missing field as null, because Luau does not write nil', async () => {
    const id = await create();
    const events = [{ f: 0, k: 'death', p: 1 }, { f: 1, k: 'mark', text: 'Fim' }];
    expect((await call('POST', `matches/${id}/chunks`, { ...chunk, events })).status).toBe(200);
    expect((await store.read(id))!.chunks[0]!.events).toEqual([
      { f: 0, k: 'death', p: 1, by: null }, { f: 1, k: 'mark', p: null, text: 'Fim' },
    ]);
  });

  it('aceita terreno coerente e recusa grade incompleta', async () => {
    const map = (t: unknown) => ({ ...header, map: { ...header.map, terrain: t } });
    expect((await call('POST', 'matches', map(terrain))).status).toBe(201);
    expect((await call('POST', 'matches', map({ ...terrain, h: [0] }))).status).toBe(400);
    expect((await call('POST', 'matches', map({ ...terrain, c: [0, 0, 0, 1] }))).status).toBe(400);
  });

  it('descarta campos desconhecidos', async () => {
    const res = await call('POST', 'matches', { ...header, userId: 123 });
    const { id } = (await res.json()) as { id: string };
    expect((await store.read(id))!.header).toEqual(header);
  });

  it.each([
    ['track longer than the chunk', { ...chunk, n: 1 }],
    ['track with leftovers', { ...chunk, tracks: [{ p: 1, s: 0, d: [1, 2, 3] }] }],
    ['non-integer position', { ...chunk, tracks: [{ p: 1, s: 0, d: [0.5, 0, 0, 0] }] }],
    ['evento desconhecido', { ...chunk, events: [{ f: 0, k: 'kill', p: 1 }] }],
    ['score that is neither number nor text', { ...chunk, stats: [{ f: 0, p: 1, n: 'Stage', v: null }] }],
    ['text instead of a chunk', 'hi'],
  ])('recusa %s', async (_name, bad) => {
    const id = await create();
    expect((await call('POST', `matches/${id}/chunks`, bad)).status).toBe(400);
  });

  it('answers 404 for a match that does not exist', async () => {
    expect((await call('GET', `matches/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await call('GET', 'matches/1')).status).toBe(404);
    expect((await call('POST', `matches/${crypto.randomUUID()}/chunks`, chunk)).status).toBe(404);
  });
});
