import type { Replay } from '../shared/replay.js';
import { INK, playerColor } from './palette.js';

/** One lane per player: bar = on the map, gap = away, color = team, dot = moment. */
export class Timeline {
  private readonly canvas: HTMLCanvasElement;
  private readonly lanes: { bars: [number, number, string][]; dots: number[] }[];
  private time = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly replay: Replay,
    order: number[],
    onSeek: (time: number) => void,
  ) {
    this.canvas = root.querySelector('canvas')!;
    this.lanes = order.map((id) => {
      const teams = replay.teamSpans(id);
      const isObject = replay.objects.has(id);
      // Each span on the map is cut where the player changed teams.
      const bars = replay.spans(id).flatMap(([from, to]) =>
        teams
          .map(([a, b, team]): [number, number, string] => [
            Math.max(from, a), Math.min(to, b), isObject ? '#8d829c' : playerColor(replay, id, team),
          ])
          .filter(([a, b]) => b >= a),
      );
      return { bars, dots: replay.moments.filter((m) => m.highlight && m.focus === id).map((m) => m.f) };
    });
    root.setAttribute('aria-valuemin', '0');
    root.setAttribute('aria-valuemax', String(Math.floor(replay.duration)));

    const seek = (e: PointerEvent) => {
      const r = root.getBoundingClientRect();
      onSeek(Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1) * replay.duration);
    };
    root.addEventListener('pointerdown', (e) => {
      root.setPointerCapture(e.pointerId);
      seek(e);
    });
    root.addEventListener('pointermove', (e) => {
      if (root.hasPointerCapture(e.pointerId)) seek(e);
    });
    new ResizeObserver(() => this.draw(this.time)).observe(root);
  }

  draw(time: number): void {
    this.time = time;
    this.root.setAttribute('aria-valuenow', String(Math.floor(time)));
    const { clientWidth: w, clientHeight: h } = this.root;
    const ratio = Math.min(devicePixelRatio, 2);
    if (this.canvas.width !== Math.round(w * ratio) || this.canvas.height !== Math.round(h * ratio)) {
      this.canvas.width = Math.round(w * ratio);
      this.canvas.height = Math.round(h * ratio);
    }
    const g = this.canvas.getContext('2d')!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const last = Math.max(1, this.replay.frames - 1);
    const x = (frame: number) => (frame / last) * w;
    const head = x(time * this.replay.header.hz);
    const row = h / this.lanes.length;
    const bar = Math.min(8, row * 0.5);

    this.lanes.forEach((lane, i) => {
      const mid = row * (i + 0.5);
      for (const [from, to, color] of lane.bars) {
        g.fillStyle = color;
        const a = x(from);
        const b = Math.max(x(to), a + 1);
        // What has already passed is solid; what is left is light.
        g.globalAlpha = 0.28;
        g.fillRect(a, mid - bar / 2, b - a, bar);
        if (head > a) {
          g.globalAlpha = 1;
          g.fillRect(a, mid - bar / 2, Math.min(b, head) - a, bar);
        }
      }
      g.globalAlpha = 1;
      g.fillStyle = INK;
      for (const f of lane.dots) {
        g.beginPath();
        g.arc(x(f), mid, bar * 0.45, 0, Math.PI * 2);
        g.fill();
      }
    });
    g.fillStyle = INK;
    g.fillRect(Math.min(Math.max(head - 1, 0), w - 2), 0, 2, h);
  }
}
