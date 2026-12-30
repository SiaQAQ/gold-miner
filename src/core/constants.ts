import type { OreType } from '../types';

/** Core pendulum & grapple physics constants (1 unit = 1 meter, seconds). */
export const HOOK_CONSTANTS = Object.freeze({
  /** Suspended cable length while swinging (meters). */
  REST_LENGTH_M: 0.45,
  /** Maximum classic pendulum swing amplitude from center (degrees). */
  MAX_SWING_ANGLE_DEG: 62,
  /** Maximum classic pendulum swing amplitude from center (radians). */
  MAX_SWING_ANGLE_RAD: (62 * Math.PI) / 180,
  /** Harmonic pendulum angular frequency (rad/s) -> ~4.33s full cycle, ~2.17s sweep. */
  SWING_OMEGA_RAD_S: 1.45,
  /** Grapple extension speed down the 60° mine wall (m/s). */
  EXTEND_SPEED_MPS: 5.5,
  /** Empty hook fast retraction speed (m/s). */
  EMPTY_RETRACT_SPEED_MPS: 6.2,
  /** Safety ceiling for cable length beyond WORK_AREA corners (meters). */
  MAX_CABLE_LENGTH_M: 5.0,
  /** Base physical claw catch radius (meters). */
  CLAW_HIT_RADIUS_M: 0.04,
  /** Extra catch forgiveness granted to valuable gold & diamond targets (meters). */
  VALUABLE_FORGIVENESS_M: 0.06,
  /** Extra catch radius when the `magnet_coil` buff is active (meters). */
  MAGNET_COIL_BONUS_M: 0.08,
  /** Speed multiplier when `turbo_winch` or mystery strength burst is active. */
  TURBO_RETRACT_MULTIPLIER: 1.85,
  /** Maximum boosted retraction speed when carrying an ore (m/s). */
  TURBO_RETRACT_CAP_MPS: 5.8,
});

/** Dynamite slide, ballistic throw, and TNT chain-explosion constants. */
export const EXPLOSION_CONSTANTS = Object.freeze({
  /** Starting dynamite sticks per playtest session. */
  INITIAL_DYNAMITE_COUNT: 5,
  /** Cable-slide travel time from pivot to latched claw (seconds). */
  SLIDE_DURATION_SEC: 0.22,
  /** Blast radius for cable-slide dynamite around latched ore (meters). */
  SLIDE_BLAST_RADIUS_M: 0.65,
  /** Blast radius for thrown parabolic dynamite on the 60° wall (meters). */
  THROW_BLAST_RADIUS_M: 1.1,
  /** Blast radius for TNT barrel detonations on the 60° wall (meters). */
  TNT_BLAST_RADIUS_M: 1.48,
  /** Hit-stop freeze duration triggered by TNT explosions (seconds = 50ms). */
  TNT_HIT_STOP_SEC: 0.05,
  /** Brief stagger between chained TNT barrels for dramatic pop-pop-pop rhythm (seconds). */
  TNT_CHAIN_DELAY_SEC: 0.075,
  /** Downward world-space gravity for thrown dynamite arcs (m/s²). */
  GRAVITY_MPS2: 9.81,
  /** Default parabolic lob flight time when pointing and triggering without fast arm swing (seconds). */
  DEFAULT_THROW_FLIGHT_SEC: 0.46,
  /** Maximum projectile lifetime before auto-despawn on miss (seconds). */
  PROJECTILE_MAX_AGE_SEC: 2.6,
  /** Direct 3D impact tolerance when thrown dynamite hits an ore in flight (meters). */
  PROJECTILE_ORE_HIT_PAD_M: 0.14,
  /** Normal-distance threshold from the 60° mine wall triggering detonation (meters). */
  PROJECTILE_WALL_HIT_N_M: 0.05,
  /** Duration of temporary turbo-pull strength burst awarded by mystery bags (seconds). */
  STRENGTH_BURST_SEC: 10,
});

/** Per-archetype physical and economic properties. */
export interface OreSpec {
  readonly radius: number;
  readonly weight: number;
  readonly value: number;
  readonly retractSpeedMps: number;
  /** Extra latch forgiveness in meters applied during hook extension. */
  readonly latchForgivenessM: number;
  /** True if surviving explosions (gold, diamonds, mystery bags are preserved). */
  readonly blastProtected: boolean;
}

export const ORE_SPECS: Readonly<Record<OreType, OreSpec>> = Object.freeze({
  gold_small: {
    radius: 0.14,
    weight: 1.2,
    value: 100,
    retractSpeedMps: 4.8,
    latchForgivenessM: HOOK_CONSTANTS.VALUABLE_FORGIVENESS_M,
    blastProtected: true,
  },
  gold_medium: {
    radius: 0.22,
    weight: 3.0,
    value: 250,
    retractSpeedMps: 2.4,
    latchForgivenessM: HOOK_CONSTANTS.VALUABLE_FORGIVENESS_M,
    blastProtected: true,
  },
  gold_large: {
    radius: 0.34,
    weight: 6.5,
    value: 500,
    retractSpeedMps: 1.18,
    latchForgivenessM: HOOK_CONSTANTS.VALUABLE_FORGIVENESS_M,
    blastProtected: true,
  },
  diamond: {
    radius: 0.11,
    weight: 1.0,
    value: 600,
    retractSpeedMps: 5.2,
    latchForgivenessM: HOOK_CONSTANTS.VALUABLE_FORGIVENESS_M,
    blastProtected: true,
  },
  rock_small: {
    radius: 0.2,
    weight: 4.5,
    value: 15,
    retractSpeedMps: 1.55,
    latchForgivenessM: 0,
    blastProtected: false,
  },
  rock_large: {
    radius: 0.34,
    weight: 8.5,
    value: 25,
    retractSpeedMps: 0.95,
    latchForgivenessM: 0,
    blastProtected: false,
  },
  tnt: {
    radius: 0.22,
    weight: 1.0,
    value: 0,
    retractSpeedMps: HOOK_CONSTANTS.EMPTY_RETRACT_SPEED_MPS,
    latchForgivenessM: 0.02,
    blastProtected: false,
  },
  mole: {
    radius: 0.15,
    weight: 1.3,
    value: 180,
    retractSpeedMps: 4.6,
    latchForgivenessM: 0.04,
    blastProtected: false,
  },
  mystery_bag: {
    radius: 0.17,
    weight: 1.5,
    value: 0,
    retractSpeedMps: 4.5,
    latchForgivenessM: 0.04,
    blastProtected: true,
  },
});

/** Default playtest level round duration and transition pause. */
export const STAGE_CONSTANTS = Object.freeze({
  DEFAULT_DURATION_SEC: 75,
  AUTO_NEXT_STAGE_DELAY_SEC: 1.8,
  /** Normal protrusion offset for ores embedded on the 60° wall (meters). */
  DEFAULT_ORE_NORMAL_OFFSET_M: 0.04,
  /** Normal lift applied while an ore is being winched toward the pivot. */
  CAUGHT_ORE_NORMAL_OFFSET_M: 0.14,
});
