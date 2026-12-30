import { describe, expect, it } from 'vitest';
import {
  PIVOT_POS,
  TypedEventBus,
  WORK_AREA,
  isInWorkArea,
  slopeToWorld,
  type ExplosionEvent,
  type GameEvent,
  type HookHitEvent,
  type IInputFrame,
  type LevelConfig,
  type OreEntity,
  type OreType,
} from '../types';
import {
  EXPLOSION_CONSTANTS,
  GameEngine,
  HOOK_CONSTANTS,
  ORE_SPECS,
  generatePlaytestLevel,
} from './index';

function makeInput(
  deltaSec: number,
  overrides: {
    fireHook?: boolean;
    useDynamite?: boolean;
    togglePassthrough?: boolean;
    leftPos?: { x: number; y: number; z: number };
    leftForward?: { x: number; y: number; z: number };
    leftVel?: { x: number; y: number; z: number };
  } = {},
): IInputFrame {
  return {
    mode: 'desktop',
    timestampSec: 0,
    deltaSec,
    head: {
      tracked: true,
      position: { x: 0, y: 1.6, z: 0 },
      orientation: { x: 0, y: 0, z: 0, w: 1 },
      forward: { x: 0, y: -0.5, z: -0.866 },
      linearVelocity: { x: 0, y: 0, z: 0 },
    },
    leftHand: {
      pose: {
        tracked: true,
        position: overrides.leftPos ?? { x: -0.35, y: 1.25, z: -0.35 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        forward: overrides.leftForward ?? { x: 0, y: -0.45, z: -0.893 },
        linearVelocity: overrides.leftVel ?? { x: 0, y: 0, z: 0 },
      },
      trigger: {
        value: overrides.useDynamite ? 1 : 0,
        pressed: Boolean(overrides.useDynamite),
        justPressed: Boolean(overrides.useDynamite),
        justReleased: false,
      },
      grip: { value: 0, pressed: false, justPressed: false, justReleased: false },
    },
    rightHand: {
      pose: {
        tracked: true,
        position: { x: 0.35, y: 1.2, z: -0.35 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        forward: { x: 0, y: -0.45, z: -0.893 },
        linearVelocity: { x: 0, y: 0, z: 0 },
      },
      trigger: {
        value: overrides.fireHook ? 1 : 0,
        pressed: Boolean(overrides.fireHook),
        justPressed: Boolean(overrides.fireHook),
        justReleased: false,
      },
      grip: { value: 0, pressed: false, justPressed: false, justReleased: false },
    },
    actions: {
      fireHook: Boolean(overrides.fireHook),
      useDynamite: Boolean(overrides.useDynamite),
      togglePassthrough: Boolean(overrides.togglePassthrough),
    },
  };
}

function makeOre(
  id: string,
  type: OreType,
  u: number,
  v: number,
  extra: Partial<Pick<OreEntity, 'patrolSpeed' | 'patrolBounds'>> = {},
): OreEntity {
  const spec = ORE_SPECS[type];
  return {
    id,
    type,
    u,
    v,
    normalOffset: 0.04,
    radius: spec.radius,
    weight: spec.weight,
    value: spec.value,
    patrolSpeed: extra.patrolSpeed,
    patrolBounds: extra.patrolBounds,
    collected: false,
    destroyed: false,
    visualSeed: 1,
  };
}

function makeLevel(ores: OreEntity[], targetMoney = 500, durationSec = 60): LevelConfig {
  return {
    level: 1,
    targetMoney,
    durationSec,
    seed: 42,
    ores,
  };
}

describe('GameEngine pure simulation (src/core/)', () => {
  it('swings smoothly across ±62° at 0.45m rest length with soft endpoint deceleration', () => {
    const engine = new GameEngine({
      initialLevel: makeLevel([]),
      initialSwingPhase: 0,
    });

    let maxAngle = -Infinity;
    let minAngle = Infinity;
    let centerSpeed = 0;
    let endpointSpeed = Infinity;

    const dt = 0.01;
    let prevAngle = engine.getHookSnapshot().angleRad;
    const totalSteps = Math.ceil((Math.PI * 2) / (HOOK_CONSTANTS.SWING_OMEGA_RAD_S * dt)) + 20;

    for (let i = 0; i < totalSteps; i++) {
      engine.step(makeInput(dt));
      const hook = engine.getHookSnapshot();
      expect(hook.state).toBe('swinging');
      expect(hook.length).toBeCloseTo(HOOK_CONSTANTS.REST_LENGTH_M, 6);

      const angularSpeed = Math.abs(hook.angleRad - prevAngle) / dt;
      if (Math.abs(hook.angleRad) < 0.05) {
        centerSpeed = Math.max(centerSpeed, angularSpeed);
      }
      if (Math.abs(hook.angleRad) > HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD - 0.02) {
        endpointSpeed = Math.min(endpointSpeed, angularSpeed);
      }

      maxAngle = Math.max(maxAngle, hook.angleRad);
      minAngle = Math.min(minAngle, hook.angleRad);
      prevAngle = hook.angleRad;
    }

    expect(maxAngle).toBeCloseTo(HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD, 2);
    expect(minAngle).toBeCloseTo(-HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD, 2);
    expect(maxAngle).toBeLessThanOrEqual(HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD + 1e-6);
    expect(minAngle).toBeGreaterThanOrEqual(-HOOK_CONSTANTS.MAX_SWING_ANGLE_RAD - 1e-6);
    // Mid-sweep should move much faster than endpoint turnaround
    expect(centerSpeed).toBeGreaterThan(endpointSpeed * 4);
  });

  it('fires along locked angle, hits WORK_AREA boundary when empty, and retracts rapidly', () => {
    const bus = new TypedEventBus();
    const events: GameEvent[] = [];
    bus.on('hook_fire', (e) => events.push(e));
    bus.on('hook_hit', (e) => events.push(e));

    const engine = new GameEngine({
      bus,
      initialLevel: makeLevel([]),
      initialSwingPhase: 0, // angle = 0 straight down-slope +D
    });

    engine.step(makeInput(0.016, { fireHook: true }));
    expect(engine.getHookSnapshot().state).toBe('extending');
    expect(events[0]?.type).toBe('hook_fire');

    // Advance until boundary hit at v = WORK_AREA.vMax (4.0m)
    let hitBoundary = false;
    let extendTime = 0;
    for (let i = 0; i < 120; i++) {
      engine.step(makeInput(0.016));
      extendTime += 0.016;
      if (engine.getHookSnapshot().state === 'retracting') {
        hitBoundary = true;
        break;
      }
    }

    expect(hitBoundary).toBe(true);
    expect(extendTime).toBeGreaterThan(0.5);
    expect(extendTime).toBeLessThan(0.85);
    expect(engine.getHookSnapshot().tipSlope.v).toBeCloseTo(WORK_AREA.vMax, 3);

    const hitEvt = events.find((e): e is HookHitEvent => e.type === 'hook_hit');
    expect(hitEvt).toBeDefined();
    expect(hitEvt?.oreType).toBe('boundary');
    expect(hitEvt?.oreId).toBeNull();
    expect(hitEvt?.weight).toBe(0);

    // Measure empty fast retraction back to rest length (~6.2 m/s -> ~0.57s for 3.55m)
    let retractTicks = 0;
    let sawZeroLoad = true;
    bus.on('hook_retract_tick', (tick) => {
      retractTicks++;
      if (tick.loadWeight !== 0) {
        sawZeroLoad = false;
      }
    });

    let retractTime = 0;
    for (let i = 0; i < 100; i++) {
      engine.step(makeInput(0.016));
      retractTime += 0.016;
      if (engine.getHookSnapshot().state === 'swinging') {
        break;
      }
    }

    expect(engine.getHookSnapshot().state).toBe('swinging');
    expect(retractTicks).toBeGreaterThan(10);
    expect(sawZeroLoad).toBe(true);
    expect(retractTime).toBeGreaterThan(0.48);
    expect(retractTime).toBeLessThan(0.72);
  });

  it('applies +0.06m forgiving catch radius for gold/diamond and shows distinct weight retraction speeds', () => {
    const measureRetractSpeed = (oreType: OreType, uOffset = 0): {
      caught: boolean;
      speedMps: number;
      collectedValue: number;
      maxLoadWeight: number;
    } => {
      const bus = new TypedEventBus();
      const ore = makeOre('target-1', oreType, uOffset, 2.2);
      const engine = new GameEngine({
        bus,
        initialLevel: makeLevel([ore], 9999),
        initialSwingPhase: 0,
      });

      let observedSpeed = 0;
      let maxLoadWeight = 0;
      let collectedValue = 0;
      bus.on('hook_retract_tick', (tick) => {
        observedSpeed = tick.speedMps;
        maxLoadWeight = Math.max(maxLoadWeight, tick.loadWeight);
      });
      bus.on('ore_collected', (evt) => {
        collectedValue = evt.value;
      });

      engine.step(makeInput(0.016, { fireHook: true }));

      let caught = false;
      for (let i = 0; i < 400; i++) {
        engine.step(makeInput(0.016));
        if (engine.getHookSnapshot().caughtOreId === 'target-1') {
          caught = true;
        }
        if (engine.getHookSnapshot().state === 'swinging') {
          break;
        }
      }

      return { caught, speedMps: observedSpeed, collectedValue, maxLoadWeight };
    };

    // Diamond has radius 0.11 + claw 0.04 + forgiveness 0.06 = 0.21m -> offset 0.18m still catches!
    const diamondForgiving = measureRetractSpeed('diamond', 0.18);
    expect(diamondForgiving.caught).toBe(true);
    expect(diamondForgiving.collectedValue).toBe(600);
    expect(diamondForgiving.speedMps).toBeCloseTo(ORE_SPECS.diamond.retractSpeedMps, 2);

    const smallGold = measureRetractSpeed('gold_small');
    const medGold = measureRetractSpeed('gold_medium');
    const largeGold = measureRetractSpeed('gold_large');
    const largeRock = measureRetractSpeed('rock_large');

    expect(smallGold.caught && medGold.caught && largeGold.caught && largeRock.caught).toBe(true);
    expect(smallGold.collectedValue).toBe(100);
    expect(medGold.collectedValue).toBe(250);
    expect(largeGold.collectedValue).toBe(500);

    // Clear weight-differentiated speed hierarchy
    expect(diamondForgiving.speedMps).toBeGreaterThan(smallGold.speedMps);
    expect(smallGold.speedMps).toBeGreaterThan(medGold.speedMps);
    expect(medGold.speedMps).toBeGreaterThan(largeGold.speedMps);
    expect(largeGold.speedMps).toBeGreaterThan(largeRock.speedMps);
    expect(largeRock.speedMps).toBeCloseTo(0.95, 2);
    expect(largeRock.maxLoadWeight).toBeGreaterThan(smallGold.maxLoadWeight);
  });

  it('slides dynamite down cable on heavy latched rock in ~0.22s, shatters it, and retracts empty at full speed', () => {
    const bus = new TypedEventBus();
    let slideCount = 0;
    const explosions: ExplosionEvent[] = [];
    const tickSpeedsAfterBlast: number[] = [];

    bus.on('dynamite_slide', () => {
      slideCount++;
    });
    bus.on('explosion', (e) => {
      explosions.push(e);
    });

    const rock = makeOre('heavy-rock', 'rock_large', 0, 2.5);
    const engine = new GameEngine({
      bus,
      initialLevel: makeLevel([rock]),
      initialDynamiteCount: 3,
      initialSwingPhase: 0,
    });

    // Fire hook straight into heavy rock
    engine.step(makeInput(0.016, { fireHook: true }));
    for (let i = 0; i < 80; i++) {
      engine.step(makeInput(0.016));
      if (engine.getHookSnapshot().caughtOreId === 'heavy-rock') {
        break;
      }
    }
    expect(engine.getHookSnapshot().state).toBe('retracting');
    expect(engine.getHookSnapshot().caughtOreId).toBe('heavy-rock');

    // Trigger left-hand dynamite while hauling heavy rock -> enters blasting state
    engine.step(makeInput(0.016, { useDynamite: true }));
    expect(engine.getHookSnapshot().state).toBe('blasting');
    expect(engine.getSnapshot().dynamiteCount).toBe(2);
    expect(engine.getSlidingDynamite().active).toBe(true);
    expect(slideCount).toBe(1);

    bus.on('hook_retract_tick', (tick) => {
      if (explosions.length > 0) {
        tickSpeedsAfterBlast.push(tick.speedMps);
      }
    });

    // Step through 0.22s slide duration
    for (let i = 0; i < 20; i++) {
      engine.step(makeInput(0.016));
      if (explosions.length > 0) {
        break;
      }
    }

    expect(explosions).toHaveLength(1);
    expect(explosions[0].source).toBe('dynamite');
    expect(explosions[0].destroyedOreIds).toContain('heavy-rock');
    expect(engine.getSnapshot().ores[0].destroyed).toBe(true);
    expect(engine.getHookSnapshot().caughtOreId).toBeNull();
    expect(engine.getHookSnapshot().state).toBe('retracting');

    // Next retract tick should be full empty speed (6.2 m/s)
    engine.step(makeInput(0.016));
    expect(tickSpeedsAfterBlast[0]).toBeCloseTo(HOOK_CONSTANTS.EMPTY_RETRACT_SPEED_MPS, 2);
  });

  it('throws parabolic dynamite while swinging, blasts rocks/moles & ignites TNT while preserving gold & diamonds', () => {
    const bus = new TypedEventBus();
    let throwCount = 0;
    const explosions: ExplosionEvent[] = [];
    bus.on('dynamite_throw', () => {
      throwCount++;
    });
    bus.on('explosion', (e) => {
      explosions.push(e);
    });

    const rock = makeOre('rock-near', 'rock_large', 0.1, 2.2);
    const mole = makeOre('mole-near', 'mole', -0.25, 2.35, {
      patrolSpeed: 0.2,
      patrolBounds: [-0.8, 0.8],
    });
    const tnt = makeOre('tnt-near', 'tnt', 0.65, 2.3);
    const chainTnt = makeOre('tnt-chain', 'tnt', 1.45, 2.55);
    const chainRock = makeOre('rock-chain', 'rock_small', 2.0, 2.75);
    const gold = makeOre('gold-safe', 'gold_large', 0.2, 2.55);
    const diamond = makeOre('diamond-safe', 'diamond', 1.15, 2.45);

    const engine = new GameEngine({
      bus,
      initialLevel: makeLevel([rock, mole, tnt, chainTnt, chainRock, gold, diamond]),
      initialDynamiteCount: 5,
    });

    // Aim left hand straight at slope (0.1, 2.2)
    const targetWorld = slopeToWorld(0.1, 2.2, 0);
    const origin = { x: -0.35, y: 1.25, z: -0.35 };
    const dx = targetWorld.x - origin.x;
    const dy = targetWorld.y - origin.y;
    const dz = targetWorld.z - origin.z;
    const len = Math.hypot(dx, dy, dz);

    engine.step(
      makeInput(0.016, {
        useDynamite: true,
        leftPos: origin,
        leftForward: { x: dx / len, y: dy / len, z: dz / len },
      }),
    );

    expect(throwCount).toBe(1);
    expect(engine.getSnapshot().dynamiteCount).toBe(4);
    expect(engine.getThrownDynamites().some((p) => p.active)).toBe(true);

    // Step simulation until parabolic impact + TNT chain reactions complete
    let sawHitStop = false;
    for (let i = 0; i < 120; i++) {
      engine.step(makeInput(0.016));
      if (engine.getHitStopRemainingSec() > 0) {
        sawHitStop = true;
      }
    }

    // Should have dynamite blast + 2 chained TNT explosions + 50ms hit-stop!
    expect(sawHitStop).toBe(true);
    expect(explosions.some((e) => e.source === 'dynamite')).toBe(true);
    expect(explosions.filter((e) => e.source === 'tnt')).toHaveLength(2);

    const oresById = new Map(engine.getSnapshot().ores.map((o) => [o.id, o]));
    expect(oresById.get('rock-near')?.destroyed).toBe(true);
    expect(oresById.get('mole-near')?.destroyed).toBe(true);
    expect(oresById.get('tnt-near')?.destroyed).toBe(true);
    expect(oresById.get('tnt-chain')?.destroyed).toBe(true);
    expect(oresById.get('rock-chain')?.destroyed).toBe(true);

    // Critical invariant: Gold & Diamonds MUST NOT be destroyed by explosions!
    expect(oresById.get('gold-safe')?.destroyed).toBe(false);
    expect(oresById.get('diamond-safe')?.destroyed).toBe(false);
  });

  it('triggers 50ms hit-stop and immediate empty retraction when hook directly hits TNT', () => {
    const bus = new TypedEventBus();
    const hitEvents: HookHitEvent[] = [];
    const explosions: ExplosionEvent[] = [];
    bus.on('hook_hit', (e) => hitEvents.push(e));
    bus.on('explosion', (e) => explosions.push(e));

    const tnt = makeOre('tnt-direct', 'tnt', 0, 2.0);
    const rock = makeOre('rock-beside', 'rock_large', 0.8, 2.1);
    const diamond = makeOre('diamond-beside', 'diamond', -0.6, 2.0);

    const engine = new GameEngine({
      bus,
      initialLevel: makeLevel([tnt, rock, diamond]),
      initialSwingPhase: 0,
    });

    engine.step(makeInput(0.016, { fireHook: true }));
    for (let i = 0; i < 60; i++) {
      engine.step(makeInput(0.016));
      if (explosions.length > 0) {
        break;
      }
    }

    expect(hitEvents[0]?.oreType).toBe('tnt');
    expect(explosions).toHaveLength(1);
    expect(explosions[0].source).toBe('tnt');
    expect(engine.getHitStopRemainingSec()).toBeCloseTo(
      EXPLOSION_CONSTANTS.TNT_HIT_STOP_SEC,
      4,
    );
    expect(engine.getHookSnapshot().state).toBe('retracting');
    expect(engine.getHookSnapshot().caughtOreId).toBeNull();

    const byId = new Map(engine.getSnapshot().ores.map((o) => [o.id, o]));
    expect(byId.get('tnt-direct')?.destroyed).toBe(true);
    expect(byId.get('rock-beside')?.destroyed).toBe(true);
    expect(byId.get('diamond-beside')?.destroyed).toBe(false);
  });

  it('patrols moles horizontally along u within bounds and resolves mystery bags', () => {
    const mole = makeOre('m1', 'mole', 0, 2.0, {
      patrolSpeed: 1.0,
      patrolBounds: [-0.5, 0.5],
    });
    const bag = makeOre('bag1', 'mystery_bag', 0, 1.4);

    const engine = new GameEngine({
      initialLevel: makeLevel([mole, bag], 9999),
      initialSwingPhase: 0,
      initialDynamiteCount: 5,
    });

    // Advance mole past upper bound -> should bounce and reverse direction
    for (let i = 0; i < 45; i++) {
      engine.step(makeInput(0.02));
    }
    const updatedMole = engine.getSnapshot().ores.find((o) => o.id === 'm1')!;
    expect(updatedMole.u).toBeGreaterThanOrEqual(-0.5);
    expect(updatedMole.u).toBeLessThanOrEqual(0.5);
    expect(updatedMole.patrolSpeed).toBeLessThan(0);

    // Collect mystery bag on straight-down shot (reset phase to 0 via loadLevel)
    engine.loadLevel(makeLevel([makeOre('bag1', 'mystery_bag', 0, 1.4)], 9999), {
      initialSwingPhase: 0,
    });
    engine.step(makeInput(0.016, { fireHook: true }));
    for (let i = 0; i < 120; i++) {
      engine.step(makeInput(0.016));
      if (engine.getSnapshot().ores[0].collected) {
        break;
      }
    }

    expect(engine.getSnapshot().ores[0].collected).toBe(true);
    expect(engine.getSnapshot().money).toBeGreaterThan(0);
    expect(engine.getLastMysteryReward()).not.toBeNull();
  });

  it('generates valid non-overlapping playtest stages strictly inside WORK_AREA and restarts cleanly', () => {
    for (const stage of [1, 2, 3, 4]) {
      const cfg = generatePlaytestLevel(stage);
      expect(cfg.level).toBe(stage);
      expect(cfg.ores.length).toBeGreaterThanOrEqual(15);

      // Every ore lies inside WORK_AREA and contains key archetypes
      for (const ore of cfg.ores) {
        expect(isInWorkArea(ore.u, ore.v)).toBe(true);
      }
      const types = new Set(cfg.ores.map((o) => o.type));
      expect(types.has('gold_large')).toBe(true);
      expect(types.has('diamond')).toBe(true);
      expect(types.has('tnt')).toBe(true);
      expect(types.has('mole')).toBe(true);
      expect(types.has('mystery_bag')).toBe(true);

      // Non-overlapping placement check
      for (let i = 0; i < cfg.ores.length; i++) {
        for (let j = i + 1; j < cfg.ores.length; j++) {
          const a = cfg.ores[i];
          const b = cfg.ores[j];
          const dist = Math.hypot(a.u - b.u, a.v - b.v);
          expect(dist).toBeGreaterThanOrEqual(a.radius + b.radius - 0.01);
        }
      }
    }

    // Verify seamless restart refills dynamite and advances stage
    const engine = new GameEngine({ initialDynamiteCount: 1 });
    engine.restartNextPlaytestStage();
    expect(engine.getSnapshot().level).toBe(2);
    expect(engine.getSnapshot().dynamiteCount).toBeGreaterThanOrEqual(
      EXPLOSION_CONSTANTS.INITIAL_DYNAMITE_COUNT,
    );
    expect(engine.getHookSnapshot().state).toBe('swinging');
    expect(PIVOT_POS.z).toBe(-4.6);
  });

  it('resumes pendulum swing seamlessly from locked launch angle without teleporting and emits level_clear/level_fail', () => {
    const bus = new TypedEventBus();
    let clears = 0;
    let fails = 0;
    bus.on('level_clear', () => {
      clears++;
    });
    bus.on('level_fail', () => {
      fails++;
    });

    const engine = new GameEngine({
      bus,
      initialLevel: makeLevel([makeOre('g1', 'gold_small', 0, 1.2)], 100, 10),
      initialSwingPhase: 0.45,
      autoAdvanceOnEnd: false,
    });

    const angleBeforeFire = engine.getHookSnapshot().angleRad;
    engine.step(makeInput(0.016, { fireHook: true, togglePassthrough: true }));
    expect(engine.getSnapshot().passthroughMode).toBe(true);
    expect(engine.getHookSnapshot().state).toBe('extending');

    // Run until boundary rebound and back to swinging
    for (let i = 0; i < 200; i++) {
      engine.step(makeInput(0.016));
      if (engine.getHookSnapshot().state === 'swinging') {
        break;
      }
    }
    expect(engine.getHookSnapshot().state).toBe('swinging');
    // Angle immediately on returning to swing should match the fired angle smoothly
    expect(engine.getHookSnapshot().angleRad).toBeCloseTo(angleBeforeFire, 2);

    // Exhaust timer with money < target -> emits level_fail
    for (let i = 0; i < 150; i++) {
      engine.step(makeInput(0.1));
    }
    expect(fails).toBe(1);
    expect(engine.getSnapshot().phase).toBe('game_over');

    // Reload a 1-gold level with target 100 at angle 0 -> collect & verify level_clear
    engine.loadLevel(makeLevel([makeOre('g2', 'gold_small', 0, 1.2)], 100, 30), {
      initialSwingPhase: 0,
    });
    engine.step(makeInput(0.016, { fireHook: true }));
    for (let i = 0; i < 120; i++) {
      engine.step(makeInput(0.016));
      if (clears > 0) {
        break;
      }
    }
    expect(clears).toBe(1);
    expect(engine.getSnapshot().phase).toBe('level_transition');
  });
});

