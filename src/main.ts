import * as THREE from 'three';
import {
  DECK_Y,
  FRONT_RAIL_Z,
  PIVOT_POS,
  PLAYER_EYE_HEIGHT,
  SLOPE_DOWN,
  SLOPE_NORMAL,
  SLOPE_RIGHT,
  WORK_AREA,
  slopeToWorld,
} from './types';
import { detectWebXRSupport } from './xr';

function setText(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el) {
    el.textContent = text;
  }
}

function buildSlopeReferenceRig(): THREE.Group {
  const rig = new THREE.Group();
  rig.name = 'SchemeA_ReferenceRig';

  // 1. Deck reference grid at y = DECK_Y (0m)
  const deckGrid = new THREE.GridHelper(4, 8, 0x736350, 0x343d4a);
  deckGrid.position.set(0, DECK_Y, 0);
  rig.add(deckGrid);

  // 2. Front safety guardrail reference bar at z = FRONT_RAIL_Z (-0.55m)
  const railGeo = new THREE.BoxGeometry(2.2, 0.04, 0.04);
  const railMat = new THREE.MeshStandardMaterial({
    color: 0x6b533b,
    roughness: 0.9,
    metalness: 0.05,
  });
  const railMesh = new THREE.Mesh(railGeo, railMat);
  railMesh.position.set(0, 0.95, FRONT_RAIL_Z);
  rig.add(railMesh);

  // 3. Pivot anchor sphere at PIVOT_POS (0, 1.4, -4.6)
  const pivotGeo = new THREE.SphereGeometry(0.08, 16, 12);
  const pivotMat = new THREE.MeshStandardMaterial({
    color: 0xc8932e,
    roughness: 0.3,
    metalness: 0.85,
  });
  const pivotMesh = new THREE.Mesh(pivotGeo, pivotMat);
  pivotMesh.position.set(PIVOT_POS.x, PIVOT_POS.y, PIVOT_POS.z);
  rig.add(pivotMesh);

  // 4. Basis vectors {R, D, N} at PIVOT_POS (D × R = N, +N faces upward toward player)
  const pivotVec = new THREE.Vector3(PIVOT_POS.x, PIVOT_POS.y, PIVOT_POS.z);
  rig.add(
    new THREE.ArrowHelper(
      new THREE.Vector3(SLOPE_RIGHT.x, SLOPE_RIGHT.y, SLOPE_RIGHT.z),
      pivotVec,
      0.85,
      0xe05a47,
    ),
  );
  rig.add(
    new THREE.ArrowHelper(
      new THREE.Vector3(SLOPE_DOWN.x, SLOPE_DOWN.y, SLOPE_DOWN.z),
      pivotVec,
      1.0,
      0x67b36b,
    ),
  );
  rig.add(
    new THREE.ArrowHelper(
      new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z),
      pivotVec,
      0.85,
      0x5298e8,
    ),
  );

  // 5. 60° player-facing open-pit mine-wall work area (u in [-2.8, 2.8], v in [0.6, 4.0])
  const c00 = slopeToWorld(WORK_AREA.uMin, WORK_AREA.vMin, 0);
  const c10 = slopeToWorld(WORK_AREA.uMax, WORK_AREA.vMin, 0);
  const c11 = slopeToWorld(WORK_AREA.uMax, WORK_AREA.vMax, 0);
  const c01 = slopeToWorld(WORK_AREA.uMin, WORK_AREA.vMax, 0);

  const planePositions = new Float32Array([
    c00.x, c00.y, c00.z,
    c10.x, c10.y, c10.z,
    c11.x, c11.y, c11.z,
    c00.x, c00.y, c00.z,
    c11.x, c11.y, c11.z,
    c01.x, c01.y, c01.z,
  ]);
  const planeGeo = new THREE.BufferGeometry();
  planeGeo.setAttribute('position', new THREE.BufferAttribute(planePositions, 3));
  planeGeo.computeVertexNormals();

  const planeMat = new THREE.MeshStandardMaterial({
    color: 0x2a313c,
    roughness: 0.92,
    metalness: 0.02,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.65,
  });
  rig.add(new THREE.Mesh(planeGeo, planeMat));

  // 6. Metric grid lines along u and v inside WORK_AREA (offset slightly along +N toward player)
  const lineCoords: number[] = [];
  const uSteps = 8;
  const vSteps = 7;

  for (let i = 0; i <= uSteps; i++) {
    const u = WORK_AREA.uMin + ((WORK_AREA.uMax - WORK_AREA.uMin) * i) / uSteps;
    const pStart = slopeToWorld(u, WORK_AREA.vMin, 0.005);
    const pEnd = slopeToWorld(u, WORK_AREA.vMax, 0.005);
    lineCoords.push(pStart.x, pStart.y, pStart.z, pEnd.x, pEnd.y, pEnd.z);
  }

  for (let j = 0; j <= vSteps; j++) {
    const v = WORK_AREA.vMin + ((WORK_AREA.vMax - WORK_AREA.vMin) * j) / vSteps;
    const pStart = slopeToWorld(WORK_AREA.uMin, v, 0.005);
    const pEnd = slopeToWorld(WORK_AREA.uMax, v, 0.005);
    lineCoords.push(pStart.x, pStart.y, pStart.z, pEnd.x, pEnd.y, pEnd.z);
  }

  const gridGeo = new THREE.BufferGeometry();
  gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(lineCoords, 3));
  const gridMat = new THREE.LineBasicMaterial({ color: 0xffae52, transparent: true, opacity: 0.45 });
  rig.add(new THREE.LineSegments(gridGeo, gridMat));

  return rig;
}

