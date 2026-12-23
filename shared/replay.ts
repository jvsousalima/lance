import {
  FORMAT_VERSION,
  MAX_FRAMES,
  POSITION_SCALE,
  type Chunk,
  type DeathEvent,
  type GameEvent,
  type MapPart,
  type MatchFile,
  type MatchHeader,
  type ObjectInfo,
  type PlayerInfo,
  type Shape,
} from './format.js';
import { t } from './language.js';
import { fromEuler, mix, type Quat } from './rotation.js';

export interface Sample {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Studs per second, on the ground plane. */
  speed: number;
  /** Full rotation; only objects have it. */
  q?: Quat;
}

/** A scenery part and the frames [from, to) in which it exists. */
export interface MapPiece {
  part: MapPart;
  from: number;
  to: number;
}

/** A shot or hit. to is null when only the author is known. */
export interface Shot {
  f: number;
  p: number;
  to: [number, number, number] | null;
}

/** Someone's positions from frame from onwards. */
interface Motion {
  stride: number;
  from: number;
  length: number;
  data: Float32Array;
  present: Uint8Array;
}

type StatValue = number | string;

/** An instant worth rewatching. */
export interface Moment {
  f: number;
  /** Who the camera should follow. */
  focus: number | null;
  text: string;
  /** false for what is routine in the game, such as falling in a parkour. */
  highlight: boolean;
}

export interface Standing {
  /** Team index, or null when the row is for a player. */
  team: number | null;
  player: number | null;
  value: number;
}

const PLAYER_STRIDE = 4;
const OBJECT_STRIDE = 6;
/** Gaps of up to half a second are interpolated; beyond that the player disappears. */
const MAX_GAP_SECONDS = 0.5;
/** Faster than this between two frames is a teleport: do not interpolate. */
const TELEPORT_STUDS_PER_SECOND = 400;
/** A score that rises more often than this per minute (coins, XP) does not create moments. */
const RARE_PER_MINUTE = 6;
/** Time for the game to load the saved progress of someone who just joined. */
const STAT_SETTLE_SECONDS = 5;
/** A score that rises along with an event already counted does not become another moment. */
const SAME_MOMENT_SECONDS = 1.5;
/** How long before and after the death the killer's point may show up. */
const KILL_BEFORE_SECONDS = 0.5;
const KILL_AFTER_SECONDS = 1.5;
/** Slack between the shot and the damage, in seconds, and how far off the aim may be. */
const HIT_BEFORE_SECONDS = 0.1;
const HIT_AFTER_SECONDS = 0.3;
const HIT_MAX_ANGLE = (35 * Math.PI) / 180;
const KILL_STAT = /kill|abate|elimina|frag|\bk\.?o\.?s?\b|wipeout/i;

/** Last item whose frame is <= frame, in a sorted list. */
function latest<T extends readonly [number, unknown]>(list: readonly T[], frame: number): T | undefined {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid]![0] <= frame) low = mid + 1;
    else high = mid;
  }
  return list[low - 1];
}

export class Replay {
  readonly header: MatchHeader;
  readonly frames: number;
  readonly duration: number;
  readonly players = new Map<number, PlayerInfo>();
  readonly objects = new Map<number, ObjectInfo>();
  readonly events: GameEvent[];
  readonly moments: Moment[];
  /** Score names, main one first. */
  readonly statNames: string[] = [];
  /** Scenery parts, from the initial ones to those that appeared later. */
  readonly pieces: MapPiece[];
  /** Mesh shapes, by the number the parts refer to. */
  readonly shapes = new Map<number, Shape>();
  /** Shots and hits, in order. */
  readonly shots: Shot[];
  /** Whether anyone attacked anyone in this match. */
  readonly hasCombat: boolean;
  private readonly motion = new Map<number, Motion>();
  private readonly deaths = new Map<number, number[]>();
  private readonly teamLog = new Map<number, [number, number][]>();
  private readonly healthLog = new Map<number, [number, number][]>();
  private readonly heldLog = new Map<number, [number, string | null][]>();
  private readonly statLog = new Map<number, Map<string, [number, StatValue][]>>();

