/** 4v4 combat: teams, kills and line of sight on a map with cover. */
import type { Pose } from '../../shared/encode.js';
import type { MatchFile, PlayerInfo } from '../../shared/format.js';
import { arena } from './combat-map.js';
import { createRandom } from './random.js';
import { Recording } from './recording.js';

const HZ = 10;
const SUBSTEPS = 3;
const DT = 1 / (HZ * SUBSTEPS);
const SECONDS = 180;
const RESPAWN = 4;
const WALK = 16;
const ROOT = 3; // height of the HumanoidRootPart above the feet

const { random, between } = createRandom(20261222);

// ---------- grid terrain ----------
const CELL = 2;
const COLS = 80;
const ROWS = 50;
const cellX = (c: number) => (c + 0.5) * CELL - 80;
const cellZ = (r: number) => (r + 0.5) * CELL - 50;
const colOf = (x: number) => Math.min(COLS - 1, Math.max(0, Math.floor((x + 80) / CELL)));
const rowOf = (z: number) => Math.min(ROWS - 1, Math.max(0, Math.floor((z + 50) / CELL)));

function ground(x: number, z: number): number {
  if (Math.abs(x) <= 14 && Math.abs(z) <= 10) return 8;
  if (Math.abs(x) <= 30 && Math.abs(z) <= 6) return (30 - Math.abs(x)) / 2;
  return 0;
}

const obstacles = arena.parts
  .filter((p) => p.k !== 'w' && p.d[1] > 1 && p.p[1] > 0 && !(p.p[0] === 0 && p.p[2] === 0))
  .map((p) => {
    const upright = p.k === 'c';
    const yaw = ((p.r?.[1] ?? 0) * Math.PI) / 180;
    return {
      x: p.p[0],
      z: p.p[2],
      hx: (upright ? p.d[1] : p.d[0]) / 2,
      hz: p.d[2] / 2,
      top: p.p[1] + (upright ? p.d[0] : p.d[1]) / 2,
      cos: Math.cos(yaw),
      sin: Math.sin(yaw),
    };
  });

function obstacleTop(x: number, z: number, margin: number): number {
  let top = 0;
  for (const o of obstacles) {
    const dx = x - o.x;
    const dz = z - o.z;
    const lx = dx * o.cos - dz * o.sin;
    const lz = dx * o.sin + dz * o.cos;
    if (Math.abs(lx) <= o.hx + margin && Math.abs(lz) <= o.hz + margin) top = Math.max(top, o.top);
  }
  return top;
}

const heights = new Float32Array(COLS * ROWS);
const blocked = new Uint8Array(COLS * ROWS);
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const i = r * COLS + c;
    heights[i] = ground(cellX(c), cellZ(r));
    if (obstacleTop(cellX(c), cellZ(r), 1.4) > 0) blocked[i] = 1;
  }
}

const canStep = (a: number, b: number) => !blocked[b] && Math.abs(heights[a]! - heights[b]!) <= 1.3;

function findPath(from: Pose, to: { x: number; z: number }): { x: number; z: number }[] {
  const start = rowOf(from.z) * COLS + colOf(from.x);
  const goal = rowOf(to.z) * COLS + colOf(to.x);
  const cost = new Float32Array(COLS * ROWS).fill(Infinity);
  const prev = new Int32Array(COLS * ROWS).fill(-1);
  const h = (i: number) => Math.hypot((i % COLS) - (goal % COLS), Math.floor(i / COLS) - Math.floor(goal / COLS));
  const open = new Map<number, number>([[start, h(start)]]);
  cost[start] = 0;
  while (open.size) {
    let cur = -1;
    let best = Infinity;
    for (const [i, f] of open) if (f < best) [cur, best] = [i, f];
    open.delete(cur);
    if (cur === goal) break;
    const cc = cur % COLS;
    const cr = Math.floor(cur / COLS);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const c = cc + dc;
        const r = cr + dr;
        if ((!dc && !dr) || c < 0 || r < 0 || c >= COLS || r >= ROWS) continue;
        const next = r * COLS + c;
        if (!canStep(cur, next)) continue;
        if (dc && dr && (!canStep(cur, cr * COLS + c) || !canStep(cur, r * COLS + cc))) continue;
        const g = cost[cur]! + Math.hypot(dc, dr);
        if (g < cost[next]!) {
          cost[next] = g;
          prev[next] = cur;
          open.set(next, g + h(next));
        }
      }
    }
  }
  if (prev[goal] === -1) return [];
  const path = [];
  for (let i = goal; i !== start && i !== -1; i = prev[i]!) {
    path.push({ x: cellX(i % COLS), z: cellZ(Math.floor(i / COLS)) });
  }
  return path.reverse();
}

