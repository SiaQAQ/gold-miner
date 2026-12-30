/**
 * src/xr — WebXR session management, Quest 3S dual controller tracking, haptics, and desktop input simulator.
 *
 * Ownership: Phase 1B (desktop simulator + WebXR entry) / Phase 3B (Quest 3S tuning & MR passthrough).
 * Contract: Produce `IInputFrame` and implement `IHapticActuator` from `../types/input`.
 */
export type { IHapticActuator, IInputFrame } from '../types';

export {
  asReadonlyInputFrame,
  createMutableInputFrame,
  updateTriggerState,
  type MutableHandInputState,
  type MutableHandPose,
  type MutableInputFrame,
  type MutableQuat,
  type MutableTriggerState,
} from './inputFrame';

export {
  NoopHapticActuator,
  WebXRHapticActuator,
  bindCoreHaptics,
} from './haptics';

export { DesktopInputController } from './desktopInput';

export {
  WebXRSessionManager,
  type ActiveXRMode,
  type WebXRSessionCallbacks,
  type WebXRStatusEvent,
} from './webxrManager';

export interface WebXRSupportStatus {
  readonly hasNavigatorXR: boolean;
  readonly immersiveVR: boolean;
  readonly immersiveAR: boolean;
}

/**
 * Lightweight capability probe for WebXR VR and MR passthrough availability.
 * Safe to invoke on desktop browsers without WebXR or insecure contexts.
 */
export async function detectWebXRSupport(): Promise<WebXRSupportStatus> {
  if (typeof navigator === 'undefined' || !('xr' in navigator) || !navigator.xr) {
    return {
      hasNavigatorXR: false,
      immersiveVR: false,
      immersiveAR: false,
    };
  }

  const xr = navigator.xr;
  const checkMode = async (mode: XRSessionMode): Promise<boolean> => {
    try {
      return await xr.isSessionSupported(mode);
    } catch {
      return false;
    }
  };

  const [immersiveVR, immersiveAR] = await Promise.all([
    checkMode('immersive-vr'),
    checkMode('immersive-ar'),
  ]);

  return {
    hasNavigatorXR: true,
    immersiveVR,
    immersiveAR,
  };
}
