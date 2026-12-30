import type * as THREE from 'three';
import type { Vec3 } from './coords';
import type { OreType, ShopItemId } from './game';

/** Visual fidelity tier implemented by an IAssetFactory. */
export type AssetFactoryStyle = 'greybox' | 'pbr';

/** Grapple iron claw rig with articulated jaw animation hook. */
export interface HookClawRig {
  readonly root: THREE.Group;
  /**
   * Adjusts claw jaw spread without allocating objects.
   * @param open01 0 = fully closed/clamped, 1 = wide open.
   */
  setOpenAmount(open01: number): void;
}

/** Steel winch cable rig supporting zero-GC per-frame endpoint updates. */
export interface CableRig {
  readonly root: THREE.Object3D;
  /** Updates cable transform between world-space pivot and claw anchor. */
  updateEndpoints(start: Vec3, end: Vec3): void;
}

/** Hand-held kerosene miner's lantern rig (carried in left hand). */
export interface LanternRig {
  readonly root: THREE.Group;
  /** Optional local point light embedded inside the glass housing. */
  readonly light?: THREE.PointLight;
  /** Updates flame glow / light intensity (e.g. subtle flicker or dimming). */
  setIntensity(intensity: number): void;
}

/**
 * Diegetic numeric-only wooden scoreboard payload (zero prose text by design).
 * Displays exactly 3 numeric groups: money/target, countdown seconds, underground floor.
 */
export interface ScoreboardDigits {
  readonly money: number;
  readonly targetMoney: number;
  readonly timeRemainingSec: number;
  readonly level: number;
}

/** Diegetic wooden scoreboard sign mounted near the platform edge. */
export interface ScoreboardSignRig {
  readonly root: THREE.Group;
  /** Refreshes displayed numeric digits (dirty-checked internally to avoid texture churn). */
  updateDigits(digits: ScoreboardDigits): void;
}

/** Diegetic brass bell on the supply station — ring to descend to the next floor. */
export interface BrassBellRig {
  readonly root: THREE.Group;
  /** Triggers a brief physical swing impulse when struck by hand/controller. */
  triggerRing(): void;
}

/** Inter-level 3D mine-rail supply cart carrying purchasable props. */
export interface SupplyCartRig {
  readonly root: THREE.Group;
  /** Local anchor mounts keyed by ShopItemId where shop props sit on the cart. */
  readonly itemSlots: Readonly<Record<ShopItemId, THREE.Object3D>>;
}

/** Static cavern / pit environment container with MR passthrough toggle support. */
export interface MineEnvironmentRig {
  readonly root: THREE.Group;
  /**
   * Switches between full opaque VR cavern walls and Quest 3S MR passthrough mode
   * (hiding outer cavern enclosure while retaining the playable pit & ore face).
   */
  setPassthroughMode(enabled: boolean): void;
}

/**
 * Cross-track visual asset factory contract.
 *
 * Ownership & swap rule:
 * - Phase 1B implements `GreyboxAssetFactory implements IAssetFactory` using simple
 *   untextured/flat primitives so core gameplay and XR can ship independently.
 * - Phase 1A / 2A implements `PbrAssetFactory implements IAssetFactory` in `src/art/`
 *   following `docs/ART_BIBLE.md` (BG3 Underdark painterly gritty PBR, Zero-GC, <= 80 DC).
 * - `src/scene/` ONLY depends on `IAssetFactory`, making the Greybox -> PBR upgrade
 *   a single-line dependency injection swap.
 */
export interface IAssetFactory {
  readonly style: AssetFactoryStyle;

  /** Creates an ore, rock, TNT, mole, or mystery-bag 3D visual node. */
  createOre(type: OreType, visualSeed?: number): THREE.Object3D;

  /** Creates the articulated iron grapple claw attached to the cable tip. */
  createHookClaw(): HookClawRig;

  /** Creates the winch steel cable stretching from PIVOT_POS to the claw. */
  createCable(): CableRig;

  /** Creates the left-hand warm amber kerosene miner's lantern. */
  createLantern(): LanternRig;

  /** Creates a throwable / cable-sliding dynamite stick bundle. */
  createDynamite(): THREE.Object3D;

  /** Creates the wooden/iron miner's elevator cage & deck surrounding the player. */
  createElevatorCage(): THREE.Group;

  /** Creates the zero-text 3-number wooden scoreboard sign. */
  createScoreboardSign(): ScoreboardSignRig;

  /** Creates the inter-level 3D rail supply cart and its item slot anchors. */
  createSupplyCart(): SupplyCartRig;

  /** Creates a physical shop prop for the supply cart (dynamite, winch oil, polish, coil). */
  createShopItemProp(itemId: ShopItemId): THREE.Object3D;

  /** Creates the interactive brass bell rung to advance to the next underground floor. */
  createBrassBell(): BrassBellRig;

  /** Creates the surrounding cavern & 60° player-facing mine-wall backdrop (optional PMREM via renderer). */
  createMineEnvironment(renderer?: THREE.WebGLRenderer): MineEnvironmentRig;

  /** Releases all shared geometries, materials, and procedural textures owned by this factory. */
  dispose(): void;
}

/** Optional configuration accepted by a Phase 1B GreyboxAssetFactory implementation. */
export interface GreyboxAssetOptions {
  /** Render wireframe overlay on greybox primitives for spatial debugging. */
  readonly wireframe?: boolean;
}

/**
 * Minimal skeleton contract for Phase 1B's `GreyboxAssetFactory`.
 *
 * Phase 1B should create a concrete `GreyboxAssetFactory extends GreyboxAssetFactorySkeleton`
 * (or directly `implements IAssetFactory`) using shared Three.js primitives & `MeshStandardMaterial`
 * placeholders, without modifying any method signatures in `IAssetFactory`.
 *
 * Example seamless swap in `src/scene/`:
 * ```ts
 * const factory: IAssetFactory = usePbrAssets
 *   ? new PbrAssetFactory(renderer)
 *   : new GreyboxAssetFactory();
 * ```
 */
export abstract class GreyboxAssetFactorySkeleton implements IAssetFactory {
  public readonly style: AssetFactoryStyle = 'greybox';
  protected readonly options: GreyboxAssetOptions;

  public constructor(options: GreyboxAssetOptions = {}) {
    this.options = options;
  }

  public abstract createOre(type: OreType, visualSeed?: number): THREE.Object3D;
  public abstract createHookClaw(): HookClawRig;
  public abstract createCable(): CableRig;
  public abstract createLantern(): LanternRig;
  public abstract createDynamite(): THREE.Object3D;
  public abstract createElevatorCage(): THREE.Group;
  public abstract createScoreboardSign(): ScoreboardSignRig;
  public abstract createSupplyCart(): SupplyCartRig;
  public abstract createShopItemProp(itemId: ShopItemId): THREE.Object3D;
  public abstract createBrassBell(): BrassBellRig;
  public abstract createMineEnvironment(renderer?: THREE.WebGLRenderer): MineEnvironmentRig;
  public abstract dispose(): void;
}
