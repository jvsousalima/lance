import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { ObjectInfo } from '../shared/format.js';
import type { Replay } from '../shared/replay.js';
import { Figure, Prop, Trail, type Actor } from './figures.js';
import { BACKDROP, MapView } from './map.js';
import { Shapes } from './shapes.js';
import { INK, playerColor, readable } from './palette.js';

/** How long the line of a death and of a shot stay on screen. */
const KILL_SECONDS = 0.45;
const SHOT_SECONDS = 0.18;
/** Length of the line when only the direction the person was facing is known. */
const BLIND_SHOT_STUDS = 9;
const MAX_LINES = 96;
/** Maximum half width of the shadowed area; on large maps it follows the camera. */
const MAX_SHADOW_REACH = 160;
/** Above this, seeing everything at once would make the players tiny. */
const WIDE_STUDS = 420;

export class ReplayScene {
  followed: number | null = null;
  showTrails = true;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 1, 5000);
  private readonly controls: OrbitControls;
  private readonly actors = new Map<number, Actor>();
  private readonly shownTeam = new Map<number, number>();
  private readonly sun = new THREE.DirectionalLight('#fff1dc', 2.1);
  private readonly sunOffset = new THREE.Vector3();
  private readonly bounds = new THREE.Box3();
  private readonly trails = new Map<number, Trail>();
  private readonly labels = new Map<number, HTMLElement>();
  /** Objects the recorder found by itself only get a body when they appear. */
  private readonly extras = new Map<number, { from: number; to: number; actor: Actor | null }>();
  private readonly shapes: Shapes;
  private readonly map: MapView;
  private readonly lines = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.12, 0.12, 1, 6).rotateX(Math.PI / 2),
    new THREE.MeshBasicMaterial(),
    MAX_LINES,
  );
  private readonly center = new THREE.Vector3();
  private flight: { position: THREE.Vector3; target: THREE.Vector3 } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    labelLayer: HTMLElement,
    private readonly replay: Replay,
    onPick: (id: number | null) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.scene.background = BACKDROP;

    this.shapes = new Shapes(replay.shapes);
    this.map = new MapView(replay.pieces, replay.header.map.terrain, [...replay.footsteps()], this.shapes);
    this.scene.add(this.map.group);
    this.frameAction(this.map.group);
    this.addLights();

    for (const { id, name } of replay.players.values()) this.addActor(id, name, new Figure(id), labelLayer);
    for (const info of replay.objects.values()) {
      const [from, to] = replay.lifetime(info.id);
      if (info.auto) this.extras.set(info.id, { from, to, actor: null });
      else this.addActor(info.id, info.name, this.objectActor(info), labelLayer);
    }
    this.lines.frustumCulled = false;
    this.scene.add(this.lines);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.addEventListener('start', () => (this.flight = null));
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
    const size = this.bounds.getSize(new THREE.Vector3());
    const tall = size.y > Math.max(size.x, size.z) * 0.6;
    this.camera.position.copy(this.framing(tall ? 1.25 : 0.95, 0.35));
    this.controls.target.copy(this.center);
    this.listenForPicks(onPick);
  }

  /** Huge maps look better when already following someone. */
  get isWide(): boolean {
    const size = this.bounds.getSize(new THREE.Vector3());
    return Math.max(size.x, size.z) > WIDE_STUDS;
  }

  /** Moves the camera back to see the whole map from above. */
  overview(): void {
    this.followed = null;
    this.flight = { position: this.framing(0.02, 0), target: this.center.clone() };
  }

  follow(id: number | null, time: number): void {
    this.followed = id;
    if (id === null) return;
    const frame = Math.floor(time * this.replay.header.hz);
    const s = this.replay.sample(id, time) ?? this.replay.lastKnown(id, frame);
    if (!s) return;
    const target = new THREE.Vector3(s.x, s.y, s.z);
    const away = this.camera.position.clone().sub(this.controls.target).setY(0);
    if (away.lengthSq() < 1) away.set(0, 0, 1);
    away.normalize().multiplyScalar(38).setY(30);
    this.flight = { position: target.clone().add(away), target };
  }

  render(time: number, seconds: number): void {
    const { replay } = this;
    for (const [id, actor] of this.actors) {
      const team = replay.teamAt(id, time);
      if (this.shownTeam.get(id) !== team) this.paint(id, team);
      const s = replay.sample(id, time);
      const death = s ? null : replay.lastDeath(id, time);
      if (s) actor.showAlive(s);
      else if (death) actor.showFallen(death.at, Math.max(0, time - death.frame / replay.header.hz));
      else actor.hide();
      const trail = this.trails.get(id)!;
      trail.mesh.visible = this.showTrails;
      if (this.showTrails) trail.update(time, (t) => replay.sample(id, t));
    }
    for (const [id, extra] of this.extras) {
      const s = time >= extra.from && time < extra.to ? replay.sample(id, time) : null;
      if (s && !extra.actor) {
        extra.actor = this.objectActor(replay.objects.get(id)!);
        extra.actor.setColor(playerColor(replay, id, -1));
        this.scene.add(extra.actor.root);
      }
      const death = s || !extra.actor ? null : replay.lastDeath(id, time);
      if (s) extra.actor!.showAlive(s);
      else if (death) extra.actor!.showFallen(death.at, Math.max(0, time - death.frame / replay.header.hz));
      else extra.actor?.hide();
    }
    this.map.update(time * replay.header.hz);
    this.updateLines(time);
    this.updateCamera(time, seconds);
    this.cutAway(seconds);
    this.updateLabels(time);
    this.renderer.render(this.scene, this.camera);
  }

  private objectActor({ id, npc, parts }: ObjectInfo): Actor {
    return npc ? new Figure(id, npc.h) : new Prop(id, parts ?? [], this.shapes);
  }

  private addActor(id: number, name: string, actor: Actor, labelLayer: HTMLElement): void {
    const trail = new Trail(actor.bottom);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = name;
    label.append(document.createElement('i'));
    labelLayer.append(label);
    this.actors.set(id, actor);
    this.trails.set(id, trail);
    this.labels.set(id, label);
    this.scene.add(actor.root, trail.mesh);
  }

  private paint(id: number, team: number): void {
    this.shownTeam.set(id, team);
    const color = playerColor(this.replay, id, team);
    this.actors.get(id)!.setColor(color);
    this.trails.get(id)!.setColor(color);
    // An object may be too light for text, so its label is dark.
    this.labels.get(id)!.style.setProperty('--team', this.replay.objects.has(id) ? INK : readable(color));
  }

  /** Defines the box of interest: where there was action, with some slack, inside the map. */
  private frameAction(map: THREE.Object3D): void {
    const whole = new THREE.Box3().setFromObject(map);
    const action = this.replay.actionBounds();
    if (action) {
      this.bounds.set(new THREE.Vector3(...action.min), new THREE.Vector3(...action.max));
      this.bounds.expandByVector(new THREE.Vector3(12, 3, 12));
      if (!whole.isEmpty()) this.bounds.intersect(whole.clone().expandByScalar(4));
    } else this.bounds.copy(whole);
    if (this.bounds.isEmpty()) this.bounds.set(new THREE.Vector3(-50, 0, -50), new THREE.Vector3(50, 10, 50));
    this.bounds.getCenter(this.center);
  }

  private addLights(): void {
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#b3a5cc', 1.8));
    const { sun } = this;
    const size = this.bounds.getSize(new THREE.Vector3());
    const reach = Math.min(Math.max(size.x, size.y, size.z, 40) * 0.68, MAX_SHADOW_REACH);
    this.sunOffset.set(-0.7, 1.3, 0.55).multiplyScalar(reach);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.12;
    Object.assign(sun.shadow.camera, {
      left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 4,
    });
    this.scene.add(sun, sun.target);
    this.aimSun(this.center);
  }

  private aimSun(at: THREE.Vector3): void {
    // Moving in steps keeps the shadow edges from shaking every frame.
    const snap = (v: number) => Math.round(v / 8) * 8;
    this.sun.target.position.set(snap(at.x), snap(at.y), snap(at.z));
    this.sun.position.copy(this.sun.target.position).add(this.sunOffset);
  }

  /** Camera position that frames the action. tilt in radians from the top. */
  private framing(tilt: number, spin: number): THREE.Vector3 {
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const half = this.bounds.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    // Look from the side that matches the screen: landscape or portrait.
    const turned = this.camera.aspect < 1 !== half.x < half.z;
    const angle = turned ? spin + Math.PI / 2 : spin;
    const back = new THREE.Vector3(
      Math.sin(tilt) * Math.sin(angle), Math.cos(tilt), Math.sin(tilt) * Math.cos(angle),
    );
    const right = new THREE.Vector3(Math.cos(angle), 0, -Math.sin(angle));
    const up = back.clone().cross(right);
    // The smallest distance at which all eight corners fit on screen.
    let distance = 0;
    for (let i = 0; i < 8; i++) {
      const corner = new THREE.Vector3(i & 1 ? half.x : -half.x, i & 2 ? half.y : -half.y, i & 4 ? half.z : -half.z);
      const spread = Math.max(Math.abs(corner.dot(right)) / this.camera.aspect, Math.abs(corner.dot(up)));
      distance = Math.max(distance, corner.dot(back) + spread / tan);
    }
    return back.multiplyScalar(distance * 1.08).add(this.center);
  }

  private updateCamera(time: number, seconds: number): void {
    const ease = 1 - Math.exp(-seconds * 6);
    const s = this.followed === null ? null : this.replay.sample(this.followed, time);
    if (s) {
      const goal = new THREE.Vector3(s.x, s.y, s.z);
      if (this.flight) {
        this.flight.position.add(goal.clone().sub(this.flight.target));
        this.flight.target.copy(goal);
      } else {
        const step = goal.sub(this.controls.target).multiplyScalar(ease);
        this.controls.target.add(step);
        this.camera.position.add(step);
      }
    }
    if (this.flight) {
      this.camera.position.lerp(this.flight.position, ease);
      this.controls.target.lerp(this.flight.target, ease);
      if (this.camera.position.distanceTo(this.flight.position) < 0.5) {
        this.camera.position.copy(this.flight.position);
        this.controls.target.copy(this.flight.target);
        this.flight = null;
      }
    }
    this.controls.update();
    this.aimSun(this.controls.target);
  }

  /**
   * Cuts whatever is between the camera and the match, as in a scale model: towers
   * and tall walls near the lens would cover everything. Never cuts ground or people.
   */
  private readonly sizes = new WeakMap<THREE.Object3D, number>();
  private cutAway(seconds: number): void {
    const { camera, controls } = this;
    camera.updateMatrixWorld();
    const half = THREE.MathUtils.degToRad(camera.fov) / 2;
    const away = camera.position.clone().sub(controls.target);
    const distance = away.length();
    const pitch = Math.asin(Math.min(1, Math.max(0, away.y / distance)));
    // Depth of the ground at the bottom edge of the screen.
    let near = ((distance * Math.sin(pitch)) / Math.sin(pitch + half)) * Math.cos(half) * 0.85;
    const at = new THREE.Vector3();
    const actors = [...this.actors.values(), ...[...this.extras.values()].flatMap((e) => e.actor ?? [])];
    for (const { root } of actors) {
      if (!root.visible) continue;
      let size = this.sizes.get(root);
      if (size === undefined) {
        size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()).length() / 2;
        this.sizes.set(root, size);
      }
      at.copy(root.position).applyMatrix4(camera.matrixWorldInverse);
      const reach = -at.z * Math.tan(half);
      if (at.z < 0 && Math.abs(at.y) < reach && Math.abs(at.x) < reach * camera.aspect) near = Math.min(near, -at.z - size - 3);
    }
    const goal = Math.max(1, near);
    // Opening is immediate, so nobody gets cut; closing is smooth.
    camera.near = goal < camera.near ? goal : camera.near + (goal - camera.near) * (1 - Math.exp(-seconds * 4));
    camera.updateProjectionMatrix();
  }

  /** Shots, hits and the line between who took someone down and who fell. */
  private updateLines(time: number): void {
    const { replay, lines } = this;
    const { hz } = replay.header;
    const at = new THREE.Object3D();
    let count = 0;
    const draw = (a: THREE.Vector3, b: THREE.Vector3, age: number, width: number, color: string) => {
      if (count >= MAX_LINES || age < 0 || age >= 1) return;
      at.position.copy(a).lerp(b, 0.5);
      at.lookAt(b);
      at.scale.set(width * (1 - age), width * (1 - age), Math.max(a.distanceTo(b), 0.01));
      at.updateMatrix();
      lines.setMatrixAt(count, at.matrix);
      lines.setColorAt(count, new THREE.Color(color));
      count++;
    };

    for (const e of replay.events) {
      const age = (time - e.f / hz) / KILL_SECONDS;
      if (e.k !== 'death' || e.by === null || e.by === e.p || age < 0 || age >= 1) continue;
      const from = replay.lastKnown(e.by, e.f);
      const to = replay.lastKnown(e.p, e.f);
      if (!from || !to) continue;
      draw(new THREE.Vector3(from.x, from.y + 0.5, from.z), new THREE.Vector3(to.x, to.y + 0.5, to.z), age, 1.3, INK);
    }
    for (const shot of replay.shotsBetween(time - SHOT_SECONDS, time)) {
      const from = replay.lastKnown(shot.p, shot.f);
      if (!from || (!shot.to && !replay.hasCombat)) continue;
      const [sin, cos] = [Math.sin(from.yaw), Math.cos(from.yaw)];
      // Leaves from the right hand, slightly in front of the body.
      const a = new THREE.Vector3(from.x + 1.2 * cos - 1.5 * sin, from.y + 0.6, from.z - 1.2 * sin - 1.5 * cos);
      const b = shot.to
        ? new THREE.Vector3(...shot.to)
        : new THREE.Vector3(a.x - sin * BLIND_SHOT_STUDS, a.y, a.z - cos * BLIND_SHOT_STUDS);
      const color = playerColor(replay, shot.p, replay.teamAt(shot.p, time));
      draw(a, b, (time - shot.f / hz) / SHOT_SECONDS, 1, color);
    }
    lines.count = count;
    lines.instanceMatrix.needsUpdate = true;
    if (lines.instanceColor) lines.instanceColor.needsUpdate = true;
  }

  private updateLabels(time: number): void {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const v = new THREE.Vector3();
    for (const [id, label] of this.labels) {
      const s = this.replay.sample(id, time);
      if (s) v.set(s.x, s.y + this.actors.get(id)!.top, s.z).project(this.camera);
      const visible = Boolean(s) && v.z < 1;
      label.style.display = visible ? '' : 'none';
      if (!visible) continue;
      label.classList.toggle('followed', id === this.followed);
      // The health bar only shows for those who are hurt.
      const health = this.replay.healthAt(id, time) ?? 100;
      label.classList.toggle('hurt', health < 100);
      label.style.setProperty('--health', `${health}%`);
      const x = ((v.x + 1) / 2) * w;
      const y = ((1 - v.y) / 2) * h;
      label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
  }

  private listenForPicks(onPick: (id: number | null) => void): void {
    const ray = new THREE.Raycaster();
    let down = { x: 0, y: 0 };
    this.canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    this.canvas.addEventListener('pointerup', (e) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return; // it was a drag
      const r = this.canvas.getBoundingClientRect();
      const at = new THREE.Vector2(
        ((e.clientX - r.left) / r.width) * 2 - 1,
        1 - ((e.clientY - r.top) / r.height) * 2,
      );
      ray.setFromCamera(at, this.camera);
      const roots = [...this.actors.values()].map((a) => a.root).filter((o) => o.visible);
      const hit = ray.intersectObjects(roots)[0];
      onPick((hit?.object.userData.id as number | undefined) ?? null);
    });
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement!;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
