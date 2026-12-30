/**
 * src/scene — Three.js scene assembly, IAssetFactory binding, and Zero-GC render loop.
 *
 * Ownership: Phase 1B (greybox scene wiring) / Phase 2B (PBR swap, VFX, diegetic shop & transitions).
 * Hard rule: Consume `IAssetFactory` via dependency injection; never import concrete PBR internals directly.
 */
export type { IAssetFactory, GameSnapshot } from '../types';

export { GreyboxAssetFactory } from './GreyboxAssetFactory';
export { VfxPool } from './vfxPool';
export {
  SceneController,
  type DebugInspectionAPI,
  type SceneControllerOptions,
} from './SceneController';
