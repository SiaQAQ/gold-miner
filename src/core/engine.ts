import {
  PIVOT_POS,
  SLOPE_NORMAL,
  TypedEventBus,
  WORK_AREA,
  pendulumToSlope,
  slopeToWorld,
  slopeToWorldInto,
  worldToSlope,
  type GamePhase,
  type GameSnapshot,
  type HookRetractTickEvent,
  type HookSnapshot,
  type HookState,
  type IInputFrame,
  type LevelConfig,
  type MutableVec3,
  type OreEntity,
  type OreType,
  type PlayerBuffs,
  type ShopOffer,
  type Vec3,
} from '../types';
import {
  EXPLOSION_CONSTANTS,
  HOOK_CONSTANTS,
  ORE_SPECS,
  STAGE_CONSTANTS,
} from './constants';
import { createSeededRng, generatePlaytestLevel } from './levels';

/** Read-only state of cable-sliding dynamite during the `blasting` hook phase. */
export interface SlidingDynamiteSnapshot {
  readonly active: boolean;
  readonly targetOreId: string | null;
  readonly progress01: number;
  readonly worldPos: Vec3;
}

/** Read-only state of a parabolic thrown dynamite stick in flight. */
export interface ThrownDynamiteSnapshot {
  readonly id: number;
  readonly active: boolean;
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly ageSec: number;
}

/** Last resolved mystery bag reward for concise diegetic icon/number VFX. */
export interface MysteryRewardInfo {
  readonly seq: number;
  readonly kind: 'gold' | 'dynamite' | 'strength';
  readonly amount: number;
  readonly worldPos: Vec3;
}

export interface GameEngineOptions {
  readonly bus?: TypedEventBus;
  readonly initialLevel?: LevelConfig;
  readonly initialDynamiteCount?: number;
  readonly initialBuffs?: Partial<PlayerBuffs>;
  readonly initialSwingPhase?: number;
  readonly autoAdvanceOnEnd?: boolean;
}

interface MutableSlidingDynamite {
  active: boolean;
  targetOreId: string | null;
  progress01: number;
  worldPos: MutableVec3;
}

interface MutableThrownDynamite {
  id: number;
  active: boolean;
  position: MutableVec3;
  velocity: MutableVec3;
  ageSec: number;
}

interface PendingTntDetonation {
  oreId: string;
  delaySec: number;
}

interface MutableHookSnapshot {
  state: HookState;
  angleRad: number;
  length: number;
  tipSlope: { u: number; v: number };
  caughtOreId: string | null;
}

interface MutableGameSnapshot {
  phase: GamePhase;
  level: number;
  money: number;
  targetMoney: number;
  timeRemainingSec: number;
  dynamiteCount: number;
  buffs: {
    turboWinch: boolean;
    diamondPolish: boolean;
    magnetCoil: boolean;
  };
  hook: MutableHookSnapshot;
  ores: OreEntity[];
  shopOffers: ShopOffer[];
  passthroughMode: boolean;
}

interface MutableRetractTickEvent {
  readonly type: 'hook_retract_tick';
  progress01: number;
  speedMps: number;
  loadWeight: number;
  readonly worldPos: MutableVec3;
}

const MAX_THROWN_SLOTS = 8;
const MAX_DT_SEC = 0.1;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function isMetallicOre(type: OreType): boolean {
  return (
    type === 'gold_small' ||
    type === 'gold_medium' ||
    type === 'gold_large' ||
    type === 'diamond'
  );
}

function isValuableTarget(type: OreType): boolean {
  return (
    type === 'gold_small' ||
    type === 'gold_medium' ||
    type === 'gold_large' ||
    type === 'diamond' ||
    type === 'mole' ||
    type === 'mystery_bag'
  );
}

function cloneOreEntity(src: OreEntity): OreEntity {
  return {
    id: src.id,
    type: src.type,
    u: src.u,
    v: src.v,
    normalOffset: src.normalOffset,
    radius: src.radius,
    weight: src.weight,
    value: src.value,
    patrolSpeed: src.patrolSpeed,
    patrolBounds: src.patrolBounds ? [src.patrolBounds[0], src.patrolBounds[1]] : undefined,
    collected: src.collected,
    destroyed: src.destroyed,
    visualSeed: src.visualSeed,
  };
}

/**
 * Pure simulation engine for Gold Miner VR (Phase 1B).
 *
 * Hard invariant: Zero DOM / Three.js / WebXR runtime dependencies.
 * Emits strongly-typed events onto `TypedEventBus` and exposes zero-GC snapshots.
 */
export class GameEngine {
  public readonly bus: TypedEventBus;

  private readonly autoAdvanceOnEnd: boolean;
  private rng: () => number;
  private swingPhase: number;
  private swingDirection: 1 | -1 = 1;
  private retractStartLength: number = HOOK_CONSTANTS.REST_LENGTH_M;
  private hitStopRemainingSec = 0;
  private strengthBurstRemainingSec = 0;
  private stageEndDelaySec = 0;
  private stageEndWasClear = false;
  private levelHadValuables = false;
  private nextProjectileId = 1;
  private mysteryRewardSeq = 0;
  private lastMysteryReward: MysteryRewardInfo | null = null;
  private readonly pendingChainTnts: PendingTntDetonation[] = [];

