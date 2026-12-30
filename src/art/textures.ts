import * as THREE from 'three';

/**
 * Procedural hand-painted impasto PBR texture engine for BG3 Underdark / Grymforge look-dev.
 *
 * Design principles (docs/ART_BIBLE.md):
 * - Generates cached 512x512 seamless 3-channel PBR sets (Albedo + Sobel Normal + Roughness/AO)
 *   plus optional Metalness map for partially rusted/tarnished metals.
 * - Uses soft-feathered broad painterly washes, layered geological strata, continuous organic
 *   hammer-peen heightfields, and weathered soot/rust patina — zero comic ink outlines,
 *   zero stamped polygonal rings, and zero high-frequency static noise.
 * - Gracefully degrades to DataTextures in headless Node unit-test environments without DOM.
 */

export type PbrTextureKind =
  | 'shale'
  | 'oak'
  | 'iron'
  | 'gold'
  | 'brass'
  | 'tnt_wood'
  | 'burlap'
  | 'cable';

export interface PbrTextureSet {
  readonly map: THREE.Texture;
  readonly normalMap: THREE.Texture;
  readonly roughnessMap: THREE.Texture;
  readonly metalnessMap?: THREE.Texture;
}

const TEX_SIZE = 512;

/** Deterministic PRNG (Mulberry32) so textures are 100% reproducible across devices. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function hasDomCanvas(): boolean {
  return typeof document !== 'undefined' && typeof document.createElement === 'function';
}

function createCanvas(size = TEX_SIZE): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

/**
 * Tileable smooth value-noise field (periodic over `gridSize`) for broad painterly height & tone.
 */
function createPeriodicField(gridSize: number, seed: number): (u: number, v: number) => number {
  const rng = createRng(seed);
  const grid = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < grid.length; i++) {
    grid[i] = rng();
  }

  return (u: number, v: number): number => {
    const gx = (((u % 1) + 1) % 1) * gridSize;
    const gy = (((v % 1) + 1) % 1) * gridSize;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = (x0 + 1) % gridSize;
    const y1 = (y0 + 1) % gridSize;
    const tx = gx - x0;
    const ty = gy - y0;
    // Quintic smoothstep eliminates grid-axis crease artifacts in Sobel normal maps
    const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
    const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);

    const v00 = grid[y0 * gridSize + x0];
    const v10 = grid[y0 * gridSize + x1];
    const v01 = grid[y1 * gridSize + x0];
    const v11 = grid[y1 * gridSize + x1];

    const vx0 = v00 + (v10 - v00) * sx;
    const vx1 = v01 + (v11 - v01) * sx;
    return vx0 + (vx1 - vx0) * sy;
  };
}

/** Helper to draw any shape seamlessly across all 9 toroidal wrap offsets. */
function drawWrapped(size: number, drawFn: (ox: number, oy: number) => void): void {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      drawFn(dx * size, dy * size);
    }
  }
}

/**
 * Generates a tileable tangent-space normal map from a grayscale heightfield Float32Array
 * using multi-pass Gaussian-like smoothing + wide Sobel gradients for chunky painted relief.
 */
function buildNormalCanvasFromHeightField(
  height: Float32Array,
  size: number,
  strength: number,
  blurPasses = 2,
): HTMLCanvasElement {
  let curr = new Float32Array(height);
  let next = new Float32Array(size * size);
  const mask = size - 1;

  for (let pass = 0; pass < blurPasses; pass++) {
    for (let y = 0; y < size; y++) {
      const ym = (y - 1 + size) & mask;
      const yp = (y + 1) & mask;
      const row = y * size;
      const rowM = ym * size;
      const rowP = yp * size;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1 + size) & mask;
        const xp = (x + 1) & mask;
        next[row + x] =
          (curr[rowM + xm] +
            curr[rowM + x] * 2 +
            curr[rowM + xp] +
            curr[row + xm] * 2 +
            curr[row + x] * 4 +
            curr[row + xp] * 2 +
            curr[rowP + xm] +
            curr[rowP + x] * 2 +
            curr[rowP + xp]) /
          16;
      }
    }
    const tmp = curr;
    curr = next;
    next = tmp;
  }

  const normalCanvas = createCanvas(size);
  const nCtx = normalCanvas.getContext('2d')!;
  const outImg = nCtx.createImageData(size, size);
  const out = outImg.data;

  const sample = (x: number, y: number): number => curr[((y + size) & mask) * size + ((x + size) & mask)];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx1 =
        sample(x + 1, y - 1) +
        2 * sample(x + 1, y) +
        sample(x + 1, y + 1) -
        (sample(x - 1, y - 1) + 2 * sample(x - 1, y) + sample(x - 1, y + 1));
      const dy1 =
        sample(x - 1, y + 1) +
        2 * sample(x, y + 1) +
        sample(x + 1, y + 1) -
        (sample(x - 1, y - 1) + 2 * sample(x, y - 1) + sample(x + 1, y - 1));

      const dx2 =
        sample(x + 3, y - 2) +
        2 * sample(x + 3, y) +
        sample(x + 3, y + 2) -
        (sample(x - 3, y - 2) + 2 * sample(x - 3, y) + sample(x - 3, y + 2));
      const dy2 =
        sample(x - 2, y + 3) +
        2 * sample(x, y + 3) +
        sample(x + 2, y + 3) -
        (sample(x - 2, y - 3) + 2 * sample(x, y - 3) + sample(x + 2, y - 3));

      const nx = -(dx1 * 0.55 + dx2 * 0.45) * strength;
      const ny = (dy1 * 0.55 + dy2 * 0.45) * strength;
      const nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);

      const idx = (y * size + x) * 4;
      out[idx] = clamp255((nx * invLen * 0.5 + 0.5) * 255);
      out[idx + 1] = clamp255((ny * invLen * 0.5 + 0.5) * 255);
      out[idx + 2] = clamp255((nz * invLen * 0.5 + 0.5) * 255);
      out[idx + 3] = 255;
    }
  }

  nCtx.putImageData(outImg, 0, 0);
  return normalCanvas;
}

