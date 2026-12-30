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
  type AssetFactoryStyle,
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
  getArtStyle: () => AssetFactoryStyle;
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
 * Main Three.js scene orchestrator for Gold Miner VR (Phase 1B + Phase 1M PBR switch).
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
  private readonly isPbrStyle: boolean;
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

  // Mode-calibrated lighting references (prevents Greybox ambient stacking on PBR dark cavern)
  private readonly ownedLights: THREE.Light[] = [];
  private pbrHemiLight: THREE.HemisphereLight | null = null;
  private pbrRimLight: THREE.DirectionalLight | null = null;
  private pbrGantryBounce: THREE.PointLight | null = null;
  private pbrLanternWallRake: THREE.PointLight | null = null;
  private readonly pbrCavernFog: THREE.FogExp2 | null = null;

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
    this.isPbrStyle = options.factory.style === 'pbr';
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

    // 3. Assemble mine environment first so PMREM & factory-owned lighting flags are known
    this.envRig = this.factory.createMineEnvironment(this.renderer);
    this.scene.add(this.envRig.root);
    if (this.envRig.root.userData.envMap instanceof THREE.Texture) {
      this.scene.environment = this.envRig.root.userData.envMap;
    }

    // 4. Mode-calibrated atmospheric lighting (never stack bright Greybox ambient onto PBR dark cavern)
    const factoryHasOwnLights = this.envRig.root.userData.hasCavernLights === true;
    if (!factoryHasOwnLights) {
      if (this.isPbrStyle) {
        // BG3 Underdark/Grymforge dark-cavern chiaroscuro rig (no shadow maps, no washout)
        this.pbrCavernFog = new THREE.FogExp2(0x161b23, 0.042);
        this.scene.fog = this.pbrCavernFog;

        this.pbrHemiLight = new THREE.HemisphereLight(0x7d9cc2, 0x181e28, 0.62);
        this.scene.add(this.pbrHemiLight);
        this.ownedLights.push(this.pbrHemiLight);

        this.pbrRimLight = new THREE.DirectionalLight(0xa3c2e6, 0.92);
        this.pbrRimLight.position.set(3.4, 6.0, -1.6);
        this.pbrRimLight.target.position.set(0, -0.4, -3.5);
        this.scene.add(this.pbrRimLight);
        this.scene.add(this.pbrRimLight.target);
        this.ownedLights.push(this.pbrRimLight);

        this.pbrGantryBounce = new THREE.PointLight(0xe59240, 4.4, 10.5, 1.55);
        this.pbrGantryBounce.position.set(-2.1, 2.35, -3.6);
        this.scene.add(this.pbrGantryBounce);
        this.ownedLights.push(this.pbrGantryBounce);

        const deckFill = new THREE.PointLight(0x96b3d4, 1.35, 5.8, 1.75);
        deckFill.position.set(0.85, 2.0, 0.55);
        this.scene.add(deckFill);
        this.ownedLights.push(deckFill);

        // Warm amber raking bounce on 60° wall synced to player's handheld lantern sweep
        this.pbrLanternWallRake = new THREE.PointLight(0xffae52, 4.8, 7.8, 1.5);
        this.scene.add(this.pbrLanternWallRake);
        this.ownedLights.push(this.pbrLanternWallRake);
      } else {
        // Phase 1B Greybox readability lighting
        const hemi = new THREE.HemisphereLight(0x9bb2cc, 0x1b2028, 0.9);
        this.scene.add(hemi);
        this.ownedLights.push(hemi);

        const rimDir = new THREE.DirectionalLight(0xc2d5eb, 0.65);
        rimDir.position.set(2.5, 5.0, 3.0);
        this.scene.add(rimDir);
        this.ownedLights.push(rimDir);
      }
    }

    // 5. Assemble remaining world rigs exclusively through IAssetFactory
    this.elevatorCage = this.factory.createElevatorCage();
    this.scene.add(this.elevatorCage);

    this.scoreboardRig = this.factory.createScoreboardSign();
    if (this.scoreboardRig.root.position.lengthSq() < 1e-6) {
      // Mount local-origin diegetic scoreboard cleanly in upper-left cage bay (unobstructed wall view)
      this.scoreboardRig.root.position.set(-0.56, 1.43, FRONT_RAIL_Z - 0.22);
      this.scoreboardRig.root.rotation.set(0.06, 0.40, 0);
      this.scoreboardRig.root.scale.setScalar(0.46);
    }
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
    const railRackY = this.isPbrStyle ? 1.035 : 0.89;
    for (let i = 0; i < MAX_RACK_DYNAMITES; i++) {
      const stick = this.factory.createDynamite();
      stick.scale.setScalar(0.54);
      stick.position.set(0.24 + i * 0.072, railRackY, FRONT_RAIL_Z + 0.01);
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

    // 6. Dual Input Controllers & Quest 3S Haptics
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

    // 7. Subscribe to TypedEventBus for explosions & score popups
    this.bindGameplayEvents();

    // 8. Initial ore sync & window resize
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
      getArtStyle: () => this.factory.style,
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
    ds.artStyle = this.factory.style;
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
      if (this.isPbrStyle) {
        // Align PBR ores to 60° wall normal (+Z faces player, -Z host rock embeds cleanly into wall)
        const seedSpinZ = mesh.rotation.z;
        const seedSpinY = mesh.rotation.y;
        mesh.quaternion.copy(this.slopeBasisQuat);
        if (ore.type === 'tnt' || ore.type === 'mystery_bag') {
          mesh.rotateY(seedSpinY);
        } else if (ore.type !== 'mole') {
          mesh.rotateZ(seedSpinZ);
        }
      } else if (ore.type === 'tnt') {
        mesh.quaternion.copy(this.slopeBasisQuat);
      }
      this.positionOreMesh(mesh, ore);
      this.oreGroup.add(mesh);
      this.oreMeshes.set(ore.id, mesh);
    }
  }

  private positionOreMesh(mesh: THREE.Object3D, ore: OreEntity): void {
    const visualNormalOffset =
      this.isPbrStyle && ore.type === 'tnt' ? ore.normalOffset + 0.08 : ore.normalOffset;
    slopeToWorldInto(ore.u, ore.v, visualNormalOffset, this.tmpPosA);
    mesh.position.set(this.tmpPosA.x, this.tmpPosA.y, this.tmpPosA.z);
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
        if (this.isPbrStyle) {
          mesh.rotateY(dt * 1.1);
        } else {
          mesh.rotation.y += dt * 1.4;
        }
      } else if (ore.type === 'mole' && ore.patrolSpeed !== undefined) {
        mesh.quaternion.copy(this.slopeBasisQuat);
        if (this.isPbrStyle) {
          mesh.rotateY(ore.patrolSpeed >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        } else if (ore.patrolSpeed < 0) {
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

    if (this.isPbrStyle) {
      // PBR claw root is at the top swivel eye (y=0) with jaws extending down ~0.26m to the grip center
      const clawRootLen = Math.max(0.04, hook.length - 0.26);
      slopeToWorldInto(
        Math.sin(hook.angleRad) * clawRootLen,
        Math.cos(hook.angleRad) * clawRootLen,
        normalOffset,
        this.tmpPosA,
      );
    } else {
      slopeToWorldInto(hook.tipSlope.u, hook.tipSlope.v, normalOffset, this.tmpPosA);
    }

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

    // Cable endpoint stops cleanly at the claw collar / swivel eye
    const collarLen = this.isPbrStyle
      ? Math.max(0.05, hook.length - 0.245)
      : Math.max(0.05, hook.length - 0.12);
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
      if (this.isPbrStyle && !isXR) {
        // Keep desktop PBR hanging kerosene lantern upright with a natural wrist sway
        this.lanternRig.root.rotation.set(0.06, 0.22, -pose.position.x * 0.12);
      } else {
        this.lanternRig.root.quaternion.set(
          pose.orientation.x,
          pose.orientation.y,
          pose.orientation.z,
          pose.orientation.w,
        );
      }
    } else {
      this.lanternRig.root.position.set(-0.42, 1.18, FRONT_RAIL_Z + 0.04);
      this.lanternRig.root.quaternion.identity();
    }

    // Gentle organic kerosene flame flicker
    const flicker =
      1.0 +
      Math.sin(this.elapsedSec * 15.7) * 0.055 +
      Math.sin(this.elapsedSec * 27.3) * 0.035;
    this.lanternRig.setIntensity(this.isPbrStyle ? flicker * 0.88 : flicker);

    // Subtle lantern/throw focus ring on 60° wall
    let hasWallAim = false;
    if (!isXR) {
      const pt = this.desktopInput.getAimWorldPoint();
      this.tmpAimPos.x = pt.x;
      this.tmpAimPos.y = pt.y;
      this.tmpAimPos.z = pt.z;
      this.vfx.updateAimIndicator(true, this.tmpAimPos);
      hasWallAim = true;
    } else if (pose.tracked) {
      this.tmpRay.origin.set(pose.position.x, pose.position.y, pose.position.z);
      this.tmpRay.direction.set(pose.forward.x, pose.forward.y, pose.forward.z).normalize();
      const hit = this.tmpRay.intersectPlane(this.tmpWallPlane, this.tmpHitVec);
      if (hit) {
        this.tmpAimPos.x = this.tmpHitVec.x;
        this.tmpAimPos.y = this.tmpHitVec.y;
        this.tmpAimPos.z = this.tmpHitVec.z;
        this.vfx.updateAimIndicator(true, this.tmpAimPos);
        hasWallAim = true;
      } else {
        this.vfx.updateAimIndicator(false, this.tmpAimPos);
      }
    } else {
      this.vfx.updateAimIndicator(false, this.tmpAimPos);
    }

    // Sync warm amber wall-raking bounce light in PBR mode so lantern sweeps illuminate gold/diamonds
    if (this.pbrLanternWallRake) {
      if (hasWallAim) {
        this.pbrLanternWallRake.position.set(
          this.tmpAimPos.x + SLOPE_NORMAL.x * 0.92,
          this.tmpAimPos.y + SLOPE_NORMAL.y * 0.92,
          this.tmpAimPos.z + SLOPE_NORMAL.z * 0.92,
        );
        this.pbrLanternWallRake.intensity = 5.4 * flicker;
      } else {
        this.pbrLanternWallRake.intensity = 2.4 * flicker;
      }
    }
  }

  private syncPassthroughVisuals(passthrough: boolean, isXR: boolean): void {
    const modeChanged = this.lastPassthroughState !== passthrough;
    if (modeChanged) {
      const hadPrevious = this.lastPassthroughState !== null;
      this.lastPassthroughState = passthrough;
      this.envRig.setPassthroughMode(passthrough);
      if (this.isPbrStyle) {
        this.scene.fog = passthrough ? null : this.pbrCavernFog;
        if (this.pbrHemiLight) {
          this.pbrHemiLight.intensity = passthrough ? 0.85 : 0.62;
        }
        if (this.pbrRimLight) {
          this.pbrRimLight.intensity = passthrough ? 1.05 : 0.92;
        }
        if (this.pbrGantryBounce) {
          this.pbrGantryBounce.intensity = passthrough ? 3.8 : 4.4;
        }
      }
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
    for (let i = 0; i < this.ownedLights.length; i++) {
      this.ownedLights[i].dispose();
    }
    this.ownedLights.length = 0;
    this.factory.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
