# Gold Miner VR — Game Design Document (SSOT)

## 1. Core Pillar & Target Platform
- **Platform**: Meta Quest 3S via WebXR (Three.js + TypeScript), with desktop browser simulator for dev/testing.
- **Core Concept**: First-person 3D VR *Gold Miner* combining **classic auto-swinging pendulum grapple physics** with **Scheme A (60° player-facing open-pit stepped mine wall embedded inside a deep 3D mine pit)**.
- **Design Invariants**:
  - **Zero text tutorials** — pure physical & visual intuition from second 1.
  - **Zero puzzles** — immediate aim-timing, risk-reward, and weight-vs-time tension.
  - **Infinite escalating underground levels** — increasing depth, richer veins, tighter targets, denser hazards.

## 2. Minimalist Two-Button Control Spec
| Input | Quest 3S WebXR | Desktop Simulator | Action |
|---|---|---|---|
| **Primary (Right Trigger)** | Right controller trigger | `Left-Click` or `Space` | Fire / release swinging grapple hook |
| **Left Hand Pose** | Left controller 6-DoF | Mouse aim | Carry & aim warm kerosene miner's lantern to reveal metallic glints in dark rock |
| **Secondary (Left Trigger)** | Left controller trigger | `Right-Click` or `E` | **While reeling an ore**: slide dynamite down the steel cable to shatter latched target.<br>**While hook is empty/swinging**: throw dynamite to blast blocking rocks or detonate TNT. |
| **VR / MR Toggle** | Dedicated button / diegetic switch | `M` key | Instant switch between full opaque VR cavern and Quest 3S MR passthrough (`immersive-ar`) |

## 3. Zero-Text Diegetic Interface
- **Wooden Scoreboard Sign** (mounted near the front rail): displays **only 3 numeric groups**, zero prose labels:
  1. `currentMoney / targetMoney` (e.g., `420 / 650`)
  2. `timeRemainingSec` (countdown, e.g., `42`)
  3. `level` (underground floor depth, e.g., `3`)
- **Inter-Level Supply Station (`phase: 'shop'`)**:
  - A **3D mine-rail supply cart** rolls beside the elevator platform carrying physical props with numeric price tags (`dynamite`, `turbo_winch`, `diamond_polish`, `magnet_coil`).
  - Reach/trigger an item directly on the cart to purchase it.
  - Strike or ring the physical **brass bell** to lock in purchases and descend to the next floor (`level_transition` -> `playing`).

## 4. Gameplay Loop & Entity Roster
- **Phases** (`GamePhase`): `title` -> `playing` -> `shop` -> `level_transition` -> `playing` ... (or `game_over` if `money < targetMoney` when timer hits `0`).
- **Hook FSM** (`HookState`): `swinging` -> `extending` -> `retracting` (or `blasting` when cable-dynamite detonates a latched ore) -> `swinging`.
- **Mineable & Hazard Roster** (`OreType`):
  - `gold_small`, `gold_medium`, `gold_large`: primary reliable income; heavier = slower winch speed.
  - `diamond`: tiny target, fast reel, very high payout (amplified by `diamond_polish`).
  - `rock_small`, `rock_large`: heavy low-value obstacles; prime targets for cable-slide or thrown dynamite.
  - `tnt`: volatile barrel; hooking or hitting with dynamite triggers chain explosion clearing nearby ores/rocks.
  - `mole`: horizontally patrolling underground critter along `u`; small fast target (may carry bonus value).
  - `mystery_bag`: variable weight & random reward (bonus gold, dynamite, or temporary strength burst).
- **Shop Upgrades** (`ShopItemId`):
  - `dynamite`: +1 consumable stick (persists across levels).
  - `turbo_winch`: faster heavy-ore retraction for the upcoming level.
  - `diamond_polish`: increased diamond value for the upcoming level.
  - `magnet_coil`: wider latch tolerance on metallic ores for the upcoming level.
