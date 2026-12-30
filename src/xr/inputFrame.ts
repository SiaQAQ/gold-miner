import type {
  HandInputState,
  HandPose,
  IInputFrame,
  InputSourceMode,
  MutableVec3,
  TriggerState,
} from '../types';

export interface MutableQuat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface MutableHandPose {
  tracked: boolean;
  readonly position: MutableVec3;
  readonly orientation: MutableQuat;
  readonly forward: MutableVec3;
  readonly linearVelocity: MutableVec3;
}

export interface MutableTriggerState {
  value: number;
  pressed: boolean;
  justPressed: boolean;
  justReleased: boolean;
}

export interface MutableHandInputState {
  readonly pose: MutableHandPose;
  readonly trigger: MutableTriggerState;
  readonly grip: MutableTriggerState;
}

/**
 * Zero-GC mutable backing frame conforming strictly to `IInputFrame`.
 * Reused across every render/simulation tick to prevent garbage collection pauses on Quest 3S.
 */
export interface MutableInputFrame {
  mode: InputSourceMode;
  timestampSec: number;
  deltaSec: number;
  readonly head: MutableHandPose;
  readonly leftHand: MutableHandInputState;
  readonly rightHand: MutableHandInputState;
  readonly actions: {
    fireHook: boolean;
    useDynamite: boolean;
    togglePassthrough: boolean;
  };
}

function createHandPose(
  px: number,
  py: number,
  pz: number,
  fx = 0,
  fy = -0.5,
  fz = -0.866,
): MutableHandPose {
  return {
    tracked: false,
    position: { x: px, y: py, z: pz },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    forward: { x: fx, y: fy, z: fz },
    linearVelocity: { x: 0, y: 0, z: 0 },
  };
}

function createTriggerState(): MutableTriggerState {
  return {
    value: 0,
    pressed: false,
    justPressed: false,
    justReleased: false,
  };
}

function createHandInputState(px: number, py: number, pz: number): MutableHandInputState {
  return {
    pose: createHandPose(px, py, pz),
    trigger: createTriggerState(),
    grip: createTriggerState(),
  };
}

export function createMutableInputFrame(mode: InputSourceMode = 'desktop'): MutableInputFrame {
  return {
    mode,
    timestampSec: 0,
    deltaSec: 0,
    head: createHandPose(0, 1.6, 0),
    leftHand: createHandInputState(-0.36, 1.24, -0.36),
    rightHand: createHandInputState(0.36, 1.2, -0.36),
    actions: {
      fireHook: false,
      useDynamite: false,
      togglePassthrough: false,
    },
  };
}

/** Updates a reusable trigger struct with clean edge detection (`justPressed` / `justReleased`). */
export function updateTriggerState(
  state: MutableTriggerState,
  value: number,
  threshold = 0.5,
): void {
  const clamped = value < 0 ? 0 : value > 1 ? 1 : value;
  const nextPressed = clamped >= threshold;
  state.justPressed = nextPressed && !state.pressed;
  state.justReleased = !nextPressed && state.pressed;
  state.pressed = nextPressed;
  state.value = clamped;
}

/** Compile-time assertion helper verifying MutableInputFrame satisfies IInputFrame. */
export function asReadonlyInputFrame(frame: MutableInputFrame): IInputFrame {
  // Structural compatibility check against HandPose / TriggerState / HandInputState / IInputFrame
  const _head: HandPose = frame.head;
  const _left: HandInputState = frame.leftHand;
  const _trig: TriggerState = frame.leftHand.trigger;
  void _head;
  void _left;
  void _trig;
  return frame;
}
