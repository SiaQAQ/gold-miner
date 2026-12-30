import * as THREE from 'three';
import {
  FRONT_RAIL_Z,
  PIVOT_POS,
  PLAYER_EYE_HEIGHT,
  SLOPE_DOWN,
  SLOPE_NORMAL,
  SLOPE_RIGHT,
  slopeToWorld,
  slopeToWorldInto,
  type CableRig,
  type GameSnapshot,
  type HookClawRig,
  type IAssetFactory,
  type LanternRig,
  type MineEnvironmentRig,
  type MutableVec3,
  type OreEntity,
  type ScoreboardSignRig,
} from '../types';
import { GameEngine, HOOK_CONSTANTS, STAGE_CONSTANTS } from '../core';
import {
  DesktopInputController,
  WebXRSessionManager,
  bindCoreHaptics,
  type ActiveXRMode,
} from '../xr';
import { VfxPool } from './vfxPool';

export interface SceneControllerOptions {
  readonly container: HTMLElement;
  readonly factory: IAssetFactory;
  readonly engine?: GameEngine;
  readonly onXRModeChange?: (mode: ActiveXRMode, message?: string) => void;
  readonly onStatusMessage?: (message: string) => void;
}

export interface DebugInspectionAPI {
  getSnapshot: () => GameSnapshot;
  getDrawCalls: () => number;
  getTriangles: () => number;
  fireHookNow: () => void;
  useDynamiteNow: () => void;
  togglePassthroughNow: () => void;
  restartStage: () => void;
}

const MAX_RACK_DYNAMITES = 8;
const MAX_THROWN_MESHES = 8;

/**
 * Main Three.js scene orchestrator for Gold Miner VR (Phase 1B).
 *
 * Strict architecture rules:
 * - Depends ONLY on `IAssetFactory` via constructor injection (1-line Greybox -> PBR swap).
 * - Zero real-time shadow maps (`renderer.shadowMap.enabled = false`).
 * - Zero-GC per-frame render loop inside `renderer.setAnimationLoop`.
 */
export class SceneController {
  public readonly engine: GameEngine;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly xrManager: WebXRSessionManager;
  public readonly desktopInput: DesktopInputController;

  private readonly container: HTMLElement;
  private readonly factory: IAssetFactory;
  private readonly onStatusMessage?: (message: string) => void;

  // Rigs instantiated exclusively through IAssetFactory
  private readonly envRig: MineEnvironmentRig;
  private readonly elevatorCage: THREE.Group;
  private readonly scoreboardRig: ScoreboardSignRig;
  private readonly hookClawRig: HookClawRig;
  private readonly cableRig: CableRig;
  private readonly lanternRig: LanternRig;
  private readonly slidingDynamiteMesh: THREE.Object3D;
  private readonly thrownDynamiteMeshes: THREE.Object3D[] = [];
  private readonly railDynamiteMeshes: THREE.Object3D[] = [];
  private readonly oreGroup = new THREE.Group();
  private readonly oreMeshes = new Map<string, THREE.Object3D>();
  private readonly vfx: VfxPool;
  private readonly mrPreviewGrid: THREE.GridHelper;

  private readonly vrBgColor = new THREE.Color(0x1b2028);
  private readonly mrDesktopBgColor = new THREE.Color(0x526a7d);
  private readonly slopeBasisQuat = new THREE.Quaternion();
  private readonly zAxis = new THREE.Vector3(0, 0, 1);

  // Per-frame Zero-GC scratch variables
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpPosA: MutableVec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpPosB: MutableVec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpAimPos: MutableVec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpWallPlane = new THREE.Plane();
  private readonly tmpRay = new THREE.Ray();
  private readonly tmpHitVec = new THREE.Vector3();

