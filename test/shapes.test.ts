import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { MapPart, Shape } from '../shared/format.js';
import { Shapes } from '../src/shapes.js';

// A bridge of 3 cells: pillar, gap with a deck above, and nothing.
const FULL = '~(';
const DECK = '~}';
const bridge: Shape = { i: 4, a: 1, u: 3, v: 1, d: [30, 10, 10], h: FULL + DECK + '  ' };
const part: MapPart = { k: 'b', p: [100, 5, 0], d: [30, 10, 10], c: 'ffffff', m: 4 };

function spanAt(shapes: Shapes, p: MapPart, x: number, y = 1, z = 0) {
  const matrix = new THREE.Matrix4().compose(
    new THREE.Vector3(...p.p),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...(p.r ?? [0, 0, 0]).map(THREE.MathUtils.degToRad) as [number, number, number], 'YXZ')),
    new THREE.Vector3(...p.d),
  );
  const box = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5)).applyMatrix4(matrix);
  return shapes.spanAt(p, matrix, matrix.clone().invert(), box, x, y, z)?.map((v) => Math.round(v * 10) / 10);
}

describe('mesh shapes', () => {
  const shapes = new Shapes(new Map([[4, bridge]]));

  it('know where the part starts and ends in each column', () => {
    expect(spanAt(shapes, part, 90)).toEqual([0, 10]);
    expect(spanAt(shapes, part, 100)).toEqual([9.9, 10]);
    expect(spanAt(shapes, part, 110)).toBeUndefined();
    expect(spanAt(shapes, part, 130)).toBeUndefined();
  });

  it('follow the rotation of the part', () => {
    const turned: MapPart = { ...part, r: [0, 180, 0] };
    expect(spanAt(shapes, turned, 110)).toEqual([0, 10]);
    expect(spanAt(shapes, turned, 90)).toBeUndefined();
  });

  it('leave the gap empty and stay inside the box', () => {
    const geometry = shapes.geometry(part);
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    expect([min.x, max.x].map((v) => Math.round(v * 100) / 100)).toEqual([-0.5, 0.17]);
    expect(min.y).toBeGreaterThanOrEqual(-0.5);
    expect(max.y).toBeLessThanOrEqual(0.5);
    for (const v of geometry.attributes.normal!.array) expect(v).not.toBeNaN();
  });

  it('without a measurement, the part is the box', () => {
    const box: MapPart = { ...part, m: 9 };
    expect(shapes.isMeasured(box)).toBe(false);
    expect(spanAt(shapes, box, 110)).toEqual([0, 10]);
  });
});