function walkable(a: Pose, b: { x: number; z: number }): boolean {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z));
  let last = ground(a.x, a.z);
  for (let s = 1; s <= steps; s++) {
    const x = a.x + ((b.x - a.x) * s) / steps;
    const z = a.z + ((b.z - a.z) * s) / steps;
    const g = ground(x, z);
    if (blocked[rowOf(z) * COLS + colOf(x)] || Math.abs(g - last) > 0.8) return false;
    last = g;
  }
  return true;
}

function sees(a: Pose, b: Pose): boolean {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z));
  for (let s = 1; s < steps; s++) {
    const k = s / steps;
    const x = a.x + (b.x - a.x) * k;
    const z = a.z + (b.z - a.z) * k;
    const eye = a.y + (b.y - a.y) * k + 1.5;
    if (Math.max(ground(x, z), obstacleTop(x, z, 0)) > eye) return false;
  }
  return true;
}

// ---------- bots ----------
interface Bot extends PlayerInfo, Pose {
  hp: number;
  deadUntil: number;
  path: { x: number; z: number }[];
  cooldown: number;
  strafe: number;
  strafeUntil: number;
  air: number;
  vy: number;
  aim: number;
  kills: number;
  deaths: number;
}

const names = [
  ['Brasa', 'Tucano', 'Fagulha', 'Caju'],
  ['Maré', 'Gralha', 'Anil', 'Safira'],
];
const bots: Bot[] = names.flatMap((team, t) =>
  team.map((name, i) => ({
    id: t * 4 + i + 1, name, team: t,
    x: 0, y: 0, z: 0, yaw: 0, hp: 100, deadUntil: 0, path: [], cooldown: 0,
    strafe: 1, strafeUntil: 0, air: 0, vy: 0, aim: between(0.26, 0.36),
    kills: 0, deaths: 0,
  })),
);

function spawn(bot: Bot): void {
  const side = bot.team === 0 ? -1 : 1;
  bot.x = side * between(69, 76);
  bot.z = between(-17, 17);
  bot.y = ROOT;
  bot.yaw = side < 0 ? -Math.PI / 2 : Math.PI / 2;
  bot.hp = 100;
  bot.deadUntil = 0;
  bot.path = [];
  bot.air = 0;
  bot.vy = 0;
}
bots.forEach(spawn);

function turnTo(bot: Bot, dx: number, dz: number): void {
  const want = Math.atan2(-dx, -dz);
  const diff = Math.atan2(Math.sin(want - bot.yaw), Math.cos(want - bot.yaw));
  bot.yaw += Math.sign(diff) * Math.min(Math.abs(diff), 9 * DT);
}

function move(bot: Bot, dx: number, dz: number, speed: number): void {
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return;
  const next = { x: bot.x + (dx / len) * speed * DT, z: bot.z + (dz / len) * speed * DT };
  if (walkable(bot, next)) {
    bot.x = next.x;
    bot.z = next.z;
  } else {
    bot.strafe *= -1;
    bot.path = [];
  }
}

