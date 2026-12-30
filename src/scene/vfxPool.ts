import * as THREE from 'three';
import {
  PIVOT_POS,
  SLOPE_NORMAL,
  WORK_AREA,
  slopeToWorldInto,
  type MutableVec3,
  type Vec3,
} from '../types';

interface FireballSlot {
  active: boolean;
  ageSec: number;
  durationSec: number;
  maxRadius: number;
  readonly sphere: THREE.Mesh;
  readonly sphereMat: THREE.MeshBasicMaterial;
  readonly ring: THREE.Mesh;
  readonly ringMat: THREE.MeshBasicMaterial;
}

interface DebrisSlot {
  active: boolean;
  ageSec: number;
  lifetimeSec: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  scale: number;
}

interface FloatingPopupSlot {
  active: boolean;
  ageSec: number;
  durationSec: number;
  readonly sprite: THREE.Sprite;
  readonly material: THREE.SpriteMaterial;
  readonly canvas: HTMLCanvasElement | null;
  readonly ctx: CanvasRenderingContext2D | null;
  readonly texture: THREE.CanvasTexture | null;
}

const MAX_FIREBALLS = 8;
const MAX_DEBRIS = 96;
const MAX_POPUPS = 8;
const DEBRIS_GRAVITY = 9.81;

/**
 * Zero-GC pooled VFX manager for Phase 1B greybox playfeel:
 * - Explosion fireballs + 60° wall shockwave rings + flash light pulse
 * - Single-draw-call `InstancedMesh` flying rock debris burst
 * - Floating numeric score popups (`+500`, `+600`, `+1`, etc.)
 * - Restrained dashed swing trajectory guide projected on the 60° mine wall
 * - Subtle lantern/throw aim reticle dot on the 60° mine wall
 */
export class VfxPool {
  public readonly root = new THREE.Group();

  private readonly fireballs: FireballSlot[] = [];
  private readonly debris: DebrisSlot[] = [];
  private readonly debrisMesh: THREE.InstancedMesh;
  private readonly popups: FloatingPopupSlot[] = [];
  private readonly flashLight: THREE.PointLight;
  private flashIntensity = 0;

  // Restrained dashed trajectory guide on 60° wall during `swinging`
  private readonly guideLine: THREE.Line;
  private readonly guidePositions: Float32Array;
  private readonly guideAttr: THREE.BufferAttribute;
  private readonly guideMat: THREE.LineDashedMaterial;

  // Subtle lantern aim ring on 60° wall
  private readonly aimRing: THREE.Mesh;
  private readonly aimRingMat: THREE.MeshBasicMaterial;

  // Scratch objects (Zero-GC per frame)
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly wallNormalQuat = new THREE.Quaternion();
  private readonly tmpWorldA: MutableVec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpWorldB: MutableVec3 = { x: 0, y: 0, z: 0 };

  private readonly disposablesGeo: THREE.BufferGeometry[] = [];
  private readonly disposablesMat: THREE.Material[] = [];
  private readonly disposablesTex: THREE.Texture[] = [];

