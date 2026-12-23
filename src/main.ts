import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import { onLanguage } from './switch.js';
import { language, t } from '../shared/language.js';
import { inPortuguese } from './examples.js';
import type { MatchFile } from '../shared/format.js';
import { Replay } from '../shared/replay.js';
import { playerColor, readable, teamColor } from './palette.js';
import { ReplayScene } from './scene.js';
import { Timeline } from './timeline.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** When jumping to a moment, start a little earlier to give context. */
const LEAD_SECONDS = 2.5;
const TICKER_SECONDS = 3;
const EXAMPLES: Record<string, string> = { football: t('Football', 'Futebol'), parkour: 'Parkour', combat: t('Combat', 'Combate') };
const DEFAULT_EXAMPLE = 'football';
/** How many rows the scoreboard shows in games without teams. */
const RANKING_ROWS = 3;

const short = new Intl.NumberFormat(t('en', 'pt-BR'), { notation: 'compact', maximumFractionDigits: 1 });
const statText = (value: number | string | undefined) =>
  value === undefined ? '–' : typeof value === 'number' ? short.format(value) : value;

class LoadError extends Error {}

/** An address of this site, in the language in use. */
const page = (search: Record<string, string> = {}) => `/?${new URLSearchParams({ ...search, ...(language() === 'en' ? {} : { lang: language() }) })}`;
/** Where the replay is, for when the page opens again in the other language. */
let now: (() => number) | undefined;

async function load(matchId: string | null, example: string): Promise<Replay> {
  const url = matchId ? `/api/matches/${encodeURIComponent(matchId)}` : `/demos/${example}.json`;
  const response = await fetch(url).catch(() => {
    throw new LoadError(t('Could not reach the server. Check your connection and reload the page.', 'Não foi possível falar com o servidor. Confira sua conexão e recarregue a página.'));
  });
  if (response.status === 404) throw new LoadError(t('This match does not exist or was deleted.', 'Esta partida não existe ou foi apagada.'));
  if (!response.ok) throw new LoadError(t('The server could not open this match. Try again in a moment.', 'O servidor não conseguiu abrir esta partida. Tente de novo daqui a pouco.'));
  const replay = new Replay(JSON.parse(await response.text(), !matchId && language() === 'pt' ? inPortuguese : undefined) as MatchFile);
  if (!replay.frames) throw new LoadError(t('Nothing has been recorded in this match yet. Wait a few seconds and reload.', 'Nada foi gravado nesta partida ainda. Espere alguns segundos e recarregue.'));
  return replay;
}

