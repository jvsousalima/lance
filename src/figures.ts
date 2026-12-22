import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { MapPart } from '../shared/format.js';
import type { Sample } from '../shared/replay.js';
import { BACKDROP, placePart } from './map.js';
import { INK } from './palette.js';
import type { Shapes } from './shapes.js';

const box = (x: number, y: number, z: number) => new RoundedBoxGeometry(x, y, z, 2, 0.14);
const TORSO = box(2, 2, 1);
const HEAD = box(1.25, 1.25, 1.25).translate(0, 1.65, 0);
const LIMB = box(0.94, 2, 0.94).translate(0, -1, 0); // rotates around its top end
/** Height of the figure at scale 1, in studs. */
const FIGURE_HEIGHT = 5.3;
/** How long a fallen figure stays on the ground. */
const FALLEN_SECONDS = 2.5;

/** What the scene needs to know about anything that moves. */
export interface Actor {
  readonly root: THREE.Object3D;
  /** Height of the label and the trail, relative to the center. */
  readonly top: number;
  readonly bottom: number;
  setColor(color: string): void;
  showAlive(s: Sample): void;
  showFallen(s: Sample, secondsAgo: number): void;
  hide(): void;
}

const materials = new Map<string, THREE.MeshStandardMaterial>();
/** Many objects share few colors: one material for each is enough. */
function objectMaterial(hex: string, twoSided: boolean): THREE.MeshStandardMaterial {
  const key = `${hex}/${twoSided}`;
  let material = materials.get(key);
  if (!material) {
    const color = new THREE.Color(`#${hex}`);
    const side = twoSided ? THREE.DoubleSide : THREE.FrontSide;
    material = new THREE.MeshStandardMaterial({ color, side, roughness: 0.5, emissive: color, emissiveIntensity: 0.2 });
    materials.set(key, material);
  }
  return material;
}

/** Ball, car, door, projectile: one or more parts that move together. */
export class Prop implements Actor {
  readonly root = new THREE.Group();
  readonly top: number;
  readonly bottom: number;

  constructor(id: number, parts: MapPart[], shapes: Shapes) {
    for (const part of parts) {
      const mesh = new THREE.Mesh(shapes.geometry(part), objectMaterial(part.c, shapes.isMeasured(part)));
      placePart(mesh, part);
      mesh.castShadow = true;
      mesh.userData.id = id;
      this.root.add(mesh);
    }
    const box = new THREE.Box3().setFromObject(this.root);
    this.top = box.max.y + 0.6;
    this.bottom = box.min.y + 0.2;
  }

  setColor(): void {
    // The object's color comes from the game and does not change.
  }
  showAlive(s: Sample): void {
    this.root.visible = true;
    this.root.position.set(s.x, s.y, s.z);
    if (s.q) this.root.quaternion.set(...s.q);
    else this.root.rotation.set(0, s.yaw, 0);
  }
  showFallen(): void {
    this.hide();
  }
  hide(): void {
    this.root.visible = false;
  }
}

/** A figure in the classic Roblox style. The origin is the HumanoidRootPart. */
export class Figure implements Actor {
  readonly top: number;
  readonly bottom: number;
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly limbs: THREE.Mesh[] = [];
  private readonly shirt = Figure.material();
  private readonly trousers = Figure.material();
  private readonly skin = Figure.material();
  /** Silhouette of anyone behind a wall: only paints where something already covered the figure. */
  private readonly hidden = new THREE.MeshBasicMaterial({ depthFunc: THREE.GreaterDepth, depthWrite: false });
  private phase = 0;
  private swing = 0;

  /** height: for characters that are not the size of a player. */
  constructor(id: number, height = FIGURE_HEIGHT) {
    const scale = Math.min(Math.max(height / FIGURE_HEIGHT, 0.2), 20);
    this.top = 3.4 * scale;
    this.bottom = -2.8 * scale;
    this.root.scale.setScalar(scale);
    const { shirt, trousers, skin } = this;
    Figure.paint(skin, new THREE.Color('#fbe3c0'));

    this.body.add(new THREE.Mesh(TORSO, shirt), new THREE.Mesh(HEAD, skin));
    for (const [x, y, material] of [[-1.5, 1, skin], [1.5, 1, skin], [-0.5, -1, trousers], [0.5, -1, trousers]] as const) {
      const limb = new THREE.Mesh(LIMB, material);
      limb.position.set(x, y, 0);
      this.limbs.push(limb);
      this.body.add(limb);
    }
    this.root.add(this.body);
    this.root.rotation.order = 'YXZ';
    const meshes: THREE.Mesh[] = [];
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    for (const mesh of meshes) {
      mesh.castShadow = true;
      mesh.userData.id = id;
      // Scenery, then silhouettes, then figures: that way nobody becomes their own silhouette.
      mesh.renderOrder = 2;
      const silhouette = new THREE.Mesh(mesh.geometry, this.hidden);
      silhouette.renderOrder = 1;
      silhouette.userData.id = id;
      mesh.add(silhouette);
    }
  }

