import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeTrack, type Pose } from '../shared/encode.js';
import type { Chunk, MapPart, MatchFile, MatchHeader } from '../shared/format.js';
import { Replay } from '../shared/replay.js';
import { fromEuler, mix, type Quat } from '../shared/rotation.js';

const header: MatchHeader = {
  v: 1, title: 't', hz: 10, map: { name: 'm', parts: [] },
  teams: [{ name: 'A', color: 'ff0000' }, { name: 'B', color: '0000ff' }],
};
const walk = (from: number, count: number): Pose[] =>
  Array.from({ length: count }, (_, i) => ({ x: from + i, y: 3, z: 0, yaw: 0 }));
const chunk = (over: Partial<Chunk>): Chunk => ({
  seq: 0, f0: 0, n: 50, players: [{ id: 1, name: 'a', team: 0 }, { id: 2, name: 'b', team: 1 }],
  objects: [], gone: [], tracks: [], events: [], stats: [], teams: [],
  health: [], held: [], shots: [], uses: [], map: { add: [], del: [] }, shapes: [], ...over,
});
const ball: MapPart = { k: 's', p: [0, 0, 0], d: [4, 4, 4], c: 'ffffff' };
const turning = (count: number): Pose[] => walk(0, count).map((p) => ({ ...p, pitch: 0, roll: 0 }));
const replay = (...chunks: Chunk[]) => new Replay({ header, chunks });

