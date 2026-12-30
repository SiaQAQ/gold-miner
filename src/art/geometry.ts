import * as THREE from 'three';
import {
  SLOPE_DOWN,
  SLOPE_NORMAL,
  SLOPE_RIGHT,
  WORK_AREA,
  slopeToWorld,
} from '../types';

/**
 * Hard-edged planar cleavage geometry & baked vertex AO utilities (BG3 Underdark style).
 *
 * Enforces `docs/ART_BIBLE.md`:
 * - Rocks, boulders, shale outcrops, and raw gold nuggets are built via exact half-space
 *   planar cleavage (never smooth spheres or blobby displaced ico-balls).
 * - Every mesh embeds baked RGB vertex AO (`vertexColors: true`) to ground crevices,
 *   ledge undercuts, timber joints, and pit depths without real-time shadow maps.
 * - Provides a zero-dependency geometry merger to keep Quest 3S DrawCalls well below 80.
 */

const EPS = 1e-5;

/** Deterministic PRNG (Mulberry32) for reproducible silhouettes from visualSeed. */
export function createSeededRng(seed: number): () => number {
  let state = (seed | 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface PolyFace {
  vertices: THREE.Vector3[];
  normal: THREE.Vector3;
}

function createInitialBoxFaces(hx: number, hy: number, hz: number): PolyFace[] {
  const v = [
    new THREE.Vector3(-hx, -hy, -hz), // 0
    new THREE.Vector3(hx, -hy, -hz), // 1
    new THREE.Vector3(hx, hy, -hz), // 2
    new THREE.Vector3(-hx, hy, -hz), // 3
    new THREE.Vector3(-hx, -hy, hz), // 4
    new THREE.Vector3(hx, -hy, hz), // 5
    new THREE.Vector3(hx, hy, hz), // 6
    new THREE.Vector3(-hx, hy, hz), // 7
  ];

  // Counter-clockwise winding viewed from outside
  return [
    { normal: new THREE.Vector3(0, 0, 1), vertices: [v[4].clone(), v[5].clone(), v[6].clone(), v[7].clone()] },
    { normal: new THREE.Vector3(0, 0, -1), vertices: [v[1].clone(), v[0].clone(), v[3].clone(), v[2].clone()] },
    { normal: new THREE.Vector3(1, 0, 0), vertices: [v[5].clone(), v[1].clone(), v[2].clone(), v[6].clone()] },
    { normal: new THREE.Vector3(-1, 0, 0), vertices: [v[0].clone(), v[4].clone(), v[7].clone(), v[3].clone()] },
    { normal: new THREE.Vector3(0, 1, 0), vertices: [v[7].clone(), v[6].clone(), v[2].clone(), v[3].clone()] },
    { normal: new THREE.Vector3(0, -1, 0), vertices: [v[0].clone(), v[1].clone(), v[5].clone(), v[4].clone()] },
  ];
}

function buildPlaneBasis(normal: THREE.Vector3): { uAxis: THREE.Vector3; vAxis: THREE.Vector3 } {
  const ref = Math.abs(normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(ref, normal).normalize();
  const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
  return { uAxis, vAxis };
}

/**
 * Clips a convex polyhedron against half-space `dot(p, planeNormal) <= planeDist`
 * and adds the newly cleaved planar cap face.
 */
function clipPolyhedronByPlane(
  faces: PolyFace[],
  planeNormal: THREE.Vector3,
  planeDist: number,
): PolyFace[] {
  const nextFaces: PolyFace[] = [];
  const capPoints: THREE.Vector3[] = [];

  const addUniqueCapPoint = (pt: THREE.Vector3): void => {
    for (let i = 0; i < capPoints.length; i++) {
      if (capPoints[i].distanceToSquared(pt) < 1e-7) {
        return;
      }
    }
    capPoints.push(pt.clone());
  };

  for (const face of faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;

    const clipped: THREE.Vector3[] = [];
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      const da = a.dot(planeNormal) - planeDist;
      const db = b.dot(planeNormal) - planeDist;
      const aIn = da <= EPS;
      const bIn = db <= EPS;

      if (aIn) {
        clipped.push(a.clone());
        if (Math.abs(da) <= EPS) {
          addUniqueCapPoint(a);
        }
      }

      if (aIn !== bIn) {
        const t = da / (da - db);
        const hit = new THREE.Vector3().lerpVectors(a, b, t);
        clipped.push(hit);
        addUniqueCapPoint(hit);
      }
    }

    if (clipped.length >= 3) {
      // Remove near-duplicate adjacent vertices
      const cleaned: THREE.Vector3[] = [];
      for (let i = 0; i < clipped.length; i++) {
        const curr = clipped[i];
        const prev = cleaned.length > 0 ? cleaned[cleaned.length - 1] : clipped[clipped.length - 1];
        if (curr.distanceToSquared(prev) > 1e-7) {
          cleaned.push(curr);
        }
      }
      if (cleaned.length >= 3) {
        nextFaces.push({ vertices: cleaned, normal: face.normal.clone() });
      }
    }
  }

  // Construct newly cleaved planar cap polygon in CCW order wrt `planeNormal`
  if (capPoints.length >= 3) {
    const centroid = new THREE.Vector3();
    for (const p of capPoints) centroid.add(p);
    centroid.divideScalar(capPoints.length);

    const { uAxis, vAxis } = buildPlaneBasis(planeNormal);
    capPoints.sort((p1, p2) => {
      const a1 = Math.atan2(
        (p1.x - centroid.x) * vAxis.x + (p1.y - centroid.y) * vAxis.y + (p1.z - centroid.z) * vAxis.z,
        (p1.x - centroid.x) * uAxis.x + (p1.y - centroid.y) * uAxis.y + (p1.z - centroid.z) * uAxis.z,
      );
      const a2 = Math.atan2(
        (p2.x - centroid.x) * vAxis.x + (p2.y - centroid.y) * vAxis.y + (p2.z - centroid.z) * vAxis.z,
        (p2.x - centroid.x) * uAxis.x + (p2.y - centroid.y) * uAxis.y + (p2.z - centroid.z) * uAxis.z,
      );
      return a1 - a2;
    });

    // Verify CCW orientation against planeNormal
    const e1 = new THREE.Vector3().subVectors(capPoints[1], capPoints[0]);
    const e2 = new THREE.Vector3().subVectors(capPoints[2], capPoints[0]);
    const cross = new THREE.Vector3().crossVectors(e1, e2);
    if (cross.dot(planeNormal) < 0) {
      capPoints.reverse();
    }

    nextFaces.push({ vertices: capPoints, normal: planeNormal.clone() });
  }

  return nextFaces;
}

export interface CleavedRockOptions {
  /** Half-extents [hx, hy, hz] before planar cleavage slicing (meters). */
  readonly halfExtents: readonly [number, number, number];
  /** Number of oblique planar fracture cuts (10–22 yields crisp geological facets). */
  readonly cutCount: number;
  /** Deterministic RNG seed. */
  readonly seed: number;
  /** World-unit UV scale factor (e.g. 2.0 => 1 texture tile per 0.5m). */
  readonly uvScale?: number;
  /** Optional bedding-plane bias (>0 favors stratified flat shale ledges). */
  readonly strataBias?: number;
  /** Baked AO bottom/undercut intensity (0.35–0.65). */
  readonly aoMin?: number;
  /** Baked AO ridge lift (1.0–1.08). */
  readonly aoMax?: number;
  /** Optional slight warm or cool tint on AO vertices. */
  readonly coolShadowTint?: boolean;
}

/**
 * Generates an angular, sharp-faceted rock, shale slab, or gold nugget via exact
 * half-space planar cleavage slicing + tri-planar face UVs + baked crevice/ridge vertex AO.
 */
export function createCleavedPolyhedron(options: CleavedRockOptions): THREE.BufferGeometry {
  const {
    halfExtents: [hx, hy, hz],
    cutCount,
    seed,
    uvScale = 1.6,
    strataBias = 0.25,
    aoMin = 0.44,
    aoMax = 1.06,
    coolShadowTint = true,
  } = options;

  const rng = createSeededRng(seed);
  let faces = createInitialBoxFaces(hx * 1.15, hy * 1.15, hz * 1.15);

  // Dominant fracture planes + angular oblique corner cuts
  for (let i = 0; i < cutCount; i++) {
    let nx = rng() * 2 - 1;
    let ny = rng() * 2 - 1;
    let nz = rng() * 2 - 1;

    // Strata bias encourages flatter bedding-plane ledges on top/bottom & steep side shears
    if (strataBias > 0 && i < Math.ceil(cutCount * 0.35)) {
      ny *= 1 + strataBias * 2.4;
      nx *= 0.65;
      nz *= 0.65;
    }

    const n = new THREE.Vector3(nx, ny, nz);
    if (n.lengthSq() < 1e-4) continue;
    n.normalize();

    // Directional support distance scaled to the rock's ellipsoid envelope
    const support = Math.sqrt(
      (n.x * hx) * (n.x * hx) + (n.y * hy) * (n.y * hy) + (n.z * hz) * (n.z * hz),
    );
    const cutDist = support * (0.66 + rng() * 0.30);

    const clipped = clipPolyhedronByPlane(faces, n, cutDist);
    if (clipped.length >= 4) {
      faces = clipped;
    }
  }

  // Compute centroid for vertex-radius ridge highlighting
  const centroid = new THREE.Vector3();
  let vertTotal = 0;
  for (const f of faces) {
    for (const v of f.vertices) {
      centroid.add(v);
      vertTotal++;
    }
  }
  if (vertTotal > 0) centroid.divideScalar(vertTotal);

  const avgExtent = (hx + hy + hz) / 3;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  for (const face of faces) {
    const verts = face.vertices;
    if (verts.length < 3) continue;

    // Recalculate exact face normal from triangulated vertices
    const fn = face.normal.clone().normalize();
    const { uAxis, vAxis } = buildPlaneBasis(fn);

    // Subtle per-face tonal break so cleaved facets read like hand-painted stone planes
    const faceBreak = 0.94 + rng() * 0.11;

    const pushVertex = (v: THREE.Vector3): void => {
      positions.push(v.x, v.y, v.z);
      normals.push(fn.x, fn.y, fn.z);

      // Face-planar UVs keep strata aligned and prevent pole pinching
      const u = v.dot(uAxis) * uvScale + 0.5;
      const w = v.dot(vAxis) * uvScale + 0.5;
      uvs.push(u, w);

      // Baked Vertex AO: darken underside/back crevices, slightly lift upper exposed ridges
      const dirLight = fn.y * 0.42 + fn.z * 0.28 + 0.5;
      const heightRatio = (v.y - centroid.y) / (hy * 1.6 + 1e-4) * 0.5 + 0.5;
      const ridgeOut = Math.min(1.15, v.distanceTo(centroid) / (avgExtent * 1.05 + 1e-4));

      const rawAo = THREE.MathUtils.clamp(
        aoMin + (aoMax - aoMin) * THREE.MathUtils.clamp(dirLight * 0.58 + heightRatio * 0.26 + (ridgeOut - 0.65) * 0.32, 0, 1),
        aoMin,
        aoMax,
      ) * faceBreak;

      if (coolShadowTint) {
        const shadowWeight = 1 - THREE.MathUtils.clamp((rawAo - aoMin) / (aoMax - aoMin), 0, 1);
        colors.push(
          rawAo * (1 - shadowWeight * 0.08),
          rawAo * (1 - shadowWeight * 0.03),
          rawAo * (1 + shadowWeight * 0.07),
        );
      } else {
        colors.push(rawAo, rawAo, rawAo);
      }
    };

    for (let i = 1; i < verts.length - 1; i++) {
      pushVertex(verts[0]);
      pushVertex(verts[i]);
      pushVertex(verts[i + 1]);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.computeBoundingSphere();
  geom.computeBoundingBox();
  return geom;
}

export interface CleavedSubChunkSpec {
  readonly offset: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number];
  readonly options: CleavedRockOptions;
}

/**
 * Builds a multi-block cleaved rock or raw gold vein cluster and bakes inter-chunk
 * contact-crevice AO where sub-chunks overlap.
 */
export function createCleavedCluster(
  specs: readonly CleavedSubChunkSpec[],
  cavityDarken = 0.42,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const centers: THREE.Vector3[] = [];
  const radii: number[] = [];

  for (const spec of specs) {
    const g = createCleavedPolyhedron(spec.options);
    const mat = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    if (spec.rotation) {
      q.setFromEuler(new THREE.Euler(spec.rotation[0], spec.rotation[1], spec.rotation[2]));
    }
    const pos = new THREE.Vector3(spec.offset[0], spec.offset[1], spec.offset[2]);
    mat.compose(pos, q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(mat);
    parts.push(g);
    centers.push(pos);
    const [hx, hy, hz] = spec.options.halfExtents;
    radii.push((hx + hy + hz) / 3);
  }

  // Bake inter-chunk contact-crevice AO so seams between fused nuggets/slabs stay deeply shaded
  const vPos = new THREE.Vector3();
  for (let i = 0; i < parts.length; i++) {
    const posAttr = parts[i].getAttribute('position') as THREE.BufferAttribute;
    const colAttr = parts[i].getAttribute('color') as THREE.BufferAttribute;
    for (let vi = 0; vi < posAttr.count; vi++) {
      vPos.fromBufferAttribute(posAttr, vi);
      let occ = 1.0;
      for (let j = 0; j < parts.length; j++) {
        if (i === j) continue;
        const dist = vPos.distanceTo(centers[j]);
        const r = radii[j] * 1.18;
        if (dist < r) {
          const proximity = 1 - dist / r;
          occ = Math.min(occ, 1 - proximity * cavityDarken);
        }
      }
      if (occ < 0.999) {
        colAttr.setXYZ(
          vi,
          colAttr.getX(vi) * occ,
          colAttr.getY(vi) * occ,
          colAttr.getZ(vi) * occ,
        );
      }
    }
    colAttr.needsUpdate = true;
  }

  return mergeColoredGeometries(parts);
}

/**
 * Generates a razor-sharp multi-faceted crystal prism (bipyramidal crown + pavilion)
 * for deep-rock diamonds. Zero spheres — 100% crisp cut crystal facets.
 */
function createSingleCrystalPrism(
  radius: number,
  heightTop: number,
  heightMid: number,
  heightBot: number,
  sides: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  const ringTop: THREE.Vector3[] = [];
  const ringMid: THREE.Vector3[] = [];
  const apex = new THREE.Vector3(0, heightTop + heightMid * 0.5, 0);
  const base = new THREE.Vector3(0, -heightBot - heightMid * 0.5, 0);

  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    const aShift = a + (Math.PI / sides) * 0.35;
    ringTop.push(new THREE.Vector3(Math.cos(a) * radius * 0.82, heightMid * 0.5, Math.sin(a) * radius * 0.82));
    ringMid.push(new THREE.Vector3(Math.cos(aShift) * radius, -heightMid * 0.5, Math.sin(aShift) * radius));
  }

  const pushTri = (
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    ca: readonly [number, number, number],
    cb: readonly [number, number, number],
    cc: readonly [number, number, number],
  ): void => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    uvs.push(0.5, 1, 0, 0, 1, 0);
    colors.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2]);
  };

  const tipCol: [number, number, number] = [1.0, 1.0, 1.0];
  const crownCol: [number, number, number] = [0.76, 0.90, 1.0];
  const waistCol: [number, number, number] = [0.48, 0.72, 0.90];
  const baseCol: [number, number, number] = [0.22, 0.38, 0.56];

  for (let i = 0; i < sides; i++) {
    const ni = (i + 1) % sides;
    // Upper crown pyramid facet
    pushTri(apex, ringTop[ni], ringTop[i], tipCol, crownCol, crownCol);
    // Faceted girdle beveled diamonds
    pushTri(ringTop[i], ringTop[ni], ringMid[i], crownCol, crownCol, waistCol);
    pushTri(ringTop[ni], ringMid[ni], ringMid[i], crownCol, waistCol, waistCol);
    // Lower pavilion facet
    pushTri(ringMid[i], ringMid[ni], base, waistCol, waistCol, baseCol);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Generates a faceted multi-crystal diamond cluster (1 hero prism + 2 angled side crystals).
 */
export function createDiamondClusterGeometry(seed: number, scale = 1.0): THREE.BufferGeometry {
  const rng = createSeededRng(seed);
  const parts: THREE.BufferGeometry[] = [];

  // Hero central crystal
  const main = createSingleCrystalPrism(0.068 * scale, 0.082 * scale, 0.065 * scale, 0.072 * scale, 6);
  main.rotateX(0.18 + (rng() - 0.5) * 0.14);
  main.rotateZ((rng() - 0.5) * 0.18);
  main.translate(0, 0.03 * scale, 0.02 * scale);
  parts.push(main);

  // Flanking daughter crystal left
  const subA = createSingleCrystalPrism(0.042 * scale, 0.062 * scale, 0.045 * scale, 0.048 * scale, 6);
  subA.rotateZ(0.48 + rng() * 0.16);
  subA.rotateX(-0.22);
  subA.translate(-0.055 * scale, 0.005 * scale, 0.005 * scale);
  parts.push(subA);

  // Flanking daughter crystal right-forward
  const subB = createSingleCrystalPrism(0.038 * scale, 0.054 * scale, 0.04 * scale, 0.042 * scale, 5);
  subB.rotateZ(-0.52 - rng() * 0.14);
  subB.rotateX(0.32);
  subB.translate(0.052 * scale, -0.006 * scale, 0.024 * scale);
  parts.push(subB);

  return mergeColoredGeometries(parts);
}

/**
 * Builds the 60-degree player-facing stepped shale mine wall + cleaved flanking quarry ribs
 * directly in world space aligned to `src/types/coords.ts` (`PIVOT_POS`, `{R, D, N}`, `WORK_AREA`).
 *
 * Inside `WORK_AREA`, surface normalOffset stays in `[-0.22, -0.02]` so ores at `n = 0`
 * protrude cleanly without being swallowed. Outside `WORK_AREA`, cleaved shale shelves
 * step outward to frame the excavation pit dramatically.
 */
export function createSteppedMineWallGeometry(): THREE.BufferGeometry {
  const uMin = -4.8;
  const uMax = 4.8;
  const vMin = -1.6;
  const vMax = 5.6;
  const uSegs = 40;
  const vSegs = 30;

  // Precompute cleaved stepped surface points in slope space -> world space
  const grid: THREE.Vector3[][] = [];
  const gridN: number[][] = [];
  const gridU: number[][] = [];
  const gridV: number[][] = [];

  for (let iv = 0; iv <= vSegs; iv++) {
    const tv = iv / vSegs;
    const v = vMin + (vMax - vMin) * tv;
    const row: THREE.Vector3[] = [];
    const nRow: number[] = [];
    const uRow: number[] = [];
    const vRow: number[] = [];

    for (let iu = 0; iu <= uSegs; iu++) {
      const tu = iu / uSegs;
      const u = uMin + (uMax - uMin) * tu;

      // Deterministic geological hash per terrace cell (chunky strata, never fine static)
      const stratum = Math.floor(v * 2.1 + Math.sin(u * 0.55) * 0.45);
      const blockCol = Math.floor(u * 1.15 + Math.cos(v * 0.45) * 0.35);
      const stepHash = Math.sin(stratum * 12.9898 + blockCol * 78.233) * 43758.5453;
      const frac = stepHash - Math.floor(stepHash);

      // Stepped shale terrace relief inside the mine wall
      const terraceWave = ((v * 1.85 + Math.sin(u * 0.42) * 0.25) % 1 + 1) % 1;
      const steppedLedge = terraceWave < 0.22 ? -0.11 : terraceWave > 0.78 ? 0.04 : 0.0;
      const baseRelief = -0.11 + (frac - 0.5) * 0.11 + steppedLedge * 0.45;

      // Compute distance outside playable WORK_AREA to raise dramatic framing quarry ledges
      const duOut = Math.max(0, WORK_AREA.uMin - u, u - WORK_AREA.uMax);
      const dvTopOut = Math.max(0, WORK_AREA.vMin - v);
      const dvBotOut = Math.max(0, v - WORK_AREA.vMax);

      let n = baseRelief;
      if (duOut > 0.05) {
        // Flanking cleaved rock walls curve forward toward the cavern sides
        const sideStep = Math.floor(duOut * 1.6) * 0.18 + duOut * 0.34;
        n += Math.min(1.15, sideStep + (frac - 0.35) * 0.22);
      }
      if (dvTopOut > 0.25) {
        // Subtle recessed shelf at PIVOT_POS (v≈0) with protruding cliff brow higher up (v < -0.5)
        const brow = Math.max(0, -0.45 - v);
        n += brow * 0.42 + (frac - 0.5) * 0.12;
      }
      if (dvBotOut > 0.1) {
        // Lower pit wall steps deeper downward
        n -= dvBotOut * 0.16;
      }

      // Strictly clamp inside playable work area so wall NEVER protrudes past n = -0.02
      const insideWork =
        u >= WORK_AREA.uMin - 0.12 &&
        u <= WORK_AREA.uMax + 0.12 &&
        v >= WORK_AREA.vMin - 0.12 &&
        v <= WORK_AREA.vMax + 0.12;
      if (insideWork) {
        n = THREE.MathUtils.clamp(n, -0.22, -0.02);
      }

      const wp = slopeToWorld(u, v, n);
      row.push(new THREE.Vector3(wp.x, wp.y, wp.z));
      nRow.push(n);
      uRow.push(u);
      vRow.push(v);
    }

    grid.push(row);
    gridN.push(nRow);
    gridU.push(uRow);
    gridV.push(vRow);
  }

  // Emit non-indexed angular flat-faceted triangles so every rock face catches crisp cleavage light
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();
  const slopeNormalVec = new THREE.Vector3(SLOPE_NORMAL.x, SLOPE_NORMAL.y, SLOPE_NORMAL.z);
  const slopeDownVec = new THREE.Vector3(SLOPE_DOWN.x, SLOPE_DOWN.y, SLOPE_DOWN.z);
  const slopeRightVec = new THREE.Vector3(SLOPE_RIGHT.x, SLOPE_RIGHT.y, SLOPE_RIGHT.z);

  const uvScale = 0.52;

  const emitTri = (
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    p2: THREE.Vector3,
    u0: number,
    v0: number,
    n0: number,
    u1: number,
    v1: number,
    n1: number,
    u2: number,
    v2: number,
    n2: number,
  ): void => {
    e1.subVectors(p1, p0);
    e2.subVectors(p2, p0);
    fn.crossVectors(e1, e2).normalize();
    // Ensure triangle faces toward player (+N)
    if (fn.dot(slopeNormalVec) < 0) {
      fn.negate();
      const tmp = p1;
      p1 = p2;
      p2 = tmp;
      const tu = u1; u1 = u2; u2 = tu;
      const tv = v1; v1 = v2; v2 = tv;
      const tn = n1; n1 = n2; n2 = tn;
    }

    // Cleavage angle determines dusty ledge highlight vs dark overhang undercut AO
    const overhang = Math.max(0, fn.dot(slopeDownVec)); // underside of horizontal terrace step
    const shelfUp = Math.max(0, fn.y - 0.35);
    const sideShear = Math.abs(fn.dot(slopeRightVec));
    const faceTone = 1.0 - overhang * 0.42 + shelfUp * 0.14 - sideShear * 0.08;

    const pts = [p0, p1, p2];
    const us = [u0, u1, u2];
    const vs = [v0, v1, v2];
    const ns = [n0, n1, n2];

    for (let k = 0; k < 3; k++) {
      const p = pts[k];
      const su = us[k];
      const sv = vs[k];
      const sn = ns[k];

      positions.push(p.x, p.y, p.z);
      normals.push(fn.x, fn.y, fn.z);
      uvs.push(su * uvScale, -sv * uvScale);

      // Crevice AO + deep pit depth falloff + outer framing shadow vignette
      const pocketAo = THREE.MathUtils.clamp(0.76 + (sn + 0.14) * 1.1, 0.56, 1.06);
      const pitDepthAo = sv > 3.9 ? THREE.MathUtils.clamp(1 - (sv - 3.9) * 0.34, 0.30, 1.0) : 1.0;
      const sideFrameAo = Math.abs(su) > 3.5 ? THREE.MathUtils.clamp(1 - (Math.abs(su) - 3.5) * 0.24, 0.46, 1.0) : 1.0;

      const ao = THREE.MathUtils.clamp(faceTone * pocketAo * pitDepthAo * sideFrameAo, 0.26, 1.08);
      // Cool slate ambient tint in deep crevices
      const shadowAmt = 1 - THREE.MathUtils.clamp((ao - 0.26) / 0.82, 0, 1);
      colors.push(
        ao * (1 - shadowAmt * 0.10),
        ao * (1 - shadowAmt * 0.03),
        ao * (1 + shadowAmt * 0.09),
      );
    }
  };

  for (let iv = 0; iv < vSegs; iv++) {
    for (let iu = 0; iu < uSegs; iu++) {
      const p00 = grid[iv][iu];
      const p10 = grid[iv][iu + 1];
      const p01 = grid[iv + 1][iu];
      const p11 = grid[iv + 1][iu + 1];

      // Alternate diagonal split to break regular grid look into organic cleaved facets
      if (((iu + iv) & 1) === 0) {
        emitTri(
          p00, p01, p11,
          gridU[iv][iu], gridV[iv][iu], gridN[iv][iu],
          gridU[iv + 1][iu], gridV[iv + 1][iu], gridN[iv + 1][iu],
          gridU[iv + 1][iu + 1], gridV[iv + 1][iu + 1], gridN[iv + 1][iu + 1],
        );
        emitTri(
          p00, p11, p10,
          gridU[iv][iu], gridV[iv][iu], gridN[iv][iu],
          gridU[iv + 1][iu + 1], gridV[iv + 1][iu + 1], gridN[iv + 1][iu + 1],
          gridU[iv][iu + 1], gridV[iv][iu + 1], gridN[iv][iu + 1],
        );
      } else {
        emitTri(
          p00, p01, p10,
          gridU[iv][iu], gridV[iv][iu], gridN[iv][iu],
          gridU[iv + 1][iu], gridV[iv + 1][iu], gridN[iv + 1][iu],
          gridU[iv][iu + 1], gridV[iv][iu + 1], gridN[iv][iu + 1],
        );
        emitTri(
          p10, p01, p11,
          gridU[iv][iu + 1], gridV[iv][iu + 1], gridN[iv][iu + 1],
          gridU[iv + 1][iu], gridV[iv + 1][iu], gridN[iv + 1][iu],
          gridU[iv + 1][iu + 1], gridV[iv + 1][iu + 1], gridN[iv + 1][iu + 1],
        );
      }
    }
  }

  const wallGeom = new THREE.BufferGeometry();
  wallGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  wallGeom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  wallGeom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  wallGeom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));

  // Add bold cleaved shale framing buttress boulders along left/right edges outside WORK_AREA
  const parts: THREE.BufferGeometry[] = [wallGeom];
  const buttressSpecs: Array<{ u: number; v: number; n: number; ext: [number, number, number]; seed: number }> = [
    { u: -3.55, v: 0.4, n: 0.35, ext: [0.68, 0.72, 0.52], seed: 8101 },
    { u: -3.65, v: 2.1, n: 0.32, ext: [0.74, 0.85, 0.56], seed: 8102 },
    { u: -3.45, v: 3.7, n: 0.25, ext: [0.66, 0.75, 0.54], seed: 8103 },
    { u: 3.55, v: 0.5, n: 0.36, ext: [0.70, 0.78, 0.50], seed: 8104 },
    { u: 3.68, v: 2.2, n: 0.30, ext: [0.76, 0.88, 0.58], seed: 8105 },
    { u: 3.48, v: 3.8, n: 0.26, ext: [0.64, 0.72, 0.52], seed: 8106 },
    { u: -2.2, v: -1.15, n: 0.25, ext: [1.05, 0.52, 0.54], seed: 8107 },
    { u: 2.2, v: -1.15, n: 0.25, ext: [1.05, 0.52, 0.54], seed: 8108 },
  ];

  for (const b of buttressSpecs) {
    const rock = createCleavedPolyhedron({
      halfExtents: b.ext,
      cutCount: 12,
      seed: b.seed,
      uvScale: 0.72,
      strataBias: 0.45,
      aoMin: 0.38,
      aoMax: 0.96,
    });
    const wp = slopeToWorld(b.u, b.v, b.n);
    rock.rotateX(-Math.PI / 6);
    rock.translate(wp.x, wp.y, wp.z);
    parts.push(rock);
  }

  return mergeColoredGeometries(parts);
}

