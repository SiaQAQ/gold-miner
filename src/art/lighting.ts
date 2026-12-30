import * as THREE from 'three';

/**
 * Procedural Dark-Cavern PMREM Environment & BG3 Chiaroscuro Lighting Rig.
 *
 * Adheres strictly to `docs/ART_BIBLE.md`:
 * - Uses `THREE.PMREMGenerator` to synthesize a lightweight dark-cavern reflection map
 *   (deep cold slate `#1B2028` base + localized warm amber `#FFAE52` forge/lantern catchlights
 *   + cool subterranean shaft highlights separated by dark occlusion bands for real metal contrast).
 * - Strictly disables real-time shadows (`renderer.shadowMap.enabled = false`) and full-screen bloom.
 * - Balances warm kerosene key light against cool slate shadow fill so dark rock stays readable.
 */

export const CAVERN_BG_HEX = 0x1b2028;
export const CAVERN_FOG_HEX = 0x161b23;
export const LANTERN_AMBER_HEX = 0xffae52;

export interface CavernEnvironmentResources {
  readonly envMap: THREE.Texture;
  readonly renderTarget: THREE.WebGLRenderTarget;
  dispose(): void;
}

export interface CavernLightingRig {
  readonly root: THREE.Group;
  readonly hemisphere: THREE.HemisphereLight;
  readonly rimLight: THREE.DirectionalLight;
  readonly gantryBounce: THREE.PointLight;
  readonly deckFill: THREE.PointLight;
  /** Switches lighting tone subtly between full opaque VR cavern and MR passthrough mode. */
  setPassthroughMode(enabled: boolean): void;
  dispose(): void;
}

/**
 * Synthesizes a procedural BG3 Underdark / Grymforge dark-cavern PMREM environment map.
 * Disposes all temporary geometry/materials immediately after baking into the PMREM render target.
 */
export function createCavernPMREM(renderer: THREE.WebGLRenderer): CavernEnvironmentResources {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x141820);

  const disposables: Array<{ dispose(): void }> = [];
  const trackGeom = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  // 1. Deep cold-slate cavern dome shell with subtle upper mineral-blue bounce
  const domeGeo = trackGeom(new THREE.SphereGeometry(20, 20, 12));
  const domePos = domeGeo.getAttribute('position') as THREE.BufferAttribute;
  const domeColors = new Float32Array(domePos.count * 3);
  const topCol = new THREE.Color(0x283548);
  const midCol = new THREE.Color(0x1b2028);
  const pitCol = new THREE.Color(0x0b0e14);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < domePos.count; i++) {
    const ny = domePos.getY(i) / 20;
    if (ny >= 0) {
      tmpCol.lerpColors(midCol, topCol, Math.pow(ny, 0.75));
    } else {
      tmpCol.lerpColors(midCol, pitCol, Math.pow(-ny, 0.85));
    }
    domeColors[i * 3] = tmpCol.r;
    domeColors[i * 3 + 1] = tmpCol.g;
    domeColors[i * 3 + 2] = tmpCol.b;
  }
  domeGeo.setAttribute('color', new THREE.BufferAttribute(domeColors, 3));

  const domeMat = trackMat(
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.BackSide,
    }),
  );
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  // 2. Dark occlusion ribs — critical so gold, iron, brass & diamonds show sharp dark/bright contrast
  const ribGeo = trackGeom(new THREE.BoxGeometry(1.8, 18, 1.4));
  const ribMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x090b0f }));
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2 + 0.35;
    const rib = new THREE.Mesh(ribGeo, ribMat);
    rib.position.set(Math.cos(angle) * 14, 0, Math.sin(angle) * 14);
    rib.lookAt(0, 0, 0);
    envScene.add(rib);
  }

  // 3. Localized warm amber forge / kerosene reflection cards (gives bronze-gold warm liquid gleam)
  const addLightCard = (
    w: number,
    h: number,
    pos: readonly [number, number, number],
    hex: number,
    multiplier: number,
  ): void => {
    const geo = trackGeom(new THREE.PlaneGeometry(w, h));
    const col = new THREE.Color(hex).multiplyScalar(multiplier);
    const mat = trackMat(new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  };

  // Primary warm amber front-left lantern bounce card
  addLightCard(5.2, 4.2, [-7.5, 4.2, 7.2], 0xffae52, 3.2);
  // Secondary warm furnace reflection card upper-right
  addLightCard(3.8, 2.8, [9.2, 3.2, 4.5], 0xe08632, 2.1);
  // Subtle warm pit rim reflection
  addLightCard(4.6, 2.2, [-2.0, -3.5, 9.5], 0xb86220, 1.3);

  // 4. Cool subterranean air-shaft skylight strips (gives icy catchlights to diamonds & forged iron edges)
  addLightCard(7.5, 2.6, [2.5, 11.5, -5.5], 0x8bb6e0, 2.4);
  addLightCard(4.5, 6.0, [10.5, 5.0, -6.0], 0x5c7ea6, 1.65);
  addLightCard(4.2, 5.0, [-10.0, 5.5, -5.0], 0x4c688a, 1.35);

  const renderTarget = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();

  for (const d of disposables) {
    d.dispose();
  }

  return {
    envMap: renderTarget.texture,
    renderTarget,
    dispose: () => {
      renderTarget.dispose();
    },
  };
}

/**
 * Configures renderer & builds the BG3 Underdark / Grymforge chiaroscuro lighting rig.
 * Keeps `renderer.shadowMap.enabled = false` per Quest 3S hard performance redlines.
 */
export function createCavernLighting(renderer?: THREE.WebGLRenderer): CavernLightingRig {
  if (renderer) {
    renderer.shadowMap.enabled = false;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
  }

  const root = new THREE.Group();
  root.name = 'CavernLightingRig';

  // Cool slate subterranean ambient fill (shadows stay readable cool #1B2028, never pure black or muddy brown)
  const hemisphere = new THREE.HemisphereLight(0x7d9cc2, 0x181e28, 0.72);
  root.add(hemisphere);

  // Cool air-shaft directional rim light carving cleaved shale ridges and metallic silhouettes
  const rimLight = new THREE.DirectionalLight(0xa3c2e6, 1.05);
  rimLight.position.set(3.4, 6.0, -1.6);
  rimLight.target.position.set(0, -0.4, -3.5);
  root.add(rimLight);
  root.add(rimLight.target);

  // Subtle warm forge/torch bounce near the upper winch gantry so pivot & mine crest stay anchored
  const gantryBounce = new THREE.PointLight(0xe59240, 3.8, 10.5, 1.55);
  gantryBounce.position.set(-2.1, 2.35, -3.6);
  root.add(gantryBounce);

  // Cool-neutral separation fill near the player's elevator cage so deck oak & rail iron read clearly
  const deckFill = new THREE.PointLight(0x96b3d4, 1.45, 5.8, 1.75);
  deckFill.position.set(0.85, 2.0, 0.55);
  root.add(deckFill);

  return {
    root,
    hemisphere,
    rimLight,
    gantryBounce,
    deckFill,
    setPassthroughMode(enabled: boolean): void {
      // Slightly lift cool fill in MR passthrough so the mine pit blends naturally with real rooms
      hemisphere.intensity = enabled ? 0.85 : 0.62;
      rimLight.intensity = enabled ? 1.05 : 0.92;
      gantryBounce.intensity = enabled ? 3.8 : 4.6;
    },
    dispose(): void {
      hemisphere.dispose();
      rimLight.dispose();
      gantryBounce.dispose();
      deckFill.dispose();
    },
  };
}
