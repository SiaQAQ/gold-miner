import * as THREE from 'three';
import {
  DECK_Y,
  FRONT_RAIL_Z,
  PIVOT_POS,
  type AssetFactoryStyle,
  type BrassBellRig,
  type CableRig,
  type HookClawRig,
  type IAssetFactory,
  type LanternRig,
  type MineEnvironmentRig,
  type OreType,
  type ScoreboardDigits,
  type ScoreboardSignRig,
  type ShopItemId,
  type SupplyCartRig,
  type Vec3,
} from '../types';
import {
  applyDirectionalVertexAO,
  createBoxWithAO,
  createCleavedCluster,
  createCleavedPolyhedron,
  createCylinderWithAO,
  createDiamondClusterGeometry,
  createSeededRng,
  createSteppedMineWallGeometry,
  mergeColoredGeometries,
} from './geometry';
import { createCavernPMREM, type CavernEnvironmentResources } from './lighting';
import {
  ProceduralTextureCache,
  createDiamondGlintTexture,
  createLanternFlameTexture,
} from './textures';

/**
 * Baldur's Gate 3 (Underdark / Grymforge) painterly gritty PBR implementation of `IAssetFactory`.
 *
 * Key engineering invariants (`docs/ART_BIBLE.md` & `docs/TECH_SPEC.md`):
 * - 90/10 roughness split: matte shale/oak/burlap (0.84–0.96) vs crisp bronze-gold, brass, & diamonds.
 * - Planar cleaved angular silhouettes + baked vertex AO (zero smooth rock spheres, zero shadow maps).
 * - Heavy geometry merging & shared material/variant caching to keep Quest 3S DrawCalls <= 80.
 * - Zero-GC runtime hooks (`HookClawRig.setOpenAmount`, `CableRig.updateEndpoints`,
 *   `LanternRig.setIntensity`, `BrassBellRig.triggerRing`).
 * - Complete resource tracking & release in `dispose()`.
 */

const ORE_VARIANT_COUNT = 4;

interface SharedMaterials {
  readonly shale: THREE.MeshStandardMaterial;
  readonly cavernShale: THREE.MeshStandardMaterial;
  readonly boulderShale: THREE.MeshStandardMaterial;
  readonly oak: THREE.MeshStandardMaterial;
  readonly iron: THREE.MeshStandardMaterial;
  readonly gold: THREE.MeshStandardMaterial;
  readonly brass: THREE.MeshStandardMaterial;
  readonly diamond: THREE.MeshPhysicalMaterial;
  readonly diamondGlint: THREE.SpriteMaterial;
  readonly tntWood: THREE.MeshStandardMaterial;
  readonly burlap: THREE.MeshStandardMaterial;
  readonly cable: THREE.MeshStandardMaterial;
  readonly dynamitePaper: THREE.MeshStandardMaterial;
  readonly lanternGlass: THREE.MeshStandardMaterial;
  readonly lanternFlame: THREE.SpriteMaterial;
  readonly ember: THREE.MeshStandardMaterial;
  readonly moleHide: THREE.MeshStandardMaterial;
  readonly elixirGlass: THREE.MeshStandardMaterial;
  readonly copperCoil: THREE.MeshStandardMaterial;
}

interface OreVariantCacheEntry {
  readonly primary: THREE.BufferGeometry;
  readonly secondary?: THREE.BufferGeometry;
  readonly tertiary?: THREE.BufferGeometry;
}

export class PbrAssetFactory implements IAssetFactory {
  public readonly style: AssetFactoryStyle = 'pbr';

  private readonly textureCache: ProceduralTextureCache;
  private readonly materials: SharedMaterials;
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private readonly ownedMaterials = new Set<THREE.Material>();
  private readonly ownedTextures = new Set<THREE.Texture>();
  private readonly oreVariants = new Map<string, OreVariantCacheEntry>();
  private pmremResources: CavernEnvironmentResources | null = null;

  // Cached shared geometries for frequently created props
  private cableGeo: THREE.BufferGeometry | null = null;
  private clawHubGeo: THREE.BufferGeometry | null = null;
  private clawJawGeo: THREE.BufferGeometry | null = null;
  private dynamiteSticksGeo: THREE.BufferGeometry | null = null;
  private dynamiteRopeGeo: THREE.BufferGeometry | null = null;
  private dynamiteEmberGeo: THREE.BufferGeometry | null = null;

  public constructor(renderer?: THREE.WebGLRenderer) {
    const anisotropy = renderer ? Math.min(4, renderer.capabilities.getMaxAnisotropy()) : 4;
    this.textureCache = new ProceduralTextureCache(anisotropy);
    this.materials = this.createSharedMaterials();
  }

  /**
   * Returns (and caches) the procedural dark-cavern PMREM environment map for a renderer.
   * Useful for both Look-Dev and main scene setup (`scene.environment = factory.getCavernEnvMap(renderer)`).
   */
  public getCavernEnvMap(renderer: THREE.WebGLRenderer): THREE.Texture {
    if (!this.pmremResources) {
      this.pmremResources = createCavernPMREM(renderer);
    }
    return this.pmremResources.envMap;
  }

  /** Exposes shared PBR materials for Look-Dev inspection shelves (read-only). */
  public getMaterialPalette(): Readonly<SharedMaterials> {
    return this.materials;
  }

  public createOre(type: OreType, visualSeed = 0): THREE.Object3D {
    const variantIdx = ((Math.abs(Math.floor(visualSeed)) % ORE_VARIANT_COUNT) + ORE_VARIANT_COUNT) % ORE_VARIANT_COUNT;
    const key = `${type}:${variantIdx}`;
    let entry = this.oreVariants.get(key);
    if (!entry) {
      entry = this.buildOreVariantGeometry(type, variantIdx);
      this.oreVariants.set(key, entry);
    }

    const root = new THREE.Group();
    root.name = `Ore_${type}_${variantIdx}`;

    switch (type) {
      case 'gold_small':
      case 'gold_medium':
      case 'gold_large': {
        const goldMesh = new THREE.Mesh(entry.primary, this.materials.gold);
        root.add(goldMesh);
        if (entry.secondary) {
          const hostRock = new THREE.Mesh(entry.secondary, this.materials.shale);
          root.add(hostRock);
        }
        break;
      }

      case 'diamond': {
        const crystalMesh = new THREE.Mesh(entry.primary, this.materials.diamond);
        root.add(crystalMesh);
        if (entry.secondary) {
          const socketMesh = new THREE.Mesh(entry.secondary, this.materials.shale);
          root.add(socketMesh);
        }
        // Subtle pinpoint diagonal crystal catchlight on upper crown facet
        const glint = new THREE.Sprite(this.materials.diamondGlint);
        glint.position.set(0.012, 0.132, 0.048);
        glint.scale.set(0.105, 0.105, 1);
        root.add(glint);
        break;
      }

      case 'rock_small':
      case 'rock_large': {
        const rockMesh = new THREE.Mesh(entry.primary, this.materials.boulderShale);
        root.add(rockMesh);
        break;
      }

      case 'tnt': {
        const stavesMesh = new THREE.Mesh(entry.primary, this.materials.tntWood);
        root.add(stavesMesh);
        if (entry.secondary) {
          const hoopsMesh = new THREE.Mesh(entry.secondary, this.materials.iron);
          root.add(hoopsMesh);
        }
        if (entry.tertiary) {
          const sparkMesh = new THREE.Mesh(entry.tertiary, this.materials.ember);
          root.add(sparkMesh);
        }
        break;
      }

      case 'mole': {
        const bodyMesh = new THREE.Mesh(entry.primary, this.materials.moleHide);
        root.add(bodyMesh);
        if (entry.secondary) {
          const helmMesh = new THREE.Mesh(entry.secondary, this.materials.brass);
          root.add(helmMesh);
        }
        if (entry.tertiary) {
          const lampMesh = new THREE.Mesh(entry.tertiary, this.materials.ember);
          root.add(lampMesh);
        }
        break;
      }

      case 'mystery_bag': {
        const sackMesh = new THREE.Mesh(entry.primary, this.materials.burlap);
        root.add(sackMesh);
        if (entry.secondary) {
          const claspMesh = new THREE.Mesh(entry.secondary, this.materials.brass);
          root.add(claspMesh);
        }
        break;
      }
    }

    // Deterministic slight orientation variance from seed (avoiding uniform cloned silhouettes)
    const rng = createSeededRng(visualSeed * 131 + 17);
    if (type !== 'tnt' && type !== 'mole' && type !== 'mystery_bag') {
      root.rotation.z = (rng() - 0.5) * 0.7;
    } else {
      root.rotation.y = (rng() - 0.5) * 0.45;
    }

    return root;
  }

  public createHookClaw(): HookClawRig {
    if (!this.clawHubGeo || !this.clawJawGeo) {
      this.buildHookClawGeometries();
    }

    const root = new THREE.Group();
    root.name = 'HookClawRig';

    // Forged iron swivel shackle + riveted octagonal yoke hub
    const hubMesh = new THREE.Mesh(this.clawHubGeo!, this.materials.iron);
    root.add(hubMesh);

    // 3 articulated curved forged-iron claw tines spaced at 120° around the hub
    const jawPivots: THREE.Group[] = [];
    const jawCount = 3;
    const pivotY = -0.155;
    const pivotRadius = 0.056;

    for (let i = 0; i < jawCount; i++) {
      const azimuth = (i / jawCount) * Math.PI * 2;
      const mount = new THREE.Group();
      mount.rotation.y = azimuth;
      root.add(mount);

      const hinge = new THREE.Group();
      hinge.position.set(pivotRadius, pivotY, 0);
      mount.add(hinge);

      const jawMesh = new THREE.Mesh(this.clawJawGeo!, this.materials.iron);
      hinge.add(jawMesh);
      jawPivots.push(hinge);
    }

    // Zero-GC jaw spread setter: 0 = tightly clamped, 1 = wide open ready to latch
    const setOpenAmount = (open01: number): void => {
      const clamped = open01 < 0 ? 0 : open01 > 1 ? 1 : open01;
      // Rotate outward around local Z: closed (-0.28 rad inward) -> open (+0.62 rad splayed)
      const angle = -0.28 + clamped * 0.90;
      for (let i = 0; i < jawPivots.length; i++) {
        jawPivots[i].rotation.z = angle;
      }
    };

    setOpenAmount(0.65);

    return {
      root,
      setOpenAmount,
    };
  }