const clockText = (seconds: number) => {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function start(replay: Replay, params: URLSearchParams): void {
  const { header, players, duration, statNames } = replay;

  document.title = `${header.title} | Lance`;
  $('title').textContent = header.title;
  $('subtitle').textContent = header.simulated
    ? t(`Map: ${header.map.name}. Simulated example.`, `Mapa: ${header.map.name}. Exemplo simulado.`)
    : `${t('Map', 'Mapa')}: ${header.map.name}`;

  const asked = Number(params.get('t'));
  let time = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), duration) : 0;
  now = () => time;
  let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let speed = 1;

  // Groups by the team each one finished on: many games only form teams after the lobby.
  const order = [
    ...[...players.keys()].sort((a, b) => replay.teamAt(a, duration) - replay.teamAt(b, duration) || a - b),
    ...[...replay.objects.values()].filter((o) => !o.auto).map((o) => o.id),
  ];
  const scene = new ReplayScene($<HTMLCanvasElement>('view'), $('labels'), replay, (id) => {
    if (id !== null) follow(id);
  });

  const slots = Array.from({ length: Math.max(RANKING_ROWS, 2) }, () => {
    const root = document.createElement('div');
    root.className = 'team';
    const points = document.createElement('b');
    const label = document.createElement('span');
    root.append(points, label);
    $('score').append(root);
    return { root, points, label };
  });

  const rows = order.map((id) => {
    const button = document.createElement('button');
    button.type = 'button';
    const swatch = document.createElement('i');
    const label = document.createElement('span');
    label.className = 'name';
    label.textContent = replay.name(id);
    const stats = document.createElement('span');
    stats.className = 'kd';
    button.append(swatch, label, stats);
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => follow(scene.followed === id ? null : id);
    const item = document.createElement('li');
    item.append(button);
    $('players').append(item);
    return { id, button, stats };
  });

  $('dock').hidden = false;
  const timeline = new Timeline($('timeline'), replay, order, (t) => seek(t));

  function setPlaying(value: boolean): void {
    if (value && time >= duration) time = 0;
    playing = value;
    $('play').classList.toggle('on', value);
    $('play').setAttribute('aria-label', value ? t('Pause', 'Pausar') : t('Play', 'Reproduzir'));
  }
  function seek(t: number): void {
    time = Math.min(Math.max(t, 0), duration);
  }
  function follow(id: number | null): void {
    scene.follow(id, time);
    for (const row of rows) row.button.setAttribute('aria-pressed', String(row.id === id));
  }
  function jump(direction: 1 | -1): void {
    // Compares with the entry point of each moment, so "previous" does not get stuck on the same one.
    const entries = replay.moments
      .filter((m) => m.highlight)
      .map((m) => ({ m, at: Math.max(0, m.f / header.hz - LEAD_SECONDS) }));
    const found = direction === 1
      ? entries.find(({ at }) => at > time + 0.05)
      : entries.findLast(({ at }) => at < time - 1);
    if (!found) return;
    seek(found.at);
    if (found.m.focus !== null) follow(found.m.focus);
    setPlaying(true);
  }

  $('play').onclick = () => setPlaying(!playing);
  $('prev').onclick = () => jump(-1);
  $('next').onclick = () => jump(1);
  $<HTMLSelectElement>('speed').onchange = (e) => (speed = Number((e.target as HTMLSelectElement).value));
  $('trails').onclick = () => {
    scene.showTrails = !scene.showTrails;
    $('trails').setAttribute('aria-pressed', String(scene.showTrails));
  };
  $('overview').onclick = () => {
    follow(null);
    scene.overview();
  };
  $('share').onclick = async () => {
    const url = new URL(location.href);
    url.searchParams.set('t', time.toFixed(1));
    const button = $('share');
    const label = t('Copy link to this moment', 'Copiar link deste momento');
    try {
      await navigator.clipboard.writeText(url.href);
      button.textContent = t('Link copied', 'Link copiado');
    } catch {
      history.replaceState(null, '', url);
      button.textContent = t('Copy it from the address bar', 'Copie da barra de endereço');
    }
    setTimeout(() => (button.textContent = label), 2000);
  };
  addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    if (e.ctrlKey || e.metaKey || e.altKey || target.matches('select')) return;
    if (e.key === ' ' && !target.matches('button')) setPlaying(!playing);
    else if (e.key === 'ArrowLeft') seek(time - 5);
    else if (e.key === 'ArrowRight') seek(time + 5);
    else return;
    e.preventDefault();
  });

  const setText = (el: HTMLElement, text: string) => {
    if (el.textContent !== text) el.textContent = text;
  };

  function updateBoard(): void {
    const standings = replay.standings(time);
    const versus = standings.length === 2 && standings[0]!.team !== null;
    $('score').className = versus ? 'versus' : 'ranking';
    slots.forEach(({ root, points, label }, i) => {
      const row = standings[i];
      root.hidden = !row;
      if (!row) return;
      const { team, player, value } = row;
      root.style.setProperty(
        '--team',
        readable(team === null ? playerColor(replay, player!, replay.teamAt(player!, time)) : teamColor(replay, team)),
      );
      setText(points, short.format(value));
      setText(label, team === null ? replay.name(player!) : header.teams[team]!.name);
    });
    setText($('stat'), standings.length ? statNames[0]! : '');
  }

  function updateText(): void {
    setText($('clock'), `${clockText(time)} / ${clockText(duration)}`);
    $('timeline').setAttribute('aria-valuetext', clockText(time));
    updateBoard();
    for (const { id, button, stats } of rows) {
      button.style.setProperty('--team', playerColor(replay, id, replay.teamAt(id, time)));
      if (players.has(id)) {
        setText(stats, statNames.slice(0, 2).map((n) => statText(replay.statAt(id, n, time))).join(' / '));
      }
    }
    const { followed } = scene;
    const details: string[] = [];
    if (followed !== null && players.has(followed)) {
      const [health, held] = [replay.healthAt(followed, time), replay.heldAt(followed, time)];
      if (health !== undefined) details.push(`${t('Health', 'Vida')}: ${health}%`);
      if (held) details.push(`${t('Holding', 'Segurando')}: ${held}`);
      details.push(...statNames.map((n) => `${n}: ${statText(replay.statAt(followed, n, time))}`));
    }
    setText($('following'), followed === null ? '' : [`${t('Following', 'Seguindo')} ${replay.name(followed)}`, ...details].join('\n'));
    const moment = replay.moments.findLast((m) => m.f <= time * header.hz);
    const fresh = moment && time - moment.f / header.hz <= TICKER_SECONDS;
    setText($('ticker'), fresh ? moment.text : '');
  }

  setPlaying(playing);
  if (scene.isWide && order.length) follow(order[0]!);
  let before = performance.now();
  function tick(now: number): void {
    const seconds = Math.min((now - before) / 1000, 0.1);
    before = now;
    if (playing) {
      seek(time + seconds * speed);
      if (time >= duration) setPlaying(false);
    }
    scene.render(time, seconds);
    timeline.draw(time);
    updateText();
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

onLanguage(() => {
  const url = new URL(location.href);
  if (now) url.searchParams.set('t', now().toFixed(1));
  location.replace(url);
});

const params = new URLSearchParams(location.search);
const matchId = params.get('match');
const asked = params.get('example');
const example = asked !== null && Object.hasOwn(EXAMPLES, asked) ? asked : DEFAULT_EXAMPLE;
if (!matchId) {
  for (const [id, label] of Object.entries(EXAMPLES)) {
    const link = document.createElement('a');
    link.href = page({ example: id });
    link.textContent = label;
    if (id === example) link.setAttribute('aria-current', 'page');
    $('examples').append(link);
  }
  $('examples').hidden = false;
}
load(matchId, example).then(
  (replay) => start(replay, params),
  (error: unknown) => {
    console.error(error);
    const message = $('message');
    const text = document.createElement('p');
    text.textContent = error instanceof LoadError ? error.message : t('This match file is damaged.', 'O arquivo desta partida está danificado.');
    const link = document.createElement('a');
    link.href = page();
    link.textContent = t('Watch an example match', 'Ver uma partida de exemplo');
    message.append(text, link);
    message.hidden = false;
  },
);
