/**
 * src/core — Pure game simulation, classic pendulum physics, level generation, and shop economy.
 *
 * Ownership: Phase 1B (core loop & physics) / Phase 2B (levels, hazards, shop economy).
 * Hard rule: Zero DOM / WebGL / WebXR dependencies — must stay 100% unit-testable in Vitest.
 */
export type {
  GamePhase,
  GameSnapshot,
  HookSnapshot,
  HookState,
  LevelConfig,
  OreEntity,
  OreType,
  ShopItemId,
} from '../types';
