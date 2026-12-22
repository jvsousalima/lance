import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import type { MatchFile } from '../shared/format.js';
import { Replay } from '../shared/replay.js';
import { playerColor, readable, teamColor } from './palette.js';
import { ReplayScene } from './scene.js';
import { Timeline } from './timeline.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** When jumping to a moment, start a little earlier to give context. */
const LEAD_SECONDS = 2.5;
const TICKER_SECONDS = 3;
const EXAMPLES: Record<string, string> = { football: 'Football', parkour: 'Parkour', combat: 'Combat' };
const DEFAULT_EXAMPLE = 'football';
/** How many rows the scoreboard shows in games without teams. */
const RANKING_ROWS = 3;

const short = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const statText = (value: number | string | undefined) =>
  value === undefined ? '–' : typeof value === 'number' ? short.format(value) : value;

class LoadError extends Error {}

async function load(matchId: string | null, example: string): Promise<Replay> {
  const url = matchId ? `/api/matches/${encodeURIComponent(matchId)}` : `/demos/${example}.json`;
  const response = await fetch(url).catch(() => {
    throw new LoadError('Could not reach the server. Check your connection and reload the page.');
  });
  if (response.status === 404) throw new LoadError('This match does not exist or was deleted.');
  if (!response.ok) throw new LoadError('The server could not open this match. Try again in a moment.');
  const replay = new Replay((await response.json()) as MatchFile);
  if (!replay.frames) throw new LoadError('Nothing has been recorded in this match yet. Wait a few seconds and reload.');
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
    ? `Map: ${header.map.name}. Simulated example.`
    : `Map: ${header.map.name}`;

  const asked = Number(params.get('t'));
  let time = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), duration) : 0;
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
    $('play').setAttribute('aria-label', value ? 'Pause' : 'Play');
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
    const label = 'Copy link to this moment';
    try {
      await navigator.clipboard.writeText(url.href);
      button.textContent = 'Link copied';
    } catch {
      history.replaceState(null, '', url);
      button.textContent = 'Copy it from the address bar';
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
      if (health !== undefined) details.push(`Health: ${health}%`);
      if (held) details.push(`Holding: ${held}`);
      details.push(...statNames.map((n) => `${n}: ${statText(replay.statAt(followed, n, time))}`));
    }
    setText($('following'), followed === null ? '' : [`Following ${replay.name(followed)}`, ...details].join('\n'));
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

const params = new URLSearchParams(location.search);
const matchId = params.get('match');
const asked = params.get('example');
const example = asked !== null && Object.hasOwn(EXAMPLES, asked) ? asked : DEFAULT_EXAMPLE;
if (!matchId) {
  for (const [id, label] of Object.entries(EXAMPLES)) {
    const link = document.createElement('a');
    link.href = `/?example=${id}`;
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
    text.textContent = error instanceof LoadError ? error.message : 'This match file is damaged.';
    const link = document.createElement('a');
    link.href = '/';
    link.textContent = 'Watch an example match';
    message.append(text, link);
    message.hidden = false;
  },
);