  private readonly snapshot: MutableGameSnapshot;
  private readonly slidingDynamite: MutableSlidingDynamite = {
    active: false,
    targetOreId: null,
    progress01: 0,
    worldPos: { x: PIVOT_POS.x, y: PIVOT_POS.y, z: PIVOT_POS.z },
  };
  private readonly thrownPool: MutableThrownDynamite[];

  // Pre-allocated scratch structs for zero-GC hot paths
  private readonly tmpWorldA: MutableVec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpWorldB: MutableVec3 = { x: 0, y: 0, z: 0 };
  private readonly retractTickEvent: MutableRetractTickEvent = {
    type: 'hook_retract_tick',
    progress01: 0,
    speedMps: 0,
    loadWeight: 0,
    worldPos: { x: PIVOT_POS.x, y: PIVOT_POS.y, z: PIVOT_POS.z },
  };

  public constructor(options: GameEngineOptions = {}) {
    this.bus = options.bus ?? new TypedEventBus();
    this.autoAdvanceOnEnd = options.autoAdvanceOnEnd ?? true;
    this.swingPhase = options.initialSwingPhase ?? 0;

    const initialLevel = options.initialLevel ?? generatePlaytestLevel(1);
    this.rng = createSeededRng(initialLevel.seed ^ 0x9e3779b9);

    this.thrownPool = [];
    for (let i = 0; i < MAX_THROWN_SLOTS; i++) {
      this.thrownPool.push({
        id: 0,
        active: false,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        ageSec: 0,
      });
    }

    const startAngle = Math.sin(this.swingPhase) * HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD;
    const startTip = pendulumToSlope(startAngle, HOOK_CONSTANTS.REST_LENGTH_M);

    this.snapshot = {
      phase: 'playing',
      level: initialLevel.level,
      money: 0,
      targetMoney: initialLevel.targetMoney,
      timeRemainingSec: initialLevel.durationSec,
      dynamiteCount: options.initialDynamiteCount ?? EXPLOSION_CONSTANTS.INITIAL_DYNAMITE_COUNT,
      buffs: {
        turboWinch: options.initialBuffs?.turboWinch ?? false,
        diamondPolish: options.initialBuffs?.diamondPolish ?? false,
        magnetCoil: options.initialBuffs?.magnetCoil ?? false,
      },
      hook: {
        state: 'swinging',
        angleRad: startAngle,
        length: HOOK_CONSTANTS.REST_LENGTH_M,
        tipSlope: { u: startTip.u, v: startTip.v },
        caughtOreId: null,
      },
      ores: initialLevel.ores.map(cloneOreEntity),
      shopOffers: [],
      passthroughMode: false,
    };
    this.levelHadValuables = this.hasRemainingValuables();
  }

  public getSnapshot(): GameSnapshot {
    return this.snapshot;
  }

  public getHookSnapshot(): HookSnapshot {
    return this.snapshot.hook;
  }

  public getSlidingDynamite(): SlidingDynamiteSnapshot {
    return this.slidingDynamite;
  }

  public getThrownDynamites(): readonly ThrownDynamiteSnapshot[] {
    return this.thrownPool;
  }

  public getHitStopRemainingSec(): number {
    return this.hitStopRemainingSec;
  }

  public getStrengthBurstRemainingSec(): number {
    return this.strengthBurstRemainingSec;
  }

  public getLastMysteryReward(): MysteryRewardInfo | null {
    return this.lastMysteryReward;
  }

  public getRetractLoadWeight(): number {
    const caught = this.findOreById(this.snapshot.hook.caughtOreId);
    return caught ? caught.weight : 0;
  }

  public setPassthroughMode(enabled: boolean): void {
    this.snapshot.passthroughMode = enabled;
  }

  /** Loads an explicit level blueprint and resets transient combat/hook state. */
  public loadLevel(
    config: LevelConfig,
    options: { keepMoney?: boolean; minDynamite?: number; initialSwingPhase?: number } = {},
  ): void {
    this.snapshot.phase = 'playing';
    this.snapshot.level = config.level;
    if (!options.keepMoney) {
      this.snapshot.money = 0;
    }
    this.snapshot.targetMoney = config.targetMoney;
    this.snapshot.timeRemainingSec = config.durationSec;
    if (options.minDynamite !== undefined && this.snapshot.dynamiteCount < options.minDynamite) {
      this.snapshot.dynamiteCount = options.minDynamite;
    }
    this.snapshot.ores = config.ores.map(cloneOreEntity);
    this.rng = createSeededRng(config.seed ^ 0x9e3779b9);

    this.swingPhase = options.initialSwingPhase ?? 0;
    this.swingDirection = 1;
    this.hitStopRemainingSec = 0;
    this.strengthBurstRemainingSec = 0;
    this.stageEndDelaySec = 0;
    this.stageEndWasClear = false;
    this.levelHadValuables = this.hasRemainingValuables();
    this.pendingChainTnts.length = 0;

    this.resetHookToSwing();
    this.clearDynamiteProjectiles();
  }

  /** Seamlessly rolls into the next playtest stage with fresh ore layout and stocked dynamite. */
  public restartNextPlaytestStage(): void {
    const nextLevelIndex = this.snapshot.level + 1;
    const nextLevel = generatePlaytestLevel(nextLevelIndex);
    this.loadLevel(nextLevel, {
      keepMoney: false,
      minDynamite: EXPLOSION_CONSTANTS.INITIAL_DYNAMITE_COUNT,
    });
    this.snapshot.dynamiteCount = Math.max(
      this.snapshot.dynamiteCount,
      EXPLOSION_CONSTANTS.INITIAL_DYNAMITE_COUNT,
    );
  }

