import * as THREE from 'three';
import { NO_GROUND, POSITION_SCALE, type MapPart, type Terrain } from '../shared/format.js';
import type { MapPiece } from '../shared/replay.js';
import type { Shapes } from './shapes.js';

export const BACKDROP = new THREE.Color('#d9d3e6');

export function placePart(at: THREE.Object3D, part: MapPart): void {
  const [rx, ry, rz] = (part.r ?? [0, 0, 0]).map(THREE.MathUtils.degToRad) as [number, number, number];
  at.rotation.order = 'YXZ';
  at.position.set(...part.p);
  at.rotation.set(rx, ry, rz);
  // Zero thickness would leave the part without a light direction, and it would come out black.
  at.scale.set(...(part.d.map((v) => Math.max(v, 0.02)) as [number, number, number]));
}

type Span = (x: number, y: number, z: number) => [number, number] | null;

/** Terrain recorded as a grid. Points without terrain become holes. */
function buildTerrain({ x, z, step, n, h, c, colors }: Terrain): THREE.Mesh {
  const positions = new Float32Array(n * n * 3);
  const tints = new Float32Array(n * n * 3);
  const palette = colors.map((color) => new THREE.Color(`#${color}`).lerp(BACKDROP, 0.25));
  for (let i = 0; i < n * n; i++) {
    positions.set([x + (i % n) * step, h[i]! / POSITION_SCALE, z + Math.floor(i / n) * step], i * 3);
    palette[c[i]!]?.toArray(tints, i * 3);
  }
  const index: number[] = [];
  for (let row = 0; row < n - 1; row++) {
    for (let col = 0; col < n - 1; col++) {
      const a = row * n + col;
      const corners = [a, a + 1, a + n, a + n + 1];
      if (corners.every((i) => h[i] !== NO_GROUND)) index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(tints, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  mesh.receiveShadow = true;
  return mesh;
}

/** A part that covers players for longer than this (fraction of the match) becomes glass. */
const COVER_SHARE = 0.01;
const MAX_FOOTSTEPS = 4000;

/**
 * Roof, upper floor or closed house: the camera looks from above, so whatever is
 * over the players (or around them) would hide the match.
 */
function covers(spanAt: Span, footsteps: [number, number, number][]): boolean {
  let over = 0;
  let under = 0;
  for (const [x, y, z] of footsteps) {
    const span = spanAt(x, y, z);
    if (!span) continue;
    const [base, top] = span;
    // y is the center of the body, about 3 studs above the ground.
    if (y >= top) under += y - top < 8 ? 1 : 0;
    else if (top > y + 3 && (base > y + 1 || y > base + 0.5)) over++;
  }
  return over >= Math.max(3, footsteps.length * COVER_SHARE) && over >= under * 0.25;
}

interface Placed {
  piece: MapPiece;
  matrix: THREE.Matrix4;
  geometry: THREE.BufferGeometry;
  glass: boolean;
  twoSided: boolean;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

/** The scenery. Parts that appear or disappear during the match follow the time. */
export class MapView {
  readonly group = new THREE.Group();
  /** Only the parts that are not there for the whole match. */
  private readonly changing: {
    piece: MapPiece; mesh: THREE.InstancedMesh; index: number; matrix: THREE.Matrix4; shown: boolean;
  }[] = [];

  constructor(
    pieces: MapPiece[],
    terrain: Terrain | undefined,
    footsteps: [number, number, number][],
    shapes: Shapes,
  ) {
    if (terrain) this.group.add(buildTerrain(terrain));
    const step = Math.ceil(footsteps.length / MAX_FOOTSTEPS) || 1;
    const sampled = footsteps.filter((_, i) => i % step === 0);
    const at = new THREE.Object3D();
    // Parts with the same shape and material are drawn in a single call.
    const groups = new Map<string, Placed[]>();
    for (const piece of pieces) {
      const { part } = piece;
      placePart(at, part);
      at.updateMatrix();
      const matrix = at.matrix.clone();
      const inverse = matrix.clone().invert();
      const box = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
      box.applyMatrix4(matrix);
      const span: Span = (x, y, z) => shapes.spanAt(part, matrix, inverse, box, x, y, z);
      const glass = covers(span, sampled);
      const geometry = shapes.geometry(part);
      const key = `${geometry.uuid}/${glass}`;
      const group = groups.get(key) ?? [];
      group.push({ piece, matrix, geometry, glass, twoSided: shapes.isMeasured(part) });
      groups.set(key, group);
    }
    for (const group of groups.values()) this.addPieces(group);
  }

  private addPieces(list: Placed[]): void {
    const { geometry, glass, twoSided } = list[0]!;
    const material = new THREE.MeshStandardMaterial({
      roughness: 0.92,
      side: twoSided ? THREE.DoubleSide : THREE.FrontSide,
      ...(glass && { transparent: true, opacity: 0.1, depthWrite: false }),
    });
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
    list.forEach(({ piece, matrix }, index) => {
      mesh.setMatrixAt(index, matrix);
      // Map pulled towards the background tone, so the teams are the most vivid color.
      mesh.setColorAt(index, new THREE.Color(`#${piece.part.c}`).lerp(BACKDROP, 0.25));
      if (piece.from > 0 || piece.to !== Infinity) {
        this.changing.push({ piece, mesh, index, matrix, shown: true });
      }
    });
    // Computed now, with every part visible, so the framing holds for the whole match.
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    mesh.castShadow = !glass;
    mesh.receiveShadow = !glass;
    this.group.add(mesh);
  }

  update(frame: number): void {
    for (const item of this.changing) {
      const shown = frame >= item.piece.from && frame < item.piece.to;
      if (shown === item.shown) continue;
      item.shown = shown;
      item.mesh.setMatrixAt(item.index, shown ? item.matrix : HIDDEN);
      item.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
