import { describe, expect, it } from 'vitest';
import {
  DECK_Y,
  FRONT_RAIL_Z,
  PIVOT_POS,
  PLAYER_EYE_HEIGHT,
  SLOPE_ANGLE_DEG,
  SLOPE_ANGLE_RAD,
  SLOPE_BASIS,
  SLOPE_DOWN,
  SLOPE_NORMAL,
  SLOPE_RIGHT,
  WORK_AREA,
  isInWorkArea,
  pendulumToSlope,
  slopeToWorld,
  slopeToWorldInto,
  worldToSlope,
} from './coords';

const EPS = 1e-10;

function dot(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function norm(v: { x: number; y: number; z: number }): number {
  return Math.hypot(v.x, v.y, v.z);
}

describe('Scheme A 40° mine-face coordinate contract (src/types/coords.ts)', () => {
  it('locks physical spatial anchors and work-area constants', () => {
    expect(PLAYER_EYE_HEIGHT).toBe(1.6);
    expect(DECK_Y).toBe(0);
    expect(FRONT_RAIL_Z).toBe(-0.55);
    expect(PIVOT_POS).toEqual({ x: 0, y: 1.15, z: -0.85 });
    expect(SLOPE_ANGLE_DEG).toBe(40);
    expect(SLOPE_ANGLE_RAD).toBeCloseTo((40 * Math.PI) / 180, 12);
    expect(WORK_AREA).toEqual({
      uMin: -4.2,
      uMax: 4.2,
      vMin: 1.2,
      vMax: 8.5,
    });
  });

  it('defines a right-handed orthonormal basis {R, D, N} matching 40° slope formulas', () => {
    const sin40 = Math.sin((40 * Math.PI) / 180);
    const cos40 = Math.cos((40 * Math.PI) / 180);

    expect(SLOPE_BASIS.R).toEqual(SLOPE_RIGHT);
    expect(SLOPE_BASIS.D).toEqual(SLOPE_DOWN);
    expect(SLOPE_BASIS.N).toEqual(SLOPE_NORMAL);

    expect(SLOPE_RIGHT).toEqual({ x: 1, y: 0, z: 0 });
    expect(SLOPE_DOWN.x).toBe(0);
    expect(SLOPE_DOWN.y).toBeCloseTo(-sin40, 12);
    expect(SLOPE_DOWN.z).toBeCloseTo(-cos40, 12);
    expect(SLOPE_NORMAL.x).toBe(0);
    expect(SLOPE_NORMAL.y).toBeCloseTo(cos40, 12);
    expect(SLOPE_NORMAL.z).toBeCloseTo(-sin40, 12);

    // Unit length
    expect(norm(SLOPE_RIGHT)).toBeCloseTo(1, 12);
    expect(norm(SLOPE_DOWN)).toBeCloseTo(1, 12);
    expect(norm(SLOPE_NORMAL)).toBeCloseTo(1, 12);

    // Mutual orthogonality
    expect(Math.abs(dot(SLOPE_RIGHT, SLOPE_DOWN))).toBeLessThan(EPS);
    expect(Math.abs(dot(SLOPE_RIGHT, SLOPE_NORMAL))).toBeLessThan(EPS);
    expect(Math.abs(dot(SLOPE_DOWN, SLOPE_NORMAL))).toBeLessThan(EPS);

    // Right-handed cross product: R × D = N
    const cross = {
      x: SLOPE_RIGHT.y * SLOPE_DOWN.z - SLOPE_RIGHT.z * SLOPE_DOWN.y,
      y: SLOPE_RIGHT.z * SLOPE_DOWN.x - SLOPE_RIGHT.x * SLOPE_DOWN.z,
      z: SLOPE_RIGHT.x * SLOPE_DOWN.y - SLOPE_RIGHT.y * SLOPE_DOWN.x,
    };
    expect(cross.x).toBeCloseTo(SLOPE_NORMAL.x, 12);
    expect(cross.y).toBeCloseTo(SLOPE_NORMAL.y, 12);
    expect(cross.z).toBeCloseTo(SLOPE_NORMAL.z, 12);
  });

  it('maps slope origin (0, 0, 0) to PIVOT_POS and transforms along basis axes', () => {
    expect(slopeToWorld(0, 0, 0)).toEqual(PIVOT_POS);

    const right1 = slopeToWorld(1, 0, 0);
    expect(right1.x).toBeCloseTo(PIVOT_POS.x + 1, 12);
    expect(right1.y).toBeCloseTo(PIVOT_POS.y, 12);
    expect(right1.z).toBeCloseTo(PIVOT_POS.z, 12);

    const down2 = slopeToWorld(0, 2, 0);
    expect(down2.x).toBeCloseTo(PIVOT_POS.x, 12);
    expect(down2.y).toBeCloseTo(PIVOT_POS.y - 2 * Math.sin(SLOPE_ANGLE_RAD), 12);
    expect(down2.z).toBeCloseTo(PIVOT_POS.z - 2 * Math.cos(SLOPE_ANGLE_RAD), 12);

    const offsetN = slopeToWorld(0, 0, 0.5);
    expect(offsetN.x).toBeCloseTo(PIVOT_POS.x, 12);
    expect(offsetN.y).toBeCloseTo(PIVOT_POS.y + 0.5 * Math.cos(SLOPE_ANGLE_RAD), 12);
    expect(offsetN.z).toBeCloseTo(PIVOT_POS.z - 0.5 * Math.sin(SLOPE_ANGLE_RAD), 12);
  });

  it('round-trips accurately between slopeToWorld and worldToSlope', () => {
    const samples: Array<[number, number, number]> = [
      [0, 0, 0],
      [-4.2, 1.2, 0],
      [4.2, 8.5, 0],
      [1.75, 4.3, 0.35],
      [-2.6, 6.9, -0.4],
    ];

    for (const [u, v, n] of samples) {
      const world = slopeToWorld(u, v, n);
      const back = worldToSlope(world);
      expect(back.u).toBeCloseTo(u, 10);
      expect(back.v).toBeCloseTo(v, 10);
      expect(back.n).toBeCloseTo(n, 10);

      // Verify zero-GC helper matches slopeToWorld exactly
      const out = { x: 0, y: 0, z: 0 };
      const returned = slopeToWorldInto(u, v, n, out);
      expect(returned).toBe(out);
      expect(out).toEqual(world);
    }
  });

  it('maps pendulum angle and rope length onto slope (u, v)', () => {
    const straightDown = pendulumToSlope(0, 5);
    expect(straightDown.u).toBeCloseTo(0, 12);
    expect(straightDown.v).toBeCloseTo(5, 12);

    const swingRight = pendulumToSlope(Math.PI / 6, 4); // +30°
    expect(swingRight.u).toBeCloseTo(2, 12);
    expect(swingRight.v).toBeCloseTo(4 * Math.cos(Math.PI / 6), 12);

    const swingLeft = pendulumToSlope(-Math.PI / 4, 6); // -45°
    expect(swingLeft.u).toBeCloseTo(-6 * Math.SQRT1_2, 12);
    expect(swingLeft.v).toBeCloseTo(6 * Math.SQRT1_2, 12);

    // Distance from pivot on slope plane equals rope length
    expect(Math.hypot(swingLeft.u, swingLeft.v)).toBeCloseTo(6, 12);
  });

  it('keeps the center work-area strip within the comfortable ~34.5°–40° downward view pitch from eye height', () => {
    const eye = { x: 0, y: PLAYER_EYE_HEIGHT, z: 0 };
    const near = slopeToWorld(0, WORK_AREA.vMin, 0);
    const far = slopeToWorld(0, WORK_AREA.vMax, 0);

    const pitchDownDeg = (p: { y: number; z: number }): number => {
      const dy = eye.y - p.y;
      const dz = eye.z - p.z;
      return (Math.atan2(dy, dz) * 180) / Math.PI;
    };

    const nearPitch = pitchDownDeg(near);
    const farPitch = pitchDownDeg(far);

    expect(nearPitch).toBeGreaterThanOrEqual(34);
    expect(nearPitch).toBeLessThanOrEqual(40);
    expect(farPitch).toBeGreaterThanOrEqual(35);
    expect(farPitch).toBeLessThanOrEqual(40);
  });

  it('checks work area containment accurately', () => {
    expect(isInWorkArea(0, 4.5)).toBe(true);
    expect(isInWorkArea(-4.2, 1.2)).toBe(true);
    expect(isInWorkArea(4.2, 8.5)).toBe(true);
    expect(isInWorkArea(-4.21, 5.0)).toBe(false);
    expect(isInWorkArea(0, 1.19)).toBe(false);
    expect(isInWorkArea(0, 8.51)).toBe(false);
  });
});