  /** Advances the full simulation by one input frame. */
  public step(input: IInputFrame): void {
    if (input.actions.togglePassthrough) {
      this.snapshot.passthroughMode = !this.snapshot.passthroughMode;
    }

    const rawDt = Number.isFinite(input.deltaSec) ? Math.max(0, input.deltaSec) : 0;
    let dt = Math.min(rawDt, MAX_DT_SEC);
    if (dt <= 0) {
      return;
    }

    // Handle 50ms TNT hit-stop freeze cleanly without losing excess dt on coarse ticks
    if (this.hitStopRemainingSec > 0) {
      const consumed = Math.min(dt, this.hitStopRemainingSec);
      this.hitStopRemainingSec -= consumed;
      dt -= consumed;
      if (dt <= 0) {
        return;
      }
    }

    if (this.snapshot.phase === 'level_transition' || this.snapshot.phase === 'game_over') {
      if (this.autoAdvanceOnEnd) {
        this.stageEndDelaySec -= dt;
        if (this.stageEndDelaySec <= 0) {
          if (this.stageEndWasClear) {
            const nextLevel = generatePlaytestLevel(this.snapshot.level + 1);
            this.loadLevel(nextLevel, {
              keepMoney: true,
              minDynamite: EXPLOSION_CONSTANTS.INITIAL_DYNAMITE_COUNT,
            });
          } else {
            const retryLevel = generatePlaytestLevel(this.snapshot.level);
            this.loadLevel(retryLevel, {
              keepMoney: false,
              minDynamite: EXPLOSION_CONSTANTS.INITIAL_DYNAMITE_COUNT,
            });
          }
        }
      }
      return;
    }

    if (this.snapshot.phase !== 'playing') {
      return;
    }

    // Update mystery strength burst countdown
    if (this.strengthBurstRemainingSec > 0) {
      this.strengthBurstRemainingSec = Math.max(0, this.strengthBurstRemainingSec - dt);
    }

    // Advance stage timer
    this.snapshot.timeRemainingSec = Math.max(0, this.snapshot.timeRemainingSec - dt);

    // Process staggered TNT chain detonations before movement
    this.stepPendingChainTnts(dt);
    if (this.hitStopRemainingSec > 0) {
      return;
    }

    // Handle player action inputs
    if (input.actions.fireHook) {
      this.tryFireHook();
    }
    if (input.actions.useDynamite) {
      this.tryUseDynamite(input);
    }

    // Update patrolling moles
    this.stepPatrollingMoles(dt);

    // Update hook FSM
    this.stepHook(dt);

    // Update thrown parabolic dynamite sticks
    this.stepThrownDynamites(dt);

    // Evaluate stage clear / timer expiry (avoid interrupting an active blasting animation)
    this.evaluateStageCompletion();
  }

  private resetHookToSwing(): void {
    const hook = this.snapshot.hook;
    hook.state = 'swinging';
    hook.length = HOOK_CONSTANTS.REST_LENGTH_M;
    hook.caughtOreId = null;
    hook.angleRad = Math.sin(this.swingPhase) * HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD;
    this.updateTipSlope();
    this.retractStartLength = HOOK_CONSTANTS.REST_LENGTH_M;
  }

  private clearDynamiteProjectiles(): void {
    this.slidingDynamite.active = false;
    this.slidingDynamite.targetOreId = null;
    this.slidingDynamite.progress01 = 0;
    this.slidingDynamite.worldPos.x = PIVOT_POS.x;
    this.slidingDynamite.worldPos.y = PIVOT_POS.y;
    this.slidingDynamite.worldPos.z = PIVOT_POS.z;

    for (let i = 0; i < this.thrownPool.length; i++) {
      this.thrownPool[i].active = false;
      this.thrownPool[i].ageSec = 0;
    }
  }

  private updateTipSlope(): void {
    const hook = this.snapshot.hook;
    hook.tipSlope.u = Math.sin(hook.angleRad) * hook.length;
    hook.tipSlope.v = Math.cos(hook.angleRad) * hook.length;
  }

  private findOreById(id: string | null): OreEntity | null {
    if (!id) {
      return null;
    }
    const ores = this.snapshot.ores;
    for (let i = 0; i < ores.length; i++) {
      if (ores[i].id === id) {
        return ores[i];
      }
    }
    return null;
  }

  private tryFireHook(): void {
    const hook = this.snapshot.hook;
    if (hook.state !== 'swinging') {
      return;
    }
    // Preserve current swing travel direction so we resume seamlessly after retract
    this.swingDirection = Math.cos(this.swingPhase) >= 0 ? 1 : -1;
    hook.state = 'extending';
    this.retractStartLength = HOOK_CONSTANTS.REST_LENGTH_M;

    const worldPos = slopeToWorld(
      hook.tipSlope.u,
      hook.tipSlope.v,
      STAGE_CONSTANTS.DEFAULT_ORE_NORMAL_OFFSET_M,
    );
    this.bus.emit({
      type: 'hook_fire',
      angleRad: hook.angleRad,
      worldPos,
    });
  }