/**
 * Applies baked vertical & directional vertex AO to any BufferGeometry (converting to non-indexed
 * if needed or writing directly onto vertices).
 */
export function applyDirectionalVertexAO(
  geom: THREE.BufferGeometry,
  aoBottom = 0.54,
  aoTop = 1.04,
  coolShadow = true,
): THREE.BufferGeometry {
  const target = geom.index ? geom.toNonIndexed() : geom;
  if (target !== geom) {
    geom.dispose();
  }
  target.computeBoundingBox();
  if (!target.getAttribute('normal')) {
    target.computeVertexNormals();
  }

  const pos = target.getAttribute('position') as THREE.BufferAttribute;
  const norm = target.getAttribute('normal') as THREE.BufferAttribute;
  const box = target.boundingBox!;
  const minY = box.min.y;
  const spanY = Math.max(1e-4, box.max.y - box.min.y);

  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const ny = norm.getY(i);
    const ty = THREE.MathUtils.clamp((pos.getY(i) - minY) / spanY, 0, 1);
    const faceFactor = ny * 0.24 + 0.76;
    const ao = THREE.MathUtils.clamp(
      (aoBottom + (aoTop - aoBottom) * ty) * faceFactor,
      aoBottom * 0.78,
      aoTop,
    );
    const s = coolShadow ? 1 - THREE.MathUtils.clamp((ao - aoBottom) / (aoTop - aoBottom), 0, 1) : 0;
    colors[i * 3] = ao * (1 - s * 0.06);
    colors[i * 3 + 1] = ao * (1 - s * 0.02);
    colors[i * 3 + 2] = ao * (1 + s * 0.06);
  }

  target.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return target;
}

