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

describe('60° player-facing open-pit mine-wall coordinate contract (src/types/coords.ts)', () => {
  it('locks physical spatial anchors and work-area constants', () => {
    expect(PLAYER_EYE_HEIGHT).toBe(1.6);
    expect(DECK_Y).toBe(0);
    expect(FRONT_RAIL_Z).toBe(-0.55);
    expect(PIVOT_POS).toEqual({ x: 0, y: 1.4, z: -4.6 });
    expect(SLOPE_ANGLE_DEG).toBe(60);
    expect(SLOPE_ANGLE_RAD).toBeCloseTo((60 * Math.PI) / 180, 12);
    expect(WORK_AREA).toEqual({
      uMin: -2.8,
      uMax: 2.8,
      vMin: 0.6,
      vMax: 4.0,
    });
  });

  it('defines an orthonormal basis {R, D, N} matching 60° player-facing wall formulas (D × R = N)', () => {
    const sin60 = Math.sin((60 * Math.PI) / 180);
    const cos60 = Math.cos((60 * Math.PI) / 180);

    expect(SLOPE_BASIS.R).toEqual(SLOPE_RIGHT);
    expect(SLOPE_BASIS.D).toEqual(SLOPE_DOWN);
    expect(SLOPE_BASIS.N).toEqual(SLOPE_NORMAL);

    expect(SLOPE_RIGHT).toEqual({ x: 1, y: 0, z: 0 });
    expect(SLOPE_DOWN.x).toBe(0);
    expect(SLOPE_DOWN.y).toBeCloseTo(-sin60, 12);
    expect(SLOPE_DOWN.z).toBeCloseTo(cos60, 12);
    expect(SLOPE_NORMAL.x).toBe(0);
    expect(SLOPE_NORMAL.y).toBeCloseTo(cos60, 12);
    expect(SLOPE_NORMAL.z).toBeCloseTo(sin60, 12);

    // Unit length
    expect(norm(SLOPE_RIGHT)).toBeCloseTo(1, 12);
    expect(norm(SLOPE_DOWN)).toBeCloseTo(1, 12);
    expect(norm(SLOPE_NORMAL)).toBeCloseTo(1, 12);

    // Mutual orthogonality
    expect(Math.abs(dot(SLOPE_RIGHT, SLOPE_DOWN))).toBeLessThan(EPS);
    expect(Math.abs(dot(SLOPE_RIGHT, SLOPE_NORMAL))).toBeLessThan(EPS);
    expect(Math.abs(dot(SLOPE_DOWN, SLOPE_NORMAL))).toBeLessThan(EPS);

    // Cross product: D × R = N (normal points upward & toward player +Z)
    const crossDxR = {
      x: SLOPE_DOWN.y * SLOPE_RIGHT.z - SLOPE_DOWN.z * SLOPE_RIGHT.y,
      y: SLOPE_DOWN.z * SLOPE_RIGHT.x - SLOPE_DOWN.x * SLOPE_RIGHT.z,
      z: SLOPE_DOWN.x * SLOPE_RIGHT.y - SLOPE_DOWN.y * SLOPE_RIGHT.x,
    };
    expect(crossDxR.x).toBeCloseTo(SLOPE_NORMAL.x, 12);
    expect(crossDxR.y).toBeCloseTo(SLOPE_NORMAL.y, 12);
    expect(crossDxR.z).toBeCloseTo(SLOPE_NORMAL.z, 12);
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
    expect(down2.z).toBeCloseTo(PIVOT_POS.z + 2 * Math.cos(SLOPE_ANGLE_RAD), 12);

    // Positive normalOffset protrudes upward & toward the player (+Y, +Z)
    const offsetN = slopeToWorld(0, 0, 0.5);
    expect(offsetN.x).toBeCloseTo(PIVOT_POS.x, 12);
    expect(offsetN.y).toBeCloseTo(PIVOT_POS.y + 0.5 * Math.cos(SLOPE_ANGLE_RAD), 12);
    expect(offsetN.z).toBeCloseTo(PIVOT_POS.z + 0.5 * Math.sin(SLOPE_ANGLE_RAD), 12);
    expect(offsetN.z).toBeGreaterThan(PIVOT_POS.z);
  });

  it('round-trips accurately between slopeToWorld and worldToSlope', () => {
    const samples: Array<[number, number, number]> = [
      [0, 0, 0],
      [-2.8, 0.6, 0],
      [2.8, 4.0, 0],
      [1.35, 2.3, 0.25],
      [-1.9, 3.4, -0.3],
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
    const straightDown = pendulumToSlope(0, 3.5);
    expect(straightDown.u).toBeCloseTo(0, 12);
    expect(straightDown.v).toBeCloseTo(3.5, 12);

    const swingRight = pendulumToSlope(Math.PI / 6, 3); // +30°
    expect(swingRight.u).toBeCloseTo(1.5, 12);
    expect(swingRight.v).toBeCloseTo(3 * Math.cos(Math.PI / 6), 12);

    const swingLeft = pendulumToSlope(-Math.PI / 4, 4); // -45°
    expect(swingLeft.u).toBeCloseTo(-4 * Math.SQRT1_2, 12);
    expect(swingLeft.v).toBeCloseTo(4 * Math.SQRT1_2, 12);

    // Distance from pivot on slope plane equals rope length
    expect(Math.hypot(swingLeft.u, swingLeft.v)).toBeCloseTo(4, 12);
  });

  it('satisfies VR ergonomics from standing eye position (0, 1.6, 0)', () => {
    const eye = { x: 0, y: PLAYER_EYE_HEIGHT, z: 0 };

    // 1. Eye stands well in front of the mine wall: (E - PIVOT_POS) · N > 3.5m
    const eyeRelPivot = {
      x: eye.x - PIVOT_POS.x,
      y: eye.y - PIVOT_POS.y,
      z: eye.z - PIVOT_POS.z,
    };
    const signedDistToWall = dot(eyeRelPivot, SLOPE_NORMAL);
    expect(signedDistToWall).toBeGreaterThan(3.5);

    const pitchDownDeg = (p: { y: number; z: number }): number => {
      const dy = eye.y - p.y;
      const dz = eye.z - p.z;
      return (Math.atan2(dy, dz) * 180) / Math.PI;
    };

    const topEdge = slopeToWorld(0, WORK_AREA.vMin, 0);
    const center = slopeToWorld(0, (WORK_AREA.vMin + WORK_AREA.vMax) * 0.5, 0);
    const bottomEdge = slopeToWorld(0, WORK_AREA.vMax, 0);

    // 2. Center downward viewing pitch is within comfortable 28°–38° band
    const centerPitchDeg = pitchDownDeg(center);
    expect(centerPitchDeg).toBeGreaterThanOrEqual(28);
    expect(centerPitchDeg).toBeLessThanOrEqual(38);

    // 3. Vertical angular span across v ∈ [vMin, vMax] is >= 40°
    const verticalSpanDeg = pitchDownDeg(bottomEdge) - pitchDownDeg(topEdge);
    expect(verticalSpanDeg).toBeGreaterThanOrEqual(40);

    // 4. Angle between center sight line (center -> eye) and wall normal N is < 10°
    const centerToEye = {
      x: eye.x - center.x,
      y: eye.y - center.y,
      z: eye.z - center.z,
    };
    const cosAngle = dot(centerToEye, SLOPE_NORMAL) / norm(centerToEye);
    const sightToNormalDeg = (Math.acos(Math.min(1, Math.max(-1, cosAngle))) * 180) / Math.PI;
    expect(sightToNormalDeg).toBeLessThan(10);
  });

  it('checks work area containment accurately', () => {
    expect(isInWorkArea(0, 2.3)).toBe(true);
    expect(isInWorkArea(-2.8, 0.6)).toBe(true);
    expect(isInWorkArea(2.8, 4.0)).toBe(true);
    expect(isInWorkArea(-2.81, 2.0)).toBe(false);
    expect(isInWorkArea(0, 0.59)).toBe(false);
    expect(isInWorkArea(0, 4.01)).toBe(false);
  });
});