  private tryUseDynamite(input: IInputFrame): void {
    if (this.snapshot.dynamiteCount <= 0) {
      return;
    }
    const hook = this.snapshot.hook;

    // Mode 1: While reeling a latched ore, slide dynamite down the steel cable
    if (hook.state === 'retracting' && hook.caughtOreId !== null) {
      this.snapshot.dynamiteCount -= 1;
      hook.state = 'blasting';
      this.slidingDynamite.active = true;
      this.slidingDynamite.targetOreId = hook.caughtOreId;
      this.slidingDynamite.progress01 = 0;
      this.slidingDynamite.worldPos.x = PIVOT_POS.x;
      this.slidingDynamite.worldPos.y = PIVOT_POS.y;
      this.slidingDynamite.worldPos.z = PIVOT_POS.z;

      this.bus.emit({
        type: 'dynamite_slide',
        targetOreId: hook.caughtOreId,
        worldPos: { x: PIVOT_POS.x, y: PIVOT_POS.y, z: PIVOT_POS.z },
      });
      return;
    }

    // Mode 2: While hook is empty/swinging (not already blasting or carrying), throw parabolic dynamite
    if (hook.caughtOreId === null && hook.state !== 'blasting') {
      const slot = this.acquireThrownSlot();
      if (!slot) {
        return;
      }

      this.snapshot.dynamiteCount -= 1;

      const pose = input.leftHand.pose;
      const originX = pose.tracked ? pose.position.x : -0.36;
      const originY = pose.tracked ? pose.position.y : 1.26;
      const originZ = pose.tracked ? pose.position.z : -0.36;

      this.computeThrowVelocity(
        originX,
        originY,
        originZ,
        pose.forward,
        pose.linearVelocity,
        slot.velocity,
      );

      slot.id = this.nextProjectileId++;
      slot.active = true;
      slot.ageSec = 0;
      slot.position.x = originX;
      slot.position.y = originY;
      slot.position.z = originZ;

      this.bus.emit({
        type: 'dynamite_throw',
        origin: { x: originX, y: originY, z: originZ },
        velocity: {
          x: slot.velocity.x,
          y: slot.velocity.y,
          z: slot.velocity.z,
        },
      });
    }
  }

  private acquireThrownSlot(): MutableThrownDynamite | null {
    for (let i = 0; i < this.thrownPool.length; i++) {
      if (!this.thrownPool[i].active) {
        return this.thrownPool[i];
      }
    }
    return null;
  }

  /**
   * Computes parabolic launch velocity:
   * - If `linearVelocity` already carries explicit ballistic speed (>= 4.0 m/s, e.g. Desktop cursor aim
   *   or vigorous throw / unit test), uses it directly (capped for stability).
   * - Otherwise solves an accurate gravity-compensated arc along `forward` onto the 60° mine wall,
   *   blending subtle physical wrist motion for intuitive Quest 3S point-and-lob feel.
   */
  private computeThrowVelocity(
    ox: number,
    oy: number,
    oz: number,
    forward: Vec3,
    linearVelocity: Vec3,
    outVel: MutableVec3,
  ): void {
    const linSpeed = Math.hypot(linearVelocity.x, linearVelocity.y, linearVelocity.z);
    if (linSpeed >= 4.0) {
      const cap = 16.0;
      const scale = linSpeed > cap ? cap / linSpeed : 1;
      outVel.x = linearVelocity.x * scale;
      outVel.y = linearVelocity.y * scale;
      outVel.z = linearVelocity.z * scale;
      return;
    }

    const fwdLen = Math.hypot(forward.x, forward.y, forward.z);
    const fx = fwdLen > 1e-5 ? forward.x / fwdLen : 0;
    const fy = fwdLen > 1e-5 ? forward.y / fwdLen : -0.5;
    const fz = fwdLen > 1e-5 ? forward.z / fwdLen : -0.866;

    // Intersect ray (origin + d * forward) with 60° mine wall: (P - PIVOT_POS) · N = 0
    const relX = ox - PIVOT_POS.x;
    const relY = oy - PIVOT_POS.y;
    const relZ = oz - PIVOT_POS.z;
    const signedDist =
      relX * SLOPE_NORMAL.x + relY * SLOPE_NORMAL.y + relZ * SLOPE_NORMAL.z;
    const denom = fx * SLOPE_NORMAL.x + fy * SLOPE_NORMAL.y + fz * SLOPE_NORMAL.z;

    if (denom < -1e-4 && signedDist > 0.2) {
      const hitDist = clamp(-signedDist / denom, 2.0, 7.5);
      const tx = ox + fx * hitDist;
      const ty = oy + fy * hitDist;
      const tz = oz + fz * hitDist;

      const flightSec = clamp(
        hitDist / 9.2,
        0.32,
        Math.max(0.62, EXPLOSION_CONSTANTS.DEFAULT_THROW_FLIGHT_SEC),
      );
      outVel.x = (tx - ox) / flightSec + linearVelocity.x * 0.35;
      outVel.y =
        (ty - oy) / flightSec +
        0.5 * EXPLOSION_CONSTANTS.GRAVITY_MPS2 * flightSec +
        linearVelocity.y * 0.35;
      outVel.z = (tz - oz) / flightSec + linearVelocity.z * 0.35;
      return;
    }

    // Fallback arc if pointing parallel/away from wall
    outVel.x = fx * 7.5 + linearVelocity.x * 0.5;
    outVel.y = fy * 7.5 + 2.4 + linearVelocity.y * 0.5;
    outVel.z = fz * 7.5 + linearVelocity.z * 0.5;
  }

