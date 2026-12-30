import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  CAVERN_BG_HEX,
  CAVERN_FOG_HEX,
  PbrAssetFactory,
  createBoxWithAO,
  createCavernLighting,
  createCylinderWithAO,
  mergeColoredGeometries,
} from './art';
import {
  FRONT_RAIL_Z,
  PIVOT_POS,
  PLAYER_EYE_HEIGHT,
  SLOPE_DOWN,
  SLOPE_NORMAL,
  SLOPE_RIGHT,
  pendulumToSlope,
  slopeToWorld,
  slopeToWorldInto,
  type OreType,
} from './types';

type CameraPreset = 'eye' | 'macro' | 'orbit';

interface LookDevDiagnostics {
  setCamera(mode: CameraPreset): void;
  setClawOpen(open: boolean): void;
  setPassthrough(enabled: boolean): void;
  setLanternNormalized(nx: number, ny: number): void;
  setAutoLantern(auto: boolean): void;
  ringBell(): void;
  getStats(): {
    drawCalls: number;
    triangles: number;
    fps: number;
    cameraMode: CameraPreset;
    passthrough: boolean;
    clawOpen: boolean;
  };
}

declare global {
  interface Window {
    __LOOKDEV__?: LookDevDiagnostics;
  }
}

interface WallOrePlacement {
  readonly type: OreType;
  readonly u: number;
  readonly v: number;
  readonly normalOffset: number;
  readonly seed: number;
}

/**
 * Curated real-scale ore placements embedded across the locked 60° WORK_AREA
 * (u in [-2.8, 2.8], v in [0.6, 4.0]) to showcase material contrast under lantern sweep.
 */
const WALL_ORE_PLACEMENTS: readonly WallOrePlacement[] = [
  // Hero antique bronze-gold veins
  { type: 'gold_large', u: -1.25, v: 2.35, normalOffset: 0.05, seed: 101 },
  { type: 'gold_medium', u: 1.15, v: 1.95, normalOffset: 0.03, seed: 202 },
  { type: 'gold_medium', u: -0.18, v: 3.15, normalOffset: 0.04, seed: 209 },
  { type: 'gold_small', u: -0.58, v: 1.32, normalOffset: 0.03, seed: 303 },
  { type: 'gold_small', u: 1.95, v: 2.95, normalOffset: 0.03, seed: 307 },
  // Deep-rock faceted diamonds (sharp icy specular catchlights)
  { type: 'diamond', u: 0.56, v: 1.38, normalOffset: 0.04, seed: 404 },
  { type: 'diamond', u: -1.95, v: 3.18, normalOffset: 0.04, seed: 411 },
  // Planar-cleaved matte dark boulders
  { type: 'rock_large', u: 1.52, v: 3.25, normalOffset: 0.04, seed: 505 },
  { type: 'rock_small', u: -2.08, v: 1.52, normalOffset: 0.03, seed: 512 },
  { type: 'rock_small', u: 0.42, v: 2.52, normalOffset: 0.03, seed: 519 },
  // Weathered red-stave hooped TNT powder keg
  { type: 'tnt', u: -0.35, v: 2.22, normalOffset: 0.16, seed: 606 },
  // Phase 2A unified PBR previews embedded cleanly in the pit
  { type: 'mystery_bag', u: 2.08, v: 1.28, normalOffset: 0.09, seed: 707 },
  { type: 'mole', u: -1.62, v: 0.98, normalOffset: 0.08, seed: 808 },
];

/** Builds an orthonormal rotation matrix aligning local (+X, -Y, +Z) with slope basis (R, D, N). */
function createSlopeOrientationQuaternion(): THREE.Quaternion {
  const rVec = new THREE.Vector3(SLOPE_RIGHT.x, SLOPE_RIGHT.y, SLOPE_RIGHT.z);
  const upSlopeVec = new THREE.Vector3(-SLOPE_DOWN.x, -SLOPE_DOWN.y, -SLOPE_DOWN.z);
  const nVec = new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z);
  const m = new THREE.Matrix4().makeBasis(rVec, upSlopeVec, nVec);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

function setStatus(text: string): void {
  const el = document.getElementById('lookdev-status');
  if (el) el.textContent = text;
}

