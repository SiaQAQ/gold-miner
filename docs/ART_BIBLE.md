# Gold Miner VR — Art Bible & Performance Redlines (SSOT)

## 1. Visual Direction
- **Reference Anchor**: *Baldur's Gate 3* (Underdark / Grymforge) — gritty, hand-painted thick-brushstroke realistic PBR miner craft.
- **Hard Prohibitions (REJECT on Look-Dev Review)**:
  - **NO** Zelda-style low-poly flat cartoon color blocks.
  - **NO** glossy, waxed, over-smoothed "AI plastic" surfaces.
  - **NO** meaningless high-frequency fine-line procedural noise (every surface variation must read as physical strata, soot, tool marks, or patina).

## 2. Material Redlines (90 / 10 Roughness Split)
- **90% Environment — Matte High Roughness (`roughness: 0.80–0.95`)**:
  - Cleaved dark shale & slate rock walls (`metalness: 0.00–0.05`).
  - Soot-blackened, split-grain aged oak deck planks & support beams.
  - Oxidized matte cast iron hardware, winch housing, and elevator cage bars.
- **10% Visual Focal Points — Crisp Real Metal & Mineral Specular**:
  - Raw antique bronze-gold veins & nuggets (`#C8932E`, `metalness: 0.85–0.95`, `roughness: 0.22–0.38`) — grounded metallic luster, never neon yellow.
  - Faceted crystal diamonds with sharp specular catchlights under lantern sweep.
  - Brushed tarnished brass kerosene lantern body and inter-level brass bell.
- **Rock Geometry Rule**:
  - All rocks, shale outcrops, and boulders MUST use **planar cleaved fault fractures and angular silhouettes** — NEVER smooth spheres or blobby displaced ico-balls.

## 3. Lighting & Atmospheric Palette
- **Color Contrast**:
  - **Key Light (Warm)**: Left-hand kerosene lantern warm amber `#FFAE52`.
  - **Shadow & Cavern Fill (Cool)**: Deep cold slate `#1B2028` — shadows stay atmospheric and readable, NEVER dead pure black `#000000`.
- **Mandatory Techniques**:
  - Lightweight procedural cavern **PMREM environment map** (`THREE.PMREMGenerator`) so gold, iron, and gems carry believable dark-cavern reflections.
  - **Baked vertex AO** in rock crevices, timber joints, and mine-face pockets to ground forms without dynamic shadows.
- **Hard Rendering Prohibitions**:
  - **NO real-time shadow maps** (`renderer.shadowMap.enabled = false`).
  - **NO full-screen bloom or heavy post-processing passes** (use selective additive glow sprites / emissive flame cores instead).

## 4. Quest 3S Hardware Performance Budget (72fps+ Locked)
Target hardware: **Meta Quest 3S (Snapdragon XR2 Gen 2)** running stereo WebXR.

| Metric | Hard Ceiling (Per Eye) | Enforcement Notes |
|---|---|---|
| **Draw Calls** | `<= 80` | Merge static cavern geometry, share materials across `IAssetFactory`, use `InstancedMesh` where applicable. |
| **Triangles** | `<= 100,000` | Crisp angular silhouettes beat dense subdivision; budget rock walls ~25k, cage/rig ~15k, dynamic ores/props ~40k, VFX ~20k. |
| **Frame Allocation** | **Zero-GC** | Zero `new THREE.Vector3/Quaternion/Matrix4`, zero array/object churn, zero texture/geometry creation inside `setAnimationLoop`. |
| **Textures** | Procedural / Atlas <= `1024px` | Cache and reuse procedural canvas/data textures inside `PbrAssetFactory`; release cleanly in `dispose()`. |
