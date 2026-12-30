import { WORK_AREA, type LevelConfig, type OreEntity, type OreType } from '../types';
import { ORE_SPECS, STAGE_CONSTANTS } from './constants';

/** Deterministic Mulberry32 PRNG (pure TS, zero external state). */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface OreDraft {
  readonly type: OreType;
  readonly u: number;
  readonly v: number;
  readonly patrolSpeed?: number;
  readonly patrolBounds?: readonly [number, number];
}

function buildOreEntity(
  id: string,
  draft: OreDraft,
  visualSeed: number,
): OreEntity {
  const spec = ORE_SPECS[draft.type];
  return {
    id,
    type: draft.type,
    u: draft.u,
    v: draft.v,
    normalOffset: STAGE_CONSTANTS.DEFAULT_ORE_NORMAL_OFFSET_M,
    radius: spec.radius,
    weight: spec.weight,
    value: spec.value,
    patrolSpeed: draft.patrolSpeed,
    patrolBounds: draft.patrolBounds,
    collected: false,
    destroyed: false,
    visualSeed,
  };
}

/**
 * Hand-tuned Stage 1 playtest showcase covering every Phase 1B mechanic:
 * - Small/medium/large gold nuggets across shallow & deep veins
 * - Gleaming diamonds guarded behind heavy boulders (ideal for thrown dynamite)
 * - Chained TNT barrels surrounded by rocks & protected gold/diamond prizes
 * - Horizontally patrolling moles along u
 * - Mystery bags awarding gold / +1 dynamite / temporary turbo winch
 */
const SHOWCASE_STAGE_1_DRAFTS: readonly OreDraft[] = [
  // Shallow fast-win targets (v = 1.0 - 1.55)
  { type: 'gold_small', u: -1.75, v: 1.12 },
  { type: 'gold_small', u: 0.32, v: 1.06 },
  { type: 'mystery_bag', u: 1.65, v: 1.2 },
  { type: 'gold_medium', u: -0.68, v: 1.36 },

  // Mid-shallow unobstructed mole patrol lane (v = 1.78)
  { type: 'mole', u: -0.85, v: 1.78, patrolSpeed: 0.95, patrolBounds: [-2.15, 0.45] },

  // Right-side diamond hidden behind a heavy blocking boulder
  { type: 'rock_large', u: 1.22, v: 2.12 },
  { type: 'diamond', u: 1.55, v: 2.74 },
  { type: 'gold_medium', u: 2.18, v: 2.02 },
  { type: 'rock_small', u: 2.12, v: 2.66 },

  // Left-center TNT chain cluster (TNT #1 -> TNT #2 within 1.48m)
  // Surrounded by blocking boulders, with gold & diamond inside the blast zone
  // so detonating TNT dramatically shatters the boulders while sparing gold & diamond!
  { type: 'tnt', u: -1.38, v: 2.52 },
  { type: 'rock_large', u: -2.05, v: 2.28 },
  { type: 'rock_small', u: -0.86, v: 2.22 },
  { type: 'rock_small', u: -1.82, v: 3.04 },
  { type: 'tnt', u: -0.35, v: 2.88 },
  { type: 'rock_large', u: 0.34, v: 2.76 },
  { type: 'diamond', u: -0.92, v: 2.78 },
  { type: 'gold_medium', u: -2.18, v: 1.52 },

  // Deep rich vein & second mole + mystery bag (v = 3.22 - 3.62)
  { type: 'mole', u: 0.95, v: 3.24, patrolSpeed: -1.1, patrolBounds: [-0.2, 2.25] },
  { type: 'gold_large', u: -1.48, v: 3.55 },
  { type: 'gold_large', u: 0.45, v: 3.6 },
  { type: 'diamond', u: 1.98, v: 3.56 },
  { type: 'mystery_bag', u: -0.45, v: 3.58 },
  { type: 'gold_small', u: 1.05, v: 1.48 },
];

function overlapsAny(
  u: number,
  v: number,
  radius: number,
  existing: readonly OreEntity[],
  padding = 0.12,
): boolean {
  for (let i = 0; i < existing.length; i++) {
    const other = existing[i];
    const minDist = radius + other.radius + padding;
    const du = u - other.u;
    const dv = v - other.v;
    if (du * du + dv * dv < minDist * minDist) {
      return true;
    }
  }
  return false;
}

function clampToSafeWorkArea(u: number, v: number, radius: number): { u: number; v: number } {
  const margin = radius + 0.18;
  return {
    u: Math.max(WORK_AREA.uMin + margin, Math.min(WORK_AREA.uMax - margin, u)),
    v: Math.max(WORK_AREA.vMin + margin, Math.min(WORK_AREA.vMax - margin, v)),
  };
}

/**
 * Generates a high-density, deterministic playtest level for a given 1-based stage index.
 * Stage 1 returns the hand-tuned showcase layout; subsequent stages generate fresh
 * varied formations featuring TNT clusters, guarded diamonds, moles, and heavy gold veins.
 */