  constructor(file: MatchFile) {
    const { header } = file;
    if (header.v !== FORMAT_VERSION) {
      throw new Error(`Replay format ${header.v} is not supported (expected ${FORMAT_VERSION}).`);
    }
    const chunks = [...file.chunks].sort((a, b) => a.seq - b.seq);
    this.header = header;
    this.frames = chunks.reduce((max, c) => Math.max(max, c.f0 + c.n), 0);
    if (this.frames > MAX_FRAMES) throw new Error('The replay is too long.');
    this.duration = Math.max(0, this.frames - 1) / header.hz;

    for (const chunk of chunks) {
      for (const shape of chunk.shapes) this.shapes.set(shape.i, shape);
      for (const p of chunk.players) {
        this.players.set(p.id, p);
        this.teamLog.set(p.id, [[0, p.team]]);
        this.healthLog.set(p.id, []);
        this.heldLog.set(p.id, []);
        this.deaths.set(p.id, []);
      }
      for (const o of chunk.objects) {
        this.objects.set(o.id, o);
        if (!o.npc) continue;
        this.healthLog.set(o.id, []);
        this.deaths.set(o.id, []);
      }
    }
    this.readTracks(chunks);
    for (const chunk of chunks) {
      for (const { f, p, team } of chunk.teams) this.teamLog.get(p)?.push([f, team]);
      for (const { f, p, v } of chunk.health) this.healthLog.get(p)?.push([f, v]);
      for (const { f, p, v } of chunk.held) this.heldLog.get(p)?.push([f, v]);
      for (const { f, p, n, v } of chunk.stats) this.logStat(f, p, n, v);
    }
    this.pieces = this.readMap(chunks);
    this.shots = chunks
      .flatMap((c): Shot[] => [
        ...c.shots.map(([f, p, x, y, z]): Shot => ({
          f, p, to: [x / POSITION_SCALE, y / POSITION_SCALE, z / POSITION_SCALE],
        })),
        ...c.uses.map(([f, p]): Shot => ({ f, p, to: null })),
      ])
      .sort((a, b) => a.f - b.f);

    this.events = chunks.flatMap((c) => c.events.map((e) => ({ ...e }))).sort((a, b) => a.f - b.f);
    for (const e of this.events) if (e.k === 'death') this.deaths.get(e.p)?.push(e.f);
    this.matchShots();
    this.inferKillers();
    // Clicking with a potion in hand is also a use: it only counts as a hit where there is combat.
    this.hasCombat = this.shots.some((s) => s.to) || this.events.some((e) => e.k === 'death' && e.by !== null);
    if (!this.statNames.length) this.countKills();
    this.moments = this.findMoments();
  }

  name(id: number): string {
    return this.players.get(id)?.name ?? this.objects.get(id)?.name ?? t('Someone', 'Alguém');
  }

  teamAt(id: number, time: number): number {
    return latest(this.teamLog.get(id) ?? [], time * this.header.hz)?.[1] ?? -1;
  }

  /** Spans [start, end, team] in which the player was on each team. */
  teamSpans(id: number): [number, number, number][] {
    const log = this.teamLog.get(id) ?? [[0, -1]];
    return log.map(([from, team], i) => [from, log[i + 1]?.[0] ?? this.frames, team]);
  }

  /** Health as a percentage, or undefined if the game does not use it. */
  healthAt(id: number, time: number): number | undefined {
    return latest(this.healthLog.get(id) ?? [], time * this.header.hz)?.[1];
  }

  heldAt(id: number, time: number): string | null {
    return latest(this.heldLog.get(id) ?? [], time * this.header.hz)?.[1] ?? null;
  }