  private stepPatrollingMoles(dt: number): void {
    const ores = this.snapshot.ores;
    const caughtId = this.snapshot.hook.caughtOreId;

    for (let i = 0; i < ores.length; i++) {
      const ore = ores[i];
      if (
        ore.type !== 'mole' ||
        ore.collected ||
        ore.destroyed ||
        ore.id === caughtId ||
        ore.patrolSpeed === undefined ||
        ore.patrolBounds === undefined
      ) {
        continue;
      }

      const [minU, maxU] = ore.patrolBounds;
      ore.u += ore.patrolSpeed * dt;
      if (ore.u <= minU) {
        ore.u = minU;
        ore.patrolSpeed = Math.abs(ore.patrolSpeed);
      } else if (ore.u >= maxU) {
        ore.u = maxU;
        ore.patrolSpeed = -Math.abs(ore.patrolSpeed);
      }
    }
  }

  private stepHook(dt: number): void {
    const hook = this.snapshot.hook;
    switch (hook.state) {
      case 'swinging':
        this.stepHookSwinging(dt);
        break;
      case 'extending':
        this.stepHookExtending(dt);
        break;
      case 'retracting':
        this.stepHookRetracting(dt);
        break;
      case 'blasting':
        this.stepHookBlasting(dt);
        break;
    }
  }

  private stepHookSwinging(dt: number): void {
    const hook = this.snapshot.hook;
    this.swingPhase += HOOK_CONSTANTS.SWING_OMEGA_RAD_S * dt;
    if (this.swingPhase > Math.PI * 2) {
      this.swingPhase -= Math.PI * 2;
    }
    hook.angleRad = Math.sin(this.swingPhase) * HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD;
    hook.length = HOOK_CONSTANTS.REST_LENGTH_M;
    this.updateTipSlope();
  }

  private computeBoundaryLength(angleRad: number): number {
    const sinA = Math.sin(angleRad);
    const cosA = Math.cos(angleRad);
    let maxLen: number = HOOK_CONSTANTS.MAX_CABLE_LENGTH_M;

    if (cosA > 1e-6) {
      maxLen = Math.min(maxLen, WORK_AREA.vMax / cosA);
    }
    if (sinA > 1e-6) {
      maxLen = Math.min(maxLen, WORK_AREA.uMax / sinA);
    } else if (sinA < -1e-6) {
      maxLen = Math.min(maxLen, WORK_AREA.uMin / sinA);
    }
    return maxLen;
  }

  private stepHookExtending(dt: number): void {
    const hook = this.snapshot.hook;
    const prevLength = hook.length;
    const maxLen = this.computeBoundaryLength(hook.angleRad);
    const proposedLength = prevLength + HOOK_CONSTANTS.EXTEND_SPEED_MPS * dt;
    const clampedLength = Math.min(proposedLength, maxLen);

    const sinA = Math.sin(hook.angleRad);
    const cosA = Math.cos(hook.angleRad);
    const prevU = sinA * prevLength;
    const prevV = cosA * prevLength;
    const nextU = sinA * clampedLength;
    const nextV = cosA * clampedLength;

    const hit = this.findFirstOreHitAlongSegment(prevU, prevV, nextU, nextV);
    if (hit) {
      const hitLength = prevLength + hit.t * (clampedLength - prevLength);
      hook.length = Math.max(HOOK_CONSTANTS.REST_LENGTH_M, hitLength);
      this.updateTipSlope();

      const ore = hit.ore;
      const worldPos = slopeToWorld(ore.u, ore.v, ore.normalOffset);

      if (ore.type === 'tnt') {
        this.bus.emit({
          type: 'hook_hit',
          oreId: ore.id,
          oreType: 'tnt',
          weight: ore.weight,
          worldPos,
        });
        this.detonateTnt(ore);
        hook.caughtOreId = null;
        hook.state = 'retracting';
        this.retractStartLength = hook.length;
        return;
      }

      hook.caughtOreId = ore.id;
      hook.state = 'retracting';
      this.retractStartLength = hook.length;
      ore.normalOffset = STAGE_CONSTANTS.CAUGHT_ORE_NORMAL_OFFSET_M;

      this.bus.emit({
        type: 'hook_hit',
        oreId: ore.id,
        oreType: ore.type,
        weight: ore.weight,
        worldPos,
      });
      return;
    }

    // Check work-area boundary impact
    if (proposedLength >= maxLen) {
      hook.length = maxLen;
      this.updateTipSlope();
      hook.caughtOreId = null;
      hook.state = 'retracting';
      this.retractStartLength = maxLen;

      const boundaryWorld = slopeToWorld(
        hook.tipSlope.u,
        hook.tipSlope.v,
        STAGE_CONSTANTS.DEFAULT_ORE_NORMAL_OFFSET_M,
      );
      this.bus.emit({
        type: 'hook_hit',
        oreId: null,
        oreType: 'boundary',
        weight: 0,
        worldPos: boundaryWorld,
      });
      return;
    }

    hook.length = proposedLength;
    this.updateTipSlope();
  }

