import * as THREE from 'three';
import {
  PIVOT_POS,
  PLAYER_EYE_HEIGHT,
  SLOPE_NORMAL,
  slopeToWorld,
  type IInputFrame,
} from '../types';
import { EXPLOSION_CONSTANTS } from '../core';
import {
  asReadonlyInputFrame,
  createMutableInputFrame,
  updateTriggerState,
  type MutableInputFrame,
} from './inputFrame';

/**
 * Desktop mouse + keyboard input simulator producing Zero-GC `IInputFrame`.
 *
 * Control mapping:
 * - Standing eye reference `(0, 1.6, 0)` looking comfortably down at the 60° mine wall
 * - Right-drag (> 6px): gentle pitch/yaw micro-adjustment around the default view
 * - Left-Click / `Space`: `actions.fireHook`
 * - Right-Click (short tap) / `E`: `actions.useDynamite` (throws parabolic arc to cursor point on 60° wall)
 * - Mouse move: sweeps virtual left-hand kerosene lantern directly onto cursor point on 60° wall
 * - `M` key: `actions.togglePassthrough` (MR preview backdrop toggle)
 * - `R` key: stage restart trigger (read via `consumeRestartRequest()`)
 */
export class DesktopInputController {
  private readonly domElement: HTMLElement;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly frame: MutableInputFrame = createMutableInputFrame('desktop');

  // Default comfortable look angles toward mine wall center (0, 2.3)
  private readonly baseYawRad: number;
  private readonly basePitchRad: number;
  private yawOffsetRad = 0;
  private pitchOffsetRad = 0;

  // Pointer & keyboard edge queues
  private pointerNdcX = 0;
  private pointerNdcY = 0;
  private fireQueued = false;
  private dynamiteQueued = false;
  private passthroughQueued = false;
  private restartQueued = false;
  private leftMouseHeld = false;
  private rightMouseDown = false;
  private rightDownX = 0;
  private rightDownY = 0;
  private rightLastX = 0;
  private rightLastY = 0;
  private rightDragged = false;
  private spaceHeld = false;
  private eHeld = false;
  private mHeld = false;
  private rHeld = false;
  private lastDynamiteMs = -1000;
  private lastPassthroughMs = -1000;
  private lastRestartMs = -1000;

  // Pre-allocated math objects for Zero-GC per-frame raycasting
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2(0, 0);
  private readonly wallPlane = new THREE.Plane();
  private readonly aimTarget = new THREE.Vector3();
  private readonly handPos = new THREE.Vector3(-0.56, 1.13, -0.5);
  private readonly aimDir = new THREE.Vector3(0, -0.5, -0.866);
  private readonly lookMatrix = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly camForward = new THREE.Vector3(0, -0.5, -0.866);

  public constructor(domElement: HTMLElement, camera: THREE.PerspectiveCamera) {
    this.domElement = domElement;
    this.camera = camera;

    // Build exact 60° wall plane: N · (P - PIVOT_POS) = 0 -> N · P + constant = 0
    const wallNormal = new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z);
    const pivotPoint = new THREE.Vector3(PIVOT_POS.x, PIVOT_POS.y, PIVOT_POS.z);
    this.wallPlane.setFromNormalAndCoplanarPoint(wallNormal, pivotPoint);

    // Compute comfortable downward look angles framing pivot winch, full 60° wall, and front rail
    const center = slopeToWorld(0, 2.02, 0);
    this.aimTarget.set(center.x, center.y, center.z);
    this.camera.position.set(0, PLAYER_EYE_HEIGHT, 0);
    this.camera.lookAt(this.aimTarget);

    this.tmpEuler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.baseYawRad = this.tmpEuler.y;
    this.basePitchRad = this.tmpEuler.x;

