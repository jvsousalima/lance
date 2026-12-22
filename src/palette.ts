import type { Replay } from '../shared/replay.js';

export const INK = '#271a38';
const NO_TEAM = '#6a5d7d';
const BACKDROP_LUMINANCE = 0.67; // #d9d3e6
/** For games without teams: each player gets their own color. */
const PLAYERS = ['#e0501b', '#2456e6', '#0c8a5b', '#c2257a', '#96660a', '#7b2fd0', '#0b86a3', '#b3261e'];

const readableCache = new Map<string, string>();
/** Darkens the color until it is readable on the light background (3:1 contrast). */
export function readable(color: string): string {
  let result = readableCache.get(color);
  if (!result) {
    let rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    const luminance = () => {
      const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    while ((BACKDROP_LUMINANCE + 0.05) / (luminance() + 0.05) < 3) rgb = rgb.map((v) => v * 0.94);
    result = `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    readableCache.set(color, result);
  }
  return result;
}

export function teamColor(replay: Replay, team: number): string {
  const color = replay.header.teams[team]?.color;
  return color ? `#${color}` : NO_TEAM;
}

export function playerColor(replay: Replay, id: number, team: number): string {
  const object = replay.objects.get(id);
  if (object) return `#${object.npc?.c ?? object.parts?.[0]?.c ?? 'ffffff'}`;
  return replay.header.teams.length ? teamColor(replay, team) : PLAYERS[(id - 1) % PLAYERS.length]!;
}
