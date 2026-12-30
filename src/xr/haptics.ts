import type { HapticHand, IHapticActuator, TypedEventBus } from '../types';

/** Structural typing covering WebXR Quest 3S `GamepadHapticActuator` variants. */
interface QuestHapticActuatorLike {
  pulse?(value: number, duration: number): Promise<boolean> | void;
  playEffect?(
    type: string,
    params: {
      duration: number;
      strongMagnitude?: number;
      weakMagnitude?: number;
    },
  ): Promise<string> | void;
}

interface XRGamepadWithHaptics {
  readonly hapticActuators?: ReadonlyArray<QuestHapticActuatorLike>;
  readonly vibrationActuator?: QuestHapticActuatorLike | null;
}

/** No-op haptic actuator for desktop browsers and tests. */
export class NoopHapticActuator implements IHapticActuator {
  public pulse(_hand: HapticHand, _intensity01: number, _durationMs: number): void {
    // Intentional no-op when no XR controller haptics are bound.
  }
}

/**
 * Quest 3S WebXR haptic actuator driving left/right controller pulse hardware.
 * Gracefully degrades to no-op when running on desktop or when actuators are unavailable.
 */
export class WebXRHapticActuator implements IHapticActuator {
  private leftGamepad: XRGamepadWithHaptics | null = null;
  private rightGamepad: XRGamepadWithHaptics | null = null;

  public setGamepads(
    left: XRGamepadWithHaptics | null,
    right: XRGamepadWithHaptics | null,
  ): void {
    this.leftGamepad = left;
    this.rightGamepad = right;
  }

  public pulse(hand: HapticHand, intensity01: number, durationMs: number): void {
    const clamped = intensity01 < 0 ? 0 : intensity01 > 1 ? 1 : intensity01;
    const duration = Math.max(8, Math.min(400, durationMs));

    if (hand === 'left' || hand === 'both') {
      this.pulseGamepad(this.leftGamepad, clamped, duration);
    }
    if (hand === 'right' || hand === 'both') {
      this.pulseGamepad(this.rightGamepad, clamped, duration);
    }
  }

  private pulseGamepad(
    gamepad: XRGamepadWithHaptics | null,
    intensity: number,
    durationMs: number,
  ): void {
    if (!gamepad) {
      return;
    }

    const actuator = gamepad.hapticActuators?.[0] ?? gamepad.vibrationActuator ?? null;
    if (!actuator) {
      return;
    }

    try {
      if (typeof actuator.pulse === 'function') {
        void actuator.pulse(intensity, durationMs);
      } else if (typeof actuator.playEffect === 'function') {
        void actuator.playEffect('dual-rumble', {
          duration: durationMs,
          strongMagnitude: intensity,
          weakMagnitude: intensity * 0.7,
        });
      }
    } catch {
      // Ignore transient WebXR haptic rejections on session boundary
    }
  }
}

/**
 * Subscribes a Quest 3S `IHapticActuator` to core gameplay `TypedEventBus` events:
 * - Hook fire: crisp right-hand mechanical latch snap
 * - Hook hit: weight-scaled impact thump (heavier rocks thump harder)
 * - Heavy ore retraction: rhythmic winch-gear pulse cadence scaled by loadWeight
 * - Dynamite slide / throw: tactile left-hand ignite / toss feedback
 * - Explosions: punchy dual-hand shockwave rumble (strongest on TNT!)
 */
export function bindCoreHaptics(
  bus: TypedEventBus,
  actuator: IHapticActuator,
): () => void {
  let lastRetractPulseProgress = -1;

  const unsubs: Array<() => void> = [
    bus.on('hook_fire', () => {
      lastRetractPulseProgress = -1;
      actuator.pulse('right', 0.35, 35);
    }),

    bus.on('hook_hit', (evt) => {
      lastRetractPulseProgress = -1;
      if (evt.oreType === 'boundary') {
        actuator.pulse('right', 0.25, 45);
        return;
      }
      if (evt.oreType === 'tnt') {
        actuator.pulse('both', 0.95, 140);
        return;
      }
      const weightRatio = Math.min(1, evt.weight / 8.5);
      actuator.pulse('right', 0.45 + weightRatio * 0.45, 55 + weightRatio * 65);
    }),

    bus.on('hook_retract_tick', (tick) => {
      if (tick.loadWeight < 2.5) {
        return;
      }
      // Trigger crisp rhythmic winch-tooth clicks every ~9% progress on heavy hauls
      const cadenceStep = tick.loadWeight >= 6 ? 0.075 : 0.12;
      if (
        lastRetractPulseProgress < 0 ||
        tick.progress01 - lastRetractPulseProgress >= cadenceStep
      ) {
        lastRetractPulseProgress = tick.progress01;
        const load01 = Math.min(1, tick.loadWeight / 8.5);
        actuator.pulse('right', 0.16 + load01 * 0.26, 24);
      }
    }),

    bus.on('ore_collected', (evt) => {
      const celebration = evt.value >= 500 ? 0.65 : 0.38;
      actuator.pulse('right', celebration, 70);
    }),

    bus.on('dynamite_slide', () => {
      actuator.pulse('left', 0.5, 65);
    }),

    bus.on('dynamite_throw', () => {
      actuator.pulse('left', 0.42, 45);
    }),

    bus.on('explosion', (evt) => {
      if (evt.source === 'tnt') {
        actuator.pulse('both', 1.0, 220);
      } else {
        actuator.pulse('both', 0.82, 150);
      }
    }),
  ];

  return () => {
    for (let i = 0; i < unsubs.length; i++) {
      unsubs[i]();
    }
  };
}