function mountPhase0Scene(container: HTMLElement): void {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch {
    setText('hud-renderer', 'WebGL unavailable');
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.xr.enabled = true;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1b2028);

  const camera = new THREE.PerspectiveCamera(
    65,
    (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight),
    0.05,
    80,
  );
  // Reference standing eye position (0, 1.6, 0) looking down (~32.4°) at the center of the 60° mine wall
  camera.position.set(0, PLAYER_EYE_HEIGHT, 0);
  const target = slopeToWorld(0, (WORK_AREA.vMin + WORK_AREA.vMax) * 0.5, 0);
  camera.lookAt(target.x, target.y, target.z);

  // Subtle ART_BIBLE lighting preview: warm amber lantern accent vs cool slate ambient
  const hemi = new THREE.HemisphereLight(0x8ea3bd, 0x1b2028, 0.75);
  scene.add(hemi);

  const lanternAccent = new THREE.PointLight(0xffae52, 6, 14, 1.5);
  lanternAccent.position.set(-0.45, 1.35, -0.4);
  scene.add(lanternAccent);

  scene.add(buildSlopeReferenceRig());

  const onResize = (): void => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', onResize);

  renderer.setAnimationLoop(() => {
    renderer.render(scene, camera);
  });

  setText('hud-renderer', 'Three.js WebGL Ready');
}

function bootstrap(): void {
  setText('hud-pivot', `(${PIVOT_POS.x}, ${PIVOT_POS.y}, ${PIVOT_POS.z})`);
  setText(
    'hud-bounds',
    `u[${WORK_AREA.uMin}, ${WORK_AREA.uMax}] v[${WORK_AREA.vMin}, ${WORK_AREA.vMax}]`,
  );

  const container = document.getElementById('app');
  if (container) {
    mountPhase0Scene(container);
  }

  void detectWebXRSupport().then((status) => {
    if (!status.hasNavigatorXR) {
      setText('hud-xr-vr', 'Desktop (No navigator.xr)');
      setText('hud-xr-mr', 'Desktop (No navigator.xr)');
      return;
    }
    setText('hud-xr-vr', status.immersiveVR ? 'Supported' : 'Unavailable');
    setText('hud-xr-mr', status.immersiveAR ? 'Supported' : 'Unavailable');
  });
}

bootstrap();
