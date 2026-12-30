import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ALL_ORE_TYPES, ALL_SHOP_ITEM_IDS, PIVOT_POS } from '../types';
import { PbrAssetFactory } from './PbrAssetFactory';
import { createCleavedPolyhedron, createSteppedMineWallGeometry } from './geometry';

function countSceneMeshesAndTriangles(root: THREE.Object3D): { meshes: number; triangles: number } {
  let meshes = 0;
  let triangles = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      meshes++;
      const geo = obj.geometry;
      if (geo.index) {
        triangles += geo.index.count / 3;
      } else {
        const pos = geo.getAttribute('position');
        if (pos) triangles += pos.count / 3;
      }
    }
  });
  return { meshes, triangles };
}

describe('Phase 1A PbrAssetFactory & Cleavage Geometry', () => {
  it('generates planar-cleaved polyhedron with baked vertex AO and flat facets', () => {
    const geom = createCleavedPolyhedron({
      halfExtents: [0.3, 0.25, 0.22],
      cutCount: 14,
      seed: 42,
    });
    const pos = geom.getAttribute('position');
    const col = geom.getAttribute('color');
    const norm = geom.getAttribute('normal');
    const uv = geom.getAttribute('uv');

    expect(pos.count).toBeGreaterThanOrEqual(24);
    expect(pos.count % 3).toBe(0);
    expect(col).toBeDefined();
    expect(col.count).toBe(pos.count);
    expect(norm.count).toBe(pos.count);
    expect(uv.count).toBe(pos.count);
    geom.dispose();
  });

  it('builds 60-degree stepped mine wall with vertex AO under Quest 3S triangle budget', () => {
    const wall = createSteppedMineWallGeometry();
    const pos = wall.getAttribute('position');
    const col = wall.getAttribute('color');
    expect(pos.count / 3).toBeGreaterThan(500);
    expect(pos.count / 3).toBeLessThan(20000);
    expect(col).toBeDefined();
    wall.dispose();
  });

  it('implements full IAssetFactory contract across all OreTypes, ShopItems, and hero rigs', () => {
    const factory = new PbrAssetFactory();
    expect(factory.style).toBe('pbr');

    const root = new THREE.Group();

    const env = factory.createMineEnvironment();
    root.add(env.root);
    env.setPassthroughMode(true);
    env.setPassthroughMode(false);

    root.add(factory.createElevatorCage());

    for (let i = 0; i < ALL_ORE_TYPES.length; i++) {
      const ore = factory.createOre(ALL_ORE_TYPES[i], i + 10);
      expect(ore.children.length).toBeGreaterThan(0);
      root.add(ore);
    }

    const claw = factory.createHookClaw();
    claw.setOpenAmount(0);
    claw.setOpenAmount(1);
    root.add(claw.root);

    const cable = factory.createCable();
    cable.updateEndpoints(PIVOT_POS, { x: 0.4, y: 0.1, z: -3.8 });
    root.add(cable.root);

    const lantern = factory.createLantern();
    expect(lantern.light).toBeInstanceOf(THREE.PointLight);
    lantern.setIntensity(1.1);
    root.add(lantern.root);

    root.add(factory.createDynamite());

    const scoreboard = factory.createScoreboardSign();
    scoreboard.updateDigits({ money: 500, targetMoney: 650, timeRemainingSec: 30, level: 2 });
    root.add(scoreboard.root);

    const cart = factory.createSupplyCart();
    for (const itemId of ALL_SHOP_ITEM_IDS) {
      expect(cart.itemSlots[itemId]).toBeDefined();
      cart.itemSlots[itemId].add(factory.createShopItemProp(itemId));
    }
    root.add(cart.root);

    const bell = factory.createBrassBell();
    bell.triggerRing();
    root.add(bell.root);

    const stats = countSceneMeshesAndTriangles(root);
    expect(stats.meshes).toBeLessThanOrEqual(80);
    expect(stats.triangles).toBeLessThanOrEqual(100000);

    // Clean disposal should succeed without throwing
    expect(() => factory.dispose()).not.toThrow();
  });
});