  private findFirstOreHitAlongSegment(
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): { ore: OreEntity; t: number } | null {
    const dx = bx - ax;
    const dy = by - ay;
    const a = dx * dx + dy * dy;
    const ores = this.snapshot.ores;
    const magnetBonus = this.snapshot.buffs.magnetCoil
      ? HOOK_CONSTANTS.MAGNET_COIL_BONUS_M
      : 0;

    let bestOre: OreEntity | null = null;
    let bestT = Number.POSITIVE_INFINITY;

    for (let i = 0; i < ores.length; i++) {
      const ore = ores[i];
      if (ore.collected || ore.destroyed) {
        continue;
      }

      const spec = ORE_SPECS[ore.type];
      const effectiveRadius =
        ore.radius +
        HOOK_CONSTANTS.CLAW_HIT_RADIUS_M +
        spec.latchForgivenessM +
        (isMetallicOre(ore.type) ? magnetBonus : 0);

      const fx = ax - ore.u;
      const fy = ay - ore.v;
      const rSq = effectiveRadius * effectiveRadius;
      const c = fx * fx + fy * fy - rSq;

      if (c <= 0) {
        if (0 < bestT) {
          bestT = 0;
          bestOre = ore;
        }
        continue;
      }

      if (a <= 1e-12) {
        continue;
      }

      const b = 2 * (fx * dx + fy * dy);
      const disc = b * b - 4 * a * c;
      if (disc < 0) {
        continue;
      }

      const t = (-b - Math.sqrt(disc)) / (2 * a);
      if (t >= 0 && t <= 1 && t < bestT) {
        bestT = t;
        bestOre = ore;
      }
    }

    return bestOre ? { ore: bestOre, t: bestT } : null;
  }

  private computeRetractSpeedMps(caughtOre: OreEntity | null): number {
    if (!caughtOre) {
      return HOOK_CONSTANTS.EMPTY_RETRACT_SPEED_MPS;
    }
    const base = ORE_SPECS[caughtOre.type].retractSpeedMps;
    if (this.snapshot.buffs.turboWinch || this.strengthBurstRemainingSec > 0) {
      return Math.min(
        HOOK_CONSTANTS.TURBO_RETRACT_CAP_MPS,
        base * HOOK_CONSTANTS.TURBO_RETRACT_MULTIPLIER,
      );
    }
    return base;
  }

  private stepHookRetracting(dt: number): void {
    const hook = this.snapshot.hook;
    let caughtOre = this.findOreById(hook.caughtOreId);
    if (caughtOre && (caughtOre.destroyed || caughtOre.collected)) {
      hook.caughtOreId = null;
      caughtOre = null;
    }

    const speed = this.computeRetractSpeedMps(caughtOre);
    hook.length = Math.max(HOOK_CONSTANTS.REST_LENGTH_M, hook.length - speed * dt);
    this.updateTipSlope();

    if (caughtOre) {
      caughtOre.u = hook.tipSlope.u;
      caughtOre.v = hook.tipSlope.v;
      caughtOre.normalOffset = STAGE_CONSTANTS.CAUGHT_ORE_NORMAL_OFFSET_M;
    }

    const span = Math.max(0.001, this.retractStartLength - HOOK_CONSTANTS.REST_LENGTH_M);
    const progress01 = clamp((this.retractStartLength - hook.length) / span, 0, 1);

    slopeToWorldInto(
      hook.tipSlope.u,
      hook.tipSlope.v,
      STAGE_CONSTANTS.CAUGHT_ORE_NORMAL_OFFSET_M,
      this.retractTickEvent.worldPos,
    );
    this.retractTickEvent.progress01 = progress01;
    this.retractTickEvent.speedMps = speed;
    this.retractTickEvent.loadWeight = caughtOre ? caughtOre.weight : 0;

    this.bus.emit(this.retractTickEvent as HookRetractTickEvent);

    if (hook.length <= HOOK_CONSTANTS.REST_LENGTH_M + 1e-6) {
      hook.length = HOOK_CONSTANTS.REST_LENGTH_M;
      this.updateTipSlope();

      if (caughtOre) {
        this.collectOre(caughtOre);
      }

      hook.caughtOreId = null;
      hook.state = 'swinging';
      this.syncSwingPhaseFromAngle(hook.angleRad);
    }
  }

  private syncSwingPhaseFromAngle(angleRad: number): void {
    const ratio = clamp(angleRad / HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD, -1, 1);
    const baseAngle = Math.asin(ratio);
    this.swingPhase = this.swingDirection >= 0 ? baseAngle : Math.PI - baseAngle;
  }

  private collectOre(ore: OreEntity): void {
    ore.collected = true;
    const worldPos = slopeToWorld(
      this.snapshot.hook.tipSlope.u,
      this.snapshot.hook.tipSlope.v,
      STAGE_CONSTANTS.CAUGHT_ORE_NORMAL_OFFSET_M,
    );

    let payout = ore.value;
    if (ore.type === 'diamond' && this.snapshot.buffs.diamondPolish) {
      payout = Math.round(payout * 1.5);
    } else if (ore.type === 'mystery_bag') {
      payout = this.resolveMysteryBag(worldPos);
    }

    this.snapshot.money += payout;

    this.bus.emit({
      type: 'ore_collected',
      oreId: ore.id,
      oreType: ore.type,
      value: payout,
      totalMoney: this.snapshot.money,
      worldPos,
    });
  }

