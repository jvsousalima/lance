import { encodeTrack, type Pose } from '../../shared/encode.js';
import {
  FORMAT_VERSION,
  POSITION_SCALE,
  type Chunk,
  type GameEvent,
  type HealthChange,
  type HeldChange,
  type MatchFile,
  type MatchHeader,
  type ObjectInfo,
  type PlayerInfo,
  type StatChange,
} from '../../shared/format.js';

const CHUNK_FRAMES = 50;

/** Does for the simulations what ReplayRecorder does inside Roblox. */
export class Recording {
  private readonly frames: Map<number, Pose>[] = [];
  private readonly events: GameEvent[] = [];
  private readonly stats: StatChange[] = [];
  private readonly healths: HealthChange[] = [];
  private readonly helds: HeldChange[] = [];
  private readonly shots: Chunk['shots'] = [];

  constructor(
    private readonly header: Omit<MatchHeader, 'v' | 'simulated'>,
    private readonly players: PlayerInfo[],
    private readonly objects: ObjectInfo[] = [],
  ) {}

  /** Anyone not on the list is off the map in this frame. */
  frame(present: (Pose & { id: number })[]): void {
    this.frames.push(new Map(present.map(({ id, x, y, z, yaw, pitch, roll }) => [id, { x, y, z, yaw, pitch, roll }])));
  }

  // Whatever happens after a frame belongs to the next one.
  death(p: number, by: number | null): void {
    this.events.push({ f: this.frames.length, k: 'death', p, by });
  }
  mark(p: number | null, text: string): void {
    this.events.push({ f: this.frames.length, k: 'mark', p, text });
  }
  stat(p: number, n: string, v: number): void {
    this.stats.push({ f: this.frames.length, p, n, v });
  }

  health(p: number, v: number): void {
    this.healths.push({ f: this.frames.length, p, v: Math.max(0, Math.round(v)) });
  }
  held(p: number, v: string | null): void {
    this.helds.push({ f: this.frames.length, p, v });
  }
  shot(p: number, to: { x: number; y: number; z: number }): void {
    const tenths = (n: number) => Math.round(n * POSITION_SCALE);
    this.shots.push([this.frames.length, p, tenths(to.x), tenths(to.y), tenths(to.z)]);
  }

  finish(): MatchFile {
    const chunks: Chunk[] = [];
    const total = this.frames.length;
    for (let f0 = 0; f0 < total; f0 += CHUNK_FRAMES) {
      const n = Math.min(CHUNK_FRAMES, total - f0);
      const tracks = [];
      for (const { id } of [...this.players, ...this.objects]) {
        let poses: Pose[] = [];
        for (let i = 0; i <= n; i++) {
          const pose = i < n ? this.frames[f0 + i]!.get(id) : undefined;
          if (pose) poses.push(pose);
          else if (poses.length) {
            tracks.push(encodeTrack(id, i - poses.length, poses));
            poses = [];
          }
        }
      }
      const inside = ({ f }: { f: number }) => f >= f0 && f < f0 + n;
      chunks.push({
        seq: chunks.length,
        f0,
        n,
        players: f0 === 0 ? this.players : [],
        objects: f0 === 0 ? this.objects : [],
        gone: [],
        tracks,
        events: this.events.filter(inside),
        stats: this.stats.filter(inside),
        teams: [],
        health: this.healths.filter(inside),
        held: this.helds.filter(inside),
        shots: this.shots.filter(([f]) => inside({ f })),
        uses: [],
        map: { add: [], del: [] },
        shapes: [],
      });
    }
    return { header: { v: FORMAT_VERSION, ...this.header, simulated: true }, chunks };
  }
}