describe('Replay', () => {
  it('interpolates between frames and computes speed', () => {
    const r = replay(chunk({ tracks: [encodeTrack(1, 0, walk(0, 50))] }));
    expect(r.sample(1, 1.05)).toMatchObject({ x: 10.5, y: 3, speed: expect.closeTo(10) });
  });

  it('does not accumulate rounding error over many deltas', () => {
    const poses = Array.from({ length: 50 }, (_, i) => ({ x: i * 0.333, y: 3, z: 0, yaw: 0 }));
    const r = replay(chunk({ tracks: [encodeTrack(1, 0, poses)] }));
    poses.forEach((p, f) => expect(Math.abs(r.sample(1, f / 10)!.x - p.x)).toBeLessThanOrEqual(0.0501));
  });

  it('gira pelo caminho mais curto ao cruzar 360 graus', () => {
    const deg = Math.PI / 180;
    const r = replay(chunk({
      tracks: [encodeTrack(1, 0, [{ x: 0, y: 0, z: 0, yaw: 350 * deg }, { x: 0, y: 0, z: 0, yaw: 10 * deg }])],
    }));
    expect(Math.cos(r.sample(1, 0.05)!.yaw)).toBeCloseTo(1, 4);
  });

  it('covers a short gap, but not a long one', () => {
    const r = replay(chunk({
      tracks: [encodeTrack(1, 0, walk(0, 10)), encodeTrack(1, 12, walk(12, 10)), encodeTrack(1, 35, walk(35, 5))],
    }));
    expect(r.sample(1, 1.05)!.x).toBeCloseTo(10.5);
    expect(r.sample(1, 2.8)).toBeNull();
    expect(r.spans(1)).toEqual([[0, 21], [35, 39]]);
  });

  it('a character that revives in the same body disappears and returns, on the same lane', () => {
    const r = replay(chunk({
      objects: [{ id: 7, name: 'Alvo', auto: true, npc: { h: 5, c: '00ff00' } }],
      // Still: the track ends at frame 4, but they remain standing until falling at 20.
      tracks: [encodeTrack(7, 0, turning(5)), encodeTrack(7, 35, turning(1))],
      events: [{ f: 20, k: 'death', p: 7, by: null }],
    }));
    expect(r.sample(7, 1.8)!.x).toBe(4);
    expect(r.sample(7, 2.5)).toBeNull();
    expect(r.lastDeath(7, 2.5)).toMatchObject({ frame: 20, at: { x: 4 } });
    expect(r.sample(7, 4)!.x).toBe(0);
    expect(r.spans(7)).toEqual([[0, 19], [35, 49]]);
  });

  it('does not connect death to respawn, even when immediate', () => {
    const r = replay(chunk({
      tracks: [encodeTrack(1, 0, walk(0, 10)), encodeTrack(1, 11, walk(20, 10))],
      events: [{ f: 10, k: 'death', p: 1, by: 2 }],
    }));
    expect(r.sample(1, 0.95)).toBeNull();
    expect(r.spans(1)).toEqual([[0, 9], [11, 20]]);
  });

  it('survives losing a chunk in the middle', () => {
    const r = replay(
      chunk({ tracks: [encodeTrack(1, 0, walk(0, 50))] }),
      chunk({ seq: 2, f0: 100, players: [], tracks: [encodeTrack(1, 0, walk(100, 50))] }),
    );
    expect(r.sample(1, 7)).toBeNull();
    expect(r.sample(1, 12)!.x).toBeCloseTo(120);
  });

  it('adds up the score per team and follows team changes', () => {
    const r = replay(chunk({
      players: [{ id: 1, name: 'a', team: -1 }, { id: 2, name: 'b', team: 1 }],
      teams: [{ f: 20, p: 1, team: 0 }],
      stats: [{ f: 0, p: 1, n: 'Goals', v: 0 }, { f: 0, p: 2, n: 'Goals', v: 2 }, { f: 30, p: 1, n: 'Goals', v: 1 }],
    }));
    expect(r.teamAt(1, 1)).toBe(-1);
    expect(r.teamSpans(1)).toEqual([[0, 20, -1], [20, 50, 0]]);
    expect(r.standings(4).map((s) => s.value)).toEqual([1, 2]);
  });

  it('ranks players when the game has no teams', () => {
    const players = [1, 2, 3].map((id) => ({ id, name: `p${id}`, team: -1 }));
    const r = new Replay({
      header: { ...header, teams: [] },
      chunks: [chunk({ players, stats: [[1, 5], [2, 9], [3, 7]].map(([p, v]) => ({ f: 0, p: p!, n: 'Stage', v: v! })) })],
    });
    expect(r.standings(1).map((s) => s.player)).toEqual([2, 3, 1]);
  });

  it('without leaderstats, uses kills and deaths as the score, ignoring friendly fire', () => {
    const r = replay(chunk({
      players: [{ id: 1, name: 'a', team: 0 }, { id: 2, name: 'b', team: 1 }, { id: 3, name: 'c', team: 0 }],
      events: [
        { f: 10, k: 'death', p: 2, by: 1 },
        { f: 20, k: 'death', p: 3, by: 1 },
        { f: 30, k: 'death', p: 1, by: null },
      ],
    }));
    expect(r.statNames).toEqual(['Kills', 'Deaths']);
    expect(r.standings(4).map((s) => s.value)).toEqual([1, 0]);
    expect(r.statAt(1, 'Deaths', 4)).toBe(1);
  });

  it('without scores or combat, does not make up a score', () => {
    const r = replay(chunk({ events: [{ f: 10, k: 'death', p: 1, by: null }] }));
    expect(r.standings(4)).toEqual([]);
    expect(r.moments).toEqual([{ f: 10, focus: 1, text: 'a went down', highlight: true }]);
  });

  it('turns a rare score into a moment, but not coins that rise all the time', () => {
    const long = { n: 600, tracks: [] };
    const coins = Array.from({ length: 60 }, (_, i) => ({ f: i * 10, p: 1, n: 'Moedas', v: i * 25 }));
    const r = replay(chunk({
      ...long,
      stats: [
        ...coins,
        { f: 0, p: 1, n: 'Rebirths', v: 0 },
        { f: 10, p: 1, n: 'Rebirths', v: 3 }, // saved progress loading
        { f: 300, p: 1, n: 'Rebirths', v: 4 },
      ],
    }));
    expect(r.moments.map((m) => m.text)).toEqual(['a: Rebirths 4']);
  });

  it('does not repeat a score that comes with a marked event as a moment', () => {
    const r = replay(chunk({
      n: 200,
      stats: [{ f: 0, p: 1, n: 'Goals', v: 0 }, { f: 103, p: 1, n: 'Goals', v: 1 }],
      events: [{ f: 100, k: 'mark', p: 1, text: 'scored a goal' }],
    }));
    expect(r.moments.map((m) => m.text)).toEqual(['a scored a goal']);
  });

  it('accepts text scores without breaking', () => {
    const r = replay(chunk({ stats: [{ f: 0, p: 1, n: 'Cash', v: '1.2K' }] }));
    expect(r.statAt(1, 'Cash', 1)).toBe('1.2K');
    expect(r.standings(1)).toEqual([]);
  });

  it('tracks objects without mixing them with players', () => {
    const r = replay(chunk({
      objects: [{ id: 9, name: 'Ball', auto: false, parts: [ball] }],
      tracks: [encodeTrack(9, 0, turning(50))],
    }));
    expect(r.sample(9, 1)!.x).toBeCloseTo(10);
    expect(r.players.has(9)).toBe(false);
    expect(r.name(9)).toBe('Ball');
  });

  it('keeps a stopped object in place and removes it when it ceases to exist', () => {
    const r = replay(
      chunk({
        objects: [{ id: 9, name: 'Door', auto: true, parts: [ball] }],
        tracks: [encodeTrack(9, 5, turning(10))],
      }),
      chunk({ seq: 1, f0: 50, players: [], gone: [[9, 80]] }),
    );
    expect(r.sample(9, 0.3)).toBeNull();
    expect(r.sample(9, 6)!.x).toBeCloseTo(9);
    expect(r.sample(9, 8.5)).toBeNull();
    expect(r.lifetime(9)).toEqual([0.5, 8]);
  });

  it('rotates objects on all three axes like Roblox', () => {
    // A 90 degree yaw takes the front (-Z) to -X; then a 90 degree pitch takes it to +Y.
    const [x, y, z, w] = fromEuler(Math.PI / 2, 0, 0);
    expect([x, y, z, w].map((v) => +v.toFixed(3))).toEqual([0, 0.707, 0, 0.707]);
    const q = fromEuler(0.4, -1.1, 2.3);
    expect(Math.hypot(...q)).toBeCloseTo(1);
    expect(mix(q, q.map((v) => -v) as Quat, 0.5).map(Math.abs)).toEqual(q.map((v) => expect.closeTo(Math.abs(v))));
  });

  it('follows parts that appear in and disappear from the scenery', () => {
    const r = new Replay({
      header: { ...header, map: { name: 'm', parts: [ball, ball] } },
      chunks: [chunk({ map: { add: [{ ...ball, i: 2, f: 20 }], del: [[0, 10], [2, 40]] } })],
    });
    expect(r.pieces.map((p) => [p.from, p.to])).toEqual([[0, 10], [0, Infinity], [20, 40]]);
  });

  describe('works out who shot whom', () => {
    // 1 is at the origin facing -Z; 2 is 40 studs ahead.
    const still = (x: number, z: number, yaw = 0): Pose[] =>
      Array.from({ length: 50 }, () => ({ x, y: 3, z, yaw }));
    const duel = (over: Partial<Chunk>, yaw = 0) => replay(chunk({
      tracks: [encodeTrack(1, 0, still(0, 0, yaw)), encodeTrack(2, 0, still(0, -40))],
      health: [{ f: 0, p: 2, v: 100 }, { f: 20, p: 2, v: 60 }, { f: 30, p: 2, v: 0 }],
      events: [{ f: 30, k: 'death', p: 2, by: null }],
      held: [{ f: 0, p: 1, v: 'Rifle' }],
      uses: [[20, 1], [30, 1]],
      ...over,
    }));

    it('from the damage, and says with which weapon', () => {
      const r = duel({});
      expect(r.shots.map((s) => s.to)).toEqual([[0, 3, -40], [0, 3, -40]]);
      expect(r.moments[0]!.text).toBe('a took down b with Rifle');
      expect(r.healthAt(2, 2.5)).toBe(60);
      expect(r.heldAt(1, 1)).toBe('Rifle');
    });

    it('but does not blame someone facing away', () => {
      const r = duel({}, Math.PI);
      expect(r.shots.every((s) => s.to === null)).toBe(true);
      expect(r.events[0]).toMatchObject({ by: null });
    });

    it('nor someone on the same team', () => {
      const r = duel({ players: [{ id: 1, name: 'a', team: 0 }, { id: 2, name: 'b', team: 0 }] });
      expect(r.events[0]).toMatchObject({ by: null });
    });

    it('also when the target is an NPC, without cluttering the timeline', () => {
      const npc = { id: 7, name: 'Zombie', auto: true, npc: { h: 5, c: '00ff00' } };
      const poses = still(0, -40).map((p) => ({ ...p, pitch: 0, roll: 0 }));
      const r = duel({
        objects: [npc], gone: [[7, 30]],
        tracks: [encodeTrack(1, 0, still(0, 0)), encodeTrack(7, 0, poses.slice(0, 30))],
        health: [{ f: 0, p: 7, v: 100 }, { f: 30, p: 7, v: 0 }],
        events: [{ f: 30, k: 'death', p: 7, by: null }, { f: 40, k: 'mark', p: 1, text: 'opened the gate' }],
        uses: [[30, 1]],
      });
      expect(r.moments.map((m) => m.text)).toEqual(['a took down Zombie with Rifle', 'a opened the gate']);
      expect(r.statAt(1, 'Kills', 4)).toBe(1);
      expect(r.lastDeath(7, 3.5)?.at.z).toBe(-40);
    });

    it('from the kill count, when no shot was recorded', () => {
      const r = duel({
        uses: [],
        stats: [{ f: 0, p: 1, n: 'KOs', v: 0 }, { f: 33, p: 1, n: 'KOs', v: 1 }],
      });
      expect(r.events[0]).toMatchObject({ by: 1 });
    });

    it('without confusing it with another score that rose at the same time', () => {
      const r = duel({
        uses: [],
        stats: [{ f: 0, p: 1, n: 'Stage', v: 0 }, { f: 33, p: 1, n: 'Stage', v: 1 }],
      });
      expect(r.events[0]).toMatchObject({ by: null });
    });
  });

  it.each([
    ['football', 10, 1, [3, 2]],
    ['parkour', 6, 0, null],
    ['combat', 8, 0, [31, 32]],
  ])('opens the %s example', (name, players, objects, score) => {
    const r = new Replay(JSON.parse(readFileSync(`public/demos/${name}.json`, 'utf8')) as MatchFile);
    expect([r.players.size, r.objects.size]).toEqual([players, objects]);
    if (score) expect(r.standings(r.duration).map((s) => s.value)).toEqual(score);
    expect(r.moments.filter((m) => m.highlight).length).toBeGreaterThan(3);
    for (const id of r.players.keys()) {
      for (let t = 0; t < r.duration; t += 0.05) {
        const s = r.sample(id, t);
        if (s) expect(s.speed).toBeLessThan(40);
      }
    }
  });
});