  private resolveMysteryBag(worldPos: Vec3): number {
    const roll = this.rng();
    this.mysteryRewardSeq += 1;

    if (roll < 0.45) {
      const bonusGold = 180 + Math.floor(this.rng() * 5) * 65;
      this.lastMysteryReward = {
        seq: this.mysteryRewardSeq,
        kind: 'gold',
        amount: bonusGold,
        worldPos,
      };
      return bonusGold;
    }

    if (roll < 0.75) {
      this.snapshot.dynamiteCount += 1;
      this.lastMysteryReward = {
        seq: this.mysteryRewardSeq,
        kind: 'dynamite',
        amount: 1,
        worldPos,
      };
      return 60;
    }

    this.strengthBurstRemainingSec = Math.max(
      this.strengthBurstRemainingSec,
      EXPLOSION_CONSTANTS.STRENGTH_BURST_SEC,
    );
    this.lastMysteryReward = {
      seq: this.mysteryRewardSeq,
      kind: 'strength',
      amount: EXPLOSION_CONSTANTS.STRENGTH_BURST_SEC,
      worldPos,
    };
    return 80;
  }

  private stepHookBlasting(dt: number): void {
    const hook = this.snapshot.hook;
    const slide = this.slidingDynamite;

    if (!slide.active) {
      hook.caughtOreId = null;
      hook.state = 'retracting';
      return;
    }

    slide.progress01 = clamp(
      slide.progress01 + dt / EXPLOSION_CONSTANTS.SLIDE_DURATION_SEC,
      0,
      1,
    );

    slopeToWorldInto(
      hook.tipSlope.u,
      hook.tipSlope.v,
      STAGE_CONSTANTS.CAUGHT_ORE_NORMAL_OFFSET_M,
      this.tmpWorldA,
    );

    const p = slide.progress01;
    slide.worldPos.x = PIVOT_POS.x + (this.tmpWorldA.x - PIVOT_POS.x) * p;
    slide.worldPos.y = PIVOT_POS.y + (this.tmpWorldA.y - PIVOT_POS.y) * p;
    slide.worldPos.z = PIVOT_POS.z + (this.tmpWorldA.z - PIVOT_POS.z) * p;

    if (slide.progress01 >= 1) {
      const targetOre = this.findOreById(hook.caughtOreId);
      const blastU = hook.tipSlope.u;
      const blastV = hook.tipSlope.v;
      const blastWorld: Vec3 = {
        x: this.tmpWorldA.x,
        y: this.tmpWorldA.y,
        z: this.tmpWorldA.z,
      };

      const destroyedIds: string[] = [];
      if (targetOre && !targetOre.destroyed && !targetOre.collected) {
        targetOre.destroyed = true;
        destroyedIds.push(targetOre.id);
      }

      // Also shatter immediately adjacent rocks/moles and ignite nearby TNT
      this.applyBlastOnSlope(
        blastU,
        blastV,
        EXPLOSION_CONSTANTS.SLIDE_BLAST_RADIUS_M,
        destroyedIds,
      );

      this.bus.emit({
        type: 'explosion',
        source: 'dynamite',
        worldPos: blastWorld,
        radius: EXPLOSION_CONSTANTS.SLIDE_BLAST_RADIUS_M,
        destroyedOreIds: destroyedIds,
      });

      slide.active = false;
      slide.targetOreId = null;
      slide.progress01 = 0;

      // Immediately resume empty high-speed retraction
      hook.caughtOreId = null;
      hook.state = 'retracting';
      this.retractStartLength = hook.length;
    }
  }

  private stepThrownDynamites(dt: number): void {
    const ores = this.snapshot.ores;

    for (let i = 0; i < this.thrownPool.length; i++) {
      const proj = this.thrownPool[i];
      if (!proj.active) {
        continue;
      }

      proj.ageSec += dt;
      proj.velocity.y -= EXPLOSION_CONSTANTS.GRAVITY_MPS2 * dt;
      proj.position.x += proj.velocity.x * dt;
      proj.position.y += proj.velocity.y * dt;
      proj.position.z += proj.velocity.z * dt;

      // 1. Direct collision with any active ore in 3D space
      let hitOre: OreEntity | null = null;
      for (let j = 0; j < ores.length; j++) {
        const ore = ores[j];
        if (ore.collected || ore.destroyed) {
          continue;
        }
        slopeToWorldInto(ore.u, ore.v, ore.normalOffset, this.tmpWorldB);
        const dx = proj.position.x - this.tmpWorldB.x;
        const dy = proj.position.y - this.tmpWorldB.y;
        const dz = proj.position.z - this.tmpWorldB.z;
        const hitR = ore.radius + EXPLOSION_CONSTANTS.PROJECTILE_ORE_HIT_PAD_M;
        if (dx * dx + dy * dy + dz * dz <= hitR * hitR) {
          hitOre = ore;
          break;
        }
      }

      if (hitOre) {
        proj.active = false;
        this.detonateThrownDynamite(hitOre.u, hitOre.v, {
          x: proj.position.x,
          y: proj.position.y,
          z: proj.position.z,
        });
        continue;
      }

      // 2. Impact with the 60° player-facing mine wall plane (n <= threshold)
      const slopePos = worldToSlope(proj.position);
      if (slopePos.n <= EXPLOSION_CONSTANTS.PROJECTILE_WALL_HIT_N_M) {
        proj.active = false;
        const clampedWorld = slopeToWorld(
          slopePos.u,
          slopePos.v,
          STAGE_CONSTANTS.DEFAULT_ORE_NORMAL_OFFSET_M,
        );
        this.detonateThrownDynamite(slopePos.u, slopePos.v, clampedWorld);
        continue;
      }

      // 3. Despawn stray throws that fall out of pit
      if (
        proj.ageSec >= EXPLOSION_CONSTANTS.PROJECTILE_MAX_AGE_SEC ||
        proj.position.y < -6.0
      ) {
        proj.active = false;
      }
    }
  }