  private static material(): THREE.MeshStandardMaterial {
    // A little glow keeps the team color readable in the shade.
    return new THREE.MeshStandardMaterial({ roughness: 0.7, emissiveIntensity: 0.28 });
  }
  private static paint(material: THREE.MeshStandardMaterial, color: THREE.Color): void {
    material.color.copy(color);
    material.emissive.copy(color);
  }

  setColor(color: string): void {
    const team = new THREE.Color(color);
    this.hidden.color.copy(team).lerp(BACKDROP, 0.35);
    Figure.paint(this.shirt, team);
    Figure.paint(this.trousers, team.clone().lerp(new THREE.Color(INK), 0.55));
  }

  showAlive(s: Sample): void {
    const moved = Math.hypot(s.x - this.root.position.x, s.z - this.root.position.z);
    // A jump on the timeline should not make the legs race.
    if (moved < 4) this.phase += moved * 0.55;
    this.swing += (Math.min(s.speed / 16, 1.2) - this.swing) * 0.2;
    this.root.visible = true;
    this.root.position.set(s.x, s.y, s.z);
    this.root.rotation.set(0, s.yaw, 0);
    this.body.position.y = 0;
    this.setOpacity(1);
    const a = Math.sin(this.phase) * 0.85 * this.swing;
    [a, -a, -a, a].forEach((angle, i) => (this.limbs[i]!.rotation.x = angle));
  }

  /** secondsAgo: how long ago the player fell. */
  showFallen(s: Sample, secondsAgo: number): void {
    if (secondsAgo > FALLEN_SECONDS) return this.hide();
    const fall = Math.min(secondsAgo / 0.35, 1) ** 2;
    this.root.visible = true;
    this.root.position.set(s.x, s.y - 2.4 * fall, s.z);
    this.root.rotation.set((Math.PI / 2) * fall, s.yaw, 0);
    this.setOpacity(1 - Math.max(0, secondsAgo - 1.2) / (FALLEN_SECONDS - 1.2));
    for (const limb of this.limbs) limb.rotation.x = 0;
  }

  hide(): void {
    this.root.visible = false;
  }

  private setOpacity(value: number): void {
    for (const m of [this.shirt, this.trousers, this.skin]) {
      const transparent = value < 1;
      if (m.transparent !== transparent) {
        m.transparent = transparent;
        m.needsUpdate = true;
      }
      m.opacity = value;
    }
    this.hidden.visible = value === 1;
  }
}

const TRAIL_POINTS = 48;
const TRAIL_SECONDS = 4;
const TRAIL_WIDTH = 0.75;

/** A ribbon on the ground with the last seconds of the path. */
export class Trail {
  readonly mesh: THREE.Mesh;
  private readonly positions = new Float32Array(TRAIL_POINTS * 2 * 3);
  private readonly colors = new Float32Array(TRAIL_POINTS * 2 * 4);
  private readonly color = new THREE.Color();

  /** height: height of the ribbon relative to the center of whoever leaves it. */
  constructor(private readonly height: number) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    const index: number[] = [];
    for (let i = 0; i < TRAIL_POINTS - 1; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geometry.setIndex(index);
    this.mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
  }

  setColor(color: string): void {
    this.color.set(color);
  }

  update(time: number, sample: (t: number) => Sample | null): void {
    let last: Sample | null = null;
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const age = (i / (TRAIL_POINTS - 1)) * TRAIL_SECONDS;
      const s: Sample | null = time - age >= 0 ? sample(time - age) : null;
      const here: Sample | null = s ?? last;
      const joined = s && last && Math.hypot(s.x - last.x, s.z - last.z) < 4;
      let nx = 0;
      let nz = 0;
      if (joined) {
        const dx = s.x - last!.x;
        const dz = s.z - last!.z;
        const len = Math.hypot(dx, dz);
        if (len > 0.01) {
          nx = (-dz / len) * TRAIL_WIDTH * 0.5;
          nz = (dx / len) * TRAIL_WIDTH * 0.5;
        }
      }
      for (const side of [0, 1]) {
        const v = i * 2 + side;
        const sign = side ? 1 : -1;
        this.positions[v * 3] = (here?.x ?? 0) + nx * sign;
        this.positions[v * 3 + 1] = (here?.y ?? 0) + this.height;
        this.positions[v * 3 + 2] = (here?.z ?? 0) + nz * sign;
        this.colors[v * 4] = this.color.r;
        this.colors[v * 4 + 1] = this.color.g;
        this.colors[v * 4 + 2] = this.color.b;
        this.colors[v * 4 + 3] = joined ? 0.7 * (1 - i / (TRAIL_POINTS - 1)) : 0;
      }
      last = s;
    }
    this.mesh.geometry.attributes.position!.needsUpdate = true;
    this.mesh.geometry.attributes.color!.needsUpdate = true;
  }
}