  /** Shots between two instants. */
  shotsBetween(from: number, to: number): Shot[] {
    const { hz } = this.header;
    let low = 0;
    let high = this.shots.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.shots[mid]!.f < from * hz) low = mid + 1;
      else high = mid;
    }
    const out: Shot[] = [];
    for (let i = low; i < this.shots.length && this.shots[i]!.f <= to * hz; i++) out.push(this.shots[i]!);
    return out;
  }

  /** Period [from, to) in which an object existed, in seconds. */
  lifetime(id: number): [number, number] {
    const motion = this.motion.get(id);
    const { hz } = this.header;
    return motion ? [motion.from / hz, (motion.from + motion.length) / hz] : [0, 0];
  }

  statAt(id: number, name: string, time: number): StatValue | undefined {
    return latest(this.statLog.get(id)?.get(name) ?? [], time * this.header.hz)?.[1];
  }

  /**
   * Scoreboard from the main leaderstats item. With teams, it adds up the members,
   * like the Roblox player list; without teams, it ranks the players.
   */
  standings(time: number): Standing[] {
    const [main] = this.statNames;
    if (main === undefined) return [];
    const teams = this.header.teams.map((_, team): Standing => ({ team, player: null, value: 0 }));
    const rows: Standing[] = [];
    let teamed = false;
    for (const player of this.players.keys()) {
      const value = this.statAt(player, main, time);
      const team = teams[this.teamAt(player, time)];
      if (team) teamed = true;
      if (typeof value !== 'number') continue;
      if (team) team.value += value;
      rows.push({ team: null, player, value });
    }
    if (!rows.length) return [];
    // Two teams keep fixed positions, like on a stadium scoreboard.
    if (teamed && teams.length === 2) return teams;
    return (teamed && teams.length > 2 ? teams : rows).sort((a, b) => b.value - a.value);
  }

  /** Ranges [start, end] in frames in which the player was alive on the map. */
  spans(id: number): [number, number][] {
    const motion = this.motion.get(id);
    const out: [number, number][] = [];
    if (!motion) return out;
    const gap = Math.round(MAX_GAP_SECONDS * this.header.hz);
    for (let i = 0; i < motion.length; i++) {
      if (!motion.present[i]) continue;
      const f = motion.from + i;
      const last = out[out.length - 1];
      const died = last && this.diedBetween(id, last[1], f);
      if (last && !died && f - last[1] <= gap) last[1] = f;
      else out.push([f, f]);
    }
    return out;
  }

  sample(id: number, time: number): Sample | null {
    const motion = this.motion.get(id);
    if (!motion || this.frames === 0) return null;
    const { present } = motion;
    const here = (i: number) => i >= 0 && i < motion.length && present[i] === 1;
    const pos = Math.min(Math.max(time * this.header.hz, 0), this.frames - 1) - motion.from;
    const floor = Math.floor(pos);
    const gap = Math.round(MAX_GAP_SECONDS * this.header.hz);

    let a = floor;
    while (floor - a <= gap && !here(a)) a--;
    if (!here(a)) return null;
    let b = floor + 1;
    while (b - a <= gap && !here(b)) b++;
    const hasNext = here(b);
    if ((!hasNext && floor > a) || this.diedBetween(id, a + motion.from, (hasNext ? b : a) + motion.from)) {
      // After the last frame alive there is nothing to show.
      if (pos > a) return null;
    }

    const at = this.read(motion, a);
    if (!hasNext) return at;
    const next = this.read(motion, b);
    const [dx, dy, dz] = [next.x - at.x, next.y - at.y, next.z - at.z];
    const seconds = (b - a) / this.header.hz;
    if (Math.hypot(dx, dy, dz) / seconds > TELEPORT_STUDS_PER_SECOND) return at;

    const k = (pos - a) / (b - a);
    const turn = Math.atan2(Math.sin(next.yaw - at.yaw), Math.cos(next.yaw - at.yaw));
    return {
      x: at.x + dx * k,
      y: at.y + dy * k,
      z: at.z + dz * k,
      yaw: at.yaw + turn * k,
      speed: Math.hypot(dx, dz) / seconds,
      ...(at.q && next.q && { q: mix(at.q, next.q, k) }),
    };
  }

  /** Last death up to this instant: frame and position of the body. */
  lastDeath(id: number, time: number): { frame: number; at: Sample } | null {
    // The death belongs to the frame after the last one in which the player was seen.
    const frame = this.deaths.get(id)?.findLast((f) => f <= time * this.header.hz + 1);
    const at = frame === undefined ? null : this.lastKnown(id, frame);
    return at && { frame: frame!, at };
  }

  /** Last known position up to the given frame. */
  lastKnown(id: number, frame: number): Sample | null {
    const motion = this.motion.get(id);
    if (!motion) return null;
    for (let i = Math.min(Math.floor(frame) - motion.from, motion.length - 1); i >= 0; i--) {
      if (motion.present[i]) return this.read(motion, i);
    }
    return null;
  }

  /** Where the players went, one position every step frames. */
  *footsteps(step = 5): Generator<[number, number, number]> {
    for (const id of this.players.keys()) {
      const motion = this.motion.get(id);
      if (!motion) continue;
      const { data, stride } = motion;
      for (let i = 0; i < motion.length; i += step) {
        if (motion.present[i]) yield [data[i * stride]!, data[i * stride + 1]!, data[i * stride + 2]!];
      }
    }
  }

  /**
   * Box where the match took place, ignoring 1% of extreme positions on each
   * axis. It frames better than the map: many games have huge scenery around them.
   */
  actionBounds(): { min: [number, number, number]; max: [number, number, number] } | null {
    const axes: number[][] = [[], [], []];
    for (const at of this.footsteps()) axes.forEach((axis, n) => axis.push(at[n]!));
    if (!axes[0]!.length) return null;
    for (const axis of axes) axis.sort((a, b) => a - b);
    const at = (k: number) =>
      axes.map((axis) => axis[Math.round(k * (axis.length - 1))]!) as [number, number, number];
    return { min: at(0.01), max: at(0.99) };
  }

  private read({ data, stride }: Motion, i: number): Sample {
    const o = i * stride;
    const yaw = data[o + 3]!;
    const at = { x: data[o]!, y: data[o + 1]!, z: data[o + 2]!, yaw, speed: 0 };
    return stride === OBJECT_STRIDE ? { ...at, q: fromEuler(yaw, data[o + 4]!, data[o + 5]!) } : at;
  }

  private readTracks(chunks: Chunk[]): void {
    const strideOf = (id: number) =>
      this.players.has(id) ? PLAYER_STRIDE : this.objects.has(id) ? OBJECT_STRIDE : undefined;
    const gone = new Map(chunks.flatMap((c) => c.gone));
    // Reserves only the period in which each one existed: a game may create thousands of projectiles.
    const range = new Map<number, [number, number]>();
    for (const { f0, tracks } of chunks) {
      for (const { p, s, d } of tracks) {
        const stride = strideOf(p);
        // The chunk that introduced this id was lost: there is no way to draw it.
        if (!stride) continue;
        const from = f0 + s;
        const to = this.objects.has(p) ? (gone.get(p) ?? this.frames) : from + Math.floor(d.length / stride);
        const known = range.get(p);
        range.set(p, known ? [Math.min(known[0], from), Math.max(known[1], to)] : [from, to]);
      }
    }
    for (const [id, [from, to]] of range) {
      const length = Math.max(0, Math.min(to, this.frames) - from);
      const stride = strideOf(id)!;
      this.motion.set(id, {
        stride, from, length, data: new Float32Array(length * stride), present: new Uint8Array(length),
      });
    }
    for (const { f0, tracks } of chunks) {
      for (const { p, s, d } of tracks) {
        const motion = this.motion.get(p);
        if (!motion) continue;
        const { stride, data, present } = motion;
        const acc = new Array<number>(stride).fill(0);
        for (let i = 0; (i + 1) * stride <= d.length; i++) {
          const at = f0 + s + i - motion.from;
          if (at >= motion.length) break;
          for (let c = 0; c < stride; c++) {
            acc[c]! += d[i * stride + c]!;
            data[at * stride + c] = c < 3 ? acc[c]! / POSITION_SCALE : (acc[c]! * Math.PI) / 180;
          }
          present[at] = 1;
        }
      }
    }
    const fallen = new Set(chunks.flatMap((c) => c.events.map((e) => (e.k === 'death' ? `${e.p}/${e.f}` : ''))));
    for (const id of this.objects.keys()) {
      const motion = this.motion.get(id);
      if (!motion) continue;
      const { stride, data, present } = motion;
      for (let i = 1; i < motion.length; i++) {
        // When still, the last position holds. When dead, it does not: it only returns with another track.
        if (present[i] || !present[i - 1] || fallen.has(`${id}/${motion.from + i}`)) continue;
        data.copyWithin(i * stride, (i - 1) * stride, i * stride);
        present[i] = 1;
      }
    }
  }

  private readMap(chunks: Chunk[]): MapPiece[] {
    const byIndex = new Map<number, MapPiece>();
    this.header.map.parts.forEach((part, i) => byIndex.set(i, { part, from: 0, to: Infinity }));
    for (const { map } of chunks) for (const { i, f, ...part } of map.add) byIndex.set(i, { part, from: f, to: Infinity });
    for (const { map } of chunks) {
      for (const [i, f] of map.del) {
        const piece = byIndex.get(i);
        if (piece) piece.to = f;
      }
    }
    return [...byIndex.values()];
  }

  /**
   * Links each shot without a target to whoever lost health right after, in the
   * direction the shooter was facing. If the target died of that damage, they caused it.
   */
  private matchShots(): void {
    const { hz } = this.header;
    const loose = this.shots.filter((s) => !s.to);
    if (!loose.length) return;
    const deaths = this.events.filter((e): e is DeathEvent => e.k === 'death');
    const hits = [...this.healthLog]
      .flatMap(([p, log]) => log.flatMap(([f, v], i) => (i > 0 && v < log[i - 1]![1] ? [{ p, f }] : [])))
      .sort((a, b) => a.f - b.f);
    const used = new Set<Shot>();
    let first = 0;
    for (const hit of hits) {
      const [from, to] = [hit.f - HIT_AFTER_SECONDS * hz, hit.f + HIT_BEFORE_SECONDS * hz];
      while (first < loose.length && loose[first]!.f < from) first++;
      const target = this.lastKnown(hit.p, hit.f);
      if (!target) continue;
      const team = this.teamAt(hit.p, hit.f / hz);
      let best: { shot: Shot; angle: number } | null = null;
      for (let i = first; i < loose.length && loose[i]!.f <= to; i++) {
        const shot = loose[i]!;
        if (used.has(shot) || shot.p === hit.p) continue;
        if (team >= 0 && this.teamAt(shot.p, shot.f / hz) === team) continue;
        const angle = this.aimError(shot, target);
        if (angle <= HIT_MAX_ANGLE && (!best || angle < best.angle)) best = { shot, angle };
      }
      if (!best) continue;
      used.add(best.shot);
      best.shot.to = [target.x, target.y, target.z];
      const death = deaths.find((d) => d.p === hit.p && Math.abs(d.f - hit.f) <= 1);
      if (death) death.by ??= best.shot.p;
    }
  }

  /** Angle, on the ground plane, between where the shooter was facing and the target. */
  private aimError(shot: Shot, target: Sample): number {
    const from = this.lastKnown(shot.p, shot.f);
    if (!from) return Infinity;
    const [dx, dz] = [target.x - from.x, target.z - from.z];
    // Right next to the target, the angle means nothing.
    if (Math.hypot(dx, dz) < 6) return 0;
    const cos = (-Math.sin(from.yaw) * dx - Math.cos(from.yaw) * dz) / Math.hypot(dx, dz);
    return Math.acos(Math.min(1, Math.max(-1, cos)));
  }

  /**
   * Finds out who caused each death when the game does not say: looks for a score
   * item that rises, for another player, right after someone dies. It only counts if
   * that is the pattern for that item in the match, so as not to confuse it with a
   * stage that happened to rise just as someone else fell.
   */
  private inferKillers(): void {
    const { hz } = this.header;
    const open = this.events.filter((e) => e.k === 'death' && e.by === null) as DeathEvent[];
    if (!open.length) return;
    for (const name of this.statNames) {
      const rises = [...this.statLog]
        .flatMap(([p, stats]) => {
          const log = stats.get(name) ?? [];
          return log.flatMap(([f, v], i) => {
            const before = log[i - 1]?.[1];
            return typeof v === 'number' && typeof before === 'number' && v > before ? [{ p, f }] : [];
          });
        })
        .sort((a, b) => a.f - b.f);
      const found = new Map<DeathEvent, number>();
      for (const { p, f } of rises) {
        const team = this.teamAt(p, f / hz);
        const death = open
          .filter((e) =>
            !found.has(e) && e.p !== p &&
            f >= e.f - KILL_BEFORE_SECONDS * hz && f <= e.f + KILL_AFTER_SECONDS * hz &&
            (team < 0 || team !== this.teamAt(e.p, e.f / hz)))
          .sort((a, b) => Math.abs(a.f - f) - Math.abs(b.f - f))[0];
        if (death) found.set(death, p);
      }
      const share = found.size / rises.length;
      if (KILL_STAT.test(name) ? share >= 0.3 : found.size >= 3 && share >= 0.8) {
        for (const [death, by] of found) death.by = by;
        return;
      }
    }
  }

  private logStat(f: number, p: number, n: string, v: StatValue): void {
    if (!this.players.has(p)) return;
    if (!this.statNames.includes(n)) this.statNames.push(n);
    let stats = this.statLog.get(p);
    if (!stats) this.statLog.set(p, (stats = new Map()));
    const log = stats.get(n);
    if (log) log.push([f, v]);
    else stats.set(n, [[f, v]]);
  }

  /** Combat game without leaderstats: the score comes from the deaths themselves. */
  private countKills(): void {
    const kills = this.events.filter((e) => e.k === 'death' && e.by !== null && e.by !== e.p);
    if (!kills.length) return;
    const count = new Map([...this.players.keys()].map((id) => [id, { kills: 0, deaths: 0 }]));
    for (const id of count.keys()) {
      this.logStat(0, id, t('Kills', 'Abates'), 0);
      this.logStat(0, id, t('Deaths', 'Mortes'), 0);
    }
    for (const e of this.events) {
      if (e.k !== 'death') continue;
      const victim = count.get(e.p);
      if (victim) this.logStat(e.f, e.p, t('Deaths', 'Mortes'), ++victim.deaths);
      const killer = e.by !== null && e.by !== e.p ? count.get(e.by) : undefined;
      const time = e.f / this.header.hz;
      const team = killer ? this.teamAt(e.by!, time) : -1;
      if (killer && (team < 0 || team !== this.teamAt(e.p, time))) this.logStat(e.f, e.by!, t('Kills', 'Abates'), ++killer.kills);
    }
  }

  private findMoments(): Moment[] {
    const { hz } = this.header;
    const minutes = Math.max(this.duration / 60, 0.5);
    const isMinor = (id: number) => this.objects.get(id)?.auto ?? false;
    // Taking down one zombie is news; the hundredth is routine.
    const minorKills = this.events.filter((e) => e.k === 'death' && e.by !== null && isMinor(e.p)).length;
    const minorIsNews = minorKills / Math.max(this.players.size, 1) / minutes <= RARE_PER_MINUTE;
    const news = this.events.filter((e) => e.k === 'mark' || e.by !== null || !isMinor(e.p));
    const moments = news.map((e): Moment => {
      if (e.k === 'mark') {
        return { f: e.f, focus: e.p, text: e.p === null ? e.text : `${this.name(e.p)} ${e.text}`, highlight: true };
      }
      const other = e.by !== null && e.by !== e.p;
      const weapon = other ? this.heldAt(e.by!, e.f / hz) : null;
      return {
        f: e.f,
        focus: other ? e.by : e.p,
        text: other ? `${this.name(e.by!)} ${t('took down', 'derrubou')} ${this.name(e.p)}${weapon ? ` ${t('with', 'com')} ${weapon}` : ''}` : `${this.name(e.p)} ${t('went down', 'caiu')}`,
        highlight: other && (minorIsNews || !isMinor(e.p)),
      };
    });
    const involved = (p: number, f: number) =>
      this.events.some((e) => Math.abs(e.f - f) <= SAME_MOMENT_SECONDS * hz && (e.p === p || (e.k === 'death' && e.by === p)));

    for (const name of this.statNames) {
      const rises: Moment[] = [];
      let owners = 0;
      for (const [p, stats] of this.statLog) {
        const log = stats.get(name);
        if (!log) continue;
        owners++;
        const settled = log[0]![0] + STAT_SETTLE_SECONDS * hz;
        log.forEach(([f, value], i) => {
          const before = log[i - 1]?.[1];
          if (typeof value !== 'number' || typeof before !== 'number' || value <= before || f < settled) return;
          rises.push({ f, focus: p, text: `${this.name(p)}: ${name} ${value}`, highlight: true });
        });
      }
      if (rises.length / owners / minutes > RARE_PER_MINUTE) continue;
      moments.push(...rises.filter((m) => !involved(m.focus!, m.f)));
    }
    // If nothing stood out, the falls are what there is to rewatch.
    if (!moments.some((m) => m.highlight)) for (const m of moments) m.highlight = true;
    return moments.sort((a, b) => a.f - b.f);
  }

  private diedBetween(id: number, from: number, to: number): boolean {
    return this.deaths.get(id)?.some((f) => f > from && f <= to) ?? false;
  }
}
