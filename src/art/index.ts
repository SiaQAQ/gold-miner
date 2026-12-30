/**
 * src/art — Art, procedural textures, PBR materials, PMREM lighting, and model factories.
 *
 * Ownership: Phase 1A (Look-Dev & hero materials) / Phase 2A (full PbrAssetFactory).
 * Contract: Implement `IAssetFactory` from `../types/assets` adhering to `docs/ART_BIBLE.md`.
 */
export type { IAssetFactory } from '../types';
export { PbrAssetFactory } from './PbrAssetFactory';
export {
  CAVERN_BG_HEX,
  CAVERN_FOG_HEX,
  LANTERN_AMBER_HEX,
  createCavernLighting,
  createCavernPMREM,
  type CavernEnvironmentResources,
  type CavernLightingRig,
} from './lighting';
export {
  ProceduralTextureCache,
  createDiamondGlintTexture,
  createLanternFlameTexture,
  type PbrTextureKind,
  type PbrTextureSet,
} from './textures';
export {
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
