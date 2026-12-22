import type { MapPart, MapSnapshot } from '../../shared/format.js';

/** "Courtyard" arena. */
const half: MapPart[] = [
  // west ramp, rising towards the center
  { k: 'w', p: [-22, 4, 0], r: [0, 90, 0], d: [12, 8, 16], c: 'cfc6dd' },
  // cover walls
  { k: 'b', p: [-44, 4, -18], d: [2, 8, 20], c: 'b9aecb' },
  { k: 'b', p: [-34, 4, -27], d: [18, 8, 2], c: 'b9aecb' },
  { k: 'b', p: [-40, 4, 24], d: [22, 8, 2], c: 'b9aecb' },
  { k: 'b', p: [-10, 4, 32], d: [2, 8, 16], c: 'b9aecb' },
  // crates
  { k: 'b', p: [-52, 2, 6], r: [0, 12, 0], d: [5, 4, 5], c: 'e3b778' },
  { k: 'b', p: [-30, 2, 12], d: [6, 4, 4], c: 'e3b778' },
  { k: 'b', p: [-20, 2, -36], r: [0, -20, 0], d: [5, 4, 5], c: 'e3b778' },
  { k: 'b', p: [-4, 2, 20], d: [8, 4, 3], c: 'e3b778' },
  // pillars
  { k: 'c', p: [-26, 6, 38], r: [0, 0, 90], d: [12, 5, 5], c: 'a99cc0' },
  { k: 'c', p: [-56, 6, -34], r: [0, 0, 90], d: [12, 5, 5], c: 'a99cc0' },
  // outer wall
  { k: 'b', p: [-81, 4, 0], d: [2, 8, 104], c: 'c4bad4' },
  { k: 'b', p: [0, 4, -51], d: [160, 8, 2], c: 'c4bad4' },
];

const mirror = (part: MapPart): MapPart => ({
  ...part,
  p: [-part.p[0] || 0, part.p[1], -part.p[2] || 0],
  r: [part.r?.[0] ?? 0, (part.r?.[1] ?? 0) + 180, part.r?.[2] ?? 0],
});

export const arena: MapSnapshot = {
  name: 'Courtyard',
  parts: [
    { k: 'b', p: [0, -1, 0], d: [164, 2, 104], c: 'e4dfec' },
    { k: 'b', p: [0, 4, 0], d: [28, 8, 20], c: 'd3cbe0' },
    { k: 'b', p: [-73, 0.1, 0], d: [10, 0.2, 40], c: 'f2a074' },
    { k: 'b', p: [73, 0.1, 0], d: [10, 0.2, 40], c: '7f9df0' },
    ...half,
    ...half.map(mirror),
  ],
};