function mountLookDevStudio(container: HTMLElement): void {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    setStatus('WebGL unavailable in this browser.');
    return;
  }

  // ART_BIBLE hard redlines: NO shadowMap, NO post-processing bloom
  renderer.shadowMap.enabled = false;
  renderer.xr.enabled = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(
    container.clientWidth || window.innerWidth,
    container.clientHeight || window.innerHeight,
  );
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const cavernBgColor = new THREE.Color(CAVERN_BG_HEX);
  const mrPreviewBgColor = new THREE.Color(0x3a434e);
  const cavernFog = new THREE.FogExp2(CAVERN_FOG_HEX, 0.042);
  scene.background = cavernBgColor;
  scene.fog = cavernFog;

  // Camera rig parented cleanly for both desktop presets and Quest 3S WebXR standing floor space
  const cameraRig = new THREE.Group();
  cameraRig.name = 'CameraRig';
  scene.add(cameraRig);

  const camera = new THREE.PerspectiveCamera(
    56,
    (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight),
    0.04,
    60,
  );
  cameraRig.add(camera);

  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.08;
  orbit.maxDistance = 12;
  orbit.minDistance = 0.35;
  orbit.enabled = false;

  // Instantiate Phase 1A PbrAssetFactory + PMREM cavern reflection environment + chiaroscuro lights
  const factory = new PbrAssetFactory(renderer);
  const cavernEnvMap = factory.getCavernEnvMap(renderer);
  scene.environment = cavernEnvMap;

  const lightingRig = createCavernLighting(renderer);
  scene.add(lightingRig.root);

  // 1. 60° Stepped Mine Wall + Winch Gantry + Outer Cavern (with MR passthrough toggle)
  const mineEnv = factory.createMineEnvironment(renderer);
  scene.add(mineEnv.root);

  // Subtle muted MR room-floor proxy tucked cleanly beneath deck (never intersects mine wall sightline)
  const mrFloorGrid = new THREE.GridHelper(3.4, 8, 0x566475, 0x3b4552);
  mrFloorGrid.position.set(0, -0.14, 0.15);
  mrFloorGrid.visible = false;
  scene.add(mrFloorGrid);

  // 2. Miner's Iron & Aged-Oak Elevator Cage Deck (y = 0, front rail z = -0.55)
  const elevatorCage = factory.createElevatorCage();
  scene.add(elevatorCage);

  // 3. Populate 60° Stepped Mine Wall with Hero Ores & Hazards
  const slopeQuat = createSlopeOrientationQuaternion();
  const wallOresGroup = new THREE.Group();
  wallOresGroup.name = 'WallOresGroup';
  scene.add(wallOresGroup);

  for (const spec of WALL_ORE_PLACEMENTS) {
    const ore = factory.createOre(spec.type, spec.seed);
    const wp = slopeToWorld(spec.u, spec.v, spec.normalOffset);
    ore.position.set(wp.x, wp.y, wp.z);
    if (spec.type === 'tnt') {
      ore.rotation.set(0.28, 0.4, -0.12);
    } else {
      ore.quaternion.copy(slopeQuat);
    }
    wallOresGroup.add(ore);
  }

  // 4. Hanging Winch Steel Cable + Articulated 3-Jaw Forged Iron Grapple Claw from PIVOT_POS
  const cableRig = factory.createCable();
  scene.add(cableRig.root);

  const wallClawRig = factory.createHookClaw();
  scene.add(wallClawRig.root);

  // 5. Right-Side Rail Material Inspection Workbench (keeps Eye View 100% unobstructed while
  // letting desktop Macro View & Quest 3S right-glance inspect every PBR shader up close!)
  const inspectionGroup = new THREE.Group();
  inspectionGroup.name = 'MaterialInspectionWorkbench';
  scene.add(inspectionGroup);

  const benchX = 1.09;
  const benchTopY = 0.99;
  const benchCenterZ = 0.08;

  // Heavy aged-oak side workbench board mounted along the right cage rail
  const benchPlankGeo = createBoxWithAO(0.36, 0.048, 1.38, 0.95, 0.48, 1.02);
  const benchMesh = new THREE.Mesh(benchPlankGeo, factory.getMaterialPalette().oak);
  benchMesh.position.set(benchX, benchTopY - 0.024, benchCenterZ);
  inspectionGroup.add(benchMesh);

  // Forged-iron hanging crane bracket mounted on the workbench to suspend the macro claw cleanly in air
  const standParts: THREE.BufferGeometry[] = [];
  const standBase = createBoxWithAO(0.08, 0.022, 0.08, 2.0, 0.50, 0.96);
  standBase.translate(benchX + 0.11, benchTopY + 0.011, 0.34);
  standParts.push(standBase);

  const standPost = createCylinderWithAO(0.014, 0.016, 0.46, 8, 2.6, 0.50, 0.98);
  standPost.translate(benchX + 0.11, benchTopY + 0.24, 0.34);
  standParts.push(standPost);

  const standArm = createBoxWithAO(0.16, 0.022, 0.026, 2.4, 0.54, 1.0);
  standArm.translate(benchX + 0.04, benchTopY + 0.46, 0.34);
  standParts.push(standArm);

  const standGeo = mergeColoredGeometries(standParts);
  inspectionGroup.add(new THREE.Mesh(standGeo, factory.getMaterialPalette().iron));

  // Generously spaced hero specimens along the right-side workbench facing inward (-X)
  // (Zero overlap, zero bottom clipping through oak planks!)
  const macroRock = factory.createOre('rock_small', 901);
  macroRock.scale.setScalar(0.46);
  macroRock.position.set(benchX - 0.01, benchTopY + 0.082, -0.44);
  macroRock.rotation.set(0.05, -Math.PI * 0.5 + 0.25, 0);
  inspectionGroup.add(macroRock);

  const macroGold = factory.createOre('gold_medium', 902);
  macroGold.scale.setScalar(0.46);
  macroGold.position.set(benchX - 0.01, benchTopY + 0.105, -0.17);
  macroGold.rotation.set(0.08, -Math.PI * 0.5 - 0.18, 0.06);
  inspectionGroup.add(macroGold);

  const macroDiamond = factory.createOre('diamond', 903);
  macroDiamond.scale.setScalar(0.86);
  macroDiamond.position.set(benchX - 0.01, benchTopY + 0.095, 0.09);
  macroDiamond.rotation.set(0, -Math.PI * 0.5 + 0.15, 0);
  inspectionGroup.add(macroDiamond);

  // Suspended forged-iron 3-jaw grapple claw hanging cleanly from the bench crane arm
  const macroClawRig = factory.createHookClaw();
  macroClawRig.root.scale.setScalar(0.78);
  macroClawRig.root.position.set(benchX - 0.02, benchTopY + 0.445, 0.34);
  macroClawRig.root.rotation.set(0, -Math.PI * 0.5 + 0.35, 0);
  inspectionGroup.add(macroClawRig.root);

  const macroDynamite = factory.createDynamite();
  macroDynamite.scale.setScalar(0.88);
  macroDynamite.position.set(benchX - 0.01, benchTopY + 0.112, 0.60);
  macroDynamite.rotation.set(0.04, -Math.PI * 0.5 - 0.2, 0.06);
  inspectionGroup.add(macroDynamite);

  // Diegetic wooden numeric scoreboard mounted cleanly inside the left front cage bay (no post clipping)
  const scoreboardRig = factory.createScoreboardSign();
  scoreboardRig.root.position.set(-0.96, 1.50, FRONT_RAIL_Z - 0.18);
  scoreboardRig.root.rotation.set(0.06, 0.38, 0);
  scoreboardRig.root.scale.setScalar(0.74);
  scoreboardRig.updateDigits({ money: 420, targetMoney: 650, timeRemainingSec: 45, level: 2 });
  scene.add(scoreboardRig.root);

  // Diegetic antique brass bell mounted on the right front cage post (visible in Eye & Macro edge)
  const brassBellRig = factory.createBrassBell();
  brassBellRig.root.position.set(1.14, 1.44, FRONT_RAIL_Z + 0.04);
  brassBellRig.root.rotation.y = -0.35;
  scene.add(brassBellRig.root);

  // 6. Player's Handheld Kerosene Miner's Lantern (Desktop Mouse Sweep + Quest 3S Left Hand)
  const lanternRig = factory.createLantern();
  scene.add(lanternRig.root);

  // Aimed warm amber wall-raking bounce light synced to handheld lantern sweep
  const lanternSweepFill = new THREE.PointLight(0xffae52, 5.2, 7.8, 1.5);
  scene.add(lanternSweepFill);

  // --- Interactive State ---
  let cameraMode: CameraPreset = 'eye';
  let clawTargetOpen = 0.72;
  let clawCurrentOpen = 0.72;
  let passthroughEnabled = false;
  let autoLanternSweep = false;

  // Normalized cursor target [-1, 1] for lantern sweep
  let cursorNx = -0.22;
  let cursorNy = -0.05;
  let smoothNx = cursorNx;
  let smoothNy = cursorNy;

  // Pre-allocated scratch math objects for 100% Zero-GC render loop
  const scratchTipWorld = { x: 0, y: 0, z: 0 };
  const scratchCableEnd = { x: 0, y: 0, z: 0 };
  const scratchClawDir = new THREE.Vector3();
  const scratchNegY = new THREE.Vector3(0, -1, 0);
  const scratchClawQuat = new THREE.Quaternion();
  const scratchLanternPos = new THREE.Vector3();
  const scratchSweepWall = { x: 0, y: 0, z: 0 };

  const applyCameraPreset = (mode: CameraPreset): void => {
    cameraMode = mode;

    const eyeBtn = document.getElementById('btn-cam-eye');
    const macroBtn = document.getElementById('btn-cam-macro');
    const orbitBtn = document.getElementById('btn-cam-orbit');
    eyeBtn?.classList.toggle('active', mode === 'eye');
    macroBtn?.classList.toggle('active', mode === 'macro');
    orbitBtn?.classList.toggle('active', mode === 'orbit');

    if (mode === 'eye') {
      // Locked player real standing eye pose (0, 1.6, 0) looking down ~31° at unobstructed 60° mine wall
      orbit.enabled = false;
      camera.fov = 58;
      camera.updateProjectionMatrix();
      camera.position.set(0, PLAYER_EYE_HEIGHT, 0);
      camera.lookAt(0, -0.40, -3.45);
    } else if (mode === 'macro') {
      // Intimate macro close-up facing the right-side aged-oak Material Inspection Workbench
      orbit.enabled = false;
      camera.fov = 44;
      camera.updateProjectionMatrix();
      camera.position.set(-0.08, 1.36, 0.14);
      camera.lookAt(benchX, 1.13, benchCenterZ);
    } else {
      // Free 3D Orbit camera positioned cleanly inside the timber shoring gallery (zero pillar occlusion)
      orbit.enabled = true;
      camera.fov = 54;
      camera.updateProjectionMatrix();
      camera.position.set(-1.95, 2.25, 1.25);
      orbit.target.set(0.18, 0.42, -2.15);
      orbit.update();
    }
  };

  const setClawOpen = (open: boolean): void => {
    clawTargetOpen = open ? 0.95 : 0.04;
    const btn = document.getElementById('btn-claw');
    if (btn) {
      btn.textContent = open ? 'Claw: Open (C)' : 'Claw: Clamped (C)';
      btn.classList.toggle('active', !open);
    }
  };

  const setPassthrough = (enabled: boolean): void => {
    passthroughEnabled = enabled;
    mineEnv.setPassthroughMode(enabled);
    lightingRig.setPassthroughMode(enabled);
    mrFloorGrid.visible = enabled;
    scene.background = enabled ? mrPreviewBgColor : cavernBgColor;
    scene.fog = enabled ? null : cavernFog;

    const btn = document.getElementById('btn-mr');
    if (btn) {
      btn.textContent = enabled ? 'MR Mode: On (M)' : 'MR Mode: Off (M)';
      btn.classList.toggle('active', enabled);
    }
  };

  const setAutoLantern = (auto: boolean): void => {
    autoLanternSweep = auto;
    const btn = document.getElementById('btn-lantern-mode');
    if (btn) {
      btn.textContent = auto ? 'Lantern: Auto (L)' : 'Lantern: Mouse (L)';
      btn.classList.toggle('active', auto);
    }
  };

  // --- Wire Desktop UI Controls & Hotkeys ---
  document.getElementById('btn-cam-eye')?.addEventListener('click', () => applyCameraPreset('eye'));
  document.getElementById('btn-cam-macro')?.addEventListener('click', () => applyCameraPreset('macro'));
  document.getElementById('btn-cam-orbit')?.addEventListener('click', () => applyCameraPreset('orbit'));
  document.getElementById('btn-claw')?.addEventListener('click', () => setClawOpen(clawTargetOpen < 0.5));
  document.getElementById('btn-mr')?.addEventListener('click', () => setPassthrough(!passthroughEnabled));
  document.getElementById('btn-lantern-mode')?.addEventListener('click', () => setAutoLantern(!autoLanternSweep));
  document.getElementById('btn-bell')?.addEventListener('click', () => brassBellRig.triggerRing());

  const hudEl = document.getElementById('controls-hud');
  const toggleHudBtn = document.getElementById('btn-toggle-hud');
  const toggleHud = (): void => {
    if (!hudEl || !toggleHudBtn) return;
    const collapsed = hudEl.classList.toggle('collapsed');
    toggleHudBtn.textContent = collapsed ? 'Show UI (H)' : 'Hide (H)';
  };
  toggleHudBtn?.addEventListener('click', toggleHud);

  window.addEventListener('pointermove', (ev) => {
    if (autoLanternSweep) return;
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    cursorNx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    cursorNy = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.key === '1') applyCameraPreset('eye');
    else if (ev.key === '2') applyCameraPreset('macro');
    else if (ev.key === '3') applyCameraPreset('orbit');
    else if (ev.key === 'c' || ev.key === 'C') setClawOpen(clawTargetOpen < 0.5);
    else if (ev.key === 'm' || ev.key === 'M') setPassthrough(!passthroughEnabled);
    else if (ev.key === 'l' || ev.key === 'L') setAutoLantern(!autoLanternSweep);
    else if (ev.key === 'b' || ev.key === 'B') brassBellRig.triggerRing();
    else if (ev.key === 'h' || ev.key === 'H') toggleHud();
  });

  // --- Lightweight Quest 3S WebXR (`immersive-vr`) Support ---
  const vrBtn = document.getElementById('btn-enter-vr') as HTMLButtonElement | null;
  let activeXrSession: XRSession | null = null;
  let xrLeftController: THREE.Group | null = null;

  const leftController0 = renderer.xr.getController(0);
  const leftController1 = renderer.xr.getController(1);
  cameraRig.add(leftController0);
  cameraRig.add(leftController1);

  const attachLanternToController = (ctrl: THREE.Group): void => {
    xrLeftController = ctrl;
    ctrl.add(lanternRig.root);
    lanternRig.root.position.set(0, -0.04, -0.10);
    lanternRig.root.rotation.set(0.25, 0, 0);
  };

  const onControllerConnected = (ctrl: THREE.Group) => (event: { data?: XRInputSource }): void => {
    const handedness = event.data?.handedness;
    if (handedness === 'left' || (!xrLeftController && handedness !== 'right')) {
      attachLanternToController(ctrl);
    }
  };
  leftController0.addEventListener('connected', onControllerConnected(leftController0));
  leftController1.addEventListener('connected', onControllerConnected(leftController1));

  const onSelectStart = (): void => setClawOpen(clawTargetOpen < 0.5);
  leftController0.addEventListener('selectstart', onSelectStart);
  leftController1.addEventListener('selectstart', onSelectStart);

  if (vrBtn) {
    if ('xr' in navigator && navigator.xr) {
      navigator.xr
        .isSessionSupported('immersive-vr')
        .then((supported) => {
          if (supported) {
            vrBtn.disabled = false;
            vrBtn.textContent = 'Enter VR (Quest 3S)';
          } else {
            vrBtn.disabled = true;
            vrBtn.textContent = 'WebXR VR Unavailable (Desktop Preview)';
          }
        })
        .catch(() => {
          vrBtn.disabled = true;
          vrBtn.textContent = 'WebXR Unavailable';
        });

      vrBtn.addEventListener('click', async () => {
        if (!navigator.xr) return;
        if (activeXrSession) {
          await activeXrSession.end();
          return;
        }
        try {
          const session = await navigator.xr.requestSession('immersive-vr', {
            optionalFeatures: ['local-floor', 'bounded-floor'],
          });
          activeXrSession = session;
          renderer.xr.setReferenceSpaceType('local-floor');
          await renderer.xr.setSession(session);
          vrBtn.textContent = 'Exit VR';
          attachLanternToController(leftController0);

          session.addEventListener('end', () => {
            activeXrSession = null;
            xrLeftController = null;
            scene.add(lanternRig.root);
            lanternRig.root.rotation.set(0, 0, 0);
            vrBtn.textContent = 'Enter VR (Quest 3S)';
            applyCameraPreset(cameraMode);
          });
        } catch (err) {
          setStatus(`WebXR launch declined: ${err instanceof Error ? err.message : 'unknown'}`);
        }
      });
    } else {
      vrBtn.disabled = true;
      vrBtn.textContent = 'WebXR Not Supported in Browser';
    }
  }

  // --- Resize Handler ---
  const onResize = (): void => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', onResize);

  // --- Telemetry Tracking (Zero-GC, DOM updated every 250ms) ---
  const dcEl = document.getElementById('stat-dc');
  const trisEl = document.getElementById('stat-tris');
  const fpsEl = document.getElementById('stat-fps');

  let lastFrameMs = performance.now();
  let lastHudMs = lastFrameMs;
  let frameCounter = 0;
  let measuredFps = 60;
  let lastDrawCalls = 0;
  let lastTriangles = 0;

  applyCameraPreset('eye');
  setStatus('BG3 Painterly PBR Active · 60° Mine Wall + PMREM Cavern');

  window.__LOOKDEV__ = {
    setCamera: applyCameraPreset,
    setClawOpen,
    setPassthrough,
    setLanternNormalized: (nx: number, ny: number) => {
      autoLanternSweep = false;
      cursorNx = THREE.MathUtils.clamp(nx, -1, 1);
      cursorNy = THREE.MathUtils.clamp(ny, -1, 1);
      smoothNx = cursorNx;
      smoothNy = cursorNy;
    },
    setAutoLantern,
    ringBell: () => brassBellRig.triggerRing(),
    getStats: () => ({
      drawCalls: lastDrawCalls,
      triangles: lastTriangles,
      fps: Math.round(measuredFps),
      cameraMode,
      passthrough: passthroughEnabled,
      clawOpen: clawTargetOpen >= 0.5,
    }),
  };

  // --- Zero-GC Main Render Loop ---
  renderer.setAnimationLoop((nowMs) => {
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) * 0.001));
    lastFrameMs = nowMs;
    const t = nowMs * 0.001;

    // 1. Subtle pendulum sway of the mine-wall steel winch cable & articulated iron claw
    const swingAngle = Math.sin(t * 0.72) * 0.34;
    const cableLen = 1.65;
    const slopePt = pendulumToSlope(swingAngle, cableLen);
    slopeToWorldInto(slopePt.u, slopePt.v, 0.16, scratchTipWorld);

    scratchClawDir.set(
      scratchTipWorld.x - PIVOT_POS.x,
      scratchTipWorld.y - PIVOT_POS.y,
      scratchTipWorld.z - PIVOT_POS.z,
    );
    const actualLen = scratchClawDir.length();
    if (actualLen > 1e-4) {
      scratchClawDir.multiplyScalar(1 / actualLen);
      scratchClawQuat.setFromUnitVectors(scratchNegY, scratchClawDir);
      wallClawRig.root.position.set(scratchTipWorld.x, scratchTipWorld.y, scratchTipWorld.z);
      wallClawRig.root.quaternion.copy(scratchClawQuat);
    }
    scratchCableEnd.x = scratchTipWorld.x;
    scratchCableEnd.y = scratchTipWorld.y;
    scratchCableEnd.z = scratchTipWorld.z;
    cableRig.updateEndpoints(PIVOT_POS, scratchCableEnd);

    // 2. Smooth claw jaw open/clamp interpolation (Zero-GC)
    clawCurrentOpen += (clawTargetOpen - clawCurrentOpen) * Math.min(1, dt * 8.5);
    wallClawRig.setOpenAmount(clawCurrentOpen);
    macroClawRig.setOpenAmount(clawCurrentOpen);

    // 3. Organic kerosene flame flicker
    const flicker =
      1.0 +
      Math.sin(t * 7.3) * 0.045 +
      Math.sin(t * 13.7 + 1.1) * 0.025 +
      Math.cos(t * 3.1) * 0.03;

    // 4. Desktop lantern sweep positioning (when not attached to a live WebXR left controller)
    if (!renderer.xr.isPresenting) {
      if (autoLanternSweep) {
        cursorNx = Math.sin(t * 0.65) * 0.72;
        cursorNy = Math.cos(t * 0.45) * 0.35;
      }
      const lerpAlpha = Math.min(1, dt * 8.0);
      smoothNx += (cursorNx - smoothNx) * lerpAlpha;
      smoothNy += (cursorNy - smoothNy) * lerpAlpha;

      if (cameraMode === 'macro') {
        // Hover antique brass lantern cleanly in upper-left foreground above bench specimens
        // with balanced close-range intensity so bronze-gold gleams richly without white clipping
        lanternRig.setIntensity(0.46 * flicker);
        scratchLanternPos.set(
          benchX - 0.36,
          1.37 + smoothNy * 0.12,
          benchCenterZ - 0.14 + smoothNx * 0.56,
        );
        lanternRig.root.position.copy(scratchLanternPos);
        lanternRig.root.rotation.set(0.04, 0, -0.08);

        lanternSweepFill.intensity = 1.45 * flicker;
        lanternSweepFill.position.set(
          benchX - 0.52,
          1.36 + smoothNy * 0.14,
          benchCenterZ + smoothNx * 0.56,
        );
      } else {
        // Left-hand foreground kerosene lantern cleanly below top-left HUD + warm raking pool on 60° wall
        lanternRig.setIntensity(0.88 * flicker);
        scratchLanternPos.set(
          -0.44 + smoothNx * 0.24,
          1.12 + smoothNy * 0.14,
          -0.66 - (smoothNy + 1) * 0.06,
        );
        lanternRig.root.position.copy(scratchLanternPos);
        lanternRig.root.rotation.set(0.06, 0.22, -smoothNx * 0.12);

        const targetU = smoothNx * 2.45;
        const targetV = 2.25 - smoothNy * 1.45;
        slopeToWorldInto(targetU, targetV, 0.96, scratchSweepWall);
        lanternSweepFill.position.set(
          scratchSweepWall.x,
          scratchSweepWall.y,
          scratchSweepWall.z,
        );
        lanternSweepFill.intensity = 6.4 * flicker;
      }
    } else {
      lanternRig.setIntensity(0.95 * flicker);
      lanternRig.root.getWorldPosition(scratchLanternPos);
      lanternSweepFill.position.set(
        scratchLanternPos.x * 1.6,
        scratchLanternPos.y - 0.35,
        scratchLanternPos.z - 1.6,
      );
      lanternSweepFill.intensity = 4.5 * flicker;
    }

    if (orbit.enabled && !renderer.xr.isPresenting) {
      orbit.update();
    }

    renderer.render(scene, camera);

    // 5. Read live WebGL render statistics & refresh HUD every 250ms
    lastDrawCalls = renderer.info.render.calls;
    lastTriangles = renderer.info.render.triangles;
    frameCounter++;

    if (nowMs - lastHudMs >= 250) {
      measuredFps = (frameCounter * 1000) / (nowMs - lastHudMs);
      frameCounter = 0;
      lastHudMs = nowMs;

      if (dcEl) {
        dcEl.textContent = `${lastDrawCalls} / 80`;
        dcEl.className = `telemetry-val ${lastDrawCalls <= 65 ? 'ok' : lastDrawCalls <= 80 ? 'warn' : 'over'}`;
      }
      if (trisEl) {
        trisEl.textContent = `${lastTriangles.toLocaleString()} / 100k`;
        trisEl.className = `telemetry-val ${lastTriangles <= 75000 ? 'ok' : lastTriangles <= 100000 ? 'warn' : 'over'}`;
      }
      if (fpsEl) {
        fpsEl.textContent = `${Math.round(measuredFps)}`;
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    renderer.setAnimationLoop(null);
    orbit.dispose();
    benchPlankGeo.dispose();
    standGeo.dispose();
    mrFloorGrid.geometry.dispose();
    lightingRig.dispose();
    factory.dispose();
    renderer.dispose();
  });
}

const container = document.getElementById('lookdev-app');
if (container) {
  mountLookDevStudio(container);
}
