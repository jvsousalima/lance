import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { encodeTrack, type Pose } from '../shared/encode.js';
import { SHAPE_LEVELS, shapeLevel, type Track } from '../shared/format.js';

const poses: Pose[] = Array.from({ length: 40 }, (_, i) => ({
  x: -20.04 + i * 1.637,
  y: 3 + Math.abs(Math.sin(i)) * 4,
  z: 12.25 - i * 0.951,
  yaw: -4 + i * 0.31,
}));

function luau(steps: unknown[]): Track[] {
  const out = execFileSync('lune', ['run', 'test/encode-fixture.luau'], {
    env: { ...process.env, LANCE_FIXTURE: JSON.stringify(steps) },
    encoding: 'utf8',
  });
  return JSON.parse(out) as Track[];
}

describe('Luau recorder and TypeScript', () => {
  it('agree on the levels of mesh shapes', () => {
    const text = execFileSync('lune', ['run', 'test/shapes-fixture.luau'], { encoding: 'utf8' });
    expect(Array.from(text, (_, i) => shapeLevel(text, i))).toEqual(
      [...Array.from({ length: SHAPE_LEVELS + 1 }, (_, i) => i), -1],
    );
    expect(JSON.stringify(text)).toHaveLength(text.length + 2); // nothing needed escaping
  });

  it('produce the same tracks, even with a gap and a respawn', () => {
    const tracks = luau([
      ...poses.slice(0, 20).map((pose, frame) => ({ player: 7, frame, pose })),
      // frames 20 to 22 lost
      ...poses.slice(23, 30).map((pose, i) => ({ player: 7, frame: 23 + i, pose })),
      { player: 7, close: true },
      ...poses.slice(30).map((pose, i) => ({ player: 7, frame: 30 + i, pose })),
    ]);
    expect(tracks).toEqual([
      encodeTrack(7, 0, poses.slice(0, 20)),
      encodeTrack(7, 23, poses.slice(23, 30)),
      encodeTrack(7, 30, poses.slice(30)),
    ]);
  });

  it('save space when an object stops', () => {
    const spin = (i: number): Pose => ({ x: i, y: 2, z: -i, yaw: i / 3, pitch: -i / 5, roll: i / 7 });
    const moving = [0, 1, 2, 3].map(spin);
    const still = Array.from({ length: 20 }, () => spin(3));
    const again = [4, 5].map(spin);
    const tracks = luau([...moving, ...still, ...again].map((pose, frame) => ({ player: 9, frame, pose })));
    expect(tracks).toEqual([
      encodeTrack(9, 0, [...moving, ...still.slice(0, 5)]),
      encodeTrack(9, 24, again),
    ]);
  });
});
