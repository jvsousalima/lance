import * as THREE from 'three';
import { SHAPE_LEVELS, shapeLevel, type MapPart, type PartKind, type Shape } from '../shared/format.js';

/** Roblox wedge: the tall face is at +Z. */
function wedgeGeometry(): THREE.BufferGeometry {
  const [a, b, c, d, e, f] = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [-0.5, -0.5, 0.5],
    [0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5],
  ] as const;
  const triangles = [a, e, f, a, f, b, c, d, f, c, f, e, a, b, d, a, d, c, a, c, e, b, f, d];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(triangles.flat(), 3));
  geometry.computeVertexNormals();
  return geometry;
}

/** Each shape with side 1; the size comes from the scale. */
const UNIT: Record<PartKind, THREE.BufferGeometry> = {
  b: new THREE.BoxGeometry(1, 1, 1),
  w: wedgeGeometry(),
  // The Roblox cylinder lies along the X axis.
  c: new THREE.CylinderGeometry(0.5, 0.5, 1, 28).rotateZ(Math.PI / 2),
  s: new THREE.SphereGeometry(0.5, 24, 16),
};

/** Maximum slope between neighboring cells for the surface to be continuous rather than a step. */
const MAX_SLOPE = 1.7;

type Column = { top: number; base: number };

/** A measured mesh: a grid of columns in the cube of side 1, along axis a. */
class Relief {
  private readonly columns: (Column | null)[] = [];
  readonly geometry: THREE.BufferGeometry;

  constructor(readonly shape: Shape) {
    for (let i = 0; i < shape.u * shape.v; i++) {
      const top = shapeLevel(shape.h, i * 2);
      const base = shapeLevel(shape.h, i * 2 + 1);
      this.columns.push(top < 0 || base < 0 ? null : { top: top / SHAPE_LEVELS - 0.5, base: base / SHAPE_LEVELS - 0.5 });
    }
    this.geometry = this.build();
  }

  private at(col: number, row: number): Column | null {
    const { u, v } = this.shape;
    return col < 0 || row < 0 || col >= u || row >= v ? null : this.columns[row * u + col]!;
  }

  /** Column that contains a point of the cube of side 1. */
  column(point: THREE.Vector3): Column | null {
    const { a, u, v } = this.shape;
    const p = point.toArray();
    return this.at(Math.floor((p[a === 0 ? 1 : 0]! + 0.5) * u), Math.floor((p[a === 2 ? 1 : 2]! + 0.5) * v));
  }

  private build(): THREE.BufferGeometry {
    const { a, u, v, d } = this.shape;
    const cell = Math.max(d[a === 0 ? 1 : 0] / u, d[a === 2 ? 1 : 2] / v);
    const joined = Math.max((MAX_SLOPE * cell) / Math.max(d[a], 0.01), 2 / SHAPE_LEVELS);
    const positions: number[] = [];
    // From (column, row, height) to x, y, z.
    const push = (col: number, row: number, h: number) => {
      const s = col / u - 0.5;
      const t = row / v - 0.5;
      positions.push(...(a === 0 ? [h, s, t] : a === 1 ? [s, h, t] : [s, t, h]));
    };
    type Point = [number, number, number];
    const quad = (p: Point, q: Point, r: Point, s: Point) => {
      for (const point of [p, q, r, p, r, s]) push(...point);
    };
    /** Height at the corner: average of the surrounding cells that continue the same surface. */
    const corner = (col: number, row: number, side: keyof Column, own: number): number => {
      let sum = 0;
      let count = 0;
      for (const [c, r] of [[col - 1, row - 1], [col, row - 1], [col - 1, row], [col, row]] as const) {
        const other = this.at(c, r)?.[side];
        if (other === undefined || Math.abs(other - own) > joined) continue;
        sum += other;
        count++;
      }
      return sum / count;
    };
    /** Corner of the outline, pulled to the average of the surrounding edges: the curve does not come out jagged. */
    const outline = (col: number, row: number): [number, number] => {
      if (col === 0 || row === 0 || col === u || row === v) return [col, row];
      const ring = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const;
      const filled = ring.map(([c, r]) => this.at(col + c - 0.5, row + r - 0.5) !== null);
      let [x, y, count] = [0, 0, 0];
      ring.forEach(([c, r], i) => {
        const j = (i + 1) % 4;
        if (filled[i] === filled[j]) return;
        x += (c + ring[j]![0]) / 2;
        y += (r + ring[j]![1]) / 2;
        count++;
      });
      return count ? [col + x / count, row + y / count] : [col, row];
    };
    for (let row = 0; row < v; row++) {
      for (let col = 0; col < u; col++) {
        const here = this.at(col, row);
        if (!here) continue;
        const corners = [[col, row], [col + 1, row], [col + 1, row + 1], [col, row + 1]] as const;
        const top = corners.map(([c, r]): Point => [...outline(c, r), corner(c, r, 'top', here.top)]);
        const base = corners.map(([c, r]): Point => [...outline(c, r), corner(c, r, 'base', here.base)]);
        quad(top[0]!, top[1]!, top[2]!, top[3]!);
        quad(base[0]!, base[1]!, base[2]!, base[3]!);
        const around = [this.at(col, row - 1), this.at(col + 1, row), this.at(col, row + 1), this.at(col - 1, row)];
        around.forEach((next, i) => {
          if (next && here.top - next.top <= joined && next.base - here.base <= joined) return;
          const j = (i + 1) % 4;
          quad(top[i]!, top[j]!, base[j]!, base[i]!);
        });
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    return geometry;
  }
}

/** Geometry of each part: a basic shape or the mesh measured by the recorder. */
export class Shapes {
  private readonly reliefs = new Map<number, Relief>();

  constructor(private readonly known: Map<number, Shape>) {}

  private relief({ m }: MapPart): Relief | null {
    const shape = m === undefined ? undefined : this.known.get(m);
    if (!shape) return null;
    let relief = this.reliefs.get(shape.i);
    if (!relief) this.reliefs.set(shape.i, (relief = new Relief(shape)));
    return relief;
  }

  /** Measured surfaces have no defined inside, so they are drawn on both sides. */
  isMeasured(part: MapPart): boolean {
    return this.relief(part) !== null;
  }

  geometry(part: MapPart): THREE.BufferGeometry {
    return this.relief(part)?.geometry ?? UNIT[part.k];
  }

  /** Base and top of the part, in studs, on the vertical through a point; null if it does not pass there. */
  spanAt(part: MapPart, matrix: THREE.Matrix4, inverse: THREE.Matrix4, box: THREE.Box3, x: number, y: number, z: number): [number, number] | null {
    if (x < box.min.x || x > box.max.x || z < box.min.z || z > box.max.z) return null;
    const relief = this.relief(part);
    if (!relief) return [box.min.y, box.max.y];
    const point = new THREE.Vector3(x, y, z).applyMatrix4(inverse);
    const column = relief.column(point);
    if (!column) return null;
    const ends = [column.base, column.top].map((h) => {
      const p = point.toArray();
      p[relief.shape.a] = h;
      return new THREE.Vector3(...p).applyMatrix4(matrix).y;
    });
    return [Math.min(...ends), Math.max(...ends)];
  }
}
