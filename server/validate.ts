import {
  FORMAT_VERSION,
  MAX_FRAMES,
  type Chunk,
  type GameEvent,
  type MapPart,
  type MatchHeader,
  type PartKind,
  type Shape,
  type Terrain,
} from '../shared/format.js';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
// Counts characters, not UTF-16 units, to agree with utf8.len in Luau.
const isText = (v: unknown, max: number, min = 1): v is string =>
  typeof v === 'string' && v.length <= max * 2 && [...v].length <= max && v.length >= min;
const isId = (v: unknown): v is number => isInt(v, 1, 1e6);
const isFrame = (v: unknown): v is number => isInt(v, 0, MAX_FRAMES);
const isKind = (v: unknown): v is PartKind => v === 'b' || v === 'w' || v === 'c' || v === 's';
const isColor = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{6}$/i.test(v);
const isVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));

const isTrack = (v: unknown): v is Json & { d: number[] } => isObject(v) && Array.isArray(v.d);

export class InvalidPayload extends Error {}
function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new InvalidPayload(`Invalid field: ${what}`);
}

function parsePart(p: unknown): MapPart {
  check(isObject(p), 'parts');
  const { k, p: pos, r, d, c, m } = p;
  check(isKind(k), 'parts.k');
  check(isVec3(pos) && isVec3(d) && isColor(c), 'parts');
  check(r === undefined || isVec3(r), 'parts.r');
  check(m === undefined || isInt(m, 0, 1e4), 'parts.m');
  return { k, p: pos, ...(r && { r }), d, c, ...(m !== undefined && { m }) };
}

