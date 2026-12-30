import * as THREE from 'three';
import { ALL_ORE_TYPES } from './types';

function setStatus(text: string): void {
  const el = document.getElementById('lookdev-status');
  if (el) {
    el.textContent = text;
  }
}

function mountLookDevPlaceholder(container: HTMLElement): void {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch {
    setStatus('WebGL unavailable');
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1b2028);

  const camera = new THREE.PerspectiveCamera(
    50,
    (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight),
    0.05,
    50,
  );
  camera.position.set(1.8, 1.35, 2.4);
  camera.lookAt(0, 0.35, 0);

  // Neutral calibration lights matching ART_BIBLE warm-amber vs cool-slate contrast
  const hemi = new THREE.HemisphereLight(0x8ea3bd, 0x1b2028, 0.7);
  scene.add(hemi);

  const keyLight = new THREE.PointLight(0xffae52, 8, 12, 1.5);
  keyLight.position.set(1.6, 2.1, 1.8);
  scene.add(keyLight);

  // Minimal 1m calibration plinth placeholder (replaced by Phase 1A PbrAssetFactory showcase)
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(0.6, 0.68, 0.14, 12),
    new THREE.MeshStandardMaterial({
      color: 0x353c47,
      roughness: 0.9,
      metalness: 0.05,
      flatShading: true,
    }),
  );
  plinth.position.set(0, 0.07, 0);
  scene.add(plinth);

  const grid = new THREE.GridHelper(6, 12, 0x5d6778, 0x2c3440);
  scene.add(grid);

  const axes = new THREE.AxesHelper(0.5);
  axes.position.set(0, 0.15, 0);
  scene.add(axes);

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

  setStatus(`Ready for Phase 1A · ${ALL_ORE_TYPES.length} OreType slots locked`);
}

const container = document.getElementById('lookdev-app');
if (container) {
  mountLookDevPlaceholder(container);
}
