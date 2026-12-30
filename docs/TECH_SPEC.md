# Gold Miner VR — Technical Specification (SSOT)

## 1. Stack & Multi-Entry Build
- **Runtime**: Three.js (ES2022) + WebXR Device API (`immersive-vr` & `immersive-ar`)
- **Language & Tooling**: TypeScript (`strict: true`), Vite (`base: './'`), Vitest (`environment: 'node'`)
- **Dual HTML Entries** (`vite.config.ts`):
  - `index.html` (`src/main.ts`) — Main WebXR & desktop game entry.
  - `lookdev.html` (`src/lookdev.ts`) — Standalone Art Look-Dev studio harness for Phase 1A / 2A.
- **Standard Commands**:
  - `npm run dev` — Local Vite dev server (`--host` enabled for LAN Quest testing)
  - `npm run typecheck` — Strict `tsc --noEmit`
  - `npm test` — Run all Vitest unit tests (`vitest run`)
  - `npm run build` — Dual-entry production build into `dist/`
  - `npm run preview` — Preview built `dist/` locally

## 2. Directory Ownership & Dependency Boundaries
Parallel feature conversations MUST respect folder ownership to avoid merge conflicts:

| Directory | Owner Phase(s) | Responsibility | Hard Dependency Rules |
|---|---|---|---|
| `docs/` | Phase 0 (Coordinator) | Project SSOT (`GDD`, `ART_BIBLE`, `TECH_SPEC`, `BOARD`) | Update via explicit milestone PRs only |
| `src/types/` | Phase 0 (Locked) | Shared TS contracts (`coords`, `game`, `assets`, `events`, `input`) | **Frozen after Phase 0**; type-only imports of `three` |
| `src/art/` | Phase 1A / 2A | Procedural PBR textures, PMREM, `PbrAssetFactory` | Implements `IAssetFactory`; never imports `src/core/` or `src/xr/` |
| `src/core/` | Phase 1B / 2B | Pendulum physics, collision, levels, shop economy | **Pure TS only** — zero DOM, zero Three.js runtime, zero WebXR; 100% Vitest-testable |
| `src/xr/` | Phase 1B / 3B | WebXR session, Quest 3S controllers, haptics, desktop simulator | Outputs `IInputFrame`; implements `IHapticActuator` |
| `src/scene/` | Phase 1B / 2B | Scene assembly, `GreyboxAssetFactory` -> `PbrAssetFactory` binding, render loop | Depends ONLY on `IAssetFactory`, `GameSnapshot`, `TypedEventBus`, `IInputFrame` |
| `src/audio/` | Phase 2C | Procedural Web Audio SFX & haptic choreography | Subscribes ONLY to `TypedEventBus` + `IHapticActuator` |
| `public/assets/` | Phase 2A / 2C | Static binary assets (if any) | Keep lightweight for fast Quest browser loads |

## 3. Locked Coordinate System Contract (`src/types/coords.ts`)
- **Units**: `1 unit = 1 meter`, Three.js right-handed space (`+X` right, `+Y` up, `-Z` forward).
- **Platform Anchors**:
  - Standing reference eye height: `PLAYER_EYE_HEIGHT = 1.6m` (at `x = 0, z = 0`)
  - Wooden platform deck: `DECK_Y = 0m`
  - Front safety guardrail: `FRONT_RAIL_Z = -0.55m`
  - Pendulum pivot: `PIVOT_POS = (0, 1.4, -4.6)`
- **60° Player-Facing Open-Pit Mine Wall Orthonormal Basis `{R, D, N}`** (`D × R = N`, `+normalOffset` protrudes toward player):
  - `R = (1, 0, 0)`
  - `D = (0, -sin(60°), +cos(60°))`
  - `N = (0, +cos(60°), +sin(60°))`
- **Playable Work Area (`WORK_AREA`)**: `u ∈ [-2.8, 2.8]`, `v ∈ [0.6, 4.0]` (eye distance `~4.08m`, center pitch `~32.4°`, vertical span `~45.1°`, sight-to-normal angle `~2.4°`).
- **Pure Transforms**:
  - `slopeToWorld(u, v, normalOffset = 0)` / zero-GC `slopeToWorldInto(u, v, normalOffset, out)`
  - `worldToSlope(pos)` (exact inverse)
  - `pendulumToSlope(angleRad, length)` (`u = sin(angleRad) * length`, `v = cos(angleRad) * length`)

## 4. Branching & CI/CD Strategy
- `main` is protected as the always-deployable trunk. Every push to `main` runs `.github/workflows/deploy.yml`:
  1. `npm ci`
  2. `npm run typecheck`
  3. `npm test`
  4. `npm run build`
  5. Deploy `dist/` to GitHub Pages via official `actions/deploy-pages`.
- **Feature Branches (One Track = One Branch)**:
  - Phase 1A (Art Look-Dev): `feat/art-lookdev`
  - Phase 1B (Core + Greybox): `feat/core-greybox`
  - Phase 2A (Full PBR Factory): `feat/art-pbr-full`
  - Phase 2B (Levels, Shop & Integration): `feat/scene-integration`
  - Phase 2C (Audio & Haptics): `feat/audio-haptics`
  - Phase 3/4 (Quest 3S XR & Perf Polish): `feat/xr-polish`
- Merge to `main` only when `typecheck`, `test`, and `build` pass with zero errors and no cross-directory ownership violations.