function parseShape(s: unknown): Shape {
  check(isObject(s) && isInt(s.i, 0, 1e4) && isInt(s.u, 1, 64) && isInt(s.v, 1, 64), 'shapes');
  const { i, a, u, v, d, h } = s;
  check((a === 0 || a === 1 || a === 2) && isVec3(d), 'shapes');
  // The characters from Shapes.luau: space, and "(" to "~" without the backslash.
  check(typeof h === 'string' && h.length === u * v * 2 && /^[ (-[\]-~]*$/.test(h), 'shapes.h');
  return { i, a, u, v, d, h };
}

/** List of fixed-size integer tuples. */
function parseTuples<T extends number[]>(v: unknown, width: number, max: number, what: string): T[] {
  check(Array.isArray(v) && v.length <= max, what);
  for (const row of v) {
    check(Array.isArray(row) && row.length === width && row.every((n) => isInt(n, -1e8, 1e8)), what);
  }
  return v as T[];
}

function parseTerrain(t: unknown): Terrain {
  check(isObject(t) && isInt(t.n, 2, 256), 'map.terrain');
  const { x, z, step, n, h, c, colors } = t;
  check(Number.isFinite(x) && Number.isFinite(z) && Number.isFinite(step) && (step as number) > 0, 'map.terrain');
  check(Array.isArray(colors) && colors.length <= 64 && colors.every(isColor), 'map.terrain.colors');
  const size = (n as number) ** 2;
  check(Array.isArray(h) && h.length === size && h.every((v) => isInt(v, -1e6, 1e6)), 'map.terrain.h');
  check(Array.isArray(c) && c.length === size && c.every((v) => isInt(v, 0, colors.length - 1)), 'map.terrain.c');
  return { x: x as number, z: z as number, step: step as number, n: n as number, h, c, colors };
}

/** Copies only the known fields: nothing outside the format reaches the database. */
export function parseHeader(v: unknown): MatchHeader {
  check(isObject(v), 'body');
  check(v.v === FORMAT_VERSION, 'v');
  check(isText(v.title, 100), 'title');
  check(isInt(v.hz, 1, 30), 'hz');
  check(Array.isArray(v.teams) && v.teams.length <= 32, 'teams');
  check(isObject(v.map) && isText(v.map.name, 100), 'map.name');
  check(Array.isArray(v.map.parts) && v.map.parts.length <= 5000, 'map.parts');
  return {
    v: FORMAT_VERSION,
    title: v.title,
    hz: v.hz,
    teams: v.teams.map((t: unknown) => {
      check(isObject(t) && isText(t.name, 50) && isColor(t.color), 'teams');
      return { name: t.name, color: t.color };
    }),
    map: {
      name: v.map.name,
      parts: v.map.parts.map(parsePart),
      ...(v.map.terrain !== undefined && { terrain: parseTerrain(v.map.terrain) }),
    },
  };
}

export function parseChunk(v: unknown): Chunk {
  check(isObject(v), 'body');
  check(isInt(v.seq, 0, MAX_FRAMES), 'seq');
  check(isFrame(v.f0), 'f0');
  check(isInt(v.n, 1, 600) && v.f0 + v.n <= MAX_FRAMES, 'n');
  check(Array.isArray(v.players) && v.players.length <= 200, 'players');
  check(Array.isArray(v.objects) && v.objects.length <= 2000, 'objects');
  check(Array.isArray(v.stats) && v.stats.length <= 5000, 'stats');
  check(Array.isArray(v.teams) && v.teams.length <= 1000, 'teams');
  check(Array.isArray(v.health) && v.health.length <= 5000, 'health');
  check(Array.isArray(v.held) && v.held.length <= 5000, 'held');
  check(isObject(v.map) && Array.isArray(v.map.add) && v.map.add.length <= 8000, 'map');
  check(Array.isArray(v.shapes) && v.shapes.length <= 500, 'shapes');
  check(Array.isArray(v.tracks) && v.tracks.length <= 5000, 'tracks');
  check(Array.isArray(v.events) && v.events.length <= 2000, 'events');
  const n = v.n;
  return {
    seq: v.seq,
    f0: v.f0,
    n,
    players: v.players.map((p: unknown) => {
      check(isObject(p) && isId(p.id) && isText(p.name, 50) && isInt(p.team, -1, 31), 'players');
      return { id: p.id, name: p.name, team: p.team };
    }),
    objects: v.objects.map((o: unknown) => {
      check(isObject(o) && isId(o.id) && isText(o.name, 50) && typeof o.auto === 'boolean', 'objects');
      const base = { id: o.id, name: o.name, auto: o.auto };
      if (o.npc !== undefined) {
        const { npc } = o;
        check(isObject(npc) && Number.isFinite(npc.h) && isColor(npc.c), 'objects.npc');
        return { ...base, npc: { h: npc.h as number, c: npc.c } };
      }
      check(Array.isArray(o.parts) && o.parts.length > 0 && o.parts.length <= 100, 'objects.parts');
      return { ...base, parts: o.parts.map(parsePart) };
    }),
    gone: parseTuples<[number, number]>(v.gone, 2, 2000, 'gone'),
    tracks: v.tracks.map((t: unknown) => {
      check(isTrack(t) && isId(t.p) && isInt(t.s, 0, n - 1), 'tracks');
      // Objects use 6 values per frame and players 4; the reader knows which is which.
      const { p, s, d } = t;
      const fits = (width: number) => d.length % width === 0 && s + d.length / width <= n;
      check(d.length > 0 && (fits(4) || fits(6)), 'tracks.d');
      check(d.every((x) => isInt(x, -1e7, 1e7)), 'tracks.d');
      return { p, s, d };
    }),
    events: v.events.map((e: unknown): GameEvent => {
      check(isObject(e) && isFrame(e.f), 'events');
      // Luau does not write null fields, so missing counts as null.
      const p = e.p ?? null;
      if (e.k === 'mark') {
        check((p === null || isId(p)) && isText(e.text, 120), 'events');
        return { f: e.f, k: 'mark', p, text: e.text };
      }
      const by = e.by ?? null;
      check(e.k === 'death' && isId(p) && (by === null || isId(by)), 'events');
      return { f: e.f, k: 'death', p, by };
    }),
    stats: v.stats.map((s: unknown) => {
      check(isObject(s) && isFrame(s.f) && isId(s.p) && isText(s.n, 50), 'stats');
      const value = s.v;
      check((typeof value === 'number' && Number.isFinite(value)) || isText(value, 50, 0), 'stats.v');
      return { f: s.f, p: s.p, n: s.n, v: value };
    }),
    teams: v.teams.map((t: unknown) => {
      check(isObject(t) && isFrame(t.f) && isId(t.p) && isInt(t.team, -1, 31), 'teams');
      return { f: t.f, p: t.p, team: t.team };
    }),
    health: v.health.map((h: unknown) => {
      check(isObject(h) && isFrame(h.f) && isId(h.p) && isInt(h.v, 0, 100), 'health');
      return { f: h.f, p: h.p, v: h.v };
    }),
    held: v.held.map((h: unknown) => {
      check(isObject(h) && isFrame(h.f) && isId(h.p), 'held');
      const value = h.v ?? null;
      check(value === null || isText(value, 50), 'held.v');
      return { f: h.f, p: h.p, v: value };
    }),
    shots: parseTuples<[number, number, number, number, number]>(v.shots, 5, 5000, 'shots'),
    uses: parseTuples<[number, number]>(v.uses, 2, 5000, 'uses'),
    map: {
      add: v.map.add.map((p: unknown) => {
        check(isObject(p) && isInt(p.i, 0, 1e6) && isFrame(p.f), 'map.add');
        return { ...parsePart(p), i: p.i, f: p.f };
      }),
      del: parseTuples<[number, number]>(v.map.del, 2, 20000, 'map.del'),
    },
    shapes: v.shapes.map(parseShape),
  };
}