/**
 * Creates a meter-scaled UV box geometry with baked vertex AO (ideal for oak beams, planks, iron bars).
 */
export function createBoxWithAO(
  width: number,
  height: number,
  depth: number,
  uvScale = 1.0,
  aoBottom = 0.56,
  aoTop = 1.02,
): THREE.BufferGeometry {
  const raw = new THREE.BoxGeometry(width, height, depth);
  const geom = raw.toNonIndexed();
  raw.dispose();

  const pos = geom.getAttribute('position') as THREE.BufferAttribute;
  const norm = geom.getAttribute('normal') as THREE.BufferAttribute;
  const uv = geom.getAttribute('uv') as THREE.BufferAttribute;

  // Remap UVs to physical meters with U aligned along each beam/plank's longest axis
  const longAlongZ = depth > width * 1.15;
  const verticalBeam = height > Math.max(width, depth) * 1.35;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    if (ny > 0.5) {
      if (longAlongZ) {
        uv.setXY(i, z * uvScale, x * uvScale);
      } else {
        uv.setXY(i, x * uvScale, z * uvScale);
      }
    } else if (nx > 0.5) {
      if (verticalBeam) {
        uv.setXY(i, y * uvScale, z * uvScale);
      } else {
        uv.setXY(i, z * uvScale, y * uvScale);
      }
    } else {
      if (verticalBeam) {
        uv.setXY(i, y * uvScale, x * uvScale);
      } else {
        uv.setXY(i, x * uvScale, y * uvScale);
      }
    }
  }
  uv.needsUpdate = true;

  return applyDirectionalVertexAO(geom, aoBottom, aoTop, true);
}

