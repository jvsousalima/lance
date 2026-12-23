/** The words of the simulated matches. Matches from real games stay as they were recorded. */
const WORDS: Record<string, string> = {
  'Neighborhood final': 'Final do bairro', 'Tower race': 'Corrida da torre', 'Orange vs Blue': 'Laranja contra Azul',
  Court: 'Quadra', Tower: 'Torre', Courtyard: 'Pátio',
  Cherry: 'Cereja', Ocean: 'Oceano', Orange: 'Laranja', Blue: 'Azul',
  Ball: 'Bola', Rifle: 'Fuzil', Pistol: 'Pistola',
  Goals: 'Gols', Stage: 'Fase', Kills: 'Abates', Deaths: 'Mortes',
  'scored a goal': 'marcou um gol', 'reached the top': 'chegou ao topo',
};

/** For JSON.parse: changes the known words and nothing else. */
export const inPortuguese = (_: string, value: unknown): unknown =>
  typeof value === 'string' && Object.hasOwn(WORDS, value) ? WORDS[value] : value;
