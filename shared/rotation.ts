export type Quat = [number, number, number, number];

/** YXZ angles (like CFrame.fromEulerAnglesYXZ) to quaternion x, y, z, w. */
export function fromEuler(yaw: number, pitch: number, roll: number): Quat {
  const [sy, cy, sx, cx, sz, cz] = [yaw, pitch, roll].flatMap((a) => [Math.sin(a / 2), Math.cos(a / 2)]) as [
    number, number, number, number, number, number,
  ];
  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ];
}

/** Interpolates along the shortest path. Between neighboring frames it is equivalent to slerp. */
export function mix(a: Quat, b: Quat, k: number): Quat {
  const sign = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const q = a.map((v, i) => v + (b[i]! * sign - v) * k) as Quat;
  const length = Math.hypot(...q) || 1;
  return q.map((v) => v / length) as Quat;
}
