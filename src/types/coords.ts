/**
 * Scheme A: 40-degree forward-tilted single mine-face coordinate system.
 *
 * Units & handedness:
 * - 1 unit = 1 meter
 * - Right-handed Three.js world space: +X right, +Y up, -Z forward
 *
 * Locked spatial anchors:
 * - Standing player reference eye height: y = 1.6m (at x = 0, z = 0)
 * - Wooden platform deck: y = 0m
 * - Front safety guardrail: z = -0.55m
 * - Grapple pendulum pivot: PIVOT_POS = (0, 1.15, -0.85)
 *
 * Orthonormal slope basis {R, D, N}:
 * - R = (1, 0, 0)                          (right along mine face)
 * - D = (0, -sin(40°), -cos(40°))          (down-slope into the pit)
 * - N = (0, cos(40°), -sin(40°))           (surface normal; R × D = N)
 */

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface SlopeCoord {
  /** Lateral coordinate along R (+right / -left), in meters. */
  readonly u: number;
  /** Down-slope distance along D (+into the mine pit), in meters. */
  readonly v: number;
  /** Signed offset along surface normal N, in meters. */
  readonly n: number;
}

export interface SlopePoint2D {
  /** Lateral coordinate along R, in meters. */
  readonly u: number;
  /** Down-slope distance along D, in meters. */
  readonly v: number;
}

export interface WorkAreaBounds {
  readonly uMin: number;
  readonly uMax: number;
  readonly vMin: number;
  readonly vMax: number;
}

/** Standing player reference eye height in meters (at world x = 0, z = 0). */
export const PLAYER_EYE_HEIGHT = 1.6;

/** Wooden miner deck floor elevation in meters. */
export const DECK_Y = 0;

/** Front guardrail Z coordinate in meters (in front of player). */
export const FRONT_RAIL_Z = -0.55;

/** World-space origin of the grapple pendulum pivot (in meters). */
export const PIVOT_POS: Vec3 = Object.freeze({
  x: 0,
  y: 1.15,
  z: -0.85,
});

/** Down-slope inclination angle in degrees (Scheme A locked contract). */
export const SLOPE_ANGLE_DEG = 40;

/** Down-slope inclination angle in radians. */
export const SLOPE_ANGLE_RAD = (SLOPE_ANGLE_DEG * Math.PI) / 180;

const SIN_40 = Math.sin(SLOPE_ANGLE_RAD);
const COS_40 = Math.cos(SLOPE_ANGLE_RAD);

/** Right basis vector on the 40° mine slope: R = (1, 0, 0). */
export const SLOPE_RIGHT: Vec3 = Object.freeze({
  x: 1,
  y: 0,
  z: 0,
});

/** Down-slope basis vector on the 40° mine slope: D = (0, -sin(40°), -cos(40°)). */
export const SLOPE_DOWN: Vec3 = Object.freeze({
  x: 0,
  y: -SIN_40,
  z: -COS_40,
});

/** Surface normal basis vector on the 40° mine slope: N = (0, cos(40°), -sin(40°)). */
export const SLOPE_NORMAL: Vec3 = Object.freeze({
  x: 0,
  y: COS_40,
  z: -SIN_40,
});

/** Orthonormal basis tuple {R, D, N} of the 40° mine slope plane. */
export const SLOPE_BASIS = Object.freeze({
  R: SLOPE_RIGHT,
  D: SLOPE_DOWN,
  N: SLOPE_NORMAL,
});

/**
 * Default playable work area on the mine slope (meters).
 * Keeps the player's viewing pitch within the comfortable 35°–40° downward band.
 */
export const WORK_AREA: WorkAreaBounds = Object.freeze({
  uMin: -4.2,
  uMax: 4.2,
  vMin: 1.2,
  vMax: 8.5,
});

/**
 * Converts slope-plane coordinates (u, v, normalOffset) into Three.js world space.
 *
 * P = PIVOT_POS + u * R + v * D + normalOffset * N
 */
export function slopeToWorld(u: number, v: number, normalOffset = 0): Vec3 {
  return {
    x: PIVOT_POS.x + u * SLOPE_RIGHT.x + v * SLOPE_DOWN.x + normalOffset * SLOPE_NORMAL.x,
    y: PIVOT_POS.y + u * SLOPE_RIGHT.y + v * SLOPE_DOWN.y + normalOffset * SLOPE_NORMAL.y,
    z: PIVOT_POS.z + u * SLOPE_RIGHT.z + v * SLOPE_DOWN.z + normalOffset * SLOPE_NORMAL.z,
  };
}

/**
 * Zero-GC variant of {@link slopeToWorld} that writes directly into a pre-allocated target.
 * Intended for per-frame render / physics update loops.
 */
export function slopeToWorldInto(
  u: number,
  v: number,
  normalOffset: number,
  out: MutableVec3,
): MutableVec3 {
  out.x = PIVOT_POS.x + u * SLOPE_RIGHT.x + v * SLOPE_DOWN.x + normalOffset * SLOPE_NORMAL.x;
  out.y = PIVOT_POS.y + u * SLOPE_RIGHT.y + v * SLOPE_DOWN.y + normalOffset * SLOPE_NORMAL.y;
  out.z = PIVOT_POS.z + u * SLOPE_RIGHT.z + v * SLOPE_DOWN.z + normalOffset * SLOPE_NORMAL.z;
  return out;
}

/**
 * Projects a Three.js world-space position into orthonormal slope coordinates (u, v, n).
 * Exact inverse of {@link slopeToWorld}.
 */
export function worldToSlope(pos: Vec3): SlopeCoord {
  const dx = pos.x - PIVOT_POS.x;
  const dy = pos.y - PIVOT_POS.y;
  const dz = pos.z - PIVOT_POS.z;

  return {
    u: dx * SLOPE_RIGHT.x + dy * SLOPE_RIGHT.y + dz * SLOPE_RIGHT.z,
    v: dx * SLOPE_DOWN.x + dy * SLOPE_DOWN.y + dz * SLOPE_DOWN.z,
    n: dx * SLOPE_NORMAL.x + dy * SLOPE_NORMAL.y + dz * SLOPE_NORMAL.z,
  };
}

/**
 * Maps classic pendulum angle and rope length onto slope coordinates (u, v).
 *
 * Convention:
 * - angleRad = 0 points straight down-slope (+D): (u = 0, v = length)
 * - angleRad > 0 swings right (+R): u > 0
 * - angleRad < 0 swings left (-R): u < 0
 */
export function pendulumToSlope(angleRad: number, length: number): SlopePoint2D {
  return {
    u: Math.sin(angleRad) * length,
    v: Math.cos(angleRad) * length,
  };
}

/**
 * Checks whether slope coordinates (u, v) fall within the locked {@link WORK_AREA}.
 */
export function isInWorkArea(u: number, v: number, bounds: WorkAreaBounds = WORK_AREA): boolean {
  return u >= bounds.uMin && u <= bounds.uMax && v >= bounds.vMin && v <= bounds.vMax;
}
