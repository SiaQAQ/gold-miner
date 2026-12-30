# Gold Miner VR — Milestone Board (SSOT)

Status Legend: `[x]` Done · `[ ]` Pending / Ready to Dispatch
Current Status: **门禁 1：老板 Quest 3S 真机验收中**（Phase 1A + Phase 1B 已合入 `main`，已上线灰盒 / PBR 一键试装切换）

## Phase 0 — Foundation, Contracts & Pages CI/CD (`main`)
- [x] Initialize Vite + TypeScript (strict) + Three.js + Vitest dual-entry project (`index.html`, `lookdev.html`)
- [x] Establish directory ownership isolation (`docs/`, `src/types/`, `src/art/`, `src/core/`, `src/xr/`, `src/scene/`, `src/audio/`, `public/assets/`)
- [x] Lock shared contracts in `src/types/` (`coords.ts`, `game.ts`, `assets.ts`, `events.ts`, `input.ts`)
- [x] Verify coordinate math & event bus with Vitest unit tests
- [x] Write concise executable SSOT docs (`GDD.md`, `ART_BIBLE.md`, `TECH_SPEC.md`, `BOARD.md`)
- [x] Configure `.github/workflows/deploy.yml` and deploy dual-entry scaffold to GitHub Pages

## Phase 1 — Parallel Track Delivery & Integration (`main` · 门禁 1：老板 Quest 3S 真机验收中)
- [x] **Phase 1A · Art Look-Dev (`feat/art-lookdev` @ `1e147f4` → merged into `main`)** — Owns `src/art/` & `src/lookdev.ts`
  - Build BG3 Underdark/Grymforge painterly PBR material library & lightweight cavern PMREM
  - Showcase hero ores (`gold_large`, `diamond`, `rock_large`, `tnt`), kerosene lantern, and iron grapple claw in `lookdev.html`
  - Verify Quest 3S DrawCall / Triangle / Roughness redlines (`docs/ART_BIBLE.md`)
- [x] **Phase 1B · Core Gameplay & Playable Greybox (`feat/core-greybox` @ `cb03fb3` → merged into `main`)** — Owns `src/core/`, `src/xr/`, `src/scene/`, `src/main.ts`
  - Implement pure pendulum grapple physics, collision, reeling drag, and cable-slide/throw dynamite in `src/core/` with Vitest coverage
  - Implement `GreyboxAssetFactory` (`IAssetFactory`) + desktop mouse/keyboard simulator + WebXR entry
  - Deliver end-to-end playable greybox loop in `index.html`
- [x] **Phase 1M · Dual-Track Merge & PBR Trial Switch (`main`)**
  - Zero-conflict merge of `feat/art-lookdev` and `feat/core-greybox` into `main`
  - Wire `?art=pbr` / `?art=greybox` URL toggle and top-bar one-click switch (auto-hidden in VR) with dark-cavern PMREM & anti-overexposure lighting
  - Unblock Pages CI (`cancel-in-progress: true`) and deploy for Gate 1 Quest 3S on-device acceptance

## Phase 2 — Full Production Content & Audio
- [ ] **Phase 2A · Full PBR Asset Factory (`feat/art-pbr-full`)** — Owns `src/art/`
  - Complete `PbrAssetFactory implements IAssetFactory` (all 9 `OreType`s, elevator cage, 3-number wooden scoreboard, rail supply cart + 4 shop props, brass bell, cavern & MR passthrough shell)
- [ ] **Phase 2B · Levels, Shop & PBR Swap (`feat/scene-integration`)** — Owns `src/core/`, `src/scene/`
  - Infinite level generator, patrolling moles, TNT chain blasts, mystery bags, diegetic rail-cart shop & brass bell transition
  - Zero-cost dependency swap from `GreyboxAssetFactory` to `PbrAssetFactory`
- [ ] **Phase 2C · Web Audio & Haptics (`feat/audio-haptics`)** — Owns `src/audio/`
  - Procedural Web Audio synthesizer + Quest 3S haptic pulses subscribing to `TypedEventBus` (`GameEvent`)

## Phase 3 — Quest 3S XR & MR Passthrough Polish
- [ ] **Phase 3B · WebXR Tuning (`feat/xr-polish`)** — Owns `src/xr/`, `src/scene/`
  - Quest 3S ergonomics (eye height calibration, lantern wrist angle, throw velocity curve)
  - Seamless VR cavern <-> MR passthrough (`immersive-ar`) toggle

## Phase 4 — Performance Audit & Release
- [ ] Verify Quest 3S 72fps+ targets (`DrawCalls <= 80`, `Triangles <= 100,000`, Zero-GC render loop)
- [ ] Full regression pass across desktop & Quest 3S browser; tag v1.0 release on GitHub Pages
