import * as THREE from 'three';
import type { IInputFrame } from '../types';
import { WebXRHapticActuator } from './haptics';
import {
  asReadonlyInputFrame,
  createMutableInputFrame,
  updateTriggerState,
  type MutableHandInputState,
  type MutableInputFrame,
} from './inputFrame';

export type ActiveXRMode = 'none' | 'immersive-vr' | 'immersive-ar';

export interface WebXRStatusEvent {
  readonly mode: ActiveXRMode;
  readonly message?: string;
}

export interface WebXRSessionCallbacks {
  readonly onModeChange?: (event: WebXRStatusEvent) => void;
}

interface HandVelocityTracker {
  hasPrev: boolean;
  prevX: number;
  prevY: number;
  prevZ: number;
  vx: number;
  vy: number;
  vz: number;
}

/**
 * Meta Quest 3S WebXR session & dual-controller input manager.
 *
 * - Supports entering `immersive-vr` and `immersive-ar` (Quest 3S color passthrough),
 *   gracefully reporting and optionally falling back to VR if MR is unavailable.
 * - Produces Zero-GC `IInputFrame` directly from `XRFrame` inputSources (6-DoF grip/ray poses,
 *   smoothed linear velocity for physical dynamite tosses, right trigger -> fireHook,
 *   left trigger -> useDynamite, A/X primary face buttons -> togglePassthrough).
 * - Feeds live controller gamepads into `WebXRHapticActuator`.
 */
export class WebXRSessionManager {
  public readonly haptics = new WebXRHapticActuator();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly callbacks: WebXRSessionCallbacks;
  private readonly frame: MutableInputFrame = createMutableInputFrame('webxr');

  private activeSession: XRSession | null = null;
  private activeMode: ActiveXRMode = 'none';
  private pendingSessionRequest = false;

  private prevLeftPrimaryPressed = false;
  private prevRightPrimaryPressed = false;

  private readonly leftVel: HandVelocityTracker = {
    hasPrev: false,
    prevX: 0,
    prevY: 0,
    prevZ: 0,
    vx: 0,
    vy: 0,
    vz: 0,
  };
  private readonly rightVel: HandVelocityTracker = {
    hasPrev: false,
    prevX: 0,
    prevY: 0,
    prevZ: 0,
    vx: 0,
    vy: 0,
    vz: 0,
  };

  // Pre-allocated math scratch objects for Zero-GC XR pose extraction
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpForward = new THREE.Vector3();

  public constructor(
    renderer: THREE.WebGLRenderer,
    callbacks: WebXRSessionCallbacks = {},
  ) {
    this.renderer = renderer;
    this.callbacks = callbacks;
  }

  public isPresenting(): boolean {
    return this.activeSession !== null && this.renderer.xr.isPresenting;
  }

  public getActiveMode(): ActiveXRMode {
    return this.activeMode;
  }

  public async enterVR(): Promise<boolean> {
    return this.startSession('immersive-vr', false);
  }

  /**
   * Attempts to launch Quest 3S MR color passthrough (`immersive-ar`).
   * If unsupported on the current browser/device, notifies via callback and optionally falls back to VR.
   */
  public async enterMR(fallbackToVR = true): Promise<boolean> {
    const startedMR = await this.startSession('immersive-ar', true);
    if (startedMR) {
      return true;
    }
    if (fallbackToVR) {
      const vrSupported = await this.isModeSupported('immersive-vr');
      if (vrSupported) {
        this.callbacks.onModeChange?.({
          mode: this.activeMode,
          message: 'MR passthrough unavailable — falling back to VR',
        });
        return this.startSession('immersive-vr', false);
      }
    }
    return false;
  }

  public async exitSession(): Promise<void> {
    if (!this.activeSession) {
      return;
    }
    try {
      await this.activeSession.end();
    } catch {
      // Session may already be ending
    }
  }

