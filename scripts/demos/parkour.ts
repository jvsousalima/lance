/** Parkour (obby) on a tower: no teams, no combat. The score is each player's stage. */
import type { MapPart, MapSnapshot, MatchFile } from '../../shared/format.js';
import { createRandom } from './random.js';
import { Recording } from './recording.js';

const STAGES = 9;
const PER_STAGE = 5;
const RADIUS = 34;
const SPACING = 13.4;
const RISE = 1.7;
const PLATFORM = 8;
const COLORS = ['e8505b', 'f08a3c', 'f2c14e', '8cc152', '3fa796', '3b8ed0', '5b62d6', '9b59c9', 'd65a9e'];

const platforms = Array.from({ length: STAGES * PER_STAGE + 1 }, (_, i) => {
  const angle = (i * SPACING) / RADIUS;
  return { x: Math.cos(angle) * RADIUS, y: i * RISE, z: Math.sin(angle) * RADIUS, angle };
});
const isCheckpoint = (i: number) => i % PER_STAGE === 0;
const finish = platforms.length - 1;

export const tower: MapSnapshot = {
  name: 'Tower',
  parts: [
    { k: 'c', p: [0, finish * RISE * 0.5 - 4, 0], r: [0, 0, 90], d: [finish * RISE + 6, 26, 26], c: 'cfc6dd' },
    ...platforms.map((p, i): MapPart => {
      const wide = isCheckpoint(i) ? PLATFORM + 2 : PLATFORM - 1.5;
      const stage = Math.min(Math.floor(i / PER_STAGE), STAGES - 1);
      return {
        k: 'b',
        p: [+p.x.toFixed(2), +(p.y - 0.75).toFixed(2), +p.z.toFixed(2)],
        r: [0, +((-p.angle * 180) / Math.PI).toFixed(1), 0],
        d: [wide, 1.5, isCheckpoint(i) ? PLATFORM : PLATFORM - 1.5],
        c: i === finish ? 'ffffff' : COLORS[stage]!,
      };
    }),
  ],
};

const HZ = 10;
const SECONDS = 120;
const WALK = 16;
const ROOT = 3;

interface Runner {
  id: number;
  name: string;
  /** Chance of missing each jump. */
  slip: number;
  pace: [number, number];
  lane: number;
  at: number;
  state: 'wait' | 'jump' | 'fall' | 'dead' | 'done';
  until: number;
  started: number;
  length: number;
  misses: boolean;
  stage: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export function parkour(): MatchFile {
  const { random, between } = createRandom(77);
  const cast: [string, number][] = [
    ['Mola', 0.03], ['Cabrito', 0.045], ['Pipoca', 0.07], ['Sapeca', 0.06], ['Tatu', 0.1], ['Quiabo', 0.13],
  ];
  const runners: Runner[] = cast.map(([name, slip], i) => ({
    id: i + 1, name, slip, pace: [0.15 + slip * 2, 0.6 + slip * 5], lane: (i - 2.5) * 0.9, at: 0,
    state: 'wait', until: 1 + i * 0.35, started: 0, length: 0, misses: false, stage: 1, x: 0, y: 0, z: 0, yaw: 0,
  }));
  const rec = new Recording(
    { title: 'Tower race', hz: HZ, map: tower, teams: [] },
    runners.map(({ id, name }) => ({ id, name, team: -1 })),
  );
  for (const r of runners) rec.stat(r.id, 'Stage', 1);

  /** A point on top of the platform, with each runner in their own lane. */
  const spot = (r: Runner, i: number) => {
    const p = platforms[i]!;
    const out = RADIUS + r.lane;
    return { x: Math.cos(p.angle) * out, y: p.y + ROOT, z: Math.sin(p.angle) * out };
  };
  const place = (r: Runner) => {
    const here = spot(r, r.at);
    const next = spot(r, Math.min(r.at + 1, finish));
    Object.assign(r, here);
    if (r.at < finish) r.yaw = Math.atan2(-(next.x - here.x), -(next.z - here.z));
  };
  runners.forEach(place);

  for (let frame = 0; frame < SECONDS * HZ; frame++) {
    rec.frame(runners.filter((r) => r.state !== 'dead'));
    const time = (frame + 1) / HZ;
    for (const r of runners) {
      if (r.state === 'done') {
        // Celebrates at the top.
        const t = (time - r.started) % 1.1;
        r.y = platforms[finish]!.y + ROOT + Math.max(0, 50 * t - 98.1 * t * t);
      } else if (r.state === 'wait' && time >= r.until) {
        const a = spot(r, r.at);
        const b = spot(r, r.at + 1);
        r.state = 'jump';
        r.started = time;
        r.length = Math.hypot(b.x - a.x, b.z - a.z) / WALK;
        r.misses = random() < r.slip;
      } else if (r.state === 'jump') {
        const a = spot(r, r.at);
        const b = spot(r, r.at + 1);
        const k = Math.min((time - r.started) / r.length, 1);
        // Runs to the edge, jumps the gap and lands running.
        const air = Math.min(Math.max((k - 0.22) / 0.56, 0), 1);
        r.x = a.x + (b.x - a.x) * k;
        r.z = a.z + (b.z - a.z) * k;
        r.y = a.y + (b.y - a.y) * air + 4 * 5.2 * air * (1 - air);
        r.yaw = Math.atan2(-(b.x - a.x), -(b.z - a.z));
        if (r.misses && k > 0.6) {
          r.state = 'fall';
          r.started = time;
        } else if (k === 1) {
          r.at++;
          r.state = 'wait';
          r.until = time + between(...r.pace);
          if (isCheckpoint(r.at)) {
            const stage = r.at / PER_STAGE + 1;
            if (r.at === finish) {
              r.state = 'done';
              r.started = time;
              rec.mark(r.id, 'reached the top');
            } else if (stage > r.stage) rec.stat(r.id, 'Stage', (r.stage = stage));
          }
        }
      } else if (r.state === 'fall') {
        const t = time - r.started;
        // Falls away from the tower, without going through the platforms below.
        const from = Math.hypot(r.x, r.z);
        const out = (from + 9 / HZ) / from;
        r.x *= out;
        r.z *= out;
        r.y -= (8 + 60 * t) / HZ;
        if (t > 1.1) {
          rec.death(r.id, null);
          r.state = 'dead';
          r.until = time + 1.5;
        }
      } else if (r.state === 'dead' && time >= r.until) {
        r.at -= r.at % PER_STAGE;
        place(r);
        r.state = 'wait';
        r.until = time + 0.8;
      }
    }
  }
  return rec.finish();
}
