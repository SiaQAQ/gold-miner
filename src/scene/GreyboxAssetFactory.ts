import * as THREE from 'three';
import {
  DECK_Y,
  FRONT_RAIL_Z,
  GreyboxAssetFactorySkeleton,
  PIVOT_POS,
  SLOPE_DOWN,
  SLOPE_NORMAL,
  SLOPE_RIGHT,
  WORK_AREA,
  type BrassBellRig,
  type CableRig,
  type GreyboxAssetOptions,
  type HookClawRig,
  type LanternRig,
  type MineEnvironmentRig,
  type OreType,
  type ScoreboardDigits,
  type ScoreboardSignRig,
  type ShopItemId,
  type SupplyCartRig,
  type Vec3,
} from '../types';
import { ORE_SPECS } from '../core';

function seededUnit(seed: number, salt: number): number {
  let x = (seed ^ (salt * 2654435761)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/**
 * Concrete Phase 1B Greybox implementation of `IAssetFactory`.
 *
 * Uses shared low-poly primitives & flat/standard PBR materials tuned for instant silhouette
 * readability, Quest 3S draw-call efficiency, Zero-GC runtime updates, and one-line swapability
 * with Phase 2A's `PbrAssetFactory`.
 */
export class GreyboxAssetFactory extends GreyboxAssetFactorySkeleton {
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  // Shared ore geometries
  private readonly geoNugget: THREE.DodecahedronGeometry;
  private readonly geoDiamond: THREE.OctahedronGeometry;
  private readonly geoRock: THREE.DodecahedronGeometry;
  private readonly geoBarrel: THREE.CylinderGeometry;
  private readonly geoBarrelStripe: THREE.CylinderGeometry;
  private readonly geoSpark: THREE.SphereGeometry;
  private readonly geoMoleBody: THREE.DodecahedronGeometry;
  private readonly geoMoleSnout: THREE.ConeGeometry;
  private readonly geoMoleHat: THREE.CylinderGeometry;
  private readonly geoBagBody: THREE.DodecahedronGeometry;
  private readonly geoBagTie: THREE.TorusGeometry;
  private readonly geoCableUnit: THREE.CylinderGeometry;
  private readonly geoDynamiteStick: THREE.CylinderGeometry;

  // Shared materials
  private readonly matGold: THREE.MeshStandardMaterial;
  private readonly matGoldAccent: THREE.MeshStandardMaterial;
  private readonly matDiamond: THREE.MeshStandardMaterial;
  private readonly matRockDark: THREE.MeshStandardMaterial;
  private readonly matRockMid: THREE.MeshStandardMaterial;
  private readonly matTntRed: THREE.MeshStandardMaterial;
  private readonly matTntBand: THREE.MeshStandardMaterial;
  private readonly matIron: THREE.MeshStandardMaterial;
  private readonly matSteel: THREE.MeshStandardMaterial;
  private readonly matBrass: THREE.MeshStandardMaterial;
  private readonly matWood: THREE.MeshStandardMaterial;
  private readonly matWoodDark: THREE.MeshStandardMaterial;
  private readonly matMoleFur: THREE.MeshStandardMaterial;
  private readonly matMoleSnout: THREE.MeshStandardMaterial;
  private readonly matBagCloth: THREE.MeshStandardMaterial;
  private readonly matSpark: THREE.MeshStandardMaterial;
  private readonly matFlame: THREE.MeshStandardMaterial;
  private readonly matMineWall: THREE.MeshStandardMaterial;
  private readonly matMineLedge: THREE.MeshStandardMaterial;
  private readonly matCavernOuter: THREE.MeshStandardMaterial;

  public constructor(options: GreyboxAssetOptions = {}) {
    super(options);
    const wire = Boolean(options.wireframe);

    // Geometries
    this.geoNugget = this.trackGeo(new THREE.DodecahedronGeometry(1, 0));
    this.geoDiamond = this.trackGeo(new THREE.OctahedronGeometry(1, 0));
    this.geoRock = this.trackGeo(new THREE.DodecahedronGeometry(1, 0));
    this.geoBarrel = this.trackGeo(new THREE.CylinderGeometry(0.86, 0.86, 1.55, 12));
    this.geoBarrelStripe = this.trackGeo(new THREE.CylinderGeometry(0.89, 0.89, 0.42, 12));
    this.geoSpark = this.trackGeo(new THREE.SphereGeometry(0.14, 8, 6));
    this.geoMoleBody = this.trackGeo(new THREE.DodecahedronGeometry(0.88, 0));
    this.geoMoleSnout = this.trackGeo(new THREE.ConeGeometry(0.36, 0.55, 7));
    this.geoMoleHat = this.trackGeo(new THREE.CylinderGeometry(0.56, 0.68, 0.28, 8));
    this.geoBagBody = this.trackGeo(new THREE.DodecahedronGeometry(0.92, 0));
    this.geoBagTie = this.trackGeo(new THREE.TorusGeometry(0.42, 0.09, 6, 12));
    this.geoCableUnit = this.trackGeo(new THREE.CylinderGeometry(0.011, 0.011, 1, 6));
    this.geoDynamiteStick = this.trackGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.22, 8));

    // Materials (ART_BIBLE 90/10 roughness split: matte rocks/wood vs gleaming gold/diamond)
    this.matGold = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdca432,
        emissive: 0x2b1900,
        emissiveIntensity: 0.35,
        metalness: 0.88,
        roughness: 0.26,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matGoldAccent = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf1be48,
        emissive: 0x3b2200,
        emissiveIntensity: 0.4,
        metalness: 0.9,
        roughness: 0.22,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matDiamond = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x9ef9ff,
        emissive: 0x1c7d91,
        emissiveIntensity: 0.7,
        metalness: 0.35,
        roughness: 0.1,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matRockDark = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x4b5461,
        metalness: 0.04,
        roughness: 0.92,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matRockMid = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5c6573,
        metalness: 0.04,
        roughness: 0.9,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matTntRed = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd42c24,
        emissive: 0x330705,
        emissiveIntensity: 0.45,
        metalness: 0.08,
        roughness: 0.58,
        wireframe: wire,
      }),
    );
    this.matTntBand = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xf5bc33,
        emissive: 0x4a2f00,
        emissiveIntensity: 0.5,
        metalness: 0.15,
        roughness: 0.45,
        wireframe: wire,
      }),
    );
    this.matIron = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x383f4a,
        metalness: 0.65,
        roughness: 0.58,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matSteel = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xa4b0bf,
        metalness: 0.82,
        roughness: 0.34,
        wireframe: wire,
      }),
    );
    this.matBrass = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc7963e,
        metalness: 0.84,
        roughness: 0.32,
        wireframe: wire,
      }),
    );
    this.matWood = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5e4530,
        metalness: 0.04,
        roughness: 0.88,
        wireframe: wire,
      }),
    );
    this.matWoodDark = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b2c20,
        metalness: 0.04,
        roughness: 0.92,
        wireframe: wire,
      }),
    );
    this.matMoleFur = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x80573b,
        metalness: 0.04,
        roughness: 0.86,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matMoleSnout = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xebb296,
        metalness: 0.02,
        roughness: 0.82,
        wireframe: wire,
      }),
    );
    this.matBagCloth = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x80522a,
        metalness: 0.05,
        roughness: 0.88,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matSpark = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffd066,
        emissive: 0xff7b1a,
        emissiveIntensity: 2.2,
        roughness: 0.2,
        metalness: 0,
        wireframe: wire,
      }),
    );
    this.matFlame = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffdf99,
        emissive: 0xff9a2e,
        emissiveIntensity: 2.0,
        roughness: 0.15,
        metalness: 0,
        wireframe: wire,
      }),
    );
    this.matMineWall = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x28303b,
        metalness: 0.04,
        roughness: 0.93,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matMineLedge = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x343d4b,
        metalness: 0.05,
        roughness: 0.9,
        flatShading: true,
        wireframe: wire,
      }),
    );
    this.matCavernOuter = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1c222b,
        metalness: 0.03,
        roughness: 0.95,
        flatShading: true,
        wireframe: wire,
      }),
    );
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.textures.push(tex);
    return tex;
  }

  public createOre(type: OreType, visualSeed = 1): THREE.Object3D {
    const root = new THREE.Group();
    root.name = `GreyboxOre_${type}`;
    const r = ORE_SPECS[type].radius;
    const rx = seededUnit(visualSeed, 1);
    const ry = seededUnit(visualSeed, 2);
    const rz = seededUnit(visualSeed, 3);

    switch (type) {
      case 'gold_small':
      case 'gold_medium':
      case 'gold_large': {
        const main = new THREE.Mesh(this.geoNugget, this.matGold);
        main.scale.set(
          r * (1.02 + rx * 0.2),
          r * (0.88 + ry * 0.18),
          r * (0.76 + rz * 0.16),
        );
        main.rotation.set(rx * Math.PI, ry * Math.PI, rz * Math.PI);
        root.add(main);
        break;
      }

      case 'diamond': {
        const crystal = new THREE.Mesh(this.geoDiamond, this.matDiamond);
        crystal.scale.set(r * 0.94, r * 1.4, r * 0.94);
        crystal.rotation.set(0.25, ry * Math.PI, 0.2);
        root.add(crystal);
        break;
      }

      case 'rock_small':
      case 'rock_large': {
        const mat = rx > 0.5 ? this.matRockDark : this.matRockMid;
        const boulder = new THREE.Mesh(this.geoRock, mat);
        // Angular cleaved rock proportions (never spherical)
        boulder.scale.set(
          r * (1.08 + rx * 0.15),
          r * (0.84 + ry * 0.16),
          r * (0.72 + rz * 0.18),
        );
        boulder.rotation.set(rx * Math.PI, ry * Math.PI, rz * Math.PI);
        root.add(boulder);
        break;
      }

      case 'tnt': {
        const body = new THREE.Mesh(this.geoBarrel, this.matTntRed);
        body.scale.setScalar(r);
        root.add(body);

        const stripe = new THREE.Mesh(this.geoBarrelStripe, this.matTntBand);
        stripe.scale.setScalar(r);
        root.add(stripe);

        const spark = new THREE.Mesh(this.geoSpark, this.matSpark);
        spark.scale.setScalar(r * 1.05);
        spark.position.y = r * 1.02;
        root.add(spark);
        break;
      }

      case 'mole': {
        const body = new THREE.Mesh(this.geoMoleBody, this.matMoleFur);
        body.scale.set(r * 1.24, r * 0.85, r * 0.9);
        root.add(body);

        const snout = new THREE.Mesh(this.geoMoleSnout, this.matMoleSnout);
        snout.scale.setScalar(r);
        snout.rotation.z = -Math.PI / 2;
        snout.position.set(r * 0.92, -r * 0.05, r * 0.15);
        root.add(snout);

        const hat = new THREE.Mesh(this.geoMoleHat, this.matGoldAccent);
        hat.scale.setScalar(r);
        hat.position.set(0, r * 0.72, 0);
        root.add(hat);
        break;
      }

      case 'mystery_bag': {
        const pouch = new THREE.Mesh(this.geoBagBody, this.matBagCloth);
        pouch.scale.set(r * 0.98, r * 1.06, r * 0.88);
        pouch.position.y = -r * 0.08;
        root.add(pouch);

        const tie = new THREE.Mesh(this.geoBagTie, this.matGoldAccent);
        tie.scale.setScalar(r * 1.15);
        tie.rotation.x = Math.PI / 2;
        tie.position.y = r * 0.62;
        root.add(tie);
        break;
      }
    }

    return root;
  }

  public createHookClaw(): HookClawRig {
    const root = new THREE.Group();
    root.name = 'GreyboxHookClaw';

    // Collar sits slightly up-cable (+Y) so jaws clamp cleanly around local origin (0, 0, 0)
    const collarGeo = this.trackGeo(new THREE.CylinderGeometry(0.042, 0.055, 0.12, 8));
    const collar = new THREE.Mesh(collarGeo, this.matIron);
    collar.position.set(0, 0.14, 0);
    root.add(collar);

    const brassBoltGeo = this.trackGeo(new THREE.CylinderGeometry(0.05, 0.05, 0.032, 8));
    const bolt = new THREE.Mesh(brassBoltGeo, this.matBrass);
    bolt.position.set(0, 0.14, 0);
    root.add(bolt);

    const upperJawGeo = this.trackGeo(new THREE.BoxGeometry(0.032, 0.15, 0.036));
    const tipJawGeo = this.trackGeo(new THREE.ConeGeometry(0.024, 0.12, 5));

    const buildProng = (side: -1 | 1): THREE.Group => {
      const hinge = new THREE.Group();
      hinge.position.set(side * 0.042, 0.11, 0);

      const upper = new THREE.Mesh(upperJawGeo, this.matIron);
      upper.position.set(side * 0.035, -0.065, 0);
      upper.rotation.z = side * 0.42;
      hinge.add(upper);

      const tip = new THREE.Mesh(tipJawGeo, this.matSteel);
      tip.position.set(side * 0.032, -0.155, 0);
      tip.rotation.z = side * -0.58 + Math.PI;
      hinge.add(tip);

      root.add(hinge);
      return hinge;
    };

    const leftHinge = buildProng(-1);
    const rightHinge = buildProng(1);

    const setOpenAmount = (open01: number): void => {
      const clamped = open01 < 0 ? 0 : open01 > 1 ? 1 : open01;
      // 0 = clamped tight inward (-0.18 rad), 1 = wide open (+0.58 rad)
      const angle = -0.18 + clamped * 0.76;
      leftHinge.rotation.z = -angle;
      rightHinge.rotation.z = angle;
    };
    setOpenAmount(0.85);

    return { root, setOpenAmount };
  }

  public createCable(): CableRig {
    const mesh = new THREE.Mesh(this.geoCableUnit, this.matSteel);
    mesh.name = 'GreyboxWinchCable';

    const startVec = new THREE.Vector3();
    const endVec = new THREE.Vector3();
    const dirVec = new THREE.Vector3();
    const upVec = new THREE.Vector3(0, 1, 0);

    const updateEndpoints = (start: Vec3, end: Vec3): void => {
      startVec.set(start.x, start.y, start.z);
      endVec.set(end.x, end.y, end.z);
      dirVec.subVectors(endVec, startVec);
      const dist = dirVec.length();

      if (dist < 1e-4) {
        mesh.visible = false;
        return;
      }

      mesh.visible = true;
      mesh.position.addVectors(startVec, endVec).multiplyScalar(0.5);
      dirVec.divideScalar(dist);
      mesh.quaternion.setFromUnitVectors(upVec, dirVec);
      mesh.scale.set(1, dist, 1);
    };

    return { root: mesh, updateEndpoints };
  }

  public createLantern(): LanternRig {
    const root = new THREE.Group();
    root.name = 'GreyboxKeroseneLantern';

    const housing = new THREE.Group();
    housing.scale.setScalar(0.76);
    root.add(housing);

    const baseGeo = this.trackGeo(new THREE.CylinderGeometry(0.055, 0.068, 0.045, 10));
    const base = new THREE.Mesh(baseGeo, this.matBrass);
    base.position.y = -0.09;
    housing.add(base);

    const capGeo = this.trackGeo(new THREE.CylinderGeometry(0.036, 0.062, 0.042, 10));
    const cap = new THREE.Mesh(capGeo, this.matBrass);
    cap.position.y = 0.095;
    housing.add(cap);

    const flameGeo = this.trackGeo(new THREE.CylinderGeometry(0.034, 0.04, 0.13, 8));
    const flameMat = this.trackMat(this.matFlame.clone());
    const flameMesh = new THREE.Mesh(flameGeo, flameMat);
    housing.add(flameMesh);

    // Local warm ambient glow inside lantern glass
    const light = new THREE.PointLight(0xffae52, 4.5, 9, 1.4);
    light.position.set(0, 0, 0);
    root.add(light);

    // Forward aimed warm kerosene cone illuminating the 60° rock face (zero shadow map)
    const spotTarget = new THREE.Object3D();
    spotTarget.position.set(0, 0, -4.5);
    root.add(spotTarget);

    const beam = new THREE.SpotLight(0xffbd66, 20, 16, Math.PI / 4.8, 0.72, 1.25);
    beam.position.set(0, 0, -0.05);
    beam.target = spotTarget;
    root.add(beam);

    const setIntensity = (intensity: number): void => {
      const safe = Math.max(0, intensity);
      light.intensity = 4.5 * safe;
      beam.intensity = 20 * safe;
      flameMat.emissiveIntensity = 1.8 * safe;
    };

    return { root, light, setIntensity };
  }

  public createDynamite(): THREE.Object3D {
    const root = new THREE.Group();
    root.name = 'GreyboxDynamiteBundle';

    const bundle = new THREE.Mesh(this.geoDynamiteStick, this.matTntRed);
    bundle.scale.set(1.85, 1, 1.85);
    root.add(bundle);

    const spark = new THREE.Mesh(this.geoSpark, this.matSpark);
    spark.scale.setScalar(0.24);
    spark.position.y = 0.145;
    root.add(spark);

    return root;
  }

  public createElevatorCage(): THREE.Group {
    const root = new THREE.Group();
    root.name = 'GreyboxElevatorCage';

    // Wooden platform floor at DECK_Y = 0
    const deckGeo = this.trackGeo(new THREE.BoxGeometry(2.5, 0.12, 1.9));
    const deck = new THREE.Mesh(deckGeo, this.matWoodDark);
    deck.position.set(0, DECK_Y - 0.06, 0.15);
    root.add(deck);

    // Front safety rail at z = FRONT_RAIL_Z (-0.55m), kept low enough for clear pit sightline
    const railTopGeo = this.trackGeo(new THREE.BoxGeometry(2.4, 0.055, 0.065));
    const frontRail = new THREE.Mesh(railTopGeo, this.matWood);
    frontRail.position.set(0, 0.84, FRONT_RAIL_Z);
    root.add(frontRail);

    // Front vertical iron cage posts
    const postGeo = this.trackGeo(new THREE.BoxGeometry(0.065, 2.45, 0.065));
    for (const cx of [-1.18, 1.18]) {
      const post = new THREE.Mesh(postGeo, this.matIron);
      post.position.set(cx, 1.225, FRONT_RAIL_Z);
      root.add(post);
    }

    // Overhead beam framing the mine elevator without obstructing downward view
    const headerGeo = this.trackGeo(new THREE.BoxGeometry(2.44, 0.09, 0.09));
    const header = new THREE.Mesh(headerGeo, this.matIron);
    header.position.set(0, 2.45, FRONT_RAIL_Z);
    root.add(header);

    return root;
  }

  public createScoreboardSign(): ScoreboardSignRig {
    const root = new THREE.Group();
    root.name = 'GreyboxScoreboardSign';

    // Mounted cleanly on the top-near edge of the front guardrail, angled toward standing eye (0, 1.6, 0)
    // Zero rail-lip clipping and minimal overlap over the 60° mine wall!
    root.position.set(-0.22, 0.895, FRONT_RAIL_Z + 0.02);
    root.rotation.set(-0.52, 0.06, 0);

    const frameGeo = this.trackGeo(new THREE.BoxGeometry(0.36, 0.165, 0.024));
    const frame = new THREE.Mesh(frameGeo, this.matWoodDark);
    root.add(frame);

    // Pre-allocated offscreen canvas for dirty-checked zero-prose numeric display
    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let texture: THREE.CanvasTexture | null = null;

    if (typeof document !== 'undefined') {
      canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 256;
      ctx = canvas.getContext('2d');
      texture = this.trackTex(new THREE.CanvasTexture(canvas));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
    }

    const faceGeo = this.trackGeo(new THREE.PlaneGeometry(0.33, 0.145));
    const faceMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: texture,
        color: texture ? 0xffffff : 0x2a231c,
      }),
    );
    const face = new THREE.Mesh(faceGeo, faceMat);
    face.position.z = 0.015;
    root.add(face);

    let lastMoney = -1;
    let lastTarget = -1;
    let lastSec = -1;
    let lastLevel = -1;

    const updateDigits = (digits: ScoreboardDigits): void => {
      const m = Math.round(digits.money);
      const t = Math.round(digits.targetMoney);
      const s = Math.max(0, Math.ceil(digits.timeRemainingSec));
      const lv = Math.max(1, Math.floor(digits.level));

      if (m === lastMoney && t === lastTarget && s === lastSec && lv === lastLevel) {
        return;
      }
      lastMoney = m;
      lastTarget = t;
      lastSec = s;
      lastLevel = lv;

      if (!ctx || !canvas || !texture) {
        return;
      }

      // Aged chalkboard / burnt oak backdrop
      ctx.fillStyle = '#1d1915';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Subtle inner brass border
      ctx.strokeStyle = 'rgba(210, 160, 68, 0.45)';
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);

      // Divider bar separating top money row from bottom timer + floor row
      ctx.strokeStyle = 'rgba(255, 224, 178, 0.16)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(24, 128);
      ctx.lineTo(canvas.width - 24, 128);
      ctx.stroke();

      // Group 1: currentMoney / targetMoney (zero prose labels)
      const metTarget = m >= t;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 66px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = metTarget ? '#6ef29e' : '#ffcf66';
      ctx.fillText(`${m} / ${t}`, canvas.width / 2, 72);

      // Group 2 (left bottom): countdown seconds
      ctx.textAlign = 'left';
      ctx.font = '800 64px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = s <= 10 ? '#ff6454' : '#f2ebe1';
      ctx.fillText(`${s}`, 44, 194);

      // Group 3 (right bottom): underground floor number
      ctx.textAlign = 'right';
      ctx.font = '800 64px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#8ad8f8';
      ctx.fillText(`#${lv}`, canvas.width - 44, 194);

      texture.needsUpdate = true;
    };

    updateDigits({ money: 0, targetMoney: 900, timeRemainingSec: 75, level: 1 });

    return { root, updateDigits };
  }

  public createSupplyCart(): SupplyCartRig {
    const root = new THREE.Group();
    root.name = 'GreyboxSupplyCart';

    const bedGeo = this.trackGeo(new THREE.BoxGeometry(1.1, 0.34, 0.62));
    const bed = new THREE.Mesh(bedGeo, this.matWood);
    bed.position.y = 0.45;
    root.add(bed);

    const wheelGeo = this.trackGeo(new THREE.CylinderGeometry(0.14, 0.14, 0.06, 10));
    const wheelOffsets: Array<[number, number]> = [
      [-0.38, -0.32],
      [0.38, -0.32],
      [-0.38, 0.32],
      [0.38, 0.32],
    ];
    for (const [wx, wz] of wheelOffsets) {
      const wheel = new THREE.Mesh(wheelGeo, this.matIron);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(wx, 0.14, wz);
      root.add(wheel);
    }

    const makeSlot = (name: string, x: number): THREE.Object3D => {
      const slot = new THREE.Object3D();
      slot.name = `ShopSlot_${name}`;
      slot.position.set(x, 0.68, 0);
      root.add(slot);
      return slot;
    };

    const itemSlots: Record<ShopItemId, THREE.Object3D> = {
      dynamite: makeSlot('dynamite', -0.38),
      turbo_winch: makeSlot('turbo_winch', -0.13),
      diamond_polish: makeSlot('diamond_polish', 0.13),
      magnet_coil: makeSlot('magnet_coil', 0.38),
    };

    return { root, itemSlots };
  }

  public createShopItemProp(itemId: ShopItemId): THREE.Object3D {
    switch (itemId) {
      case 'dynamite':
        return this.createDynamite();
      case 'turbo_winch': {
        const g = new THREE.Group();
        const bottle = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.05, 0.06, 0.18, 8)),
          this.matBrass,
        );
        g.add(bottle);
        return g;
      }
      case 'diamond_polish': {
        const g = new THREE.Group();
        const gem = new THREE.Mesh(this.geoDiamond, this.matDiamond);
        gem.scale.setScalar(0.09);
        g.add(gem);
        return g;
      }
      case 'magnet_coil': {
        const g = new THREE.Group();
        const coil = new THREE.Mesh(
          this.trackGeo(new THREE.TorusGeometry(0.075, 0.022, 8, 12, Math.PI * 1.4)),
          this.matSteel,
        );
        g.add(coil);
        return g;
      }
    }
  }

  public createBrassBell(): BrassBellRig {
    const root = new THREE.Group();
    root.name = 'GreyboxBrassBell';

    const bellPivot = new THREE.Group();
    const domeGeo = this.trackGeo(new THREE.ConeGeometry(0.11, 0.16, 12));
    const dome = new THREE.Mesh(domeGeo, this.matBrass);
    dome.position.y = -0.08;
    bellPivot.add(dome);
    root.add(bellPivot);

    let swingKick = 0;
    const triggerRing = (): void => {
      swingKick = swingKick === 0 ? 0.35 : -swingKick;
      bellPivot.rotation.z = swingKick;
    };

    return { root, triggerRing };
  }

  public createMineEnvironment(renderer?: THREE.WebGLRenderer): MineEnvironmentRig {
    const root = new THREE.Group();
    root.name = 'GreyboxMineEnvironment';

    // 1. Lightweight procedural cavern PMREM so metallic gold/iron have realistic reflections
    if (renderer) {
      try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        const envScene = new THREE.Scene();
        envScene.background = new THREE.Color(0x1b2028);

        const warmDome = new THREE.Mesh(
          new THREE.SphereGeometry(2, 8, 6),
          new THREE.MeshBasicMaterial({ color: 0xffb35c }),
        );
        warmDome.position.set(-4, 5, 6);
        envScene.add(warmDome);

        const coolFill = new THREE.Mesh(
          new THREE.SphereGeometry(3, 8, 6),
          new THREE.MeshBasicMaterial({ color: 0x3b4d66 }),
        );
        coolFill.position.set(5, 4, -3);
        envScene.add(coolFill);

        const envRT = pmrem.fromScene(envScene, 0.04);
        this.textures.push(envRT.texture);
        root.userData.envMap = envRT.texture;
        pmrem.dispose();
        warmDome.geometry.dispose();
        (warmDome.material as THREE.Material).dispose();
        coolFill.geometry.dispose();
        (coolFill.material as THREE.Material).dispose();
      } catch {
        // Safe fallback in environments without WebGL float render targets
      }
    }

    // 2. Orthonormal 60° slope basis frame rooted at PIVOT_POS:
    //    local +X = R, local +Y = D (down-slope), local +Z = -N?
    //    Wait: right-handed check: R × D = (1,0,0) × (0,-sin60,cos60) = (0, -cos60, -sin60) = -N!
    //    So to keep right-handedness with +Z = +N (toward player), use:
    //    X = R, Y = -D (up-slope), Z = N (D × R = N => R × (-D) = +N!).
    const slopeFrame = new THREE.Group();
    slopeFrame.name = 'MineWall60DegFrame';
    slopeFrame.position.set(PIVOT_POS.x, PIVOT_POS.y, PIVOT_POS.z);

    const basisMat = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(SLOPE_RIGHT.x, SLOPE_RIGHT.y, SLOPE_RIGHT.z),
      new THREE.Vector3(-SLOPE_DOWN.x, -SLOPE_DOWN.y, -SLOPE_DOWN.z),
      new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z),
    );
    slopeFrame.quaternion.setFromRotationMatrix(basisMat);
    root.add(slopeFrame);

    // Note: Inside `slopeFrame`, slope point (u, v, n) maps directly to local (x = u, y = -v, z = n)!
    const wallWidth = WORK_AREA.uMax - WORK_AREA.uMin + 1.4; // 7.0m
    const wallHeight = WORK_AREA.vMax - WORK_AREA.vMin + 1.5; // 4.9m
    const centerV = (WORK_AREA.vMin + WORK_AREA.vMax) * 0.5;

    // Playable 60° rock face backing slab recessed slightly behind n = 0
    const wallSlabGeo = this.trackGeo(new THREE.BoxGeometry(wallWidth, wallHeight, 0.32));
    const wallSlab = new THREE.Mesh(wallSlabGeo, this.matMineWall);
    wallSlab.position.set(0, -centerV, -0.2);
    slopeFrame.add(wallSlab);

    // Subtle stepped open-pit strata ribs across the 60° wall for strong depth cues
    const ledgeGeo = this.trackGeo(new THREE.BoxGeometry(wallWidth - 0.3, 0.12, 0.12));
    const ledgeVs = [1.45, 2.45, 3.45];
    for (let i = 0; i < ledgeVs.length; i++) {
      const ledge = new THREE.Mesh(ledgeGeo, this.matMineLedge);
      ledge.position.set(0, -ledgeVs[i], -0.09);
      slopeFrame.add(ledge);
    }

    // Diegetic iron/timber border frame delineating WORK_AREA exactly (u in [-2.8, 2.8], v in [0.6, 4.0])
    const workW = WORK_AREA.uMax - WORK_AREA.uMin;
    const workH = WORK_AREA.vMax - WORK_AREA.vMin;
    const hBeamGeo = this.trackGeo(new THREE.BoxGeometry(workW + 0.18, 0.08, 0.09));
    const vBeamGeo = this.trackGeo(new THREE.BoxGeometry(0.08, workH + 0.12, 0.09));

    const topBorder = new THREE.Mesh(hBeamGeo, this.matWood);
    topBorder.position.set(0, -WORK_AREA.vMin + 0.04, 0.02);
    slopeFrame.add(topBorder);

    const botBorder = new THREE.Mesh(hBeamGeo, this.matWood);
    botBorder.position.set(0, -WORK_AREA.vMax - 0.04, 0.02);
    slopeFrame.add(botBorder);

    const leftBorder = new THREE.Mesh(vBeamGeo, this.matWood);
    leftBorder.position.set(WORK_AREA.uMin - 0.04, -centerV, 0.02);
    slopeFrame.add(leftBorder);

    const rightBorder = new THREE.Mesh(vBeamGeo, this.matWood);
    rightBorder.position.set(WORK_AREA.uMax + 0.04, -centerV, 0.02);
    slopeFrame.add(rightBorder);

    // Winch pulley & housing anchored directly at PIVOT_POS (local 0, 0, 0)
    const winchGroup = new THREE.Group();
    winchGroup.name = 'WinchPivotAssembly';
    const drumGeo = this.trackGeo(new THREE.CylinderGeometry(0.14, 0.14, 0.28, 12));
    const drum = new THREE.Mesh(drumGeo, this.matBrass);
    drum.rotation.z = Math.PI / 2;
    drum.position.set(0, 0.02, 0.05);
    winchGroup.add(drum);

    const beamGeo = this.trackGeo(new THREE.BoxGeometry(1.4, 0.16, 0.22));
    const winchBeam = new THREE.Mesh(beamGeo, this.matWoodDark);
    winchBeam.position.set(0, 0.2, 0.0);
    winchGroup.add(winchBeam);

    slopeFrame.add(winchGroup);

    // 3. Outer VR cavern enclosure (hidden when MR passthroughMode = true!)
    const outerCavern = new THREE.Group();
    outerCavern.name = 'OuterVRCavernShell';

    const sideWallGeo = this.trackGeo(new THREE.BoxGeometry(1.2, 8.5, 11));
    const leftCavern = new THREE.Mesh(sideWallGeo, this.matCavernOuter);
    leftCavern.position.set(-4.6, 1.2, -3.2);
    leftCavern.rotation.y = 0.12;
    outerCavern.add(leftCavern);

    const rightCavern = new THREE.Mesh(sideWallGeo, this.matCavernOuter);
    rightCavern.position.set(4.6, 1.2, -3.2);
    rightCavern.rotation.y = -0.12;
    outerCavern.add(rightCavern);

    // Overhead dark cavern ceiling canopy
    const ceilingGeo = this.trackGeo(new THREE.BoxGeometry(11, 0.8, 10));
    const ceiling = new THREE.Mesh(ceilingGeo, this.matCavernOuter);
    ceiling.position.set(0, 5.2, -3.4);
    outerCavern.add(ceiling);

    // Timber arch frame inside the cavern shaft
    const archPillarGeo = this.trackGeo(new THREE.BoxGeometry(0.24, 6.2, 0.24));
    for (const ax of [-3.65, 3.65]) {
      const pillar = new THREE.Mesh(archPillarGeo, this.matWoodDark);
      pillar.position.set(ax, 1.6, -3.2);
      outerCavern.add(pillar);
    }

    // Deep open-pit abyss floor well below player deck
    const pitFloorGeo = this.trackGeo(new THREE.PlaneGeometry(12, 12));
    const pitFloor = new THREE.Mesh(pitFloorGeo, this.matCavernOuter);
    pitFloor.rotation.x = -Math.PI / 2;
    pitFloor.position.set(0, -3.2, -3.0);
    outerCavern.add(pitFloor);

    root.add(outerCavern);

    const setPassthroughMode = (enabled: boolean): void => {
      outerCavern.visible = !enabled;
    };

    return { root, setPassthroughMode };
  }

  public dispose(): void {
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
  }
}
