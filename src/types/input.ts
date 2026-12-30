import type { Vec3 } from './coords';

/** Active input backend producing the current frame. */
export type InputSourceMode = 'webxr' | 'desktop';

/** Unit quaternion in Three.js (x, y, z, w) layout. */
export interface Quat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** 6-DoF pose and kinematic state for head or hand controllers. */
export interface HandPose {
  readonly tracked: boolean;
  readonly position: Vec3;
  readonly orientation: Quat;
  /** Unit forward direction in world space (used for lantern aim & throw vector). */
  readonly forward: Vec3;
  /** Estimated linear velocity in world space (m/s), used for physical dynamite toss. */
  readonly linearVelocity: Vec3;
}

/** Analog + edge-triggered state for a controller trigger or grip button. */
export interface TriggerState {
  /** Normalized squeeze value in [0, 1]. */
  readonly value: number;
  /** True while held past actuation threshold. */
  readonly pressed: boolean;
  /** True only on the frame `pressed` transitions false -> true. */
  readonly justPressed: boolean;
  /** True only on the frame `pressed` transitions true -> false. */
  readonly justReleased: boolean;
}

/** Combined pose and button state for one hand controller. */
export interface HandInputState {
  readonly pose: HandPose;
  readonly trigger: TriggerState;
  readonly grip: TriggerState;
}

/**
 * Unified per-frame input contract abstracting Quest 3S WebXR dual controllers
 * and the desktop mouse + keyboard simulator.
 *
 * Control mapping contract:
 * - Right trigger (Desktop: Left-Click / Space)  -> `actions.fireHook`
 * - Left hand pose (Desktop: mouse aim)          -> kerosene miner's lantern aim
 * - Left trigger (Desktop: Right-Click / E)      -> `actions.useDynamite` (slide on cable or throw)
 * - VR/MR button (Desktop: M key)                -> `actions.togglePassthrough`
 */
export interface IInputFrame {
  readonly mode: InputSourceMode;
  /** Monotonic frame timestamp in seconds. */
  readonly timestampSec: number;
  /** Clamped frame delta time in seconds. */
  readonly deltaSec: number;
  /** HMD or desktop camera pose in world space. */
  readonly head: HandPose;
  /** Left hand: kerosene lantern + dynamite trigger. */
  readonly leftHand: HandInputState;
  /** Right hand: primary grapple fire trigger + shop/bell interaction. */
  readonly rightHand: HandInputState;
  /** Semantic edge-triggered gameplay actions derived from hardware inputs. */
  readonly actions: {
    readonly fireHook: boolean;
    readonly useDynamite: boolean;
    readonly togglePassthrough: boolean;
  };
}

/** Hand selector for controller haptic pulse dispatch. */
export type HapticHand = 'left' | 'right' | 'both';

/** Optional haptic actuator contract implemented by src/xr/ and consumed by src/audio/. */
export interface IHapticActuator {
  /** Triggers a short haptic pulse on Quest 3S controllers (no-op on desktop). */
  pulse(hand: HapticHand, intensity01: number, durationMs: number): void;
}
