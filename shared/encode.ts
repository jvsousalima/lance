import { POSITION_SCALE, type Track } from './format.js';

export interface Pose {
  x: number;
  y: number;
  z: number;
  /** Radians. */
  yaw: number;
  /** Only objects have these; with yaw they form angles in YXZ order. */
  pitch?: number;
  roll?: number;
}

/** Rounds .5 up, like math.floor(x + 0.5) on the Luau side. */
const round = (v: number) => Math.floor(v + 0.5);

const degrees = (radians: number) => ((round((radians * 180) / Math.PI) % 360) + 360) % 360;

export function quantize({ x, y, z, yaw, pitch, roll }: Pose): number[] {
  const values = [round(x * POSITION_SCALE), round(y * POSITION_SCALE), round(z * POSITION_SCALE), degrees(yaw)];
  if (pitch !== undefined && roll !== undefined) values.push(degrees(pitch), degrees(roll));
  return values;
}

/** Encodes consecutive frames of a player or object. */
export function encodeTrack(id: number, start: number, poses: Pose[]): Track {
  const d: number[] = [];
  let last: number[] = [];
  for (const pose of poses) {
    const q = quantize(pose);
    q.forEach((v, i) => d.push(v - (last[i] ?? 0)));
    last = q;
  }
  return { p: id, s: start, d };
}