export function generatePlaytestLevel(level: number, seedOverride?: number): LevelConfig {
  const safeLevel = Math.max(1, Math.floor(level));
  const seed = seedOverride ?? safeLevel * 7919 + 1337;
  const rng = createSeededRng(seed);

  if (safeLevel === 1 && seedOverride === undefined) {
    const ores = SHOWCASE_STAGE_1_DRAFTS.map((draft, idx) =>
      buildOreEntity(`L1-${idx}-${draft.type}`, draft, (idx + 1) * 97 + seed),
    );
    return {
      level: 1,
      targetMoney: 900,
      durationSec: STAGE_CONSTANTS.DEFAULT_DURATION_SEC,
      seed,
      ores,
    };
  }

  const ores: OreEntity[] = [];
  let seq = 0;

  const tryPlace = (
    type: OreType,
    u: number,
    v: number,
    padding = 0.12,
    patrol?: { speed: number; bounds: readonly [number, number] },
  ): OreEntity | null => {
    const spec = ORE_SPECS[type];
    const clamped = clampToSafeWorkArea(u, v, spec.radius);
    if (overlapsAny(clamped.u, clamped.v, spec.radius, ores, padding)) {
      return null;
    }
    const entity = buildOreEntity(
      `L${safeLevel}-${seq++}-${type}`,
      {
        type,
        u: clamped.u,
        v: clamped.v,
        patrolSpeed: patrol?.speed,
        patrolBounds: patrol?.bounds,
      },
      Math.floor(rng() * 1_000_000) + seq * 31,
    );
    ores.push(entity);
    return entity;
  };

  // 1. Place a guaranteed TNT chain cluster surrounded by rocks and a protected treasure
  const clusterSide = safeLevel % 2 === 0 ? 1 : -1;
  const tnt1U = clusterSide * (0.7 + rng() * 0.65);
  const tnt1V = 2.15 + rng() * 0.5;
  const tnt1 = tryPlace('tnt', tnt1U, tnt1V, 0.1);
  if (tnt1) {
    // Second TNT within chain range (~0.95m - 1.25m)
    const chainAngle = (rng() - 0.5) * 1.2;
    const chainDist = 0.95 + rng() * 0.25;
    tryPlace(
      'tnt',
      tnt1.u - clusterSide * Math.cos(chainAngle) * chainDist,
      tnt1.v + Math.sin(chainAngle) * chainDist * 0.6 + 0.2,
      0.1,
    );
    // Surrounding boulders + protected diamond
    tryPlace('rock_large', tnt1.u + clusterSide * 0.62, tnt1.v - 0.22, 0.08);
    tryPlace('rock_small', tnt1.u - clusterSide * 0.35, tnt1.v - 0.48, 0.08);
    tryPlace('diamond', tnt1.u + clusterSide * 0.15, tnt1.v + 0.52, 0.08);
  }

  // 2. Place a diamond guarded behind a large boulder on the opposite side
  const guardU = -clusterSide * (1.05 + rng() * 0.75);
  const guardV = 1.9 + rng() * 0.45;
  const blocker = tryPlace('rock_large', guardU, guardV, 0.1);
  if (blocker) {
    tryPlace('diamond', blocker.u * 1.15, blocker.v + 0.68, 0.08);
  }

  // 3. Place 2 patrolling moles on distinct v lanes
  const moleLanes = [1.62 + rng() * 0.22, 3.05 + rng() * 0.25];
  for (let i = 0; i < moleLanes.length; i++) {
    const minU = -2.15 + i * 0.4;
    const maxU = 2.15 - (1 - i) * 0.4;
    const startU = minU + rng() * (maxU - minU);
    const dir = rng() > 0.5 ? 1 : -1;
    const speed = dir * (0.9 + rng() * 0.35 + Math.min(0.35, safeLevel * 0.05));
    tryPlace('mole', startU, moleLanes[i], 0.1, {
      speed,
      bounds: [minU, maxU],
    });
  }

  // 4. Fill remaining slots with rich variety of gold, rocks, diamonds, and mystery bags
  const quota: Array<{ type: OreType; count: number; vMin: number; vMax: number }> = [
    { type: 'gold_large', count: 2 + (safeLevel % 2), vMin: 2.85, vMax: 3.72 },
    { type: 'diamond', count: 1 + (safeLevel % 2), vMin: 2.2, vMax: 3.65 },
    { type: 'mystery_bag', count: 2, vMin: 1.1, vMax: 3.55 },
    { type: 'gold_medium', count: 4, vMin: 1.2, vMax: 3.15 },
    { type: 'gold_small', count: 4, vMin: 0.95, vMax: 2.4 },
    { type: 'rock_large', count: 2, vMin: 1.65, vMax: 3.1 },
    { type: 'rock_small', count: 3, vMin: 1.25, vMax: 3.2 },
  ];

  for (const group of quota) {
    let placed = 0;
    let attempts = 0;
    while (placed < group.count && attempts < 45) {
      attempts++;
      const u = WORK_AREA.uMin + 0.35 + rng() * (WORK_AREA.uMax - WORK_AREA.uMin - 0.7);
      const v = group.vMin + rng() * (group.vMax - group.vMin);
      if (tryPlace(group.type, u, v, 0.12)) {
        placed++;
      }
    }
  }

  const targetMoney = 900 + (safeLevel - 1) * 450;

  return {
    level: safeLevel,
    targetMoney,
    durationSec: STAGE_CONSTANTS.DEFAULT_DURATION_SEC,
    seed,
    ores,
  };
}