function extractHeightField(canvas: HTMLCanvasElement): Float32Array {
  const size = canvas.width;
  const data = canvas.getContext('2d')!.getImageData(0, 0, size, size).data;
  const out = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    out[i] = data[i * 4] / 255;
  }
  return out;
}

function finalizeCanvasTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy: number,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 1. Cleaved Dark Shale / Slate (`shale`)
 * Painterly stratified slate slabs (#2E333B) with damp warm-brown bedding seams (#221E1B)
 * and dusty cleaved shelf edges (#4B5058). Soft feathered geological transitions — ZERO comic ink lines!
 * Strong matte roughness 0.85–0.96.
 */
function generateShaleTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const albedo = createCanvas(s);
  const rough = createCanvas(s);
  const height = new Float32Array(s * s);

  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const aImg = aCtx.createImageData(s, s);
  const rImg = rCtx.createImageData(s, s);
  const aData = aImg.data;
  const rData = rImg.data;

  // Low-frequency periodic fields for continuous sedimentary strata & broad chisel slabs
  const warpField = createPeriodicField(4, 101);
  const strataDetail = createPeriodicField(8, 102);
  const blockVar = createPeriodicField(6, 103);
  const chipField = createPeriodicField(14, 104);
  const dampField = createPeriodicField(5, 105);

  for (let y = 0; y < s; y++) {
    const v = y / s;
    for (let x = 0; x < s; x++) {
      const u = x / s;

      // Irregular fractured sedimentary slate strata (broad broken geological layers, never wavy ribbons)
      const warp = (warpField(u, v) - 0.5) * 0.36 + (strataDetail(u, v) - 0.5) * 0.16;
      const bVal = blockVar(u, v);
      const cVal = chipField(u, v);
      // Discrete horizontal fault shift per rock block breaks continuous wavy stripes
      const faultShift = Math.floor(bVal * 5) * 0.27;
      const layerCoord = (v * 5.0 + warp * 2.2 + faultShift) % 5.0;
      const layerPos = ((layerCoord % 1) + 1) % 1;
      const layerIdx = Math.floor(((layerCoord % 5) + 5) % 5);

      // Soft terraced profile with muted dust ridge & broken bedding seam
      let strataH = 0.54;
      let edgeDust = 0;
      let seamMask = 0;
      if (layerPos < 0.11) {
        const t = layerPos / 0.11;
        // Fade bedding seam organically across blocks so seams break naturally like fractured slate
        const continuity = clamp01(0.35 + cVal * 0.75);
        seamMask = Math.sin(t * Math.PI) * continuity;
        strataH = 0.54 - seamMask * 0.26;
      } else if (layerPos < 0.24) {
        const t = (layerPos - 0.11) / 0.13;
        edgeDust = Math.sin(t * Math.PI) * (0.28 + cVal * 0.36);
        strataH = 0.54 + Math.sin(t * Math.PI * 0.5) * 0.15;
      } else {
        const t = (layerPos - 0.24) / 0.76;
        strataH = 0.69 - t * 0.16;
      }

      const damp = dampField(u, v);
      const layerTone = ((layerIdx * 37) % 5) / 5 - 0.5;

      // Broad angular fractured slate planes across strata
      const slabOffset = (Math.floor(bVal * 4) / 4 - 0.5) * 0.28 + (cVal - 0.5) * 0.22;
      const h = clamp01(strataH + slabOffset);
      height[y * s + x] = h;

      // Color blend: deep cold slate #2E333B (46,51,59) <-> damp dark brown #221E1B <-> dust #4B5058
      let r = 46 + layerTone * 8 + (bVal - 0.5) * 16 + (cVal - 0.5) * 10;
      let g = 51 + layerTone * 8 + (bVal - 0.5) * 16 + (cVal - 0.5) * 10;
      let b = 60 + layerTone * 9 + (bVal - 0.5) * 18 + (cVal - 0.5) * 12;

      // Warm iron-mineral damp patch subtlety
      const dampMix = clamp01((damp - 0.52) * 1.45);
      r = r * (1 - dampMix * 0.18) + 37 * (dampMix * 0.18);
      g = g * (1 - dampMix * 0.20) + 33 * (dampMix * 0.20);
      b = b * (1 - dampMix * 0.24) + 30 * (dampMix * 0.24);

      // Subtle dusty cleavage highlight (#4B5058)
      r += edgeDust * 16;
      g += edgeDust * 17;
      b += edgeDust * 19;

      // Soft damp brown bedding seam (#221E1B) with height-AO darkening
      const ao = 0.72 + h * 0.32;
      r = (r * (1 - seamMask * 0.42) + 30 * (seamMask * 0.42)) * ao;
      g = (g * (1 - seamMask * 0.45) + 26 * (seamMask * 0.45)) * ao;
      b = (b * (1 - seamMask * 0.48) + 24 * (seamMask * 0.48)) * ao;

      const idx = (y * s + x) * 4;
      aData[idx] = clamp255(r);
      aData[idx + 1] = clamp255(g);
      aData[idx + 2] = clamp255(b);
      aData[idx + 3] = 255;

      // Strictly matte shale: roughness 0.84 (damp seam) to 0.96 (dusty cleaved face)
      const rv = clamp255((0.91 + edgeDust * 0.045 - seamMask * 0.065 - dampMix * 0.04 + (cVal - 0.5) * 0.03) * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  // Broad painterly soft-edged dry-brush slate highlights (adds hand-painted Underdark craft)
  const rng = createRng(104729);
  for (let i = 0; i < 28; i++) {
    const cx = rng() * s;
    const cy = rng() * s;
    const rx = 38 + rng() * 64;
    const ry = 10 + rng() * 20;
    const lighter = rng() > 0.45;
    drawWrapped(s, (ox, oy) => {
      aCtx.save();
      aCtx.translate(cx + ox, cy + oy);
      aCtx.scale(1, ry / rx);
      const grad = aCtx.createRadialGradient(0, 0, 2, 0, 0, rx);
      grad.addColorStop(0, lighter ? 'rgba(92, 100, 114, 0.22)' : 'rgba(26, 24, 24, 0.24)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      aCtx.fillStyle = grad;
      aCtx.beginPath();
      aCtx.arc(0, 0, rx, 0, Math.PI * 2);
      aCtx.fill();
      aCtx.restore();
    });
  }

  const normal = buildNormalCanvasFromHeightField(height, s, 1.85, 2);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
  };
}

/**
 * 2. Soot-Blackened Aged Oak Timber (`oak`)
 * Continuous fibrous longitudinal wood grain, subtle plank joinery, soot washes, and worn edges.
 * Dark warm brown #3E2D20–#574130, matte roughness 0.85–0.94. Zero stark barcode stripes!
 */
function generateOakTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const albedo = createCanvas(s);
  const rough = createCanvas(s);
  const height = new Float32Array(s * s);

  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const aImg = aCtx.createImageData(s, s);
  const rImg = rCtx.createImageData(s, s);
  const aData = aImg.data;
  const rData = rImg.data;

  // Longitudinal grain fields (stretched along U so planks & beams flow horizontally cleanly)
  const grainLong = createPeriodicField(4, 201);
  const grainRibs = createPeriodicField(16, 202);
  const grainFine = createPeriodicField(8, 203);
  const sootField = createPeriodicField(5, 204);

  for (let y = 0; y < s; y++) {
    const v = y / s;
    // 2 wide weathered timber boards per tile (soft subtle bevel joint, never barcode stripes)
    const boardPos = (v * 2) % 1;
    const boardIdx = Math.floor(v * 2);
    const edgeDist = Math.min(boardPos, 1 - boardPos);
    const jointDip = edgeDist < 0.032 ? 1 - edgeDist / 0.032 : 0;
    const edgeWear = edgeDist >= 0.032 && edgeDist < 0.09 ? Math.sin(((edgeDist - 0.032) / 0.058) * Math.PI) : 0;

    for (let x = 0; x < s; x++) {
      const u = x / s;

      // Flowing oak cathedral grain pattern stretched along horizontal U
      const flowWarp = (grainLong(u, v) - 0.5) * 0.35;
      const ringPhase = Math.sin((v * 14.0 + flowWarp * 8.0 + grainFine(u * 0.5, v * 2.0) * 1.4) * Math.PI * 2);
      const fiber = grainRibs(u * 0.25, v * 2.0);
      const soot = sootField(u, v);

      const grainFactor = ringPhase * 0.5 + 0.5;
      const boardTone = boardIdx === 0 ? 4 : -4;

      // Smooth height: grain ridges + soft board edge bevel
      const h = clamp01(0.56 + (grainFactor - 0.5) * 0.22 + (fiber - 0.5) * 0.14 - jointDip * 0.36);
      height[y * s + x] = h;

      // Rich aged oak palette (#3E2D20 to #574130 -> rgb 62,45,32 to 87,65,48)
      let r = 74 + boardTone + (grainFactor - 0.5) * 20 + (fiber - 0.5) * 12;
      let g = 55 + boardTone * 0.75 + (grainFactor - 0.5) * 16 + (fiber - 0.5) * 9;
      let b = 40 + boardTone * 0.55 + (grainFactor - 0.5) * 11 + (fiber - 0.5) * 7;

      // Rope-rubbed warm pale abrasion along board edges
      r += edgeWear * 16;
      g += edgeWear * 13;
      b += edgeWear * 10;

      // Broad soot grime darkening
      const sootAmt = clamp01((soot - 0.42) * 0.9);
      const ao = (0.78 + h * 0.24) * (1 - sootAmt * 0.30) * (1 - jointDip * 0.48);

      const idx = (y * s + x) * 4;
      aData[idx] = clamp255(r * ao);
      aData[idx + 1] = clamp255(g * ao);
      aData[idx + 2] = clamp255(b * ao);
      aData[idx + 3] = 255;

      // Matte aged oak roughness 0.85–0.94
      const rv = clamp255((0.89 + sootAmt * 0.045 - edgeWear * 0.035 + jointDip * 0.04) * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  // Subtle wrought-iron bolt heads + soft rust wash stains near board ends
  const rng = createRng(208313);
  const boltSpots: Array<[number, number]> = [
    [s * 0.12, s * 0.24],
    [s * 0.88, s * 0.26],
    [s * 0.15, s * 0.74],
    [s * 0.84, s * 0.76],
  ];
  for (const [bx, by] of boltSpots) {
    drawWrapped(s, (ox, oy) => {
      const rustGrad = aCtx.createRadialGradient(bx + ox, by + oy, 3, bx + ox, by + oy, 26);
      rustGrad.addColorStop(0, 'rgba(84, 44, 24, 0.58)');
      rustGrad.addColorStop(1, 'rgba(84, 44, 24, 0)');
      aCtx.fillStyle = rustGrad;
      aCtx.beginPath();
      aCtx.arc(bx + ox, by + oy, 26, 0, Math.PI * 2);
      aCtx.fill();

      aCtx.fillStyle = 'rgba(38, 36, 36, 0.85)';
      aCtx.beginPath();
      aCtx.arc(bx + ox, by + oy, 5.5, 0, Math.PI * 2);
      aCtx.fill();
    });
  }

  // Soft longitudinal seasoned wood checks (subtle, never harsh ink)
  for (let i = 0; i < 6; i++) {
    const cx = rng() * s;
    const cy = rng() * s;
    const len = 80 + rng() * 140;
    drawWrapped(s, (ox, oy) => {
      const g = aCtx.createLinearGradient(cx + ox, cy + oy, cx + len + ox, cy + oy);
      g.addColorStop(0, 'rgba(26, 18, 13, 0)');
      g.addColorStop(0.5, 'rgba(26, 18, 13, 0.62)');
      g.addColorStop(1, 'rgba(26, 18, 13, 0)');
      aCtx.strokeStyle = g;
      aCtx.lineWidth = 2.2;
      aCtx.beginPath();
      aCtx.moveTo(cx + ox, cy + oy);
      aCtx.lineTo(cx + len + ox, cy + oy + (rng() - 0.5) * 4);
      aCtx.stroke();
    });
  }

  const normal = buildNormalCanvasFromHeightField(height, s, 1.55, 2);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
  };
}

/**
 * 3. Oxidized Forged Cast Iron (`iron`)
 * Smooth continuous blacksmith hammer-peen dimples #383B40 + matte oxide rust blooms #5E3824
 * + lightly burnished high points. Metalness 0.70–0.85 (lower on rust), roughness 0.55–0.75.
 */
function generateIronTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const albedo = createCanvas(s);
  const rough = createCanvas(s);
  const metal = createCanvas(s);
  const height = new Float32Array(s * s);

  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const mCtx = metal.getContext('2d')!;
  const aImg = aCtx.createImageData(s, s);
  const rImg = rCtx.createImageData(s, s);
  const mImg = mCtx.createImageData(s, s);
  const aData = aImg.data;
  const rData = rImg.data;
  const mData = mImg.data;

  const peenMacro = createPeriodicField(8, 301);
  const peenMid = createPeriodicField(16, 302);
  const rustField = createPeriodicField(6, 303);
  const rustDetail = createPeriodicField(12, 304);
  const wearField = createPeriodicField(5, 305);

  for (let y = 0; y < s; y++) {
    const v = y / s;
    for (let x = 0; x < s; x++) {
      const u = x / s;

      // Continuous organic hammer-peen undulation (smooth ridges, zero ring artifacts)
      const p1 = peenMacro(u, v);
      const p2 = peenMid(u, v);
      const h = clamp01(0.5 + (p1 - 0.5) * 0.48 + (p2 - 0.5) * 0.28);
      height[y * s + x] = h;

      // Clustered rust patina in recessed forge-scale pockets
      const rNoise = rustField(u, v) * 0.68 + rustDetail(u, v) * 0.32;
      const rustMask = clamp01((rNoise - 0.56 - (h - 0.5) * 0.22) * 3.4);

      // Subtle burnished metallic wear on hammer ridges
      const wearMask = clamp01((h - 0.62) * 2.2) * (0.4 + wearField(u, v) * 0.6) * (1 - rustMask);

      // Dark hammered iron #383B40 (56, 59, 64) -> burnished #6D7480 -> rust #5E3824 (94, 56, 36)
      let r = 58 + (h - 0.5) * 26 + wearMask * 44;
      let g = 61 + (h - 0.5) * 27 + wearMask * 46;
      let b = 67 + (h - 0.5) * 30 + wearMask * 50;

      r = r * (1 - rustMask) + 94 * rustMask;
      g = g * (1 - rustMask) + 56 * rustMask;
      b = b * (1 - rustMask) + 36 * rustMask;

      const idx = (y * s + x) * 4;
      aData[idx] = clamp255(r);
      aData[idx + 1] = clamp255(g);
      aData[idx + 2] = clamp255(b);
      aData[idx + 3] = 255;

      // Roughness: 0.44 on burnished iron ridges, 0.64 on forged body, 0.84 on rust patches
      const roughVal = clamp01(0.64 - wearMask * 0.18 + rustMask * 0.21 + (0.5 - h) * 0.08);
      const rv = clamp255(roughVal * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;

      // Metalness: 0.82 on clean iron -> 0.26 on oxidized rust patches
      const metalVal = clamp01(0.82 + wearMask * 0.06 - rustMask * 0.56);
      const mv = clamp255(metalVal * 255);
      mData[idx] = mv;
      mData[idx + 1] = mv;
      mData[idx + 2] = mv;
      mData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  mCtx.putImageData(mImg, 0, 0);

  const normal = buildNormalCanvasFromHeightField(height, s, 1.85, 2);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
    metalnessMap: finalizeCanvasTexture(metal, false, anisotropy),
  };
}

/**
 * 4. Raw Antique Bronze-Gold (`gold`)
 * Grounded warm bronze-gold #C8932E with continuous hammered mineral folds (ZERO stamped polygon rings!)
 * and oxidized dark bronze crevices #7E5518. Metalness ~0.90, roughness 0.26–0.42.
 */
function generateGoldTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const albedo = createCanvas(s);
  const rough = createCanvas(s);
  const metal = createCanvas(s);
  const height = new Float32Array(s * s);

  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const mCtx = metal.getContext('2d')!;
  const aImg = aCtx.createImageData(s, s);
  const rImg = rCtx.createImageData(s, s);
  const mImg = mCtx.createImageData(s, s);
  const aData = aImg.data;
  const rData = rImg.data;
  const mData = mImg.data;

  // Smooth multi-scale continuous fields for flowing hammered native-gold veins
  const foldA = createPeriodicField(5, 401);
  const foldB = createPeriodicField(10, 402);
  const foldC = createPeriodicField(16, 403);
  const tarnishF = createPeriodicField(6, 404);

  for (let y = 0; y < s; y++) {
    const v = y / s;
    for (let x = 0; x < s; x++) {
      const u = x / s;

      // Domain-warped continuous hammered relief -> smooth flowing metallic speculars!
      const wx = (foldA(u, v) - 0.5) * 0.16;
      const wy = (foldA(u + 0.37, v + 0.61) - 0.5) * 0.16;

      const f1 = foldA(u + wx, v + wy);
      const f2 = foldB(u - wy * 0.6, v + wx * 0.6);
      const f3 = foldC(u, v);

      // Ridge-folded height gives authentic natural native-gold hammered contours
      const ridge = 1 - Math.abs(f2 * 2 - 1);
      const h = clamp01(f1 * 0.45 + ridge * 0.38 + f3 * 0.17);
      height[y * s + x] = h;

      // Oxidized mineral crevice patina (#7E5518) settles organically inside deep troughs
      const crevice = clamp01((0.44 - h) * 2.6 + (tarnishF(u, v) - 0.58) * 1.1);
      const burnish = clamp01((h - 0.60) * 2.2) * (1 - crevice);

      // Antique bronze-gold #C8932E (200, 147, 46) <-> oxidized #7E5518 (126, 85, 24) <-> warm ridge #DBAA48
      let r = 194 + burnish * 24 - crevice * 78;
      let g = 141 + burnish * 22 - crevice * 64;
      let b = 45 + burnish * 18 - crevice * 24;

      // Subtle height AO in crevices
      const ao = 0.80 + h * 0.22;
      const idx = (y * s + x) * 4;
      aData[idx] = clamp255(r * ao);
      aData[idx + 1] = clamp255(g * ao);
      aData[idx + 2] = clamp255(b * ao);
      aData[idx + 3] = 255;

      // Roughness 0.26 on hammered ridges, 0.34 mid, up to 0.58 in tarnished recesses (never blown-out mirror!)
      const roughVal = clamp01(0.35 - burnish * 0.09 + crevice * 0.24);
      const rv = clamp255(roughVal * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;

      // Metalness 0.92 on clean bronze-gold, dipping to 0.48 in earthy oxidized pockets
      const metalVal = clamp01(0.91 + burnish * 0.04 - crevice * 0.42);
      const mv = clamp255(metalVal * 255);
      mData[idx] = mv;
      mData[idx + 1] = mv;
      mData[idx + 2] = mv;
      mData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  mCtx.putImageData(mImg, 0, 0);

  const normal = buildNormalCanvasFromHeightField(height, s, 2.0, 2);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
    metalnessMap: finalizeCanvasTexture(metal, false, anisotropy),
  };
}

/**
 * 5. Aged Tarnished Brass (`brass`)
 * Lantern body & bell metal #9E7B3A, brushed lathe sheen + dark oil/verdigris patina.
 * Metalness 0.85, roughness 0.30–0.46.
 */
function generateBrassTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const albedo = createCanvas(s);
  const rough = createCanvas(s);
  const metal = createCanvas(s);
  const height = new Float32Array(s * s);

  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const mCtx = metal.getContext('2d')!;
  const aImg = aCtx.createImageData(s, s);
  const rImg = rCtx.createImageData(s, s);
  const mImg = mCtx.createImageData(s, s);
  const aData = aImg.data;
  const rData = rImg.data;
  const mData = mImg.data;

  const patinaF = createPeriodicField(5, 501);
  const brushF = createPeriodicField(16, 502);
  const dingF = createPeriodicField(10, 503);

  for (let y = 0; y < s; y++) {
    const v = y / s;
    for (let x = 0; x < s; x++) {
      const u = x / s;

      // Soft horizontal lathe-spun brushed micro-relief
      const brush = brushF(u * 0.125, v * 2.0);
      const ding = dingF(u, v);
      const patina = clamp01((patinaF(u, v) - 0.52) * 2.1);

      const h = clamp01(0.54 + (brush - 0.5) * 0.18 + (ding - 0.5) * 0.24);
      height[y * s + x] = h;

      // Aged brass #9E7B3A (158, 123, 58) -> dark oiled tarnish #544324
      let r = 162 + (brush - 0.5) * 26 - patina * 74;
      let g = 126 + (brush - 0.5) * 20 - patina * 56;
      let b = 60 + (brush - 0.5) * 12 - patina * 24;

      const idx = (y * s + x) * 4;
      aData[idx] = clamp255(r);
      aData[idx + 1] = clamp255(g);
      aData[idx + 2] = clamp255(b);
      aData[idx + 3] = 255;

      const rv = clamp255(clamp01(0.34 + patina * 0.22 + (0.5 - brush) * 0.08) * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;

      const mv = clamp255(clamp01(0.86 - patina * 0.28) * 255);
      mData[idx] = mv;
      mData[idx + 1] = mv;
      mData[idx + 2] = mv;
      mData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  mCtx.putImageData(mImg, 0, 0);

  const normal = buildNormalCanvasFromHeightField(height, s, 1.35, 2);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
    metalnessMap: finalizeCanvasTexture(metal, false, anisotropy),
  };
}

/**
 * 6. Weathered Red-Painted Powder Keg Wood (`tnt_wood`)
 * Grounded peeling oxide-crimson paint #76241C over soot-oak staves + weathered hazard band.
 */
function generateTntWoodTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const rng = createRng(612229);
  const albedo = createCanvas(s);
  const heightCanvas = createCanvas(s);
  const rough = createCanvas(s);

  const aCtx = albedo.getContext('2d')!;
  const hCtx = heightCanvas.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;

  aCtx.fillStyle = '#74241b';
  aCtx.fillRect(0, 0, s, s);
  hCtx.fillStyle = 'rgb(148,148,148)';
  hCtx.fillRect(0, 0, s, s);
  rCtx.fillStyle = 'rgb(224,224,224)';
  rCtx.fillRect(0, 0, s, s);

  const staves = 8;
  const sw = s / staves;
  for (let i = 0; i < staves; i++) {
    const x0 = i * sw;
    const tone = (rng() - 0.5) * 18;
    aCtx.fillStyle = `rgb(${clamp255(116 + tone)},${clamp255(36 + tone * 0.35)},${clamp255(27 + tone * 0.3)})`;
    aCtx.fillRect(x0 + 2, 0, sw - 4, s);

    // Soft chipped paint areas showing aged oak underneath
    for (let c = 0; c < 3; c++) {
      const cx = x0 + 8 + rng() * (sw - 16);
      const cy = rng() * s;
      const rad = 10 + rng() * 18;
      const g = aCtx.createRadialGradient(cx, cy, 2, cx, cy, rad);
      g.addColorStop(0, 'rgba(66, 46, 31, 0.85)');
      g.addColorStop(1, 'rgba(66, 46, 31, 0)');
      aCtx.fillStyle = g;
      aCtx.beginPath();
      aCtx.arc(cx, cy, rad, 0, Math.PI * 2);
      aCtx.fill();
    }

    // Soft beveled stave seam
    const seamG = aCtx.createLinearGradient(x0 - 4, 0, x0 + 4, 0);
    seamG.addColorStop(0, 'rgba(26, 16, 12, 0)');
    seamG.addColorStop(0.5, 'rgba(26, 16, 12, 0.72)');
    seamG.addColorStop(1, 'rgba(26, 16, 12, 0)');
    aCtx.fillStyle = seamG;
    aCtx.fillRect(x0 - 4, 0, 8, s);

    hCtx.fillStyle = 'rgb(62,62,62)';
    hCtx.fillRect(x0 - 2, 0, 4, s);
  }

  // Aged parchment-ochre hazard band with diagonal charcoal stripes (zero prose text)
  const bandY = s * 0.39;
  const bandH = s * 0.22;
  aCtx.fillStyle = 'rgba(182, 152, 104, 0.74)';
  aCtx.fillRect(0, bandY, s, bandH);

  aCtx.fillStyle = 'rgba(32, 22, 18, 0.78)';
  aCtx.fillRect(0, bandY, s, 5);
  aCtx.fillRect(0, bandY + bandH - 5, s, 5);
  for (let x = -s; x < s * 2; x += 64) {
    aCtx.beginPath();
    aCtx.moveTo(x, bandY + 5);
    aCtx.lineTo(x + 22, bandY + 5);
    aCtx.lineTo(x - 10, bandY + bandH - 5);
    aCtx.lineTo(x - 32, bandY + bandH - 5);
    aCtx.closePath();
    aCtx.fill();
  }

  // Heavy soot weathering washes
  for (let i = 0; i < 16; i++) {
    const cx = rng() * s;
    const cy = rng() * s;
    const rad = 32 + rng() * 60;
    drawWrapped(s, (ox, oy) => {
      const g = aCtx.createRadialGradient(cx + ox, cy + oy, 4, cx + ox, cy + oy, rad);
      g.addColorStop(0, 'rgba(24, 17, 14, 0.45)');
      g.addColorStop(1, 'rgba(24, 17, 14, 0)');
      aCtx.fillStyle = g;
      aCtx.beginPath();
      aCtx.arc(cx + ox, cy + oy, rad, 0, Math.PI * 2);
      aCtx.fill();
    });
  }

  const normal = buildNormalCanvasFromHeightField(extractHeightField(heightCanvas), s, 1.6, 2);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
  };
}

/**
 * 7. Coarse Woven Burlap / Hemp (`burlap`)
 * Soft natural weave for mystery sack & dynamite hemp lashings. Roughness 0.90–0.96.
 */
function generateBurlapTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const albedo = createCanvas(s);
  const rough = createCanvas(s);
  const height = new Float32Array(s * s);

  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const aImg = aCtx.createImageData(s, s);
  const rImg = rCtx.createImageData(s, s);
  const aData = aImg.data;
  const rData = rImg.data;

  const grime = createPeriodicField(5, 701);

  for (let y = 0; y < s; y++) {
    const v = y / s;
    const wy = Math.sin(v * 32 * Math.PI * 2);
    for (let x = 0; x < s; x++) {
      const u = x / s;
      const wx = Math.sin(u * 32 * Math.PI * 2);
      const weave = (wx * wy) * 0.5 + 0.5;
      const g = grime(u, v);

      const h = clamp01(0.45 + weave * 0.35 + (g - 0.5) * 0.15);
      height[y * s + x] = h;

      const grimeDark = 0.78 + (1 - g) * 0.24;
      const idx = (y * s + x) * 4;
      aData[idx] = clamp255((98 + weave * 26) * grimeDark);
      aData[idx + 1] = clamp255((80 + weave * 22) * grimeDark);
      aData[idx + 2] = clamp255((57 + weave * 16) * grimeDark);
      aData[idx + 3] = 255;

      const rv = clamp255((0.92 + (1 - weave) * 0.04) * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const normal = buildNormalCanvasFromHeightField(height, s, 1.5, 1);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
  };
}

/**
 * 8. Braided Steel Winch Cable (`cable`)
 * Continuous twisted helical wire strands with dark greased valleys.
 */
function generateCableTextures(anisotropy: number): PbrTextureSet {
  const s = TEX_SIZE;
  const albedo = createCanvas(s);
  const rough = createCanvas(s);
  const height = new Float32Array(s * s);

  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const aImg = aCtx.createImageData(s, s);
  const rImg = rCtx.createImageData(s, s);
  const aData = aImg.data;
  const rData = rImg.data;

  for (let y = 0; y < s; y++) {
    const v = y / s;
    for (let x = 0; x < s; x++) {
      const u = x / s;
      // Smooth helical 6-strand steel wire profile
      const strand = Math.sin((u * 6 - v * 6) * Math.PI * 2) * 0.5 + 0.5;
      const micro = Math.sin((u * 24 + v * 12) * Math.PI * 2) * 0.5 + 0.5;
      const h = clamp01(Math.pow(strand, 0.7) * 0.82 + micro * 0.14);
      height[y * s + x] = h;

      const idx = (y * s + x) * 4;
      aData[idx] = clamp255(36 + h * 76);
      aData[idx + 1] = clamp255(40 + h * 80);
      aData[idx + 2] = clamp255(46 + h * 86);
      aData[idx + 3] = 255;

      const rv = clamp255((0.72 - h * 0.28) * 255);
      rData[idx] = rv;
      rData[idx + 1] = rv;
      rData[idx + 2] = rv;
      rData[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const normal = buildNormalCanvasFromHeightField(height, s, 2.2, 1);

  return {
    map: finalizeCanvasTexture(albedo, true, anisotropy),
    normalMap: finalizeCanvasTexture(normal, false, anisotropy),
    roughnessMap: finalizeCanvasTexture(rough, false, anisotropy),
  };
}

/**
 * Generates a delicate diagonal 4-point crystal glint sprite (no horizontal line artifact,
 * no giant cheap neon orb — strictly a pinpoint specular twinkle).
 */
export function createDiamondGlintTexture(): THREE.Texture {
  if (!hasDomCanvas()) {
    return createFallbackDataTexture(217, 240, 255, 255, true);
  }
  const s = 128;
  const c = createCanvas(s);
  const ctx = c.getContext('2d')!;
  const half = s / 2;

  ctx.clearRect(0, 0, s, s);

  const core = ctx.createRadialGradient(half, half, 0, half, half, 14);
  core.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
  core.addColorStop(0.4, 'rgba(195, 234, 255, 0.42)');
  core.addColorStop(1, 'rgba(140, 200, 255, 0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, s, s);

  // Tapered diamond-shaped diagonal rays (45°/135° so they never read like horizontal scanlines)
  const drawTaperedRay = (angle: number, len: number, thick: number, alpha: number) => {
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-len, 0);
    ctx.lineTo(0, -thick);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, thick);
    ctx.closePath();
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, len);
    g.addColorStop(0, `rgba(245, 252, 255, ${alpha})`);
    g.addColorStop(0.5, `rgba(190, 232, 255, ${alpha * 0.45})`);
    g.addColorStop(1, 'rgba(160, 215, 255, 0)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
  };

  drawTaperedRay(Math.PI * 0.25, 36, 2.8, 0.78);
  drawTaperedRay(-Math.PI * 0.25, 36, 2.8, 0.78);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a warm kerosene lantern wick flame sprite (teardrop incandescent core).
 */
export function createLanternFlameTexture(): THREE.Texture {
  if (!hasDomCanvas()) {
    return createFallbackDataTexture(255, 174, 82, 255, true);
  }
  const s = 128;
  const c = createCanvas(s);
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, s, s);

  const halo = ctx.createRadialGradient(64, 72, 4, 64, 68, 50);
  halo.addColorStop(0, 'rgba(255, 232, 178, 0.90)');
  halo.addColorStop(0.32, 'rgba(255, 174, 82, 0.52)');
  halo.addColorStop(0.68, 'rgba(214, 102, 28, 0.14)');
  halo.addColorStop(1, 'rgba(214, 102, 28, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, s, s);

  ctx.beginPath();
  ctx.moveTo(64, 24);
  ctx.bezierCurveTo(80, 52, 82, 84, 64, 94);
  ctx.bezierCurveTo(46, 84, 48, 52, 64, 24);
  ctx.closePath();
  const flameGrad = ctx.createLinearGradient(64, 24, 64, 96);
  flameGrad.addColorStop(0, 'rgba(255, 210, 124, 0.95)');
  flameGrad.addColorStop(0.45, 'rgba(255, 247, 224, 1.0)');
  flameGrad.addColorStop(0.85, 'rgba(255, 178, 86, 0.95)');
  flameGrad.addColorStop(1, 'rgba(130, 165, 230, 0.52)');
  ctx.fillStyle = flameGrad;
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFallbackDataTexture(
  r: number,
  g: number,
  b: number,
  a: number,
  isColor: boolean,
): THREE.DataTexture {
  const data = new Uint8Array([r, g, b, a, r, g, b, a, r, g, b, a, r, g, b, a]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFallbackTextureSet(kind: PbrTextureKind): PbrTextureSet {
  const colors: Record<PbrTextureKind, [number, number, number, number, number?]> = {
    shale: [46, 51, 59, 232],
    oak: [74, 54, 38, 228],
    iron: [56, 59, 64, 165, 200],
    gold: [200, 147, 46, 84, 230],
    brass: [158, 123, 58, 92, 217],
    tnt_wood: [116, 36, 27, 224],
    burlap: [108, 89, 64, 238],
    cable: [92, 99, 108, 148],
  };
  const [r, g, b, rough, metal] = colors[kind];
  return {
    map: createFallbackDataTexture(r, g, b, 255, true),
    normalMap: createFallbackDataTexture(128, 128, 255, 255, false),
    roughnessMap: createFallbackDataTexture(rough, rough, rough, 255, false),
    ...(metal !== undefined
      ? { metalnessMap: createFallbackDataTexture(metal, metal, metal, 255, false) }
      : {}),
  };
}

/**
 * Caches and owns all procedural PBR texture sets for a `PbrAssetFactory` instance.
 * Calling `dispose()` cleanly releases every underlying GPU texture.
 */
export class ProceduralTextureCache {
  private readonly sets = new Map<PbrTextureKind, PbrTextureSet>();
  private readonly extraTextures: THREE.Texture[] = [];
  private readonly anisotropy: number;

  public constructor(anisotropy = 4) {
    this.anisotropy = Math.max(1, Math.min(8, anisotropy));
  }

  public get(kind: PbrTextureKind): PbrTextureSet {
    const existing = this.sets.get(kind);
    if (existing) {
      return existing;
    }

    const created = this.buildSet(kind);
    this.sets.set(kind, created);
    return created;
  }

  public registerExtra(texture: THREE.Texture): THREE.Texture {
    this.extraTextures.push(texture);
    return texture;
  }

  public dispose(): void {
    for (const set of this.sets.values()) {
      set.map.dispose();
      set.normalMap.dispose();
      set.roughnessMap.dispose();
      set.metalnessMap?.dispose();
    }
    this.sets.clear();

    for (const tex of this.extraTextures) {
      tex.dispose();
    }
    this.extraTextures.length = 0;
  }

  private buildSet(kind: PbrTextureKind): PbrTextureSet {
    if (!hasDomCanvas()) {
      return createFallbackTextureSet(kind);
    }

    switch (kind) {
      case 'shale':
        return generateShaleTextures(this.anisotropy);
      case 'oak':
        return generateOakTextures(this.anisotropy);
      case 'iron':
        return generateIronTextures(this.anisotropy);
      case 'gold':
        return generateGoldTextures(this.anisotropy);
      case 'brass':
        return generateBrassTextures(this.anisotropy);
      case 'tnt_wood':
        return generateTntWoodTextures(this.anisotropy);
      case 'burlap':
        return generateBurlapTextures(this.anisotropy);
      case 'cable':
        return generateCableTextures(this.anisotropy);
    }
  }
}