  public constructor() {
    this.root.name = 'GreyboxVfxPool';

    const wallNormal = new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z);
    this.wallNormalQuat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), wallNormal);

    // 1. Explosion flash point light (zero shadow map)
    this.flashLight = new THREE.PointLight(0xff8e2b, 0, 14, 1.3);
    this.root.add(this.flashLight);

    // 2. Fireball + shockwave ring pool
    const sphereGeo = new THREE.IcosahedronGeometry(1, 1);
    const ringGeo = new THREE.RingGeometry(0.76, 1.0, 24);
    this.disposablesGeo.push(sphereGeo, ringGeo);

    for (let i = 0; i < MAX_FIREBALLS; i++) {
      const sphereMat = new THREE.MeshBasicMaterial({
        color: 0xff8a2b,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sphere = new THREE.Mesh(sphereGeo, sphereMat);
      sphere.visible = false;
      this.root.add(sphere);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffd26a,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.quaternion.copy(this.wallNormalQuat);
      ring.visible = false;
      this.root.add(ring);

      this.disposablesMat.push(sphereMat, ringMat);
      this.fireballs.push({
        active: false,
        ageSec: 0,
        durationSec: 0.36,
        maxRadius: 1.2,
        sphere,
        sphereMat,
        ring,
        ringMat,
      });
    }

    // 3. Flying rock debris InstancedMesh (1 draw call for up to 96 shards!)
    const shardGeo = new THREE.TetrahedronGeometry(0.085, 0);
    const shardMat = new THREE.MeshStandardMaterial({
      color: 0x6c7583,
      roughness: 0.9,
      metalness: 0.05,
      flatShading: true,
    });
    this.disposablesGeo.push(shardGeo);
    this.disposablesMat.push(shardMat);

    this.debrisMesh = new THREE.InstancedMesh(shardGeo, shardMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.tmpMatrix.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debrisMesh.setMatrixAt(i, this.tmpMatrix);
      this.debris.push({
        active: false,
        ageSec: 0,
        lifetimeSec: 0.7,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        scale: 1,
      });
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.debrisMesh);

    // 4. Floating numeric score popup pool
    for (let i = 0; i < MAX_POPUPS; i++) {
      let canvas: HTMLCanvasElement | null = null;
      let ctx: CanvasRenderingContext2D | null = null;
      let texture: THREE.CanvasTexture | null = null;
      if (typeof document !== 'undefined') {
        canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 96;
        ctx = canvas.getContext('2d');
        texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        this.disposablesTex.push(texture);
      }

      const material = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      this.disposablesMat.push(material);
      const sprite = new THREE.Sprite(material);
      sprite.visible = false;
      sprite.scale.set(0.85, 0.32, 1);
      this.root.add(sprite);

      this.popups.push({
        active: false,
        ageSec: 0,
        durationSec: 0.95,
        sprite,
        material,
        canvas,
        ctx,
        texture,
      });
    }

    // 5. Restrained dashed trajectory guide on 60° wall
    this.guidePositions = new Float32Array(6);
    this.guideAttr = new THREE.BufferAttribute(this.guidePositions, 3);
    this.guideAttr.setUsage(THREE.DynamicDrawUsage);
    const guideGeo = new THREE.BufferGeometry();
    guideGeo.setAttribute('position', this.guideAttr);
    this.disposablesGeo.push(guideGeo);

    this.guideMat = new THREE.LineDashedMaterial({
      color: 0xffc66e,
      transparent: true,
      opacity: 0.38,
      dashSize: 0.14,
      gapSize: 0.12,
      depthWrite: false,
    });
    this.disposablesMat.push(this.guideMat);
    this.guideLine = new THREE.Line(guideGeo, this.guideMat);
    this.guideLine.frustumCulled = false;
    this.root.add(this.guideLine);

    // 6. Subtle lantern / throw aim ring projected on 60° wall
    const aimGeo = new THREE.RingGeometry(0.085, 0.115, 24);
    this.disposablesGeo.push(aimGeo);
    this.aimRingMat = new THREE.MeshBasicMaterial({
      color: 0xffbe63,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.disposablesMat.push(this.aimRingMat);
    this.aimRing = new THREE.Mesh(aimGeo, this.aimRingMat);
    this.aimRing.quaternion.copy(this.wallNormalQuat);
    this.aimRing.visible = false;
    this.root.add(this.aimRing);
  }

  /** Updates the restrained dashed aiming trajectory along the 60° mine wall while swinging. */
  public updateSwingGuide(visible: boolean, angleRad: number, restLength: number): void {
    this.guideLine.visible = visible;
    if (!visible) {
      return;
    }

    const sinA = Math.sin(angleRad);
    const cosA = Math.cos(angleRad);
    let maxLen = 4.6;
    if (cosA > 1e-5) {
      maxLen = Math.min(maxLen, WORK_AREA.vMax / cosA);
    }
    if (sinA > 1e-5) {
      maxLen = Math.min(maxLen, WORK_AREA.uMax / sinA);
    } else if (sinA < -1e-5) {
      maxLen = Math.min(maxLen, WORK_AREA.uMin / sinA);
    }

    slopeToWorldInto(sinA * restLength, cosA * restLength, 0.035, this.tmpWorldA);
    slopeToWorldInto(sinA * maxLen, cosA * maxLen, 0.035, this.tmpWorldB);

    this.guidePositions[0] = this.tmpWorldA.x;
    this.guidePositions[1] = this.tmpWorldA.y;
    this.guidePositions[2] = this.tmpWorldA.z;
    this.guidePositions[3] = this.tmpWorldB.x;
    this.guidePositions[4] = this.tmpWorldB.y;
    this.guidePositions[5] = this.tmpWorldB.z;
    this.guideAttr.needsUpdate = true;
    this.guideLine.computeLineDistances();
  }

  /** Updates the subtle lantern/throw point indicator on the 60° mine wall. */
  public updateAimIndicator(visible: boolean, worldPoint: Vec3): void {
    this.aimRing.visible = visible;
    if (!visible) {
      return;
    }
    this.aimRing.position.set(
      worldPoint.x + SLOPE_NORMAL.x * 0.04,
      worldPoint.y + SLOPE_NORMAL.y * 0.04,
      worldPoint.z + SLOPE_NORMAL.z * 0.04,
    );
  }

  /** Spawns a pooled fireball, 60° shockwave ring, flash light pulse, and rock debris burst. */
  public spawnExplosion(worldPos: Vec3, radius: number, isTnt: boolean): void {
    // 1. Fireball & ring
    for (let i = 0; i < this.fireballs.length; i++) {
      const slot = this.fireballs[i];
      if (!slot.active) {
        slot.active = true;
        slot.ageSec = 0;
        slot.durationSec = isTnt ? 0.48 : 0.34;
        slot.maxRadius = Math.max(0.65, radius * (isTnt ? 1.05 : 0.92));
        slot.sphere.position.set(worldPos.x, worldPos.y, worldPos.z);
        slot.sphere.visible = true;
        slot.sphereMat.color.setHex(isTnt ? 0xff5a1f : 0xff8a2b);

        slot.ring.position.set(
          worldPos.x + SLOPE_NORMAL.x * 0.06,
          worldPos.y + SLOPE_NORMAL.y * 0.06,
          worldPos.z + SLOPE_NORMAL.z * 0.06,
        );
        slot.ring.visible = true;
        break;
      }
    }

    // 2. Flash light kick
    this.flashLight.position.set(
      worldPos.x + SLOPE_NORMAL.x * 0.35,
      worldPos.y + SLOPE_NORMAL.y * 0.35,
      worldPos.z + SLOPE_NORMAL.z * 0.35,
    );
    this.flashIntensity = Math.max(this.flashIntensity, isTnt ? 28 : 18);

    // 3. Flying rock shard debris
    const count = isTnt ? 26 : 16;
    let spawned = 0;
    for (let i = 0; i < this.debris.length && spawned < count; i++) {
      const d = this.debris[i];
      if (d.active) {
        continue;
      }
      const angle = (spawned / count) * Math.PI * 2 + Math.random() * 0.4;
      const radialSpeed = (1.6 + Math.random() * 3.2) * (isTnt ? 1.25 : 1.0);
      const normalBoost = 2.0 + Math.random() * 2.8;

      d.active = true;
      d.ageSec = 0;
      d.lifetimeSec = 0.55 + Math.random() * 0.45;
      d.x = worldPos.x + (Math.random() - 0.5) * 0.25;
      d.y = worldPos.y + (Math.random() - 0.5) * 0.25;
      d.z = worldPos.z + (Math.random() - 0.5) * 0.25;
      d.vx = Math.cos(angle) * radialSpeed + SLOPE_NORMAL.x * normalBoost;
      d.vy = Math.sin(angle) * radialSpeed * 0.65 + SLOPE_NORMAL.y * normalBoost + 1.2;
      d.vz = SLOPE_NORMAL.z * normalBoost + (Math.random() - 0.5) * 1.4;
      d.rx = Math.random() * Math.PI;
      d.ry = Math.random() * Math.PI;
      d.rz = Math.random() * Math.PI;
      d.vrx = (Math.random() - 0.5) * 14;
      d.vry = (Math.random() - 0.5) * 14;
      d.scale = (0.65 + Math.random() * 0.95) * (isTnt ? 1.2 : 1.0);
      spawned++;
    }
  }

  /** Spawns a clean floating numeric popup (`+500`, `+600`, `+1`, etc.) near the pivot or ore. */
  public spawnPopup(text: string, worldPos: Vec3, colorHex = '#ffd666'): void {
    for (let i = 0; i < this.popups.length; i++) {
      const slot = this.popups[i];
      if (slot.active) {
        continue;
      }
      slot.active = true;
      slot.ageSec = 0;
      slot.durationSec = 1.0;

      // Anchor slightly in front of PIVOT_POS if spawned near winch, so it's big and clear
      const px = worldPos.x;
      const py = Math.max(worldPos.y, PIVOT_POS.y - 0.35) + 0.15;
      const pz = worldPos.z + 0.35;
      slot.sprite.position.set(px, py, pz);
      slot.sprite.visible = true;
      slot.material.opacity = 1;

      if (slot.ctx && slot.canvas && slot.texture) {
        slot.ctx.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
        slot.ctx.textAlign = 'center';
        slot.ctx.textBaseline = 'middle';
        slot.ctx.font = '900 58px ui-monospace, SFMono-Regular, Menlo, monospace';
        slot.ctx.lineWidth = 8;
        slot.ctx.strokeStyle = 'rgba(18, 22, 29, 0.88)';
        slot.ctx.strokeText(text, slot.canvas.width / 2, slot.canvas.height / 2);
        slot.ctx.fillStyle = colorHex;
        slot.ctx.fillText(text, slot.canvas.width / 2, slot.canvas.height / 2);
        slot.texture.needsUpdate = true;
      }
      break;
    }
  }

  /** Zero-GC per-frame VFX tick. */
  public update(dt: number): void {
    // 1. Decay explosion flash light
    if (this.flashIntensity > 0.05) {
      this.flashIntensity = Math.max(0, this.flashIntensity - dt * 85);
      this.flashLight.intensity = this.flashIntensity;
    } else if (this.flashLight.intensity !== 0) {
      this.flashLight.intensity = 0;
    }

    // 2. Update explosion fireballs & rings
    for (let i = 0; i < this.fireballs.length; i++) {
      const slot = this.fireballs[i];
      if (!slot.active) {
        continue;
      }
      slot.ageSec += dt;
      const t = slot.ageSec / slot.durationSec;
      if (t >= 1) {
        slot.active = false;
        slot.sphere.visible = false;
        slot.ring.visible = false;
        continue;
      }

      const easeOut = 1 - (1 - t) * (1 - t);
      const sphereRadius = Math.max(0.05, slot.maxRadius * (0.2 + easeOut * 0.85));
      slot.sphere.scale.setScalar(sphereRadius);
      slot.sphereMat.opacity = (1 - t) * 0.85;

      const ringRadius = Math.max(0.08, slot.maxRadius * (0.25 + easeOut * 1.15));
      slot.ring.scale.setScalar(ringRadius);
      slot.ringMat.opacity = (1 - t) * 0.78;
    }

    // 3. Update instanced rock shards
    let debrisDirty = false;
    for (let i = 0; i < this.debris.length; i++) {
      const d = this.debris[i];
      if (!d.active) {
        continue;
      }
      debrisDirty = true;
      d.ageSec += dt;
      const t = d.ageSec / d.lifetimeSec;
      if (t >= 1) {
        d.active = false;
        this.tmpMatrix.makeScale(0, 0, 0);
        this.debrisMesh.setMatrixAt(i, this.tmpMatrix);
        continue;
      }

      d.vy -= DEBRIS_GRAVITY * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      d.rx += d.vrx * dt;
      d.ry += d.vry * dt;

      const shrink = Math.max(0.01, (1 - t) * d.scale);
      this.tmpPos.set(d.x, d.y, d.z);
      this.tmpEuler.set(d.rx, d.ry, d.rz);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(shrink, shrink, shrink);
      this.tmpMatrix.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.debrisMesh.setMatrixAt(i, this.tmpMatrix);
    }
    if (debrisDirty) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Update floating score popups
    for (let i = 0; i < this.popups.length; i++) {
      const slot = this.popups[i];
      if (!slot.active) {
        continue;
      }
      slot.ageSec += dt;
      const t = slot.ageSec / slot.durationSec;
      if (t >= 1) {
        slot.active = false;
        slot.sprite.visible = false;
        continue;
      }
      slot.sprite.position.y += dt * 0.72;
      slot.material.opacity = t < 0.65 ? 1 : Math.max(0, 1 - (t - 0.65) / 0.35);
    }
  }

  public dispose(): void {
    for (let i = 0; i < this.disposablesGeo.length; i++) {
      this.disposablesGeo[i].dispose();
    }
    for (let i = 0; i < this.disposablesMat.length; i++) {
      this.disposablesMat[i].dispose();
    }
    for (let i = 0; i < this.disposablesTex.length; i++) {
      this.disposablesTex[i].dispose();
    }
  }
}