    this.bindEvents();
  }

  public getAimWorldPoint(): THREE.Vector3 {
    return this.aimTarget;
  }

  public consumeRestartRequest(): boolean {
    if (!this.restartQueued) {
      return false;
    }
    this.restartQueued = false;
    return true;
  }

  /** Resets any right-drag view adjustment back to canonical eye look pose. */
  public resetView(): void {
    this.yawOffsetRad = 0;
    this.pitchOffsetRad = 0;
  }

  public sample(timestampSec: number, deltaSec: number): IInputFrame {
    // 1. Update desktop camera from canonical eye position + optional right-drag offset
    this.camera.position.set(0, PLAYER_EYE_HEIGHT, 0);
    this.tmpEuler.set(
      this.basePitchRad + this.pitchOffsetRad,
      this.baseYawRad + this.yawOffsetRad,
      0,
      'YXZ',
    );
    this.camera.quaternion.setFromEuler(this.tmpEuler);
    this.camera.updateMatrixWorld();

    // 2. Raycast mouse onto 60° mine wall for lantern aim & parabolic dynamite targeting
    this.pointerNdc.set(this.pointerNdcX, this.pointerNdcY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.wallPlane, this.aimTarget);
    if (!hit) {
      const fallback = slopeToWorld(0, 2.2, 0);
      this.aimTarget.set(fallback.x, fallback.y, fallback.z);
    }

    // Clamp aim target generously around work area so lantern sweeps cleanly
    this.aimTarget.x = Math.max(-3.6, Math.min(3.6, this.aimTarget.x));
    this.aimTarget.y = Math.max(-2.6, Math.min(2.2, this.aimTarget.y));

    // 3. Populate head pose
    this.frame.mode = 'desktop';
    this.frame.timestampSec = timestampSec;
    this.frame.deltaSec = deltaSec;

    this.frame.head.tracked = true;
    this.frame.head.position.x = this.camera.position.x;
    this.frame.head.position.y = this.camera.position.y;
    this.frame.head.position.z = this.camera.position.z;
    this.frame.head.orientation.x = this.camera.quaternion.x;
    this.frame.head.orientation.y = this.camera.quaternion.y;
    this.frame.head.orientation.z = this.camera.quaternion.z;
    this.frame.head.orientation.w = this.camera.quaternion.w;
    this.camForward.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    this.frame.head.forward.x = this.camForward.x;
    this.frame.head.forward.y = this.camForward.y;
    this.frame.head.forward.z = this.camForward.z;

    // 4. Populate virtual left hand (kerosene lantern + parabolic dynamite aim)
    // Positioned ergonomically on far-left so center scoreboard stays 100% unobstructed
    this.handPos.set(
      -0.56 + this.pointerNdcX * 0.08,
      1.13 + this.pointerNdcY * 0.06,
      -0.5,
    );
    this.aimDir.subVectors(this.aimTarget, this.handPos);
    const dist = Math.max(0.5, this.aimDir.length());
    this.aimDir.divideScalar(dist);

    this.lookMatrix.lookAt(this.handPos, this.aimTarget, this.tmpUp);
    this.tmpQuat.setFromRotationMatrix(this.lookMatrix);

    const leftPose = this.frame.leftHand.pose;
    leftPose.tracked = true;
    leftPose.position.x = this.handPos.x;
    leftPose.position.y = this.handPos.y;
    leftPose.position.z = this.handPos.z;
    leftPose.orientation.x = this.tmpQuat.x;
    leftPose.orientation.y = this.tmpQuat.y;
    leftPose.orientation.z = this.tmpQuat.z;
    leftPose.orientation.w = this.tmpQuat.w;
    leftPose.forward.x = this.aimDir.x;
    leftPose.forward.y = this.aimDir.y;
    leftPose.forward.z = this.aimDir.z;

    // Exact ballistic launch velocity landing cleanly at cursor's aimTarget on the 60° wall
    const flightSec = Math.max(
      0.34,
      Math.min(0.58, dist / 9.4),
    );
    leftPose.linearVelocity.x = (this.aimTarget.x - this.handPos.x) / flightSec;
    leftPose.linearVelocity.y =
      (this.aimTarget.y - this.handPos.y) / flightSec +
      0.5 * EXPLOSION_CONSTANTS.GRAVITY_MPS2 * flightSec;
    leftPose.linearVelocity.z = (this.aimTarget.z - this.handPos.z) / flightSec;

    // 5. Virtual right hand pose (winch trigger side)
    const rightPose = this.frame.rightHand.pose;
    rightPose.tracked = true;
    rightPose.position.x = 0.36;
    rightPose.position.y = 1.18;
    rightPose.position.z = -0.38;
    rightPose.forward.x = this.camForward.x;
    rightPose.forward.y = this.camForward.y;
    rightPose.forward.z = this.camForward.z;

    // 6. Trigger & action edge updates
    const fireNow = this.fireQueued;
    const dynamiteNow = this.dynamiteQueued;
    const passthroughNow = this.passthroughQueued;

    updateTriggerState(this.frame.rightHand.trigger, this.leftMouseHeld || this.spaceHeld || fireNow ? 1 : 0);
    updateTriggerState(this.frame.leftHand.trigger, this.eHeld || dynamiteNow ? 1 : 0);

    this.frame.actions.fireHook = fireNow;
    this.frame.actions.useDynamite = dynamiteNow;
    this.frame.actions.togglePassthrough = passthroughNow;

    this.fireQueued = false;
    this.dynamiteQueued = false;
    this.passthroughQueued = false;

    return asReadonlyInputFrame(this.frame);
  }

  public dispose(): void {
    this.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  private bindEvents(): void {
    this.domElement.addEventListener('pointermove', this.onPointerMove);
    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  private updatePointerNdc(clientX: number, clientY: number): void {
    const rect = this.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    this.pointerNdcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdcY = -((clientY - rect.top) / rect.height) * 2 + 1;
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    this.updatePointerNdc(e.clientX, e.clientY);

    if (this.rightMouseDown) {
      const totalDist = Math.hypot(e.clientX - this.rightDownX, e.clientY - this.rightDownY);
      if (totalDist > 6) {
        this.rightDragged = true;
      }
      if (this.rightDragged) {
        const dx = e.clientX - this.rightLastX;
        const dy = e.clientY - this.rightLastY;
        const sensitivity = 0.0028;
        this.yawOffsetRad = Math.max(-0.48, Math.min(0.48, this.yawOffsetRad - dx * sensitivity));
        this.pitchOffsetRad = Math.max(
          -0.38,
          Math.min(0.38, this.pitchOffsetRad - dy * sensitivity),
        );
      }
      this.rightLastX = e.clientX;
      this.rightLastY = e.clientY;
    }
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.updatePointerNdc(e.clientX, e.clientY);
    if (e.button === 0) {
      this.leftMouseHeld = true;
      this.fireQueued = true;
    } else if (e.button === 2) {
      this.rightMouseDown = true;
      this.rightDragged = false;
      this.rightDownX = e.clientX;
      this.rightDownY = e.clientY;
      this.rightLastX = e.clientX;
      this.rightLastY = e.clientY;
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.button === 0) {
      this.leftMouseHeld = false;
    } else if (e.button === 2) {
      if (this.rightMouseDown && !this.rightDragged) {
        // Short right-click (without drag) throws / slides dynamite
        this.dynamiteQueued = true;
      }
      this.rightMouseDown = false;
      this.rightDragged = false;
    }
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) {
      return;
    }
    const now = performance.now();
    if (e.code === 'Space') {
      e.preventDefault();
      if (!this.spaceHeld) {
        this.spaceHeld = true;
        this.fireQueued = true;
      }
    } else if (e.code === 'KeyE') {
      if (!this.eHeld && now - this.lastDynamiteMs > 140) {
        this.eHeld = true;
        this.lastDynamiteMs = now;
        this.dynamiteQueued = true;
      }
    } else if (e.code === 'KeyM') {
      if (!this.mHeld && now - this.lastPassthroughMs > 140) {
        this.mHeld = true;
        this.lastPassthroughMs = now;
        this.passthroughQueued = true;
      }
    } else if (e.code === 'KeyR') {
      if (!this.rHeld && now - this.lastRestartMs > 140) {
        this.rHeld = true;
        this.lastRestartMs = now;
        this.restartQueued = true;
      }
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      this.spaceHeld = false;
    } else if (e.code === 'KeyE') {
      this.eHeld = false;
    } else if (e.code === 'KeyM') {
      this.mHeld = false;
    } else if (e.code === 'KeyR') {
      this.rHeld = false;
    }
  };

  private readonly onBlur = (): void => {
    this.leftMouseHeld = false;
    this.rightMouseDown = false;
    this.rightDragged = false;
    this.spaceHeld = false;
    this.eHeld = false;
    this.mHeld = false;
    this.rHeld = false;
  };
}