  private currentClawOpen = 0.72;
  private lastTimestampMs = 0;
  private elapsedSec = 0;
  private lastMysterySeq = 0;
  private lastRenderedLevelKey = '';
  private lastPassthroughState: boolean | null = null;
  private lastTelemetrySyncSec = -1;
  private desktopShakeSec = 0;
  private desktopShakeMag = 0;
  private injectedFireHook = false;
  private injectedUseDynamite = false;
  private injectedTogglePassthrough = false;

  private readonly unsubBus: Array<() => void> = [];
  private readonly unbindHaptics: () => void;
  private disposed = false;

  public constructor(options: SceneControllerOptions) {
    this.container = options.container;
    this.factory = options.factory;
    this.engine = options.engine ?? new GameEngine();
    this.onStatusMessage = options.onStatusMessage;

    // 1. WebGLRenderer (Quest 3S safe: alpha enabled for immersive-ar, NO shadow maps)
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(
      this.container.clientWidth || window.innerWidth,
      this.container.clientHeight || window.innerHeight,
    );
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.xr.enabled = true;
    this.container.appendChild(this.renderer.domElement);

    // 2. Scene & Camera (canonical standing eye height 1.6m looking at 60° wall)
    this.scene = new THREE.Scene();
    this.scene.background = this.vrBgColor;

    const aspect =
      (this.container.clientWidth || window.innerWidth) /
      Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(68, aspect, 0.05, 80);
    this.camera.position.set(0, PLAYER_EYE_HEIGHT, 0);
    const wallCenter = slopeToWorld(0, 2.02, 0);
    this.camera.lookAt(wallCenter.x, wallCenter.y, wallCenter.z);

    // Precompute exact 60° wall basis quaternion {X = R, Y = -D, Z = N}
    const basisMat = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(SLOPE_RIGHT.x, SLOPE_RIGHT.y, SLOPE_RIGHT.z),
      new THREE.Vector3(-SLOPE_DOWN.x, -SLOPE_DOWN.y, -SLOPE_DOWN.z),
      new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z),
    );
    this.slopeBasisQuat.setFromRotationMatrix(basisMat);

    this.tmpWallPlane.setFromNormalAndCoplanarPoint(
      new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z),
      new THREE.Vector3(PIVOT_POS.x, PIVOT_POS.y, PIVOT_POS.z),
    );

    // 3. Base atmospheric cavern lighting (ART_BIBLE: cool slate fill + warm lantern hero)
    const hemi = new THREE.HemisphereLight(0x9bb2cc, 0x1b2028, 0.9);
    this.scene.add(hemi);

    const rimDir = new THREE.DirectionalLight(0xc2d5eb, 0.65);
    rimDir.position.set(2.5, 5.0, 3.0);
    this.scene.add(rimDir);

    // 4. Assemble world exclusively through IAssetFactory
    this.envRig = this.factory.createMineEnvironment(this.renderer);
    this.scene.add(this.envRig.root);
    if (this.envRig.root.userData.envMap instanceof THREE.Texture) {
      this.scene.environment = this.envRig.root.userData.envMap;
    }

    this.elevatorCage = this.factory.createElevatorCage();
    this.scene.add(this.elevatorCage);

    this.scoreboardRig = this.factory.createScoreboardSign();
    this.scene.add(this.scoreboardRig.root);

    this.hookClawRig = this.factory.createHookClaw();
    this.scene.add(this.hookClawRig.root);

    this.cableRig = this.factory.createCable();
    this.scene.add(this.cableRig.root);

    this.lanternRig = this.factory.createLantern();
    this.scene.add(this.lanternRig.root);

    // Pooled dynamite visuals (1 cable-sliding + 8 thrown + 8 guardrail rack)
    this.slidingDynamiteMesh = this.factory.createDynamite();
    this.slidingDynamiteMesh.visible = false;
    this.scene.add(this.slidingDynamiteMesh);

    for (let i = 0; i < MAX_THROWN_MESHES; i++) {
      const stick = this.factory.createDynamite();
      stick.visible = false;
      this.thrownDynamiteMeshes.push(stick);
      this.scene.add(stick);
    }

    // Diegetic dynamite rack clipped cleanly along front-right guardrail (zero-text ammo indicator)
    for (let i = 0; i < MAX_RACK_DYNAMITES; i++) {
      const stick = this.factory.createDynamite();
      stick.scale.setScalar(0.54);
      stick.position.set(0.24 + i * 0.072, 0.89, FRONT_RAIL_Z + 0.01);
      stick.rotation.set(0.22, 0, -0.06);
      this.railDynamiteMeshes.push(stick);
      this.scene.add(stick);
    }

    // Subtle spatial reference grid shown ONLY during desktop MR preview mode
    this.mrPreviewGrid = new THREE.GridHelper(12, 24, 0x9cd6eb, 0x6b8aa0);
    this.mrPreviewGrid.position.set(0, -0.01, -1.5);
    this.mrPreviewGrid.visible = false;
    this.scene.add(this.mrPreviewGrid);

    this.oreGroup.name = 'MineWallOres';
    this.scene.add(this.oreGroup);

    this.vfx = new VfxPool();
    this.scene.add(this.vfx.root);

    // 5. Dual Input Controllers & Quest 3S Haptics
    this.desktopInput = new DesktopInputController(this.renderer.domElement, this.camera);
    this.xrManager = new WebXRSessionManager(this.renderer, {
      onModeChange: (evt) => {
        if (evt.mode === 'immersive-ar') {
          this.engine.setPassthroughMode(true);
        } else if (evt.mode === 'immersive-vr') {
          this.engine.setPassthroughMode(false);
        }
        options.onXRModeChange?.(evt.mode, evt.message);
        if (evt.message) {
          this.onStatusMessage?.(evt.message);
        }
      },
    });
    this.unbindHaptics = bindCoreHaptics(this.engine.bus, this.xrManager.haptics);

    // 6. Subscribe to TypedEventBus for explosions & score popups
    this.bindGameplayEvents();

    // 7. Initial ore sync & window resize
    this.syncOreRegistry(this.engine.getSnapshot());
    window.addEventListener('resize', this.onResize);
  }

  public start(): void {
    this.lastTimestampMs = performance.now();
    this.renderer.setAnimationLoop(this.onAnimationFrame);
  }

  public enterVR(): Promise<boolean> {
    return this.xrManager.enterVR();
  }

  public enterMR(): Promise<boolean> {
    return this.xrManager.enterMR(true);
  }

  public restartStage(): void {
    this.engine.restartNextPlaytestStage();
    this.syncOreRegistry(this.engine.getSnapshot());
  }

  public getDebugAPI(): DebugInspectionAPI {
    return {
      getSnapshot: () => this.engine.getSnapshot(),
      getDrawCalls: () => this.renderer.info.render.calls,
      getTriangles: () => this.renderer.info.render.triangles,
      fireHookNow: () => {
        this.injectedFireHook = true;
      },
      useDynamiteNow: () => {
        this.injectedUseDynamite = true;
      },
      togglePassthroughNow: () => {
        this.injectedTogglePassthrough = true;
      },
      restartStage: () => this.restartStage(),
    };
  }

  private bindGameplayEvents(): void {
    this.unsubBus.push(
      this.engine.bus.on('explosion', (evt) => {
        const isTnt = evt.source === 'tnt';
        this.vfx.spawnExplosion(evt.worldPos, evt.radius, isTnt);
        if (!this.xrManager.isPresenting()) {
          this.desktopShakeSec = isTnt ? 0.24 : 0.14;
          this.desktopShakeMag = isTnt ? 0.045 : 0.022;
        }
      }),
    );

    this.unsubBus.push(
      this.engine.bus.on('ore_collected', (evt) => {
        const mystery = this.engine.getLastMysteryReward();
        if (evt.oreType === 'mystery_bag' && mystery && mystery.seq !== this.lastMysterySeq) {
          this.lastMysterySeq = mystery.seq;
          if (mystery.kind === 'dynamite') {
            this.vfx.spawnPopup('+1 TNT', evt.worldPos, '#ff8559');
            return;
          }
          if (mystery.kind === 'strength') {
            this.vfx.spawnPopup(`+${evt.value} ⚡`, evt.worldPos, '#7bf2ff');
            return;
          }
        }
        const color =
          evt.oreType === 'diamond'
            ? '#8ef7ff'
            : evt.value >= 250
              ? '#ffd966'
              : '#f0e6d2';
        this.vfx.spawnPopup(`+${evt.value}`, evt.worldPos, color);
      }),
    );

    this.unsubBus.push(
      this.engine.bus.on('level_clear', (evt) => {
        this.vfx.spawnPopup(`#${evt.level + 1}`, PIVOT_POS, '#72f5a6');
      }),
    );
  }

  private readonly onAnimationFrame = (timestampMs: number, xrFrame?: XRFrame): void => {
    if (this.disposed) {
      return;
    }

    const rawDelta =
      this.lastTimestampMs > 0 ? (timestampMs - this.lastTimestampMs) / 1000 : 1 / 72;
    this.lastTimestampMs = timestampMs;
    const dt = Math.min(Math.max(rawDelta, 0), 0.05);
    this.elapsedSec += dt;

    // 1. Sample unified Zero-GC IInputFrame (Quest 3S WebXR or Desktop Simulator)
    const isXR = this.xrManager.isPresenting() && xrFrame !== undefined;
    const input = isXR
      ? this.xrManager.sample(xrFrame, this.camera, timestampMs / 1000, dt)
      : this.desktopInput.sample(timestampMs / 1000, dt);

    // Apply programmatic test triggers if requested (used only by automated self-checks)
    if (this.injectedFireHook || this.injectedUseDynamite || this.injectedTogglePassthrough) {
      const mutableActions = input.actions as {
        fireHook: boolean;
        useDynamite: boolean;
        togglePassthrough: boolean;
      };
      if (this.injectedFireHook) {
        mutableActions.fireHook = true;
        this.injectedFireHook = false;
      }
      if (this.injectedUseDynamite) {
        mutableActions.useDynamite = true;
        this.injectedUseDynamite = false;
      }
      if (this.injectedTogglePassthrough) {
        mutableActions.togglePassthrough = true;
        this.injectedTogglePassthrough = false;
      }
    }

    // Handle desktop R-key quick restart
    if (!isXR && this.desktopInput.consumeRestartRequest()) {
      this.engine.restartNextPlaytestStage();
    }

    // 2. Step pure core simulation
    this.engine.step(input);
    const snap = this.engine.getSnapshot();

    // 3. Synchronize visual scene (Zero-GC)
    this.syncOreRegistry(snap);
    this.syncOres(snap, dt);
    this.syncHookAndCable(snap, dt);
    this.syncDynamites(snap, dt);
    this.syncLanternAndAim(input, isXR);
    this.syncPassthroughVisuals(snap.passthroughMode, isXR);
    this.scoreboardRig.updateDigits({
      money: snap.money,
      targetMoney: snap.targetMoney,
      timeRemainingSec: snap.timeRemainingSec,
      level: snap.level,
    });

    // Update pooled VFX (freeze burst animation briefly during 50ms TNT hit-stop for impact!)
    const hitStop = this.engine.getHitStopRemainingSec();
    this.vfx.update(hitStop > 0 ? dt * 0.15 : dt);

    // Subtle desktop-only explosion shake (never shake XR camera!)
    if (!isXR && this.desktopShakeSec > 0) {
      this.desktopShakeSec = Math.max(0, this.desktopShakeSec - dt);
      const decay = this.desktopShakeSec / 0.24;
      const amp = this.desktopShakeMag * decay;
      this.camera.position.x += Math.sin(this.elapsedSec * 75) * amp;
      this.camera.position.y += Math.cos(this.elapsedSec * 92) * amp;
    }

    this.renderer.render(this.scene, this.camera);
    this.syncContainerTelemetry(snap);
  };

  private syncContainerTelemetry(snap: GameSnapshot): void {
    if (this.elapsedSec - this.lastTelemetrySyncSec < 0.15) {
      return;
    }
    this.lastTelemetrySyncSec = this.elapsedSec;
    const ds = this.container.dataset;
    ds.level = String(snap.level);
    ds.money = String(snap.money);
    ds.targetMoney = String(snap.targetMoney);
    ds.dynamite = String(snap.dynamiteCount);
    ds.hookState = snap.hook.state;
    ds.mr = snap.passthroughMode ? 'on' : 'off';
    ds.drawCalls = String(this.renderer.info.render.calls);
    ds.triangles = String(this.renderer.info.render.triangles);

    let destroyedRocks = 0;
    let destroyedValuables = 0;
    for (let i = 0; i < snap.ores.length; i++) {
      const o = snap.ores[i];
      if (!o.destroyed) {
        continue;
      }
      if (
        o.type === 'gold_small' ||
        o.type === 'gold_medium' ||
        o.type === 'gold_large' ||
        o.type === 'diamond'
      ) {
        destroyedValuables++;
      } else {
        destroyedRocks++;
      }
    }
    ds.destroyedHazards = String(destroyedRocks);
    ds.destroyedGoldDiamond = String(destroyedValuables);
  }

  private syncOreRegistry(snap: GameSnapshot): void {
    const firstId = snap.ores.length > 0 ? snap.ores[0].id : 'empty';
    const key = `${snap.level}:${snap.ores.length}:${firstId}`;
    if (key === this.lastRenderedLevelKey) {
      return;
    }
    this.lastRenderedLevelKey = key;

    // Remove previous stage ore nodes cleanly (shared geometries/materials stay alive in factory)
    while (this.oreGroup.children.length > 0) {
      this.oreGroup.remove(this.oreGroup.children[0]);
    }
    this.oreMeshes.clear();

    for (let i = 0; i < snap.ores.length; i++) {
      const ore = snap.ores[i];
      const mesh = this.factory.createOre(ore.type, ore.visualSeed);
      this.positionOreMesh(mesh, ore);
      this.oreGroup.add(mesh);
      this.oreMeshes.set(ore.id, mesh);
    }
  }

  private positionOreMesh(mesh: THREE.Object3D, ore: OreEntity): void {
    slopeToWorldInto(ore.u, ore.v, ore.normalOffset, this.tmpPosA);
    mesh.position.set(this.tmpPosA.x, this.tmpPosA.y, this.tmpPosA.z);
    if (ore.type === 'tnt') {
      // Orient TNT barrel cleanly upright along the 60° wall slope
      mesh.quaternion.copy(this.slopeBasisQuat);
    }
  }

  private syncOres(snap: GameSnapshot, dt: number): void {
    const ores = snap.ores;
    for (let i = 0; i < ores.length; i++) {
      const ore = ores[i];
      const mesh = this.oreMeshes.get(ore.id);
      if (!mesh) {
        continue;
      }

      const alive = !ore.collected && !ore.destroyed;
      mesh.visible = alive;
      if (!alive) {
        continue;
      }

      this.positionOreMesh(mesh, ore);

      if (ore.type === 'diamond') {
        mesh.rotation.y += dt * 1.4;
      } else if (ore.type === 'mole' && ore.patrolSpeed !== undefined) {
        mesh.quaternion.copy(this.slopeBasisQuat);
        if (ore.patrolSpeed < 0) {
          mesh.rotateY(Math.PI);
        }
      }
    }
  }

  private syncHookAndCable(snap: GameSnapshot, dt: number): void {
    const hook = snap.hook;
    const isHeavyHaul =
      hook.state === 'retracting' && this.engine.getRetractLoadWeight() >= 2.8;

    const normalOffset =
      hook.caughtOreId !== null
        ? STAGE_CONSTANTS.CAUGHT_ORE_NORMAL_OFFSET_M
        : STAGE_CONSTANTS.DEFAULT_ORE_NORMAL_OFFSET_M;

    slopeToWorldInto(hook.tipSlope.u, hook.tipSlope.v, normalOffset, this.tmpPosA);

    // Subtle tight-cable micro-vibration when winching heavy boulders or giant gold
    if (isHeavyHaul) {
      const load01 = Math.min(1, this.engine.getRetractLoadWeight() / 8.5);
      const jitter = Math.sin(this.elapsedSec * 62) * (0.004 + load01 * 0.008);
      this.tmpPosA.x += Math.cos(hook.angleRad) * jitter;
      this.tmpPosA.y += Math.sin(hook.angleRad) * jitter * 0.4;
    }

    this.hookClawRig.root.position.set(this.tmpPosA.x, this.tmpPosA.y, this.tmpPosA.z);
    this.tmpQuat.setFromAxisAngle(this.zAxis, hook.angleRad);
    this.hookClawRig.root.quaternion.copy(this.slopeBasisQuat).multiply(this.tmpQuat);

    // Smooth articulated iron claw open/close state
    let targetOpen = 0.72;
    if (hook.state === 'extending') {
      targetOpen = 1.0;
    } else if (hook.caughtOreId !== null) {
      targetOpen = 0.06;
    } else if (hook.state === 'retracting') {
      targetOpen = 0.35;
    }
    this.currentClawOpen += (targetOpen - this.currentClawOpen) * Math.min(1, dt * 18);
    this.hookClawRig.setOpenAmount(this.currentClawOpen);

    // Cable endpoint stops cleanly at the claw collar (slightly up-cable from tip)
    const collarLen = Math.max(0.05, hook.length - 0.12);
    slopeToWorldInto(
      Math.sin(hook.angleRad) * collarLen,
      Math.cos(hook.angleRad) * collarLen,
      normalOffset,
      this.tmpPosB,
    );
    if (isHeavyHaul) {
      const load01 = Math.min(1, this.engine.getRetractLoadWeight() / 8.5);
      this.tmpPosB.x += Math.sin(this.elapsedSec * 62) * (0.003 + load01 * 0.006);
    }
    this.cableRig.updateEndpoints(PIVOT_POS, this.tmpPosB);

    // Restrained dashed swing guide projected on 60° wall ONLY while swinging
    this.vfx.updateSwingGuide(
      hook.state === 'swinging' && snap.phase === 'playing',
      hook.angleRad,
      HOOK_CONSTANTS.REST_LENGTH_M,
    );
  }

  private syncDynamites(snap: GameSnapshot, dt: number): void {
    // 1. Cable-sliding dynamite during `blasting`
    const slide = this.engine.getSlidingDynamite();
    this.slidingDynamiteMesh.visible = slide.active;
    if (slide.active) {
      this.slidingDynamiteMesh.position.set(
        slide.worldPos.x,
        slide.worldPos.y,
        slide.worldPos.z,
      );
      this.slidingDynamiteMesh.rotation.z += dt * 14;
    }

    // 2. Parabolic thrown dynamite sticks in flight
    const thrown = this.engine.getThrownDynamites();
    for (let i = 0; i < this.thrownDynamiteMeshes.length; i++) {
      const mesh = this.thrownDynamiteMeshes[i];
      const slot = thrown[i];
      if (!slot || !slot.active) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      mesh.position.set(slot.position.x, slot.position.y, slot.position.z);
      mesh.rotation.x += dt * 9.5;
      mesh.rotation.z += dt * 6.0;
    }

    // 3. Guardrail diegetic dynamite count rack
    for (let i = 0; i < this.railDynamiteMeshes.length; i++) {
      this.railDynamiteMeshes[i].visible = i < snap.dynamiteCount;
    }
  }

  private syncLanternAndAim(input: { leftHand: { pose: { tracked: boolean; position: MutableVec3; orientation: { x: number; y: number; z: number; w: number }; forward: MutableVec3 } } }, isXR: boolean): void {
    const pose = input.leftHand.pose;
    if (pose.tracked) {
      this.lanternRig.root.position.set(pose.position.x, pose.position.y, pose.position.z);
      this.lanternRig.root.quaternion.set(
        pose.orientation.x,
        pose.orientation.y,
        pose.orientation.z,
        pose.orientation.w,
      );
    } else {
      this.lanternRig.root.position.set(-0.42, 1.18, FRONT_RAIL_Z + 0.04);
      this.lanternRig.root.quaternion.identity();
    }

    // Gentle organic kerosene flame flicker
    const flicker =
      1.0 +
      Math.sin(this.elapsedSec * 15.7) * 0.055 +
      Math.sin(this.elapsedSec * 27.3) * 0.035;
    this.lanternRig.setIntensity(flicker);

    // Subtle lantern/throw focus ring on 60° wall
    if (!isXR) {
      const pt = this.desktopInput.getAimWorldPoint();
      this.tmpAimPos.x = pt.x;
      this.tmpAimPos.y = pt.y;
      this.tmpAimPos.z = pt.z;
      this.vfx.updateAimIndicator(true, this.tmpAimPos);
    } else if (pose.tracked) {
      this.tmpRay.origin.set(pose.position.x, pose.position.y, pose.position.z);
      this.tmpRay.direction.set(pose.forward.x, pose.forward.y, pose.forward.z).normalize();
      const hit = this.tmpRay.intersectPlane(this.tmpWallPlane, this.tmpHitVec);
      if (hit) {
        this.tmpAimPos.x = this.tmpHitVec.x;
        this.tmpAimPos.y = this.tmpHitVec.y;
        this.tmpAimPos.z = this.tmpHitVec.z;
        this.vfx.updateAimIndicator(true, this.tmpAimPos);
      } else {
        this.vfx.updateAimIndicator(false, this.tmpAimPos);
      }
    } else {
      this.vfx.updateAimIndicator(false, this.tmpAimPos);
    }
  }

  private syncPassthroughVisuals(passthrough: boolean, isXR: boolean): void {
    const modeChanged = this.lastPassthroughState !== passthrough;
    if (modeChanged) {
      const hadPrevious = this.lastPassthroughState !== null;
      this.lastPassthroughState = passthrough;
      this.envRig.setPassthroughMode(passthrough);
      if (hadPrevious && !isXR) {
        this.onStatusMessage?.(passthrough ? 'MR Preview ON (M)' : 'VR Cavern ON (M)');
      }
    }

    if (isXR && this.xrManager.getActiveMode() === 'immersive-ar') {
      // True Quest 3S color passthrough: clear alpha 0 with null background
      if (this.scene.background !== null) {
        this.scene.background = null;
        this.renderer.setClearAlpha(0);
      }
      this.mrPreviewGrid.visible = false;
      return;
    }

    if (passthrough) {
      if (this.scene.background !== this.mrDesktopBgColor) {
        this.scene.background = this.mrDesktopBgColor;
        this.renderer.setClearAlpha(1);
      }
      this.mrPreviewGrid.visible = !isXR;
    } else {
      if (this.scene.background !== this.vrBgColor) {
        this.scene.background = this.vrBgColor;
        this.renderer.setClearAlpha(1);
      }
      this.mrPreviewGrid.visible = false;
    }
  }

  private readonly onResize = (): void => {
    if (this.disposed || this.xrManager.isPresenting()) {
      return;
    }
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('resize', this.onResize);
    for (let i = 0; i < this.unsubBus.length; i++) {
      this.unsubBus[i]();
    }
    this.unbindHaptics();
    this.desktopInput.dispose();
    this.xrManager.dispose();
    this.vfx.dispose();
    this.factory.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
