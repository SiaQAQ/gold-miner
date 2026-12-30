import type { Vec3 } from './coords';
import type { OreType, ShopItemId } from './game';

export interface HookFireEvent {
  readonly type: 'hook_fire';
  readonly angleRad: number;
  readonly worldPos: Vec3;
}

export interface HookHitEvent {
  readonly type: 'hook_hit';
  readonly oreId: string | null;
  readonly oreType: OreType | 'wall' | 'boundary';
  readonly weight: number;
  readonly worldPos: Vec3;
}

export interface HookRetractTickEvent {
  readonly type: 'hook_retract_tick';
  /** Normalized retraction progress [0..1] from deepest point back to pivot. */
  readonly progress01: number;
  /** Instantaneous winch speed in meters/second. */
  readonly speedMps: number;
  /** Carried ore weight (0 when reeling empty). */
  readonly loadWeight: number;
  readonly worldPos: Vec3;
}

export interface OreCollectedEvent {
  readonly type: 'ore_collected';
  readonly oreId: string;
  readonly oreType: OreType;
  readonly value: number;
  readonly totalMoney: number;
  readonly worldPos: Vec3;
}

export interface DynamiteThrowEvent {
  readonly type: 'dynamite_throw';
  readonly origin: Vec3;
  readonly velocity: Vec3;
}

export interface DynamiteSlideEvent {
  readonly type: 'dynamite_slide';
  readonly targetOreId: string;
  readonly worldPos: Vec3;
}

export interface ExplosionEvent {
  readonly type: 'explosion';
  readonly source: 'dynamite' | 'tnt';
  readonly worldPos: Vec3;
  readonly radius: number;
  readonly destroyedOreIds: readonly string[];
}

export interface ShopBuyEvent {
  readonly type: 'shop_buy';
  readonly itemId: ShopItemId;
  readonly price: number;
  readonly remainingMoney: number;
  readonly worldPos: Vec3;
}

export interface BellRingEvent {
  readonly type: 'bell_ring';
  readonly nextLevel: number;
  readonly worldPos: Vec3;
}

export interface LevelClearEvent {
  readonly type: 'level_clear';
  readonly level: number;
  readonly money: number;
  readonly targetMoney: number;
}

export interface LevelFailEvent {
  readonly type: 'level_fail';
  readonly level: number;
  readonly money: number;
  readonly targetMoney: number;
}

/** Discriminated union of all cross-module gameplay events consumed by audio/haptics/VFX. */
export type GameEvent =
  | HookFireEvent
  | HookHitEvent
  | HookRetractTickEvent
  | OreCollectedEvent
  | DynamiteThrowEvent
  | DynamiteSlideEvent
  | ExplosionEvent
  | ShopBuyEvent
  | BellRingEvent
  | LevelClearEvent
  | LevelFailEvent;

export type GameEventType = GameEvent['type'];

export type GameEventByType<K extends GameEventType> = Extract<GameEvent, { readonly type: K }>;

export type GameEventHandler<K extends GameEventType> = (event: GameEventByType<K>) => void;

export type AnyGameEventHandler = (event: GameEvent) => void;

/**
 * Lightweight strongly-typed pub/sub event bus.
 *
 * Designed for zero per-emit allocations on hot ticks (e.g. `hook_retract_tick`)
 * so Phase 2C Web Audio and Quest 3S haptic listeners stay within the Zero-GC frame budget.
 */
export class TypedEventBus {
  private readonly listeners = new Map<GameEventType, Set<AnyGameEventHandler>>();
  private readonly anyListeners = new Set<AnyGameEventHandler>();

  /** Subscribes a handler to a specific event type and returns an unsubscribe callback. */
  public on<K extends GameEventType>(type: K, handler: GameEventHandler<K>): () => void {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set<AnyGameEventHandler>();
      this.listeners.set(type, bucket);
    }
    const wrapped = handler as AnyGameEventHandler;
    bucket.add(wrapped);
    return () => {
      this.off(type, handler);
    };
  }

  /** Subscribes a one-shot handler that automatically unsubscribes after its first delivery. */
  public once<K extends GameEventType>(type: K, handler: GameEventHandler<K>): () => void {
    const wrapped: GameEventHandler<K> = (event) => {
      this.off(type, wrapped);
      handler(event);
    };
    return this.on(type, wrapped);
  }

  /** Unsubscribes a previously registered handler. */
  public off<K extends GameEventType>(type: K, handler: GameEventHandler<K>): void {
    const bucket = this.listeners.get(type);
    if (!bucket) {
      return;
    }
    bucket.delete(handler as AnyGameEventHandler);
    if (bucket.size === 0) {
      this.listeners.delete(type);
    }
  }

  /** Subscribes a wildcard listener receiving every emitted GameEvent. */
  public onAny(handler: AnyGameEventHandler): () => void {
    this.anyListeners.add(handler);
    return () => {
      this.anyListeners.delete(handler);
    };
  }

  /** Dispatches an event synchronously to matching typed listeners and wildcard listeners. */
  public emit<E extends GameEvent>(event: E): void {
    const bucket = this.listeners.get(event.type);
    if (bucket) {
      for (const handler of bucket) {
        handler(event);
      }
    }
    for (const handler of this.anyListeners) {
      handler(event);
    }
  }

  /** Removes all registered listeners. */
  public clear(): void {
    this.listeners.clear();
    this.anyListeners.clear();
  }
}
