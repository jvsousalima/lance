/** 5-a-side football in a walled court: the ball is a tracked object, and goals are marked moments. */
import type { Pose } from '../../shared/encode.js';
import type { MapPart, MapSnapshot, MatchFile, PlayerInfo } from '../../shared/format.js';
import { createRandom } from './random.js';
import { Recording } from './recording.js';

const HALF_X = 60;
const HALF_Z = 36;
const GOAL_HALF = 9;
const GOAL_TOP = 9;

const line = (x: number, z: number, dx: number, dz: number): MapPart =>
  ({ k: 'b', p: [x, 0.05, z], d: [dx, 0.12, dz], c: 'f4f7ee' });
const WALL = 'cfc6dd';
const side = (s: 1 | -1): MapPart[] => [
  { k: 'b', p: [0, 2, s * (HALF_Z + 1)], d: [HALF_X * 2 + 4, 4, 2], c: WALL },
  { k: 'b', p: [s * (HALF_X + 1), 2, (HALF_Z + GOAL_HALF) / 2], d: [2, 4, HALF_Z - GOAL_HALF], c: WALL },
  { k: 'b', p: [s * (HALF_X + 1), 2, -(HALF_Z + GOAL_HALF) / 2], d: [2, 4, HALF_Z - GOAL_HALF], c: WALL },
  // goal frame and back
  { k: 'b', p: [s * HALF_X, GOAL_TOP / 2, GOAL_HALF], d: [1, GOAL_TOP, 1], c: 'ffffff' },
  { k: 'b', p: [s * HALF_X, GOAL_TOP / 2, -GOAL_HALF], d: [1, GOAL_TOP, 1], c: 'ffffff' },
  { k: 'b', p: [s * HALF_X, GOAL_TOP, 0], d: [1, 1, GOAL_HALF * 2 + 1], c: 'ffffff' },
  { k: 'b', p: [s * (HALF_X + 8), GOAL_TOP / 2, 0], d: [1, GOAL_TOP, GOAL_HALF * 2 + 1], c: 'b9aecb' },
  { k: 'b', p: [s * (HALF_X + 4), GOAL_TOP / 2, GOAL_HALF + 0.25], d: [8, GOAL_TOP, 0.5], c: 'b9aecb' },
  { k: 'b', p: [s * (HALF_X + 4), GOAL_TOP / 2, -GOAL_HALF - 0.25], d: [8, GOAL_TOP, 0.5], c: 'b9aecb' },
  // penalty area lines
  line(s * (HALF_X - 14), 0, 0.6, 40),
  line(s * (HALF_X - 7), 20, 14, 0.6),
  line(s * (HALF_X - 7), -20, 14, 0.6),
];

export const pitch: MapSnapshot = {
  name: 'Court',
  parts: [
    { k: 'b', p: [0, -1, 0], d: [HALF_X * 2 + 20, 2, HALF_Z * 2 + 4], c: '7fbf82' },
    line(0, 0, 0.6, HALF_Z * 2),
    { k: 'c', p: [0, 0.03, 0], r: [0, 0, 90], d: [0.1, 20, 20], c: 'f4f7ee' },
    { k: 'c', p: [0, 0.05, 0], r: [0, 0, 90], d: [0.12, 18.8, 18.8], c: '7fbf82' },
    line(0, 0, 0.6, 18.8),
    ...side(-1),
    ...side(1),
  ],
};

const HZ = 10;
const SUBSTEPS = 3;
const DT = 1 / (HZ * SUBSTEPS);
const SECONDS = 150;
const BALL_ID = 11;
const RADIUS = 2;
const ROOT = 3;

interface Bot extends PlayerInfo, Pose {
  homeX: number;
  homeZ: number;
  keeper: boolean;
  goals: number;
  cooldown: number;
  hop: number;
  vy: number;
}