function step(bot: Bot, time: number, rec: Recording): void {
  if (bot.deadUntil) {
    if (time >= bot.deadUntil) {
      spawn(bot);
      rec.health(bot.id, 100);
    }
    return;
  }
  bot.cooldown -= DT;
  const before = Math.floor(bot.hp / 5);
  bot.hp = Math.min(100, bot.hp + 2 * DT);
  if (Math.floor(bot.hp / 5) > before) rec.health(bot.id, bot.hp);

  const enemies = bots
    .filter((o) => o.team !== bot.team && !o.deadUntil)
    .map((o) => ({ o, dist: Math.hypot(o.x - bot.x, o.z - bot.z) }))
    .sort((a, b) => a.dist - b.dist);
  const target = enemies.find(({ o, dist }) => dist < 46 && sees(bot, o));

  if (target) {
    const { o, dist } = target;
    const dx = o.x - bot.x;
    const dz = o.z - bot.z;
    turnTo(bot, dx, dz);
    if (time > bot.strafeUntil) {
      bot.strafe = random() < 0.5 ? -1 : 1;
      bot.strafeUntil = time + between(0.5, 1.4);
    }
    const push = bot.hp < 35 ? -0.9 : dist > 22 ? 0.8 : dist < 12 ? -0.5 : 0;
    move(bot, -dz * bot.strafe + dx * push, dx * bot.strafe + dz * push, WALK * 0.85);
    bot.path = [];
    if (bot.air === 0 && random() < 0.4 * DT) bot.vy = 50;
    if (bot.cooldown <= 0) {
      bot.cooldown = 0.35;
      const hit = random() < bot.aim - dist / 300;
      const miss = () => (hit ? 0 : between(-3.5, 3.5));
      rec.shot(bot.id, { x: o.x + miss(), y: o.y + miss() * 0.5, z: o.z + miss() });
      if (hit) {
        o.hp -= between(14, 24);
        rec.health(o.id, o.hp);
        if (o.hp <= 0) {
          o.deadUntil = time + RESPAWN;
          rec.death(o.id, bot.id);
          rec.stat(bot.id, 'Kills', ++bot.kills);
          rec.stat(o.id, 'Deaths', ++o.deaths);
        }
      }
    }
  } else {
    if (!bot.path.length) {
      const hunt = enemies.length && random() < 0.6 ? enemies[0]!.o : null;
      bot.path = findPath(bot, hunt ?? { x: between(-45, 45), z: between(-40, 40) });
    }
    while (bot.path.length > 1 && walkable(bot, bot.path[1]!)) bot.path.shift();
    const node = bot.path[0];
    if (node) {
      const dx = node.x - bot.x;
      const dz = node.z - bot.z;
      if (Math.hypot(dx, dz) < 1) bot.path.shift();
      turnTo(bot, dx, dz);
      move(bot, dx, dz, WALK);
    }
  }

  bot.air = Math.max(0, bot.air + bot.vy * DT);
  bot.vy = bot.air > 0 ? bot.vy - 196.2 * DT : 0;
  bot.y = ground(bot.x, bot.z) + ROOT + bot.air;
}

export function combat(): MatchFile {
  const rec = new Recording(
    {
      title: 'Orange vs Blue',
      hz: HZ,
      map: arena,
      teams: [
        { name: 'Orange', color: 'f2571a' },
        { name: 'Blue', color: '2456e6' },
      ],
    },
    bots.map(({ id, name, team }) => ({ id, name, team })),
  );
  for (const bot of bots) {
    rec.held(bot.id, bot.id % 2 ? 'Rifle' : 'Pistol');
    rec.health(bot.id, 100);
    rec.stat(bot.id, 'Kills', 0);
    rec.stat(bot.id, 'Deaths', 0);
  }
  for (let frame = 0; frame < SECONDS * HZ; frame++) {
    rec.frame(bots.filter((b) => !b.deadUntil));
    for (let s = 0; s < SUBSTEPS; s++) {
      for (const bot of bots) step(bot, (frame * SUBSTEPS + s) * DT, rec);
    }
  }
  return rec.finish();
}