/**
 * Creates a cylinder geometry with baked vertex AO and uniform meter-scaled UVs.
 */
export function createCylinderWithAO(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  radialSegments: number,
  uvScale = 1.0,
  aoBottom = 0.54,
  aoTop = 1.02,
): THREE.BufferGeometry {
  const raw = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments, 1, false);
  const geom = raw.toNonIndexed();
  raw.dispose();

  const uv = geom.getAttribute('uv') as THREE.BufferAttribute;
  const avgCircum = Math.PI * (radiusTop + radiusBottom);
  const uMul = Math.max(0.5, avgCircum * uvScale);
  const vMul = Math.max(0.5, height * uvScale);
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * uMul, uv.getY(i) * vMul);
  }
  uv.needsUpdate = true;

  return applyDirectionalVertexAO(geom, aoBottom, aoTop, true);
}

/**
 * Merges multiple BufferGeometries (normalizing index, uv, normal, and vertex color attributes)
 * into a single static BufferGeometry and disposes all source parts.
 */
export function mergeColoredGeometries(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (const src of parts) {
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    totalVerts += pos.count;
    normalized.push(g);
    if (g !== src) {
      src.dispose();
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const g of normalized) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const norm = g.getAttribute('normal') as THREE.BufferAttribute;
    const uv = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const col = g.getAttribute('color') as THREE.BufferAttribute | undefined;
    const count = pos.count;

    for (let i = 0; i < count; i++) {
      const dst3 = (offset + i) * 3;
      const dst2 = (offset + i) * 2;
      positions[dst3] = pos.getX(i);
      positions[dst3 + 1] = pos.getY(i);
      positions[dst3 + 2] = pos.getZ(i);

      normals[dst3] = norm.getX(i);
      normals[dst3 + 1] = norm.getY(i);
      normals[dst3 + 2] = norm.getZ(i);

      if (uv) {
        uvs[dst2] = uv.getX(i);
        uvs[dst2 + 1] = uv.getY(i);
      } else {
        uvs[dst2] = 0;
        uvs[dst2 + 1] = 0;
      }

      if (col) {
        colors[dst3] = col.getX(i);
        colors[dst3 + 1] = col.getY(i);
        colors[dst3 + 2] = col.getZ(i);
      } else {
        colors[dst3] = 1;
        colors[dst3 + 1] = 1;
        colors[dst3 + 2] = 1;
      }
    }

    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}
