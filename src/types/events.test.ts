import { describe, expect, it, vi } from 'vitest';
import { TypedEventBus, type GameEvent } from './events';

describe('TypedEventBus (src/types/events.ts)', () => {
  it('delivers strongly-typed events only to matching subscribers and supports unsubscribe', () => {
    const bus = new TypedEventBus();
    const onFire = vi.fn();
    const onHit = vi.fn();

    const unsubFire = bus.on('hook_fire', onFire);
    bus.on('hook_hit', onHit);

    const fireEvent: GameEvent = {
      type: 'hook_fire',
      angleRad: 0.25,
      worldPos: { x: 0, y: 1.15, z: -0.85 },
    };
    bus.emit(fireEvent);

    expect(onFire).toHaveBeenCalledTimes(1);
    expect(onFire).toHaveBeenCalledWith(fireEvent);
    expect(onHit).not.toHaveBeenCalled();

    unsubFire();
    bus.emit(fireEvent);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it('supports once() and wildcard onAny() subscriptions across gameplay events', () => {
    const bus = new TypedEventBus();
    const onceExplosion = vi.fn();
    const anyLog: string[] = [];

    bus.once('explosion', onceExplosion);
    const unsubAny = bus.onAny((evt) => anyLog.push(evt.type));

    const explosionEvent: GameEvent = {
      type: 'explosion',
      source: 'dynamite',
      worldPos: { x: 1, y: -1, z: -3 },
      radius: 1.5,
      destroyedOreIds: ['rock-1'],
    };

    bus.emit(explosionEvent);
    bus.emit(explosionEvent);
    bus.emit({
      type: 'bell_ring',
      nextLevel: 2,
      worldPos: { x: 0.6, y: 1.0, z: -0.5 },
    });

    expect(onceExplosion).toHaveBeenCalledTimes(1);
    expect(anyLog).toEqual(['explosion', 'explosion', 'bell_ring']);

    unsubAny();
    bus.clear();
    bus.emit({
      type: 'level_clear',
      level: 1,
      money: 800,
      targetMoney: 650,
    });
    expect(anyLog).toHaveLength(3);
  });
});
