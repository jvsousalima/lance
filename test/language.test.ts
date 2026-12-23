import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { MatchFile } from '../shared/format.js';
import { speak, type Language } from '../shared/language.js';
import { Replay } from '../shared/replay.js';
import { inPortuguese } from '../src/examples.js';

afterEach(() => speak('en'));

describe.each(['football', 'parkour', 'combat'])('the %s example in Portuguese', (example) => {
  const text = readFileSync(`public/demos/${example}.json`, 'utf8');
  const open = (language: Language) => {
    speak(language);
    return new Replay(JSON.parse(text, language === 'pt' ? inPortuguese : undefined) as MatchFile);
  };

  it('is the same match with other words', () => {
    const [en, pt] = [open('en'), open('pt')];
    expect(pt.moments.map(({ text: _, ...rest }) => rest)).toEqual(en.moments.map(({ text: _, ...rest }) => rest));
    expect(pt.standings(pt.duration).map((row) => row.value)).toEqual(en.standings(en.duration).map((row) => row.value));
    expect(pt.header.title).not.toBe(en.header.title);
    expect(pt.header.map.name).not.toBe(en.header.map.name);
    pt.header.teams.forEach((team, i) => expect(team.name).not.toBe(en.header.teams[i]!.name));
    pt.statNames.forEach((name, i) => expect(name).not.toBe(en.statNames[i]));
    for (const { text: said } of pt.moments) expect(said).not.toMatch(/\b(took|down|with|went|scored|reached|Stage|Goals)\b/);
  });
});
