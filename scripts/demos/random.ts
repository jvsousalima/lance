/** Seeded random (mulberry32): the same seed always generates the same match. */
export function createRandom(seed: number) {
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { random, between: (a: number, b: number) => a + (b - a) * random() };
}