  public createCable(): CableRig {
    if (!this.cableGeo) {
      // Unit-length cylinder along Y centered at origin, UV-tiled for braided steel wire strands
      const raw = new THREE.CylinderGeometry(0.011, 0.011, 1.0, 8, 1, true);
      const uv = raw.getAttribute('uv') as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, uv.getX(i) * 1.5, uv.getY(i) * 14.0);
      }
      uv.needsUpdate = true;
      this.cableGeo = this.trackGeometry(raw);
    }

    const mesh = new THREE.Mesh(this.cableGeo, this.materials.cable);
    mesh.name = 'WinchCableRig';

    // Pre-allocated scratch math objects for 100% Zero-GC per-frame endpoint updates
    const scratchStart = new THREE.Vector3();
    const scratchEnd = new THREE.Vector3();
    const scratchDir = new THREE.Vector3();
    const scratchMid = new THREE.Vector3();
    const upAxis = new THREE.Vector3(0, 1, 0);
    const scratchQuat = new THREE.Quaternion();

    const updateEndpoints = (start: Vec3, end: Vec3): void => {
      scratchStart.set(start.x, start.y, start.z);
      scratchEnd.set(end.x, end.y, end.z);
      scratchDir.subVectors(scratchEnd, scratchStart);
      const length = scratchDir.length();

      if (length < 1e-4) {
        mesh.visible = false;
        return;
      }

      mesh.visible = true;
      scratchMid.addVectors(scratchStart, scratchEnd).multiplyScalar(0.5);
      mesh.position.copy(scratchMid);

      scratchDir.multiplyScalar(1 / length);
      scratchQuat.setFromUnitVectors(upAxis, scratchDir);
      mesh.quaternion.copy(scratchQuat);
      mesh.scale.set(1, length, 1);
    };

    return {
      root: mesh,
      updateEndpoints,
    };
  }

  public createLantern(): LanternRig {
    const root = new THREE.Group();
    root.name = 'KeroseneLanternRig';

    // --- 1. Aged Tarnished Brass Body (Fuel Tank + Chimney Hood + Ventilated Cap) -> 1 DC ---
    const brassParts: THREE.BufferGeometry[] = [];
    // Stepped oil reservoir base
    const baseFoot = createCylinderWithAO(0.068, 0.076, 0.018, 12, 3.0, 0.48, 0.92);
    baseFoot.translate(0, -0.095, 0);
    brassParts.push(baseFoot);

    const fuelTank = createCylinderWithAO(0.058, 0.068, 0.048, 12, 3.2, 0.56, 1.02);
    fuelTank.translate(0, -0.062, 0);
    brassParts.push(fuelTank);

    // Fuel filler spout cap
    const filler = createCylinderWithAO(0.011, 0.012, 0.016, 8, 4.0, 0.65, 1.05);
    filler.rotateZ(-0.35);
    filler.translate(0.046, -0.036, 0.02);
    brassParts.push(filler);

    // Brass burner collar & wick cone
    const burner = createCylinderWithAO(0.032, 0.046, 0.022, 10, 3.5, 0.62, 1.06);
    burner.translate(0, -0.028, 0);
    brassParts.push(burner);

    // Upper brass crown collar above glass globe
    const upperCollar = createCylinderWithAO(0.044, 0.058, 0.022, 12, 3.2, 0.55, 1.0);
    upperCollar.translate(0, 0.088, 0);
    brassParts.push(upperCollar);

    // Ventilated smoke chimney & flared rain cap
    const chimney = createCylinderWithAO(0.034, 0.040, 0.036, 10, 3.5, 0.52, 0.96);
    chimney.translate(0, 0.116, 0);
    brassParts.push(chimney);

    const rainCap = createCylinderWithAO(0.014, 0.058, 0.024, 12, 3.2, 0.64, 1.08);
    rainCap.translate(0, 0.142, 0);
    brassParts.push(rainCap);

    const brassGeo = this.trackGeometry(mergeColoredGeometries(brassParts));
    root.add(new THREE.Mesh(brassGeo, this.materials.brass));

    // --- 2. Forged Iron Protective Cage Rods & Carrying Bail Handle -> 1 DC ---
    const ironParts: THREE.BufferGeometry[] = [];
    const strutCount = 4;
    for (let i = 0; i < strutCount; i++) {
      const a = (i / strutCount) * Math.PI * 2 + Math.PI * 0.25;
      const strut = createCylinderWithAO(0.0045, 0.0045, 0.132, 6, 4.0, 0.52, 0.96);
      strut.translate(Math.cos(a) * 0.058, 0.026, Math.sin(a) * 0.058);
      ironParts.push(strut);
    }

    // Horizontal iron guard ring around glass midsection
    const guardRingRaw = new THREE.TorusGeometry(0.059, 0.0042, 6, 16);
    const guardRing = applyDirectionalVertexAO(guardRingRaw, 0.58, 1.0, true);
    guardRing.rotateX(Math.PI * 0.5);
    guardRing.translate(0, 0.026, 0);
    ironParts.push(guardRing);

    // Arched forged-iron bail carrying handle
    const bailRaw = new THREE.TorusGeometry(0.068, 0.005, 6, 14, Math.PI);
    const bail = applyDirectionalVertexAO(bailRaw, 0.62, 1.02, true);
    bail.translate(0, 0.125, 0);
    ironParts.push(bail);

    // Top suspension loop ring
    const topLoopRaw = new THREE.TorusGeometry(0.017, 0.0042, 6, 12);
    const topLoop = applyDirectionalVertexAO(topLoopRaw, 0.62, 1.02, true);
    topLoop.translate(0, 0.172, 0);
    ironParts.push(topLoop);

    const ironGeo = this.trackGeometry(mergeColoredGeometries(ironParts));
    root.add(new THREE.Mesh(ironGeo, this.materials.iron));

    // --- 3. Smoked Warm Protective Glass Globe -> 1 DC ---
    const glassRaw = new THREE.CylinderGeometry(0.045, 0.048, 0.104, 12, 1, true);
    const glassGeo = this.trackGeometry(glassRaw);
    const glassMesh = new THREE.Mesh(glassGeo, this.materials.lanternGlass);
    glassMesh.position.set(0, 0.028, 0);
    root.add(glassMesh);

    // --- 4. Inner Flame Wick Core Sprite + Warm Amber PointLight ---
    const flameMat = this.materials.lanternFlame.clone();
    this.ownedMaterials.add(flameMat);
    const flameSprite = new THREE.Sprite(flameMat);
    flameSprite.position.set(0, 0.026, 0);
    flameSprite.scale.set(0.088, 0.108, 1);
    root.add(flameSprite);

    const baseLightIntensity = 6.8;
    const light = new THREE.PointLight(0xffae52, baseLightIntensity, 12.5, 1.5);
    light.position.set(0, 0.032, 0);
    root.add(light);

    // Zero-GC intensity modulation for subtle live kerosene flicker
    const setIntensity = (intensity: number): void => {
      const clamped = intensity < 0 ? 0 : intensity > 2.5 ? 2.5 : intensity;
      light.intensity = baseLightIntensity * clamped;
      const scaleFactor = 0.72 + clamped * 0.28;
      flameSprite.scale.set(0.088 * scaleFactor, 0.108 * scaleFactor, 1);
      flameMat.opacity = Math.min(1, 0.35 + clamped * 0.65);
    };

    return {
      root,
      light,
      setIntensity,
    };
  }

  public createDynamite(): THREE.Object3D {
    if (!this.dynamiteSticksGeo || !this.dynamiteRopeGeo || !this.dynamiteEmberGeo) {
      this.buildDynamiteGeometries();
    }

    const root = new THREE.Group();
    root.name = 'DynamiteBundle';

    root.add(new THREE.Mesh(this.dynamiteSticksGeo!, this.materials.dynamitePaper));
    root.add(new THREE.Mesh(this.dynamiteRopeGeo!, this.materials.burlap));
    root.add(new THREE.Mesh(this.dynamiteEmberGeo!, this.materials.ember));
    return root;
  }

  public createElevatorCage(): THREE.Group {
    const root = new THREE.Group();
    root.name = 'MinerElevatorCage';

    const oakParts: THREE.BufferGeometry[] = [];
    const ironParts: THREE.BufferGeometry[] = [];
    const brassParts: THREE.BufferGeometry[] = [];

    const halfW = 1.22;
    const frontZ = FRONT_RAIL_Z; // -0.55m (locked coords.ts contract)
    const backZ = 0.88;
    const deckDepth = backZ - frontZ;
    const deckCenterZ = (frontZ + backZ) * 0.5;
    const deckTopY = DECK_Y; // 0m (locked coords.ts contract)

    // --- 1. Hand-Hewn Soot-Blackened Oak Deck Planks (top flush at y = DECK_Y = 0) ---
    const plankCount = 9;
    const plankW = (halfW * 2) / plankCount;
    const rng = createSeededRng(90421);

    for (let i = 0; i < plankCount; i++) {
      const px = -halfW + (i + 0.5) * plankW;
      const thickness = 0.056 + (rng() - 0.5) * 0.006;
      const plank = createBoxWithAO(plankW - 0.014, thickness, deckDepth, 0.85, 0.44, 1.0);
      plank.translate(px, deckTopY - thickness * 0.5 + (rng() - 0.5) * 0.004, deckCenterZ);
      oakParts.push(plank);
    }

    // Heavy transverse under-deck oak support joists
    for (const jz of [frontZ + 0.10, deckCenterZ, backZ - 0.10]) {
      const joist = createBoxWithAO(halfW * 2 + 0.06, 0.11, 0.12, 0.75, 0.34, 0.82);
      joist.translate(0, deckTopY - 0.115, jz);
      oakParts.push(joist);
    }

    // Perimeter low oak toe-boards / kick-plates (keeps tools from sliding into the pit)
    const frontKick = createBoxWithAO(halfW * 2, 0.12, 0.042, 0.9, 0.48, 0.96);
    frontKick.translate(0, deckTopY + 0.06, frontZ + 0.02);
    oakParts.push(frontKick);

    for (const side of [-1, 1]) {
      const sideKick = createBoxWithAO(0.042, 0.12, deckDepth, 0.9, 0.48, 0.96);
      sideKick.translate(side * (halfW - 0.02), deckTopY + 0.06, deckCenterZ);
      oakParts.push(sideKick);
    }

    // Worn oak top grip-bar mounted over the forged-iron front safety rail (y = 0.94m, z = FRONT_RAIL_Z)
    const frontHandRail = createBoxWithAO(halfW * 2 + 0.08, 0.056, 0.078, 0.95, 0.62, 1.06);
    frontHandRail.translate(0, deckTopY + 0.94, frontZ);
    oakParts.push(frontHandRail);

    // Side oak handrails
    for (const side of [-1, 1]) {
      const sideRail = createBoxWithAO(0.072, 0.054, deckDepth + 0.04, 0.95, 0.60, 1.04);
      sideRail.translate(side * halfW, deckTopY + 0.94, deckCenterZ);
      oakParts.push(sideRail);
    }

    // --- 2. Oxidized Forged Cast-Iron Cage Frame, Stanchions, Gussets & Hoist Rig ---
    const cageH = 2.32;

    // 4 main vertical corner iron cage I-posts
    const corners: Array<[number, number]> = [
      [-halfW, frontZ],
      [halfW, frontZ],
      [-halfW, backZ],
      [halfW, backZ],
    ];
    for (const [cx, cz] of corners) {
      const post = createBoxWithAO(0.054, cageH, 0.054, 1.2, 0.46, 0.98);
      post.translate(cx, deckTopY + cageH * 0.5, cz);
      ironParts.push(post);

      // Heavy bolted floor flange collar at post base
      const flange = createBoxWithAO(0.11, 0.035, 0.11, 1.5, 0.44, 0.92);
      flange.translate(cx, deckTopY + 0.018, cz);
      ironParts.push(flange);
    }

    // Two intermediate front rail stanchions (keeping center sightline to mine wall crystal-clear)
    for (const sx of [-0.52, 0.52]) {
      const stanchion = createBoxWithAO(0.036, 0.92, 0.036, 1.4, 0.52, 0.98);
      stanchion.translate(sx, deckTopY + 0.46, frontZ);
      ironParts.push(stanchion);

      // Riveted iron rail-cap bracket
      const collar = createBoxWithAO(0.068, 0.048, 0.088, 1.6, 0.56, 1.0);
      collar.translate(sx, deckTopY + 0.90, frontZ);
      ironParts.push(collar);
    }

    // Front mid-height iron safety bar (y = 0.49m, z = FRONT_RAIL_Z)
    const frontMidBar = createBoxWithAO(halfW * 2, 0.034, 0.034, 1.4, 0.54, 0.98);
    frontMidBar.translate(0, deckTopY + 0.49, frontZ);
    ironParts.push(frontMidBar);

    // Front riveted iron corner gusset braces near top rail
    for (const side of [-1, 1]) {
      const gusset = createBoxWithAO(0.24, 0.038, 0.026, 1.4, 0.54, 0.96);
      gusset.rotateZ(side * 0.65);
      gusset.translate(side * (halfW - 0.11), deckTopY + 0.82, frontZ);
      ironParts.push(gusset);
    }

    // Side safety mid-bars + diagonal iron cage cross-bracing
    for (const side of [-1, 1]) {
      const sideMid = createBoxWithAO(0.032, 0.032, deckDepth, 1.4, 0.52, 0.96);
      sideMid.translate(side * halfW, deckTopY + 0.49, deckCenterZ);
      ironParts.push(sideMid);

      // Lower side X-brace straps
      const braceLen = Math.hypot(deckDepth, 0.82);
      const braceAngle = Math.atan2(0.82, deckDepth);
      const braceA = createBoxWithAO(0.022, 0.032, braceLen, 1.4, 0.50, 0.92);
      braceA.rotateX(braceAngle);
      braceA.translate(side * halfW, deckTopY + 0.50, deckCenterZ);
      ironParts.push(braceA);

      const braceB = createBoxWithAO(0.022, 0.032, braceLen, 1.4, 0.50, 0.92);
      braceB.rotateX(-braceAngle);
      braceB.translate(side * halfW, deckTopY + 0.50, deckCenterZ);
      ironParts.push(braceB);

      // Upper overhead side header beam
      const topSide = createBoxWithAO(0.056, 0.068, deckDepth + 0.08, 1.2, 0.52, 0.96);
      topSide.translate(side * halfW, deckTopY + cageH, deckCenterZ);
      ironParts.push(topSide);
    }

    // Overhead front & back cage header beams + central hoist cross-beam & shackle eye
    for (const hz of [frontZ, backZ]) {
      const header = createBoxWithAO(halfW * 2 + 0.08, 0.068, 0.058, 1.2, 0.54, 0.98);
      header.translate(0, deckTopY + cageH, hz);
      ironParts.push(header);
    }

    const hoistBeam = createBoxWithAO(halfW * 2 + 0.06, 0.095, 0.085, 1.2, 0.52, 0.98);
    hoistBeam.translate(0, deckTopY + cageH + 0.04, deckCenterZ);
    ironParts.push(hoistBeam);

    const hoistEyeRaw = new THREE.TorusGeometry(0.09, 0.022, 6, 12);
    const hoistEye = applyDirectionalVertexAO(hoistEyeRaw, 0.58, 1.0, true);
    hoistEye.translate(0, deckTopY + cageH + 0.16, deckCenterZ);
    ironParts.push(hoistEye);

    // Steel rim apron wrapping the deck edge
    const frontApron = createBoxWithAO(halfW * 2 + 0.08, 0.082, 0.024, 1.3, 0.44, 0.92);
    frontApron.translate(0, deckTopY - 0.036, frontZ - 0.012);
    ironParts.push(frontApron);

    // --- 3. Antique Brass Accents (Maker Plaque & Left-Post Lantern Hook) ---
    const plaque = createBoxWithAO(0.18, 0.072, 0.012, 3.0, 0.68, 1.05);
    plaque.translate(0, deckTopY + 0.94, frontZ + 0.044);
    brassParts.push(plaque);

    const lanternHookStem = createCylinderWithAO(0.008, 0.008, 0.14, 6, 4.0, 0.64, 1.04);
    lanternHookStem.rotateZ(Math.PI * 0.5);
    lanternHookStem.translate(-halfW + 0.08, deckTopY + 1.56, frontZ + 0.02);
    brassParts.push(lanternHookStem);

    const oakGeo = this.trackGeometry(mergeColoredGeometries(oakParts));
    const ironGeo = this.trackGeometry(mergeColoredGeometries(ironParts));
    const brassGeo = this.trackGeometry(mergeColoredGeometries(brassParts));

    root.add(new THREE.Mesh(oakGeo, this.materials.oak));
    root.add(new THREE.Mesh(ironGeo, this.materials.iron));
    root.add(new THREE.Mesh(brassGeo, this.materials.brass));

    return root;
  }

  public createMineEnvironment(renderer?: THREE.WebGLRenderer): MineEnvironmentRig {
    const root = new THREE.Group();
    root.name = 'MineEnvironmentRig';

    if (renderer) {
      root.userData.envMap = this.getCavernEnvMap(renderer);
    }

    // Always-visible playable pit group (60° stepped mine wall + winch gantry at PIVOT_POS)
    const playablePitGroup = new THREE.Group();
    playablePitGroup.name = 'PlayablePitGroup';
    root.add(playablePitGroup);

    // 1. 60° Stepped Cleaved Shale Mine Wall (1 DC)
    const wallGeo = this.trackGeometry(createSteppedMineWallGeometry());
    const wallMesh = new THREE.Mesh(wallGeo, this.materials.shale);
    wallMesh.name = 'SteppedMineWall60Deg';
    playablePitGroup.add(wallMesh);

    // 2. Top-of-Wall Timber & Forged-Iron Winch Gantry anchored strictly at PIVOT_POS (0, 1.4, -4.6)
    this.buildWinchGantry(playablePitGroup);

    // Outer cavern enclosure (hidden when Quest 3S MR passthrough is toggled on)
    const outerCavernGroup = new THREE.Group();
    outerCavernGroup.name = 'OuterCavernGroup';
    root.add(outerCavernGroup);

    this.buildOuterCavern(outerCavernGroup);

    return {
      root,
      setPassthroughMode(enabled: boolean): void {
        outerCavernGroup.visible = !enabled;
      },
    };
  }

  public createScoreboardSign(): ScoreboardSignRig {
    const root = new THREE.Group();
    root.name = 'ScoreboardSignRig';

    // Aged oak frame + forged iron corner brackets
    const oakParts: THREE.BufferGeometry[] = [];
    const ironParts: THREE.BufferGeometry[] = [];

    const boardW = 0.68;
    const boardH = 0.42;

    const backPlate = createBoxWithAO(boardW, boardH, 0.036, 1.2, 0.46, 0.96);
    oakParts.push(backPlate);

    const topTrim = createBoxWithAO(boardW + 0.06, 0.048, 0.056, 1.2, 0.56, 1.02);
    topTrim.translate(0, boardH * 0.5 + 0.012, 0.008);
    oakParts.push(topTrim);

    const botTrim = createBoxWithAO(boardW + 0.06, 0.044, 0.056, 1.2, 0.44, 0.92);
    botTrim.translate(0, -boardH * 0.5 - 0.01, 0.008);
    oakParts.push(botTrim);

    for (const sx of [-1, 1]) {
      const sideTrim = createBoxWithAO(0.042, boardH + 0.04, 0.052, 1.2, 0.50, 0.96);
      sideTrim.translate(sx * (boardW * 0.5 + 0.01), 0, 0.008);
      oakParts.push(sideTrim);

      // Forged iron corner L-brackets
      for (const sy of [-1, 1]) {
        const bracket = createBoxWithAO(0.065, 0.065, 0.062, 1.8, 0.52, 0.98);
        bracket.translate(sx * (boardW * 0.5 + 0.012), sy * (boardH * 0.5 + 0.012), 0.008);
        ironParts.push(bracket);
      }

      // Hanging chain rods
      const hanger = createCylinderWithAO(0.007, 0.007, 0.16, 6, 3.0, 0.55, 0.96);
      hanger.translate(sx * 0.22, boardH * 0.5 + 0.10, 0);
      ironParts.push(hanger);
    }

    root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(oakParts)), this.materials.oak));
    root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(ironParts)), this.materials.iron));

    // Diegetic numeric-only slate face (zero prose text per GDD)
    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let digitTex: THREE.Texture;

    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 320;
      ctx = canvas.getContext('2d');
      const ct = new THREE.CanvasTexture(canvas);
      ct.colorSpace = THREE.SRGBColorSpace;
      digitTex = ct;
    } else {
      const fallback = new Uint8Array([36, 40, 46, 255]);
      digitTex = new THREE.DataTexture(fallback, 1, 1, THREE.RGBAFormat);
      digitTex.needsUpdate = true;
    }
    this.ownedTextures.add(digitTex);

    const faceMat = new THREE.MeshStandardMaterial({
      map: digitTex,
      roughness: 0.9,
      metalness: 0.02,
      envMapIntensity: 0.35,
    });
    this.ownedMaterials.add(faceMat);

    const faceGeo = this.trackGeometry(new THREE.PlaneGeometry(boardW - 0.04, boardH - 0.04));
    const faceMesh = new THREE.Mesh(faceGeo, faceMat);
    faceMesh.position.set(0, 0, 0.022);
    root.add(faceMesh);

    let lastKey = '';
    const updateDigits = (digits: ScoreboardDigits): void => {
      const money = Math.max(0, Math.floor(digits.money));
      const target = Math.max(0, Math.floor(digits.targetMoney));
      const time = Math.max(0, Math.ceil(digits.timeRemainingSec));
      const level = Math.max(1, Math.floor(digits.level));
      const nextKey = `${money}/${target}|${time}|${level}`;
      if (nextKey === lastKey) return;
      lastKey = nextKey;

      if (!canvas || !ctx) return;

      // Dark slate chalk-plate background
      ctx.fillStyle = '#20242b';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Subtle worn chalk dust vignette & engraved horizontal brass divider rules
      ctx.strokeStyle = 'rgba(186, 152, 86, 0.45)';
      ctx.lineWidth = 3;
      ctx.strokeRect(14, 14, canvas.width - 28, canvas.height - 28);
      ctx.beginPath();
      ctx.moveTo(28, 166);
      ctx.lineTo(canvas.width - 28, 166);
      ctx.moveTo(256, 178);
      ctx.lineTo(256, canvas.height - 26);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Group 1: money / targetMoney (warm antique gold chalk)
      ctx.fillStyle = '#dfb057';
      ctx.font = '700 72px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`${money} / ${target}`, 256, 94);

      // Group 2: timeRemainingSec (aged ivory chalk; shifts warm amber when low)
      ctx.fillStyle = time <= 10 ? '#e57947' : '#ddd4c4';
      ctx.font = '700 68px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`${time}`, 136, 238);

      // Group 3: underground floor level (cool mineral chalk)
      ctx.fillStyle = '#9bb8d4';
      ctx.font = '700 68px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`${level}`, 376, 238);

      digitTex.needsUpdate = true;
    };

    updateDigits({ money: 420, targetMoney: 650, timeRemainingSec: 45, level: 1 });

    return {
      root,
      updateDigits,
    };
  }

  public createSupplyCart(): SupplyCartRig {
    const root = new THREE.Group();
    root.name = 'SupplyCartRig';

    const oakParts: THREE.BufferGeometry[] = [];
    const ironParts: THREE.BufferGeometry[] = [];

    const cartW = 1.18;
    const cartD = 0.62;
    const bedY = 0.42;

    // Oak cart bed & low side walls
    const bed = createBoxWithAO(cartW, 0.06, cartD, 1.1, 0.48, 0.98);
    bed.translate(0, bedY, 0);
    oakParts.push(bed);

    for (const sz of [-1, 1]) {
      const sideWall = createBoxWithAO(cartW, 0.18, 0.04, 1.1, 0.52, 0.98);
      sideWall.translate(0, bedY + 0.11, sz * (cartD * 0.5 - 0.02));
      oakParts.push(sideWall);
    }
    for (const sx of [-1, 1]) {
      const endWall = createBoxWithAO(0.04, 0.18, cartD - 0.08, 1.1, 0.52, 0.98);
      endWall.translate(sx * (cartW * 0.5 - 0.02), bedY + 0.11, 0);
      oakParts.push(endWall);
    }

    // Forged iron chassis frame, axles, 4 flanged mine-cart wheels & short rail bars
    const chassis = createBoxWithAO(cartW - 0.08, 0.06, cartD - 0.10, 1.4, 0.42, 0.88);
    chassis.translate(0, bedY - 0.06, 0);
    ironParts.push(chassis);

    for (const ax of [-0.38, 0.38]) {
      const axle = createCylinderWithAO(0.022, 0.022, cartD + 0.06, 8, 2.5, 0.46, 0.9);
      axle.rotateX(Math.PI * 0.5);
      axle.translate(ax, 0.16, 0);
      ironParts.push(axle);

      for (const wz of [-cartD * 0.46, cartD * 0.46]) {
        const wheel = createCylinderWithAO(0.14, 0.14, 0.042, 12, 2.2, 0.44, 0.96);
        wheel.rotateX(Math.PI * 0.5);
        wheel.translate(ax, 0.16, wz);
        ironParts.push(wheel);
      }
    }

    // Iron corner reinforcement straps
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const strap = createBoxWithAO(0.055, 0.22, 0.055, 1.6, 0.50, 0.96);
        strap.translate(sx * (cartW * 0.5 - 0.01), bedY + 0.11, sz * (cartD * 0.5 - 0.01));
        ironParts.push(strap);
      }
    }

    root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(oakParts)), this.materials.oak));
    root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(ironParts)), this.materials.iron));

    const makeSlot = (name: string, x: number): THREE.Object3D => {
      const slot = new THREE.Object3D();
      slot.name = `ShopSlot_${name}`;
      slot.position.set(x, bedY + 0.04, 0);
      root.add(slot);
      return slot;
    };

    const itemSlots: Record<ShopItemId, THREE.Object3D> = {
      dynamite: makeSlot('dynamite', -0.40),
      turbo_winch: makeSlot('turbo_winch', -0.14),
      diamond_polish: makeSlot('diamond_polish', 0.14),
      magnet_coil: makeSlot('magnet_coil', 0.40),
    };

    return {
      root,
      itemSlots,
    };
  }

  public createShopItemProp(itemId: ShopItemId): THREE.Object3D {
    switch (itemId) {
      case 'dynamite': {
        const bundle = this.createDynamite();
        bundle.position.y = 0.13;
        return bundle;
      }

      case 'turbo_winch': {
        // Forged brass & iron heavy miner's oil can + gear collar
        const root = new THREE.Group();
        root.name = 'ShopProp_turbo_winch';

        const brassParts: THREE.BufferGeometry[] = [];
        const canBody = createCylinderWithAO(0.055, 0.068, 0.12, 10, 3.0, 0.54, 1.04);
        canBody.translate(0, 0.06, 0);
        brassParts.push(canBody);

        const spout = createCylinderWithAO(0.008, 0.022, 0.11, 8, 4.0, 0.62, 1.08);
        spout.rotateZ(-0.35);
        spout.translate(0.028, 0.155, 0);
        brassParts.push(spout);

        const gear = createCylinderWithAO(0.072, 0.072, 0.026, 8, 2.6, 0.48, 0.96);
        gear.translate(0, 0.02, 0);

        root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(brassParts)), this.materials.brass));
        root.add(new THREE.Mesh(this.trackGeometry(gear), this.materials.iron));
        return root;
      }

      case 'diamond_polish': {
        // Faceted crystalline blue elixir bottle with brass stopper
        const root = new THREE.Group();
        root.name = 'ShopProp_diamond_polish';

        const bottle = createCylinderWithAO(0.032, 0.058, 0.12, 6, 3.0, 0.60, 1.04);
        bottle.translate(0, 0.06, 0);
        const neck = createCylinderWithAO(0.022, 0.026, 0.042, 8, 3.0, 0.64, 1.06);
        neck.translate(0, 0.135, 0);
        const glassGeo = this.trackGeometry(mergeColoredGeometries([bottle, neck]));

        const cap = createCylinderWithAO(0.025, 0.022, 0.032, 8, 3.5, 0.60, 1.05);
        cap.translate(0, 0.168, 0);

        root.add(new THREE.Mesh(glassGeo, this.materials.elixirGlass));
        root.add(new THREE.Mesh(this.trackGeometry(cap), this.materials.brass));
        return root;
      }

      case 'magnet_coil': {
        // Forged cast-iron horseshoe magnet wrapped in antique copper wire coils
        const root = new THREE.Group();
        root.name = 'ShopProp_magnet_coil';

        const ironParts: THREE.BufferGeometry[] = [];
        const archRaw = new THREE.TorusGeometry(0.058, 0.017, 6, 12, Math.PI);
        const arch = applyDirectionalVertexAO(archRaw, 0.56, 1.0, true);
        arch.translate(0, 0.105, 0);
        ironParts.push(arch);

        for (const sx of [-0.058, 0.058]) {
          const leg = createBoxWithAO(0.032, 0.095, 0.032, 2.5, 0.52, 0.98);
          leg.translate(sx, 0.052, 0);
          ironParts.push(leg);
        }

        const copperParts: THREE.BufferGeometry[] = [];
        for (const sx of [-0.058, 0.058]) {
          const coil = createCylinderWithAO(0.025, 0.025, 0.056, 10, 3.5, 0.58, 1.05);
          coil.translate(sx, 0.068, 0);
          copperParts.push(coil);
        }

        root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(ironParts)), this.materials.iron));
        root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(copperParts)), this.materials.copperCoil));
        return root;
      }
    }
  }

  public createBrassBell(): BrassBellRig {
    const root = new THREE.Group();
    root.name = 'BrassBellRig';

    // Forged iron mounting bracket arm
    const bracketParts: THREE.BufferGeometry[] = [];
    const wallPlate = createBoxWithAO(0.06, 0.24, 0.024, 2.0, 0.50, 0.96);
    wallPlate.translate(0, 0.06, -0.14);
    bracketParts.push(wallPlate);

    const arm = createBoxWithAO(0.032, 0.032, 0.20, 2.0, 0.56, 1.0);
    arm.translate(0, 0.14, -0.05);
    bracketParts.push(arm);

    const brace = createBoxWithAO(0.024, 0.024, 0.18, 2.0, 0.50, 0.94);
    brace.rotateX(-0.72);
    brace.translate(0, 0.06, -0.075);
    bracketParts.push(brace);

    root.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(bracketParts)), this.materials.iron));

    // Pivoting antique turned brass bell + clapper
    const bellPivot = new THREE.Group();
    bellPivot.position.set(0, 0.12, 0.03);
    root.add(bellPivot);

    const bellParts: THREE.BufferGeometry[] = [];
    const crown = createCylinderWithAO(0.024, 0.044, 0.045, 12, 3.0, 0.58, 1.04);
    crown.translate(0, -0.03, 0);
    bellParts.push(crown);

    const waist = createCylinderWithAO(0.044, 0.068, 0.082, 14, 2.8, 0.54, 1.02);
    waist.translate(0, -0.092, 0);
    bellParts.push(waist);

    const flare = createCylinderWithAO(0.068, 0.098, 0.042, 16, 2.6, 0.52, 1.06);
    flare.translate(0, -0.152, 0);
    bellParts.push(flare);

    const bellMesh = new THREE.Mesh(
      this.trackGeometry(mergeColoredGeometries(bellParts)),
      this.materials.brass,
    );
    bellPivot.add(bellMesh);

    // Iron clapper & short hemp pull cord
    const clapperParts: THREE.BufferGeometry[] = [];
    const rod = createCylinderWithAO(0.006, 0.006, 0.16, 6, 3.0, 0.55, 0.96);
    rod.translate(0, -0.11, 0);
    clapperParts.push(rod);
    const ball = createCleavedPolyhedron({
      halfExtents: [0.018, 0.020, 0.018],
      cutCount: 8,
      seed: 7721,
      uvScale: 4.0,
      aoMin: 0.5,
      aoMax: 1.0,
    });
    ball.translate(0, -0.185, 0);
    clapperParts.push(ball);
    bellPivot.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(clapperParts)), this.materials.iron));

    // Self-updating zero-GC damped swing physics driven cleanly onBeforeRender when struck
    let swingAmp = 0;
    let swingPhase = 0;
    let lastTimeMs = 0;

    bellMesh.onBeforeRender = () => {
      if (swingAmp <= 0.002) {
        bellPivot.rotation.z = 0;
        return;
      }
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dt = lastTimeMs > 0 ? Math.min(0.05, (now - lastTimeMs) * 0.001) : 0.016;
      lastTimeMs = now;
      swingPhase += dt * 11.5;
      swingAmp *= Math.exp(-dt * 2.2);
      bellPivot.rotation.z = Math.sin(swingPhase) * swingAmp;
    };

    return {
      root,
      triggerRing(): void {
        swingAmp = 0.44;
        swingPhase = 0;
        lastTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      },
    };
  }

  public dispose(): void {
    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    this.ownedGeometries.clear();

    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials.clear();

    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedTextures.clear();

    this.oreVariants.clear();
    this.textureCache.dispose();

    if (this.pmremResources) {
      this.pmremResources.dispose();
      this.pmremResources = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Internal Builders
  // ---------------------------------------------------------------------------

  private trackGeometry<T extends THREE.BufferGeometry>(geom: T): T {
    this.ownedGeometries.add(geom);
    return geom;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.add(mat);
    return mat;
  }

  private createSharedMaterials(): SharedMaterials {
    const shaleTex = this.textureCache.get('shale');
    const oakTex = this.textureCache.get('oak');
    const ironTex = this.textureCache.get('iron');
    const goldTex = this.textureCache.get('gold');
    const brassTex = this.textureCache.get('brass');
    const tntTex = this.textureCache.get('tnt_wood');
    const burlapTex = this.textureCache.get('burlap');
    const cableTex = this.textureCache.get('cable');

    const glintTex = this.textureCache.registerExtra(createDiamondGlintTexture());
    const flameTex = this.textureCache.registerExtra(createLanternFlameTexture());

    return {
      // 90% Environment: strong matte roughness 0.84–0.96 encoded in roughnessMap (roughness scalar = 1.0)
      shale: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: shaleTex.map,
          normalMap: shaleTex.normalMap,
          normalScale: new THREE.Vector2(1.15, 1.15),
          roughnessMap: shaleTex.roughnessMap,
          roughness: 1.0,
          metalness: 0.03,
          vertexColors: true,
          envMapIntensity: 0.50,
        }),
      ),

      cavernShale: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0x9aa6b5,
          map: shaleTex.map,
          normalMap: shaleTex.normalMap,
          normalScale: new THREE.Vector2(1.05, 1.05),
          roughnessMap: shaleTex.roughnessMap,
          roughness: 1.0,
          metalness: 0.02,
          vertexColors: true,
          envMapIntensity: 0.38,
        }),
      ),

      boulderShale: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xc2c7d0,
          map: shaleTex.map,
          normalMap: shaleTex.normalMap,
          normalScale: new THREE.Vector2(1.25, 1.25),
          roughnessMap: shaleTex.roughnessMap,
          roughness: 1.0,
          metalness: 0.03,
          vertexColors: true,
          envMapIntensity: 0.55,
        }),
      ),

      oak: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: oakTex.map,
          normalMap: oakTex.normalMap,
          normalScale: new THREE.Vector2(1.05, 1.05),
          roughnessMap: oakTex.roughnessMap,
          roughness: 1.0,
          metalness: 0.02,
          vertexColors: true,
          envMapIntensity: 0.44,
        }),
      ),

      iron: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: ironTex.map,
          normalMap: ironTex.normalMap,
          normalScale: new THREE.Vector2(1.2, 1.2),
          roughnessMap: ironTex.roughnessMap,
          roughness: 1.0,
          metalnessMap: ironTex.metalnessMap,
          metalness: 1.0,
          vertexColors: true,
          envMapIntensity: 1.55,
        }),
      ),

      // 10% Focal Points: real metallic bronze-gold, brushed brass, & faceted diamond
      gold: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: goldTex.map,
          normalMap: goldTex.normalMap,
          normalScale: new THREE.Vector2(1.15, 1.15),
          roughnessMap: goldTex.roughnessMap,
          roughness: 1.0,
          metalnessMap: goldTex.metalnessMap,
          metalness: 1.0,
          vertexColors: true,
          envMapIntensity: 1.65,
        }),
      ),

      brass: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: brassTex.map,
          normalMap: brassTex.normalMap,
          normalScale: new THREE.Vector2(1.0, 1.0),
          roughnessMap: brassTex.roughnessMap,
          roughness: 1.0,
          metalnessMap: brassTex.metalnessMap,
          metalness: 1.0,
          vertexColors: true,
          envMapIntensity: 1.65,
        }),
      ),

      diamond: this.trackMaterial(
        new THREE.MeshPhysicalMaterial({
          color: 0x7cb8de,
          roughness: 0.04,
          metalness: 0.14,
          ior: 2.4,
          reflectivity: 1.0,
          clearcoat: 1.0,
          clearcoatRoughness: 0.03,
          vertexColors: true,
          flatShading: true,
          emissive: 0x0b1f30,
          emissiveIntensity: 0.24,
          envMapIntensity: 3.4,
        }),
      ),

      diamondGlint: this.trackMaterial(
        new THREE.SpriteMaterial({
          map: glintTex,
          color: 0xe6f7ff,
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),

      tntWood: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: tntTex.map,
          normalMap: tntTex.normalMap,
          normalScale: new THREE.Vector2(1.15, 1.15),
          roughnessMap: tntTex.roughnessMap,
          roughness: 1.0,
          metalness: 0.03,
          vertexColors: true,
          envMapIntensity: 0.45,
        }),
      ),

      burlap: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: burlapTex.map,
          normalMap: burlapTex.normalMap,
          normalScale: new THREE.Vector2(1.15, 1.15),
          roughnessMap: burlapTex.roughnessMap,
          roughness: 1.0,
          metalness: 0.0,
          vertexColors: true,
          envMapIntensity: 0.36,
        }),
      ),

      cable: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: cableTex.map,
          normalMap: cableTex.normalMap,
          normalScale: new THREE.Vector2(1.4, 1.4),
          roughnessMap: cableTex.roughnessMap,
          roughness: 1.0,
          metalness: 0.82,
          envMapIntensity: 1.35,
        }),
      ),

      dynamitePaper: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0x76241b,
          normalMap: oakTex.normalMap,
          normalScale: new THREE.Vector2(0.24, 0.24),
          roughnessMap: oakTex.roughnessMap,
          roughness: 0.96,
          metalness: 0.02,
          vertexColors: true,
          envMapIntensity: 0.34,
        }),
      ),

      lanternGlass: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffebd0,
          roughness: 0.14,
          metalness: 0.08,
          transparent: true,
          opacity: 0.25,
          depthWrite: false,
          side: THREE.DoubleSide,
          envMapIntensity: 1.6,
        }),
      ),

      lanternFlame: this.trackMaterial(
        new THREE.SpriteMaterial({
          map: flameTex,
          color: 0xfff0d4,
          transparent: true,
          opacity: 0.96,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),

      ember: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffae52,
          emissive: 0xff6f1c,
          emissiveIntensity: 2.0,
          roughness: 0.55,
          metalness: 0.0,
        }),
      ),

      moleHide: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0x52463d,
          normalMap: burlapTex.normalMap,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughnessMap: burlapTex.roughnessMap,
          roughness: 0.96,
          metalness: 0.0,
          vertexColors: true,
          envMapIntensity: 0.32,
        }),
      ),

      elixirGlass: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0x7bc2e8,
          emissive: 0x183c54,
          emissiveIntensity: 0.35,
          roughness: 0.12,
          metalness: 0.18,
          vertexColors: true,
          envMapIntensity: 2.4,
        }),
      ),

      copperCoil: this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xb66838,
          normalMap: cableTex.normalMap,
          normalScale: new THREE.Vector2(1.1, 1.1),
          roughnessMap: brassTex.roughnessMap,
          roughness: 0.95,
          metalness: 0.88,
          vertexColors: true,
          envMapIntensity: 1.65,
        }),
      ),
    };
  }

  private buildOreVariantGeometry(type: OreType, variantIdx: number): OreVariantCacheEntry {
    const seed = 1000 + variantIdx * 313 + type.length * 41;
    const rng = createSeededRng(seed);

    switch (type) {
      case 'gold_small': {
        const gold = this.trackGeometry(
          createCleavedCluster(
            [
              {
                offset: [0, 0, 0.025],
                options: {
                  halfExtents: [0.14, 0.115, 0.115],
                  cutCount: 13,
                  seed: seed + 1,
                  uvScale: 3.0,
                  strataBias: 0.15,
                  aoMin: 0.48,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
              {
                offset: [0.068, 0.042, 0.032],
                rotation: [0.3, 0.4, -0.2],
                options: {
                  halfExtents: [0.085, 0.075, 0.082],
                  cutCount: 10,
                  seed: seed + 2,
                  uvScale: 3.2,
                  strataBias: 0.1,
                  aoMin: 0.46,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
            ],
            0.38,
          ),
        );
        const host = this.trackGeometry(
          createCleavedPolyhedron({
            halfExtents: [0.165, 0.145, 0.082],
            cutCount: 11,
            seed: seed + 3,
            uvScale: 1.8,
            strataBias: 0.45,
            aoMin: 0.36,
            aoMax: 0.92,
          }),
        );
        host.translate(-0.015, -0.01, -0.042);
        return { primary: gold, secondary: host };
      }

      case 'gold_medium': {
        const gold = this.trackGeometry(
          createCleavedCluster(
            [
              {
                offset: [0, 0, 0.035],
                options: {
                  halfExtents: [0.22, 0.185, 0.17],
                  cutCount: 15,
                  seed: seed + 11,
                  uvScale: 2.3,
                  strataBias: 0.18,
                  aoMin: 0.46,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
              {
                offset: [-0.125, 0.065, 0.045],
                rotation: [0.25, -0.35, 0.32],
                options: {
                  halfExtents: [0.13, 0.12, 0.115],
                  cutCount: 11,
                  seed: seed + 12,
                  uvScale: 2.5,
                  aoMin: 0.45,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
              {
                offset: [0.115, -0.072, 0.038],
                rotation: [-0.22, 0.28, -0.4],
                options: {
                  halfExtents: [0.125, 0.11, 0.11],
                  cutCount: 11,
                  seed: seed + 13,
                  uvScale: 2.5,
                  aoMin: 0.44,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
            ],
            0.40,
          ),
        );
        const host = this.trackGeometry(
          createCleavedPolyhedron({
            halfExtents: [0.275, 0.235, 0.12],
            cutCount: 12,
            seed: seed + 14,
            uvScale: 1.4,
            strataBias: 0.5,
            aoMin: 0.34,
            aoMax: 0.90,
          }),
        );
        host.translate(0.01, -0.015, -0.062);
        return { primary: gold, secondary: host };
      }

      case 'gold_large': {
        const gold = this.trackGeometry(
          createCleavedCluster(
            [
              {
                offset: [0, 0.01, 0.055],
                options: {
                  halfExtents: [0.34, 0.28, 0.25],
                  cutCount: 16,
                  seed: seed + 21,
                  uvScale: 1.8,
                  strataBias: 0.2,
                  aoMin: 0.46,
                  aoMax: 1.1,
                  coolShadowTint: false,
                },
              },
              {
                offset: [-0.20, 0.11, 0.065],
                rotation: [0.2, -0.4, 0.25],
                options: {
                  halfExtents: [0.20, 0.18, 0.17],
                  cutCount: 12,
                  seed: seed + 22,
                  uvScale: 2.0,
                  aoMin: 0.45,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
              {
                offset: [0.21, -0.10, 0.062],
                rotation: [-0.25, 0.35, -0.28],
                options: {
                  halfExtents: [0.21, 0.16, 0.17],
                  cutCount: 12,
                  seed: seed + 23,
                  uvScale: 2.0,
                  aoMin: 0.45,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
              {
                offset: [0.04, 0.18, 0.048],
                rotation: [0.35, 0.15, 0.18],
                options: {
                  halfExtents: [0.16, 0.14, 0.14],
                  cutCount: 10,
                  seed: seed + 24,
                  uvScale: 2.1,
                  aoMin: 0.46,
                  aoMax: 1.08,
                  coolShadowTint: false,
                },
              },
            ],
            0.42,
          ),
        );
        const host = this.trackGeometry(
          createCleavedCluster(
            [
              {
                offset: [-0.04, -0.04, -0.095],
                options: {
                  halfExtents: [0.43, 0.36, 0.17],
                  cutCount: 14,
                  seed: seed + 25,
                  uvScale: 1.2,
                  strataBias: 0.55,
                  aoMin: 0.34,
                  aoMax: 0.90,
                },
              },
              {
                offset: [0.22, 0.14, -0.045],
                rotation: [0.15, 0.3, -0.2],
                options: {
                  halfExtents: [0.17, 0.16, 0.14],
                  cutCount: 10,
                  seed: seed + 26,
                  uvScale: 1.3,
                  strataBias: 0.45,
                  aoMin: 0.34,
                  aoMax: 0.88,
                },
              },
            ],
            0.35,
          ),
        );
        return { primary: gold, secondary: host };
      }

      case 'diamond': {
        const crystal = this.trackGeometry(createDiamondClusterGeometry(seed + 31, 1.15));
        const socket = this.trackGeometry(
          createCleavedPolyhedron({
            halfExtents: [0.115, 0.088, 0.085],
            cutCount: 11,
            seed: seed + 32,
            uvScale: 2.4,
            strataBias: 0.45,
            aoMin: 0.34,
            aoMax: 0.88,
          }),
        );
        socket.translate(0, -0.055, -0.025);
        return { primary: crystal, secondary: socket };
      }

      case 'rock_small': {
        const rock = this.trackGeometry(
          createCleavedCluster(
            [
              {
                offset: [0, 0, 0.02],
                options: {
                  halfExtents: [0.23, 0.19, 0.18],
                  cutCount: 14,
                  seed: seed + 41,
                  uvScale: 1.45,
                  strataBias: 0.48,
                  aoMin: 0.38,
                  aoMax: 0.98,
                },
              },
              {
                offset: [0.10 * (rng() > 0.5 ? 1 : -1), -0.05, -0.02],
                rotation: [0.2, 0.35, -0.18],
                options: {
                  halfExtents: [0.14, 0.13, 0.12],
                  cutCount: 10,
                  seed: seed + 42,
                  uvScale: 1.5,
                  strataBias: 0.4,
                  aoMin: 0.36,
                  aoMax: 0.94,
                },
              },
            ],
            0.40,
          ),
        );
        return { primary: rock };
      }

      case 'rock_large': {
        const boulder = this.trackGeometry(
          createCleavedCluster(
            [
              {
                offset: [0, 0, 0.04],
                options: {
                  halfExtents: [0.39, 0.33, 0.30],
                  cutCount: 16,
                  seed: seed + 51,
                  uvScale: 1.1,
                  strataBias: 0.52,
                  aoMin: 0.36,
                  aoMax: 0.98,
                },
              },
              {
                offset: [-0.21, -0.11, 0.02],
                rotation: [0.18, -0.32, 0.24],
                options: {
                  halfExtents: [0.23, 0.20, 0.19],
                  cutCount: 12,
                  seed: seed + 52,
                  uvScale: 1.15,
                  strataBias: 0.48,
                  aoMin: 0.34,
                  aoMax: 0.94,
                },
              },
              {
                offset: [0.20, 0.12, -0.02],
                rotation: [-0.24, 0.28, -0.22],
                options: {
                  halfExtents: [0.21, 0.19, 0.18],
                  cutCount: 12,
                  seed: seed + 53,
                  uvScale: 1.15,
                  strataBias: 0.45,
                  aoMin: 0.34,
                  aoMax: 0.94,
                },
              },
            ],
            0.42,
          ),
        );
        return { primary: boulder };
      }

      case 'tnt': {
        // Bulged hooped red-stave blast keg (authentic low-poly barrel profile, never smooth neon plastic)
        const woodParts: THREE.BufferGeometry[] = [];
        const midSeg = createCylinderWithAO(0.245, 0.245, 0.22, 12, 1.0, 0.62, 1.02);
        woodParts.push(midSeg);

        const topTap = createCylinderWithAO(0.205, 0.245, 0.15, 12, 1.0, 0.66, 1.04);
        topTap.translate(0, 0.185, 0);
        woodParts.push(topTap);

        const botTap = createCylinderWithAO(0.245, 0.205, 0.15, 12, 1.0, 0.44, 0.88);
        botTap.translate(0, -0.185, 0);
        woodParts.push(botTap);

        // Forged iron barrel hoops & rim collars
        const ironParts: THREE.BufferGeometry[] = [];
        const hoopConfigs: Array<[number, number, number]> = [
          [0.248, 0.248, 0.085],
          [0.248, 0.248, -0.085],
          [0.214, 0.220, 0.235],
          [0.220, 0.214, -0.235],
        ];
        for (const [rt, rb, hy] of hoopConfigs) {
          const hoop = createCylinderWithAO(rt + 0.009, rb + 0.009, 0.036, 12, 1.6, 0.50, 0.98);
          hoop.translate(0, hy, 0);
          ironParts.push(hoop);
        }

        // Top iron bung collar & fuse stem
        const bung = createCylinderWithAO(0.028, 0.034, 0.032, 8, 3.0, 0.56, 1.0);
        bung.translate(0, 0.265, 0);
        ironParts.push(bung);

        const fuseStem = createCylinderWithAO(0.009, 0.011, 0.11, 6, 4.0, 0.60, 0.96);
        fuseStem.rotateZ(-0.28);
        fuseStem.translate(0.018, 0.32, 0);
        ironParts.push(fuseStem);

        const spark = createCleavedPolyhedron({
          halfExtents: [0.022, 0.022, 0.022],
          cutCount: 8,
          seed: seed + 61,
          uvScale: 4.0,
          aoMin: 0.9,
          aoMax: 1.0,
          coolShadowTint: false,
        });
        spark.translate(0.034, 0.378, 0);

        return {
          primary: this.trackGeometry(mergeColoredGeometries(woodParts)),
          secondary: this.trackGeometry(mergeColoredGeometries(ironParts)),
          tertiary: this.trackGeometry(spark),
        };
      }

      case 'mole': {
        // Unified gritty PBR subterranean mole critter wearing a tiny brass miner's cap
        const bodyParts: THREE.BufferGeometry[] = [];
        const torso = createCleavedPolyhedron({
          halfExtents: [0.14, 0.11, 0.18],
          cutCount: 12,
          seed: seed + 71,
          uvScale: 2.0,
          aoMin: 0.45,
          aoMax: 1.0,
        });
        bodyParts.push(torso);

        const snout = createCleavedPolyhedron({
          halfExtents: [0.06, 0.048, 0.09],
          cutCount: 8,
          seed: seed + 72,
          uvScale: 2.6,
          aoMin: 0.58,
          aoMax: 1.04,
        });
        snout.translate(0, -0.015, 0.17);
        bodyParts.push(snout);

        for (const sx of [-0.11, 0.11]) {
          const paw = createBoxWithAO(0.065, 0.036, 0.09, 2.5, 0.44, 0.92);
          paw.translate(sx, -0.075, 0.09);
          bodyParts.push(paw);
        }

        // Tiny aged brass miner helmet
        const helm = createCylinderWithAO(0.065, 0.098, 0.068, 10, 3.0, 0.56, 1.06);
        helm.translate(0, 0.105, 0.03);
        const brim = createCylinderWithAO(0.115, 0.118, 0.014, 10, 3.0, 0.56, 1.04);
        brim.translate(0, 0.074, 0.042);

        const lamp = createBoxWithAO(0.034, 0.028, 0.026, 4.0, 0.9, 1.0);
        lamp.translate(0, 0.105, 0.118);

        return {
          primary: this.trackGeometry(mergeColoredGeometries(bodyParts)),
          secondary: this.trackGeometry(mergeColoredGeometries([helm, brim])),
          tertiary: this.trackGeometry(lamp),
        };
      }

      case 'mystery_bag': {
        // Plump tied coarse-burlap miner's loot sack + tarnished brass cinch tag
        const bagParts: THREE.BufferGeometry[] = [];
        const belly = createCleavedPolyhedron({
          halfExtents: [0.19, 0.17, 0.16],
          cutCount: 14,
          seed: seed + 81,
          uvScale: 2.2,
          strataBias: 0.1,
          aoMin: 0.44,
          aoMax: 1.02,
        });
        belly.translate(0, -0.02, 0);
        bagParts.push(belly);

        const neckFlare = createCylinderWithAO(0.095, 0.056, 0.095, 9, 2.5, 0.56, 1.04);
        neckFlare.translate(0, 0.16, 0);
        bagParts.push(neckFlare);

        const cinchParts: THREE.BufferGeometry[] = [];
        const collar = createCylinderWithAO(0.068, 0.072, 0.032, 10, 3.5, 0.58, 1.04);
        collar.translate(0, 0.118, 0);
        cinchParts.push(collar);

        const tag = createBoxWithAO(0.065, 0.075, 0.014, 3.0, 0.64, 1.08);
        tag.rotateZ(0.14);
        tag.translate(0.02, 0.055, 0.155);
        cinchParts.push(tag);

        return {
          primary: this.trackGeometry(mergeColoredGeometries(bagParts)),
          secondary: this.trackGeometry(mergeColoredGeometries(cinchParts)),
        };
      }
    }
  }

  private buildHookClawGeometries(): void {
    // --- Forged Iron Hub & Swivel Shackle (y = 0 at cable attach eye -> y = -0.17) ---
    const hubParts: THREE.BufferGeometry[] = [];

    const swivelEyeRaw = new THREE.TorusGeometry(0.034, 0.011, 6, 12);
    const swivelEye = applyDirectionalVertexAO(swivelEyeRaw, 0.56, 1.02, true);
    swivelEye.translate(0, -0.015, 0);
    hubParts.push(swivelEye);

    const neck = createCylinderWithAO(0.024, 0.038, 0.068, 8, 2.8, 0.52, 0.98);
    neck.translate(0, -0.075, 0);
    hubParts.push(neck);

    // Octagonal riveted main iron yoke block
    const yoke = createCylinderWithAO(0.068, 0.076, 0.072, 8, 2.4, 0.48, 0.98);
    yoke.translate(0, -0.142, 0);
    hubParts.push(yoke);

    // Central weighted plunger boss underneath
    const boss = createCylinderWithAO(0.044, 0.024, 0.048, 8, 2.6, 0.42, 0.90);
    boss.translate(0, -0.195, 0);
    hubParts.push(boss);

    // 3 forged hinge lug ears at 120°
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const lug = createBoxWithAO(0.046, 0.046, 0.046, 2.5, 0.52, 0.98);
      lug.rotateY(-a);
      lug.translate(Math.cos(a) * 0.062, -0.152, Math.sin(a) * 0.062);
      hubParts.push(lug);
    }

    this.clawHubGeo = this.trackGeometry(mergeColoredGeometries(hubParts));

    // --- Single Articulated Curved & Serrated Forged Iron Claw Tine (local origin at hinge) ---
    const jawParts: THREE.BufferGeometry[] = [];

    // Upper shoulder arm sweeping outward-down (+X, -Y)
    const upperArm = createBoxWithAO(0.034, 0.145, 0.032, 2.6, 0.54, 1.0);
    upperArm.rotateZ(0.42);
    upperArm.translate(0.032, -0.062, 0);
    jawParts.push(upperArm);

    // Lower hook blade curving back inward to grip ore
    const midBlade = createBoxWithAO(0.030, 0.135, 0.026, 2.8, 0.58, 1.04);
    midBlade.rotateZ(-0.22);
    midBlade.translate(0.050, -0.182, 0);
    jawParts.push(midBlade);

    // Sharpened tapered inner bite tip (worn slightly brighter along tip AO)
    const tipBlade = createCylinderWithAO(0.017, 0.004, 0.088, 6, 3.2, 0.72, 1.12);
    tipBlade.rotateZ(-0.98);
    tipBlade.translate(0.006, -0.258, 0);
    jawParts.push(tipBlade);

    // Inner serrated grip tooth
    const tooth = createBoxWithAO(0.026, 0.022, 0.018, 3.2, 0.62, 1.06);
    tooth.rotateZ(0.45);
    tooth.translate(0.026, -0.168, 0);
    jawParts.push(tooth);

    this.clawJawGeo = this.trackGeometry(mergeColoredGeometries(jawParts));
  }

  private buildDynamiteGeometries(): void {
    // 3 crimson waxed-paper sticks bundled in a tight triangle
    const stickParts: THREE.BufferGeometry[] = [];
    const offsets: Array<[number, number]> = [
      [0, 0.020],
      [-0.019, -0.014],
      [0.019, -0.014],
    ];
    for (const [ox, oz] of offsets) {
      const stick = createCylinderWithAO(0.020, 0.020, 0.25, 10, 2.4, 0.54, 1.02);
      stick.translate(ox, 0, oz);
      stickParts.push(stick);
    }
    this.dynamiteSticksGeo = this.trackGeometry(mergeColoredGeometries(stickParts));

    // Coarse hemp-rope lashing collars + braided top fuse stems
    const ropeParts: THREE.BufferGeometry[] = [];
    for (const ry of [-0.068, 0.068]) {
      const band = createCylinderWithAO(0.044, 0.044, 0.026, 12, 3.0, 0.52, 0.98);
      band.translate(0, ry, 0);
      ropeParts.push(band);
    }

    const fuseA = createCylinderWithAO(0.005, 0.006, 0.088, 6, 4.0, 0.58, 0.96);
    fuseA.rotateZ(0.24);
    fuseA.translate(-0.008, 0.155, 0);
    ropeParts.push(fuseA);

    const fuseB = createCylinderWithAO(0.005, 0.006, 0.078, 6, 4.0, 0.58, 0.96);
    fuseB.rotateZ(-0.32);
    fuseB.translate(0.012, 0.150, 0.004);
    ropeParts.push(fuseB);

    this.dynamiteRopeGeo = this.trackGeometry(mergeColoredGeometries(ropeParts));

    // Crisp tiny smoldering fuse ember tip
    const ember = createCleavedPolyhedron({
      halfExtents: [0.0065, 0.007, 0.0065],
      cutCount: 8,
      seed: 9301,
      uvScale: 4.0,
      aoMin: 0.92,
      aoMax: 1.0,
      coolShadowTint: false,
    });
    ember.translate(-0.018, 0.194, 0);
    this.dynamiteEmberGeo = this.trackGeometry(ember);
  }

  /**
   * Builds the heavy oak-and-forged-iron winch pulley gantry mounted at `PIVOT_POS (0, 1.4, -4.6)`.
   */
  private buildWinchGantry(parent: THREE.Group): void {
    const px = PIVOT_POS.x;
    const py = PIVOT_POS.y;
    const pz = PIVOT_POS.z;

    const oakParts: THREE.BufferGeometry[] = [];
    const ironParts: THREE.BufferGeometry[] = [];
    const brassParts: THREE.BufferGeometry[] = [];

    // Main horizontal heavy oak gantry crossbeam sitting just behind/above PIVOT_POS
    const mainBeam = createBoxWithAO(2.95, 0.24, 0.24, 0.65, 0.44, 0.98);
    mainBeam.translate(px, py + 0.36, pz - 0.12);
    oakParts.push(mainBeam);

    // Secondary top bracing beam
    const capBeam = createBoxWithAO(3.3, 0.18, 0.22, 0.65, 0.48, 1.0);
    capBeam.translate(px, py + 0.88, pz - 0.34);
    oakParts.push(capBeam);

    // Heavy left & right timber A-frame posts bolted into the upper shale cliff
    for (const sx of [-1, 1]) {
      const leg = createBoxWithAO(0.24, 1.55, 0.24, 0.65, 0.40, 0.94);
      leg.rotateX(-0.32);
      leg.translate(px + sx * 1.18, py + 0.48, pz - 0.24);
      oakParts.push(leg);

      // Diagonal timber knee braces transferring load to the rock face
      const knee = createBoxWithAO(0.16, 0.82, 0.16, 0.72, 0.46, 0.94);
      knee.rotateZ(sx * 0.72);
      knee.translate(px + sx * 0.82, py + 0.16, pz - 0.16);
      oakParts.push(knee);

      // Outward cantilever beams projecting over the 60° pit face
      const outrigger = createBoxWithAO(0.18, 0.18, 0.86, 0.72, 0.48, 0.96);
      outrigger.translate(px + sx * 0.32, py + 0.24, pz - 0.14);
      oakParts.push(outrigger);

      // Iron corner tie-straps on oak posts
      const strap = createBoxWithAO(0.28, 0.14, 0.28, 1.2, 0.48, 0.94);
      strap.translate(px + sx * 1.18, py + 0.36, pz - 0.14);
      ironParts.push(strap);
    }

    // Forged Cast-Iron Pulley Cheek Plates framing PIVOT_POS precisely
    for (const sx of [-0.14, 0.14]) {
      const cheek = createBoxWithAO(0.042, 0.44, 0.38, 1.4, 0.46, 0.98);
      cheek.translate(px + sx, py + 0.08, pz);
      ironParts.push(cheek);
    }

    // Flanged Iron Pulley Wheel centered right on PIVOT_POS = (0, 1.4, -4.6)
    const sheaveRimRaw = new THREE.TorusGeometry(0.17, 0.036, 8, 18);
    const sheaveRim = applyDirectionalVertexAO(sheaveRimRaw, 0.50, 1.0, true);
    sheaveRim.rotateY(Math.PI * 0.5);
    sheaveRim.translate(px, py, pz);
    ironParts.push(sheaveRim);

    const sheaveHub = createCylinderWithAO(0.075, 0.075, 0.34, 10, 2.0, 0.48, 0.98);
    sheaveHub.rotateZ(Math.PI * 0.5);
    sheaveHub.translate(px, py, pz);
    ironParts.push(sheaveHub);

    // Side forged-iron winch drum & gear wheel
    const winchDrum = createCylinderWithAO(0.14, 0.14, 0.46, 12, 1.6, 0.46, 0.96);
    winchDrum.rotateZ(Math.PI * 0.5);
    winchDrum.translate(px + 0.68, py + 0.18, pz - 0.04);
    ironParts.push(winchDrum);

    const gearWheel = createCylinderWithAO(0.24, 0.24, 0.052, 12, 1.4, 0.48, 0.98);
    gearWheel.rotateZ(Math.PI * 0.5);
    gearWheel.translate(px + 0.94, py + 0.18, pz - 0.04);
    ironParts.push(gearWheel);

    // Antique brass pulley axle end-caps
    for (const sx of [-0.18, 0.18]) {
      const cap = createCylinderWithAO(0.048, 0.048, 0.032, 10, 3.0, 0.58, 1.06);
      cap.rotateZ(Math.PI * 0.5);
      cap.translate(px + sx, py, pz);
      brassParts.push(cap);
    }

    parent.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(oakParts)), this.materials.oak));
    parent.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(ironParts)), this.materials.iron));
    parent.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(brassParts)), this.materials.brass));
  }

  /**
   * Builds the surrounding Grymforge / Underdark deep cavern walls, arched ceiling shale ribs,
   * deep chasm floor, and massive timber shoring frames (hidden in MR passthrough mode).
   */
  private buildOuterCavern(parent: THREE.Group): void {
    const rockParts: THREE.BufferGeometry[] = [];
    const timberParts: THREE.BufferGeometry[] = [];
    const ironParts: THREE.BufferGeometry[] = [];

    // Left & right massive cleaved cavern cliff gallery slabs
    const sideSpecs: Array<{ pos: [number, number, number]; ext: [number, number, number]; rotY: number; seed: number }> = [
      // Left chasm cliffs
      { pos: [-5.1, 0.8, -3.2], ext: [1.5, 4.4, 2.4], rotY: 0.18, seed: 5001 },
      { pos: [-4.6, 1.2, -0.4], ext: [1.4, 4.2, 2.2], rotY: 0.22, seed: 5002 },
      { pos: [-4.5, 0.9, 2.3], ext: [1.5, 4.0, 2.2], rotY: -0.14, seed: 5003 },
      // Right chasm cliffs
      { pos: [5.1, 0.8, -3.2], ext: [1.5, 4.4, 2.4], rotY: -0.18, seed: 5004 },
      { pos: [4.6, 1.2, -0.4], ext: [1.4, 4.2, 2.2], rotY: -0.22, seed: 5005 },
      { pos: [4.5, 0.9, 2.3], ext: [1.5, 4.0, 2.2], rotY: 0.14, seed: 5006 },
      // Back shaft cliff behind elevator cage
      { pos: [-1.9, 1.0, 4.2], ext: [2.6, 4.4, 1.4], rotY: 0.08, seed: 5007 },
      { pos: [1.9, 1.0, 4.2], ext: [2.6, 4.4, 1.4], rotY: -0.08, seed: 5008 },
      // Overhead vaulted cavern shale ceiling ribs
      { pos: [-2.4, 4.9, -2.8], ext: [3.2, 1.2, 2.6], rotY: 0.05, seed: 5009 },
      { pos: [2.4, 4.9, -2.8], ext: [3.2, 1.2, 2.6], rotY: -0.05, seed: 5010 },
      { pos: [0.0, 5.1, 0.6], ext: [5.4, 1.1, 3.2], rotY: 0.0, seed: 5011 },
      { pos: [0.0, 4.4, -5.8], ext: [5.4, 1.8, 1.8], rotY: 0.0, seed: 5012 },
      // Deep mine pit floor far below player elevator
      { pos: [0.0, -5.2, -1.2], ext: [6.8, 1.0, 5.6], rotY: 0.0, seed: 5013 },
    ];

    for (const s of sideSpecs) {
      const rock = createCleavedPolyhedron({
        halfExtents: s.ext,
        cutCount: 11,
        seed: s.seed,
        uvScale: 0.42,
        strataBias: 0.55,
        aoMin: 0.24,
        aoMax: 0.86,
      });
      rock.rotateY(s.rotY);
      rock.translate(s.pos[0], s.pos[1], s.pos[2]);
      rockParts.push(rock);
    }

    // Massive aged-oak subterranean mine shoring timber arches spanning the gallery
    const archZs = [-3.1, -1.05, 1.55];
    for (const az of archZs) {
      const halfSpan = az < -2.0 ? 3.55 : 3.25;
      const topY = az < -2.0 ? 3.45 : 3.65;

      for (const sx of [-1, 1]) {
        // Heavy vertical/battered timber shoring leg
        const post = createBoxWithAO(0.32, 6.2, 0.32, 0.52, 0.28, 0.88);
        post.rotateZ(sx * 0.06);
        post.translate(sx * halfSpan, topY - 3.0, az);
        timberParts.push(post);

        // Diagonal ceiling haunch strut
        const strut = createBoxWithAO(0.24, 1.45, 0.24, 0.58, 0.38, 0.86);
        strut.rotateZ(sx * 0.78);
        strut.translate(sx * (halfSpan - 0.58), topY - 0.58, az);
        timberParts.push(strut);

        // Forged iron corner bracket plate
        const plate = createBoxWithAO(0.38, 0.34, 0.36, 1.1, 0.42, 0.88);
        plate.translate(sx * (halfSpan - 0.08), topY - 0.10, az);
        ironParts.push(plate);
      }

      // Massive overhead cap timber beam
      const cap = createBoxWithAO(halfSpan * 2 + 0.5, 0.34, 0.32, 0.52, 0.34, 0.86);
      cap.translate(0, topY, az);
      timberParts.push(cap);
    }

    // Longitudinal side stringer beams tying the shoring arches together
    for (const sx of [-1, 1]) {
      const stringer = createBoxWithAO(0.22, 0.26, 5.2, 0.55, 0.34, 0.84);
      stringer.translate(sx * 3.35, 3.2, -0.75);
      timberParts.push(stringer);
    }

    parent.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(rockParts)), this.materials.cavernShale));
    parent.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(timberParts)), this.materials.oak));
    parent.add(new THREE.Mesh(this.trackGeometry(mergeColoredGeometries(ironParts)), this.materials.iron));
  }
}