  private async isModeSupported(mode: XRSessionMode): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.xr) {
      return false;
    }
    try {
      return await navigator.xr.isSessionSupported(mode);
    } catch {
      return false;
    }
  }

  private async startSession(
    mode: 'immersive-vr' | 'immersive-ar',
    isMR: boolean,
  ): Promise<boolean> {
    if (this.pendingSessionRequest) {
      return false;
    }
    if (typeof navigator === 'undefined' || !navigator.xr) {
      this.callbacks.onModeChange?.({
        mode: 'none',
        message: 'WebXR not available in this browser',
      });
      return false;
    }

    this.pendingSessionRequest = true;
    try {
      const supported = await this.isModeSupported(mode);
      if (!supported) {
        this.callbacks.onModeChange?.({
          mode: this.activeMode,
          message: isMR
            ? 'MR (immersive-ar) not supported on this device'
            : 'VR (immersive-vr) not supported on this device',
        });
        return false;
      }

      if (this.activeSession) {
        await this.activeSession.end().catch(() => undefined);
      }

      const sessionInit: XRSessionInit = {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      };

      const session = await navigator.xr.requestSession(mode, sessionInit);
      this.activeSession = session;
      this.activeMode = mode;
      this.resetTrackers();

      session.addEventListener('end', this.handleSessionEnd);
      this.renderer.xr.setReferenceSpaceType('local-floor');
      await this.renderer.xr.setSession(session);

      this.callbacks.onModeChange?.({
        mode,
        message: isMR ? 'Quest MR Passthrough Active' : 'Quest VR Active',
      });
      return true;
    } catch {
      this.callbacks.onModeChange?.({
        mode: this.activeMode,
        message: isMR ? 'Failed to start MR session' : 'Failed to start VR session',
      });
      return false;
    } finally {
      this.pendingSessionRequest = false;
    }
  }

  private readonly handleSessionEnd = (): void => {
    if (this.activeSession) {
      this.activeSession.removeEventListener('end', this.handleSessionEnd);
    }
    this.activeSession = null;
    this.activeMode = 'none';
    this.haptics.setGamepads(null, null);
    this.resetTrackers();
    this.callbacks.onModeChange?.({ mode: 'none' });
  };

  private resetTrackers(): void {
    this.leftVel.hasPrev = false;
    this.rightVel.hasPrev = false;
    this.prevLeftPrimaryPressed = false;
    this.prevRightPrimaryPressed = false;
  }

  /**
   * Samples live WebXR head & dual controller state into the reusable Zero-GC `IInputFrame`.
   */
  public sample(
    xrFrame: XRFrame,
    camera: THREE.Camera,
    timestampSec: number,
    deltaSec: number,
  ): IInputFrame {
    this.frame.mode = 'webxr';
    this.frame.timestampSec = timestampSec;
    this.frame.deltaSec = deltaSec;

    // 1. Head pose from Three.js XR camera
    const xrCam = this.renderer.xr.getCamera() ?? camera;
    this.frame.head.tracked = true;
    this.frame.head.position.x = xrCam.position.x;
    this.frame.head.position.y = xrCam.position.y;
    this.frame.head.position.z = xrCam.position.z;
    this.frame.head.orientation.x = xrCam.quaternion.x;
    this.frame.head.orientation.y = xrCam.quaternion.y;
    this.frame.head.orientation.z = xrCam.quaternion.z;
    this.frame.head.orientation.w = xrCam.quaternion.w;
    this.tmpForward.set(0, 0, -1).applyQuaternion(xrCam.quaternion).normalize();
    this.frame.head.forward.x = this.tmpForward.x;
    this.frame.head.forward.y = this.tmpForward.y;
    this.frame.head.forward.z = this.tmpForward.z;

    // 2. Dual controllers via XRSession.inputSources
    const refSpace = this.renderer.xr.getReferenceSpace();
    const session = xrFrame.session;

    let leftGamepad: Gamepad | null = null;
    let rightGamepad: Gamepad | null = null;
    let leftTracked = false;
    let rightTracked = false;
    let leftPrimaryNow = false;
    let rightPrimaryNow = false;

    if (refSpace) {
      for (const source of session.inputSources) {
        if (source.handedness !== 'left' && source.handedness !== 'right') {
          continue;
        }
        const isLeft = source.handedness === 'left';
        const targetHand = isLeft ? this.frame.leftHand : this.frame.rightHand;
        const velTracker = isLeft ? this.leftVel : this.rightVel;

        // Prefer targetRaySpace for natural lantern pointing & aim, fallback to gripSpace
        const space = source.targetRaySpace ?? source.gripSpace;
        const xrPose = space ? xrFrame.getPose(space, refSpace) : null;
        if (xrPose) {
          this.writeHandPose(targetHand, xrPose.transform, velTracker, deltaSec);
          if (isLeft) {
            leftTracked = true;
          } else {
            rightTracked = true;
          }
        }

        const gp = source.gamepad ?? null;
        if (gp) {
          const triggerVal = gp.buttons[0]?.value ?? (gp.buttons[0]?.pressed ? 1 : 0);
          const gripVal = gp.buttons[1]?.value ?? (gp.buttons[1]?.pressed ? 1 : 0);
          updateTriggerState(targetHand.trigger, triggerVal, 0.55);
          updateTriggerState(targetHand.grip, gripVal, 0.55);

          // A / X button on xr-standard Quest Touch Plus controllers (button index 4 or 5)
          const primaryBtnPressed = Boolean(gp.buttons[4]?.pressed || gp.buttons[5]?.pressed);
          if (isLeft) {
            leftGamepad = gp;
            leftPrimaryNow = primaryBtnPressed;
          } else {
            rightGamepad = gp;
            rightPrimaryNow = primaryBtnPressed;
          }
        }
      }
    }

    if (!leftTracked) {
      this.frame.leftHand.pose.tracked = false;
      updateTriggerState(this.frame.leftHand.trigger, 0);
      updateTriggerState(this.frame.leftHand.grip, 0);
      this.leftVel.hasPrev = false;
    }
    if (!rightTracked) {
      this.frame.rightHand.pose.tracked = false;
      updateTriggerState(this.frame.rightHand.trigger, 0);
      updateTriggerState(this.frame.rightHand.grip, 0);
      this.rightVel.hasPrev = false;
    }

    this.haptics.setGamepads(leftGamepad, rightGamepad);

    const toggleEdge =
      (leftPrimaryNow && !this.prevLeftPrimaryPressed) ||
      (rightPrimaryNow && !this.prevRightPrimaryPressed);
    this.prevLeftPrimaryPressed = leftPrimaryNow;
    this.prevRightPrimaryPressed = rightPrimaryNow;

    // 3. Semantic gameplay action mapping (GDD §2)
    this.frame.actions.fireHook = this.frame.rightHand.trigger.justPressed;
    this.frame.actions.useDynamite = this.frame.leftHand.trigger.justPressed;
    this.frame.actions.togglePassthrough = toggleEdge;

    return asReadonlyInputFrame(this.frame);
  }

  private writeHandPose(
    hand: MutableHandInputState,
    transform: XRRigidTransform,
    vel: HandVelocityTracker,
    deltaSec: number,
  ): void {
    const p = transform.position;
    const o = transform.orientation;

    hand.pose.tracked = true;
    hand.pose.position.x = p.x;
    hand.pose.position.y = p.y;
    hand.pose.position.z = p.z;
    hand.pose.orientation.x = o.x;
    hand.pose.orientation.y = o.y;
    hand.pose.orientation.z = o.z;
    hand.pose.orientation.w = o.w;

    this.tmpQuat.set(o.x, o.y, o.z, o.w);
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();
    hand.pose.forward.x = this.tmpForward.x;
    hand.pose.forward.y = this.tmpForward.y;
    hand.pose.forward.z = this.tmpForward.z;

    if (vel.hasPrev && deltaSec > 1e-4) {
      const invDt = 1 / deltaSec;
      const instVx = (p.x - vel.prevX) * invDt;
      const instVy = (p.y - vel.prevY) * invDt;
      const instVz = (p.z - vel.prevZ) * invDt;
      // Exponential smoothing prevents noisy frame jitter during throws
      const alpha = 0.45;
      vel.vx += (instVx - vel.vx) * alpha;
      vel.vy += (instVy - vel.vy) * alpha;
      vel.vz += (instVz - vel.vz) * alpha;
    } else {
      vel.vx = 0;
      vel.vy = 0;
      vel.vz = 0;
      vel.hasPrev = true;
    }

    vel.prevX = p.x;
    vel.prevY = p.y;
    vel.prevZ = p.z;

    hand.pose.linearVelocity.x = vel.vx;
    hand.pose.linearVelocity.y = vel.vy;
    hand.pose.linearVelocity.z = vel.vz;
  }

  public dispose(): void {
    void this.exitSession();
  }
}