export function football(seed = 12): MatchFile {
  const { random, between } = createRandom(seed);
  const names = [
    ['Muralha', 'Pequi', 'Faísca', 'Dendê', 'Zunido'],
    ['Paredão', 'Jatobá', 'Vento', 'Garoa', 'Trovão'],
  ];
  // Positions of the team attacking towards +x; the other one is mirrored.
  const homes = [[-55, 0], [-32, -14], [-32, 14], [-10, -20], [-10, 20]] as const;
  const bots: Bot[] = names.flatMap((list, team) =>
    list.map((name, i) => {
      const s = team === 0 ? 1 : -1;
      const [hx, hz] = homes[i]!;
      return {
        id: team * 5 + i + 1, name, team, homeX: hx * s, homeZ: hz * s, keeper: i === 0,
        x: hx * s, y: ROOT, z: hz * s, yaw: team === 0 ? -Math.PI / 2 : Math.PI / 2,
        goals: 0, cooldown: 0, hop: 0, vy: 0,
      };
    }),
  );
  const ball = { x: 0, y: RADIUS, z: 0, vx: 0, vy: 0, vz: 0 };
  const lastTouch = [bots[4]!, bots[9]!];
  let pauseUntil = 1.5;
  let resetAt = 0;
  let celebrating = -1;

  const rec = new Recording(
    {
      title: 'Neighborhood final',
      hz: HZ,
      map: pitch,
      teams: [
        { name: 'Cherry', color: 'd6245e' },
        { name: 'Ocean', color: '1668d9' },
      ],
    },
    bots.map(({ id, name, team }) => ({ id, name, team })),
    [{ id: BALL_ID, name: 'Ball', auto: false, parts: [{ k: 's', p: [0, 0, 0], d: [RADIUS * 2, RADIUS * 2, RADIUS * 2], c: 'fffdf5' }] }],
  );
  for (const bot of bots) rec.stat(bot.id, 'Goals', 0);

  function walk(bot: Bot, x: number, z: number, speed: number): void {
    const dx = x - bot.x;
    const dz = z - bot.z;
    const dist = Math.hypot(dx, dz);
    const face = dist > 1.5 ? Math.atan2(-dx, -dz) : Math.atan2(-(ball.x - bot.x), -(ball.z - bot.z));
    const diff = Math.atan2(Math.sin(face - bot.yaw), Math.cos(face - bot.yaw));
    bot.yaw += Math.sign(diff) * Math.min(Math.abs(diff), 10 * DT);
    if (dist < 0.4) return;
    const step = Math.min(speed * DT, dist);
    bot.x += (dx / dist) * step;
    bot.z += (dz / dist) * step;
  }

  function kick(bot: Bot, x: number, z: number, speed: number, lift: number): void {
    const dx = x - ball.x;
    const dz = z - ball.z;
    const len = Math.hypot(dx, dz) || 1;
    ball.vx = (dx / len) * speed;
    ball.vz = (dz / len) * speed;
    ball.vy = lift;
    bot.cooldown = 0.45;
    lastTouch[bot.team] = bot;
  }

  function play(bot: Bot): void {
    const forward = bot.team === 0 ? 1 : -1;
    const goalX = forward * HALF_X;
    const reach = Math.hypot(ball.x - bot.x, ball.z - bot.z);
    if (reach > 3.6 || ball.y > 7 || bot.cooldown > 0) return;
    const distance = Math.hypot(goalX - bot.x, bot.z);
    if (bot.keeper) return kick(bot, forward * 10, between(-28, 28), between(48, 60), between(20, 38));
    if (distance < 40 && random() < 0.6) {
      return kick(bot, goalX, between(-13, 13), between(56, 72), between(2, 24));
    }
    const mates = bots.filter(
      (m) => m.team === bot.team && m !== bot && !m.keeper && (m.x - bot.x) * forward > -6,
    );
    const mate = mates[Math.floor(random() * mates.length)];
    if (mate && random() < 0.45) {
      const d = Math.hypot(mate.x - bot.x, mate.z - bot.z);
      return kick(bot, mate.x + forward * 5, mate.z, 16 + d * 0.9, d > 28 ? 24 : 0);
    }
    kick(bot, bot.x + forward * 10, bot.z * 0.8 + between(-9, 9), 24, 0);
  }

  function moveBall(time: number): void {
    ball.x += ball.vx * DT;
    ball.y += ball.vy * DT;
    ball.z += ball.vz * DT;
    ball.vy -= 90 * DT;
    if (ball.y < RADIUS) {
      ball.y = RADIUS;
      ball.vy = ball.vy < -12 ? -ball.vy * 0.5 : 0;
    }
    const drag = Math.exp(-(ball.y > RADIUS + 0.1 ? 0.15 : 0.7) * DT);
    ball.vx *= drag;
    ball.vz *= drag;
    if (Math.abs(ball.z) > HALF_Z - RADIUS) {
      ball.z = Math.sign(ball.z) * (HALF_Z - RADIUS);
      ball.vz *= -0.7;
    }
    const inMouth = Math.abs(ball.z) < GOAL_HALF - 1 && ball.y < GOAL_TOP - 1;
    if (resetAt) {
      // Inside the goal: the net holds it.
      if (Math.abs(ball.x) > HALF_X + 5) ball.vx = ball.vz = 0;
    } else if (Math.abs(ball.x) > HALF_X + 1 && inMouth) {
      celebrating = ball.x > 0 ? 0 : 1;
      const scorer = lastTouch[celebrating]!;
      rec.stat(scorer.id, 'Goals', ++scorer.goals);
      rec.mark(scorer.id, 'scored a goal');
      resetAt = time + 4;
    } else if (Math.abs(ball.x) > HALF_X - RADIUS && !inMouth) {
      ball.x = Math.sign(ball.x) * (HALF_X - RADIUS);
      ball.vx *= -0.7;
    }
  }

  for (let frame = 0; frame < SECONDS * HZ; frame++) {
    rec.frame([...bots, { id: BALL_ID, x: ball.x, y: ball.y, z: ball.z, yaw: 0, pitch: 0, roll: 0 }]);
    for (let s = 0; s < SUBSTEPS; s++) {
      const time = (frame * SUBSTEPS + s) * DT;
      if (resetAt && time >= resetAt) {
        Object.assign(ball, { x: 0, y: 14, z: 0, vx: 0, vy: 0, vz: 0 });
        resetAt = 0;
        celebrating = -1;
        pauseUntil = time + 1.2;
      }
      const waiting = resetAt > 0 || time < pauseUntil;
      for (const team of [0, 1]) {
        const field = bots.filter((b) => b.team === team && !b.keeper);
        const ahead = { x: ball.x + ball.vx * 0.35, z: ball.z + ball.vz * 0.35 };
        const near = (b: Bot) => Math.hypot(ahead.x - b.x, ahead.z - b.z);
        const chaser = field.reduce((a, b) => (near(b) < near(a) ? b : a));
        for (const bot of bots.filter((b) => b.team === team)) {
          bot.cooldown -= DT;
          if (waiting) {
            if (bot.team === celebrating && bot.hop === 0 && time < resetAt - 2.4 && random() < 3 * DT) bot.vy = 50;
            if (time >= resetAt - 2.4) walk(bot, bot.homeX, bot.homeZ, 15);
          } else if (bot.keeper) {
            const guard = Math.max(-GOAL_HALF + 1, Math.min(GOAL_HALF - 1, ball.z * 0.55));
            const rush = near(bot) < 13;
            walk(bot, rush ? ball.x : bot.homeX, rush ? ball.z : guard, rush ? 17 : 11);
          } else if (bot === chaser) walk(bot, ahead.x, ahead.z, 18);
          else {
            const x = bot.homeX + ball.x * 0.6;
            walk(bot, Math.max(-50, Math.min(50, x)), bot.homeZ + ball.z * 0.25, 13);
          }
          if (!waiting) play(bot);
          bot.hop = Math.max(0, bot.hop + bot.vy * DT);
          bot.vy = bot.hop > 0 ? bot.vy - 196.2 * DT : 0;
          bot.y = ROOT + bot.hop;
        }
      }
      // Nobody stands in the same spot.
      for (const a of bots) {
        for (const b of bots) {
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const d = Math.hypot(dx, dz);
          if (a === b || d >= 2.6 || d < 1e-3) continue;
          const push = Math.min((2.6 - d) / 2, 8 * DT);
          a.x -= (dx / d) * push;
          a.z -= (dz / d) * push;
        }
      }
      moveBall(time);
    }
  }
  return rec.finish();
}
