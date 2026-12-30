import type { SlopePoint2D } from './coords';

/** All mineable, hazard, and bonus entity archetypes on the mine slope. */
export type OreType =
  | 'gold_small'
  | 'gold_medium'
  | 'gold_large'
  | 'diamond'
  | 'rock_small'
  | 'rock_large'
  | 'tnt'
  | 'mole'
  | 'mystery_bag';

/** Ordered list of all OreType variants (useful for Look-Dev showcase & validation). */
export const ALL_ORE_TYPES: readonly OreType[] = Object.freeze([
  'gold_small',
  'gold_medium',
  'gold_large',
  'diamond',
  'rock_small',
  'rock_large',
  'tnt',
  'mole',
  'mystery_bag',
]);

/** Pure simulation representation of an entity embedded in the 60° mine wall. */
export interface OreEntity {
  readonly id: string;
  readonly type: OreType;
  /** Lateral coordinate along R on the slope plane (meters). */
  u: number;
  /** Down-slope coordinate along D on the slope plane (meters). */
  v: number;
  /** Signed normal offset along N (meters, 0 = flush on mine plane). */
  normalOffset: number;
  /** Hit radius in the slope plane (meters). */
  readonly radius: number;
  /** Relative mass factor controlling hook retraction drag (>= 1). */
  readonly weight: number;
  /** Base monetary reward when reeled in (in gold/dollars). */
  readonly value: number;
  /** Horizontal patrol speed along u for 'mole' entities (m/s). */
  patrolSpeed?: number;
  /** Inclusive [minU, maxU] patrol limits for 'mole' entities (meters). */
  patrolBounds?: readonly [number, number];
  /** True once successfully reeled in to the platform. */
  collected: boolean;
  /** True if shattered by player dynamite or TNT chain blast. */
  destroyed: boolean;
  /** Deterministic visual variant / orientation seed for art factories. */
  readonly visualSeed: number;
}

/** Finite state machine for the classic pendulum grapple hook. */
export type HookState = 'swinging' | 'extending' | 'retracting' | 'blasting';

/** Read-only snapshot of the grapple hook state for rendering and HUD sync. */
export interface HookSnapshot {
  readonly state: HookState;
  /** Current pendulum angle in radians (0 = straight down-slope +D). */
  readonly angleRad: number;
  /** Current extended cable length in meters. */
  readonly length: number;
  /** Claw tip location in slope (u, v) coordinates. */
  readonly tipSlope: SlopePoint2D;
  /** Currently latched ore ID while retracting/blasting, or null. */
  readonly caughtOreId: string | null;
}

/** Top-level game lifecycle phases. */
export type GamePhase =
  | 'title'
  | 'playing'
  | 'shop'
  | 'level_transition'
  | 'game_over';

/** Diegetic rail-cart supply shop item identifiers. */
export type ShopItemId =
  | 'dynamite'
  | 'turbo_winch'
  | 'diamond_polish'
  | 'magnet_coil';

/** Ordered list of all ShopItemId variants. */
export const ALL_SHOP_ITEM_IDS: readonly ShopItemId[] = Object.freeze([
  'dynamite',
  'turbo_winch',
  'diamond_polish',
  'magnet_coil',
]);

/** Single item displayed on the inter-level 3D rail supply cart. */
export interface ShopOffer {
  readonly id: ShopItemId;
  readonly price: number;
  readonly purchased: boolean;
}

/** Active single-level upgrades purchased in the supply shop. */
export interface PlayerBuffs {
  /** Accelerates heavy-ore retraction for the next level. */
  readonly turboWinch: boolean;
  /** Boosts diamond payout for the next level. */
  readonly diamondPolish: boolean;
  /** Expands effective latch tolerance on metallic ores for the next level. */
  readonly magnetCoil: boolean;
}

/** Deterministic blueprint for a single underground mine level. */
export interface LevelConfig {
  /** 1-based underground depth / stage index. */
  readonly level: number;
  /** Cumulative or stage money target required to clear the level. */
  readonly targetMoney: number;
  /** Stage timer duration in seconds. */
  readonly durationSec: number;
  /** Seed used to generate ore layout reproducibly. */
  readonly seed: number;
  /** Initial set of entities spawned on the 60° player-facing mine wall. */
  readonly ores: readonly OreEntity[];
}

/** Complete read-only game state snapshot exposed from src/core/ to src/scene/. */
export interface GameSnapshot {
  readonly phase: GamePhase;
  readonly level: number;
  readonly money: number;
  readonly targetMoney: number;
  readonly timeRemainingSec: number;
  readonly dynamiteCount: number;
  readonly buffs: PlayerBuffs;
  readonly hook: HookSnapshot;
  readonly ores: readonly OreEntity[];
  readonly shopOffers: readonly ShopOffer[];
  /** True when Quest 3S MR passthrough backdrop is active instead of full VR cavern. */
  readonly passthroughMode: boolean;
}
