/**
 * Generates the example matches in public/demos, with fixed seeds.
 * With them, the site works without a database and without Roblox.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import type { MatchFile } from '../shared/format.js';
import { combat } from './demos/combat.js';
import { football, pitch } from './demos/football.js';
import { parkour } from './demos/parkour.js';

const demos: Record<string, () => MatchFile> = { football, parkour, combat };

mkdirSync('public/demos', { recursive: true });
for (const [name, build] of Object.entries(demos)) {
  const file = build();
  const text = JSON.stringify(file);
  writeFileSync(`public/demos/${name}.json`, text);
  const events = file.chunks.flatMap((c) => c.events);
  const count = (k: string) => events.filter((e) => e.k === k).length;
  console.log(`${name}: ${(text.length / 1024).toFixed(0)} KB, ${count('death')} deaths, ${count('mark')} marked`);
  for (const e of events) if (e.k === 'mark') console.log(`  ${(e.f / file.header.hz).toFixed(1)}s #${e.p} ${e.text}`);
}

// The Roblox test place uses the same court.
writeFileSync('roblox/src/TestPlace/Map.json', JSON.stringify(pitch, null, 1) + '\n');