  private detonateThrownDynamite(u: number, v: number, worldPos: Vec3): void {
    const destroyedIds: string[] = [];
    this.applyBlastOnSlope(
      u,
      v,
      EXPLOSION_CONSTANTS.THROW_BLAST_RADIUS_M,
      destroyedIds,
    );

    this.bus.emit({
      type: 'explosion',
      source: 'dynamite',
      worldPos,
      radius: EXPLOSION_CONSTANTS.THROW_BLAST_RADIUS_M,
      destroyedOreIds: destroyedIds,
    });
  }

  private detonateTnt(tntOre: OreEntity): void {
    if (tntOre.destroyed || tntOre.collected) {
      return;
    }

    tntOre.destroyed = true;
    const worldPos = slopeToWorld(tntOre.u, tntOre.v, tntOre.normalOffset);
    const destroyedIds: string[] = [tntOre.id];

    this.applyBlastOnSlope(
      tntOre.u,
      tntOre.v,
      EXPLOSION_CONSTANTS.TNT_BLAST_RADIUS_M,
      destroyedIds,
    );

    // 50ms impact hit-stop freeze for crisp visceral explosion punch
    this.hitStopRemainingSec = Math.max(
      this.hitStopRemainingSec,
      EXPLOSION_CONSTANTS.TNT_HIT_STOP_SEC,
    );

    this.bus.emit({
      type: 'explosion',
      source: 'tnt',
      worldPos,
      radius: EXPLOSION_CONSTANTS.TNT_BLAST_RADIUS_M,
      destroyedOreIds: destroyedIds,
    });
  }

  /**
   * Applies blast damage on the 60° slope plane:
   * - Shatters rocks (`rock_small`, `rock_large`) and `mole` within radius
   * - Preserves gold (`gold_*`), `diamond`, and `mystery_bag`
   * - Queues any nearby `tnt` barrels for chain explosion!
   */
  private applyBlastOnSlope(
    centerU: number,
    centerV: number,
    radius: number,
    destroyedIdsOut: string[],
  ): void {
    const ores = this.snapshot.ores;
    for (let i = 0; i < ores.length; i++) {
      const ore = ores[i];
      if (ore.collected || ore.destroyed) {
        continue;
      }

      const du = ore.u - centerU;
      const dv = ore.v - centerV;
      const reach = radius + ore.radius;
      if (du * du + dv * dv > reach * reach) {
        continue;
      }

      if (ore.type === 'tnt') {
        this.queueChainTnt(ore.id, EXPLOSION_CONSTANTS.TNT_CHAIN_DELAY_SEC);
        continue;
      }

      if (!ORE_SPECS[ore.type].blastProtected) {
        ore.destroyed = true;
        destroyedIdsOut.push(ore.id);
        if (this.snapshot.hook.caughtOreId === ore.id) {
          this.snapshot.hook.caughtOreId = null;
        }
      }
    }
  }

  private queueChainTnt(oreId: string, delaySec: number): void {
    for (let i = 0; i < this.pendingChainTnts.length; i++) {
      if (this.pendingChainTnts[i].oreId === oreId) {
        return;
      }
    }
    this.pendingChainTnts.push({ oreId, delaySec });
  }

  private stepPendingChainTnts(dt: number): void {
    if (this.pendingChainTnts.length === 0) {
      return;
    }

    for (let i = this.pendingChainTnts.length - 1; i >= 0; i--) {
      const entry = this.pendingChainTnts[i];
      entry.delaySec -= dt;
      if (entry.delaySec <= 0) {
        this.pendingChainTnts.splice(i, 1);
        const tntOre = this.findOreById(entry.oreId);
        if (tntOre && !tntOre.destroyed && !tntOre.collected) {
          this.detonateTnt(tntOre);
          // Break once a hit-stop triggers so subsequent chains pop crisply after freeze
          if (this.hitStopRemainingSec > 0) {
            break;
          }
        }
      }
    }
  }

  private hasRemainingValuables(): boolean {
    const ores = this.snapshot.ores;
    for (let i = 0; i < ores.length; i++) {
      const ore = ores[i];
      if (!ore.collected && !ore.destroyed && isValuableTarget(ore.type)) {
        return true;
      }
    }
    return false;
  }

  private evaluateStageCompletion(): void {
    const timeUp = this.snapshot.timeRemainingSec <= 0;
    const allValuablesCleared =
      this.levelHadValuables &&
      !this.hasRemainingValuables() &&
      this.snapshot.hook.state === 'swinging' &&
      this.pendingChainTnts.length === 0;

    if (!timeUp && !allValuablesCleared) {
      return;
    }

    const cleared = this.snapshot.money >= this.snapshot.targetMoney;
    this.stageEndWasClear = cleared;
    this.stageEndDelaySec = STAGE_CONSTANTS.AUTO_NEXT_STAGE_DELAY_SEC;

    if (cleared) {
      this.snapshot.phase = 'level_transition';
      this.bus.emit({
        type: 'level_clear',
        level: this.snapshot.level,
        money: this.snapshot.money,
        targetMoney: this.snapshot.targetMoney,
      });
    } else {
      this.snapshot.phase = 'game_over';
      this.bus.emit({
        type: 'level_fail',
        level: this.snapshot.level,
        money: this.snapshot.money,
        targetMoney: this.snapshot.targetMoney,
      });
    }
  }
}
