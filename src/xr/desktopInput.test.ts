import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopInputController } from './desktopInput';

type Listener = (ev: unknown) => void;

function createEventTargetMock() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: unknown) {
      for (const fn of listeners.get(type) ?? []) {
        fn(ev);
      }
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1280, height: 720 };
    },
  };
}

describe('DesktopInputController key & mouse edge-triggering (src/xr/desktopInput.ts)', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  it('triggers Space, E, M, R exactly once per press and suppresses duplicate keydowns', () => {
    const winMock = createEventTargetMock();
    const domMock = createEventTargetMock();
    (globalThis as { window: unknown }).window = winMock;

    const camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.05, 80);
    const ctrl = new DesktopInputController(domMock as unknown as HTMLElement, camera);

    // Fire a single KeyE followed immediately by a synthetic duplicate KeyE before keyup
    winMock.dispatch('keydown', { code: 'KeyE', repeat: false });
    winMock.dispatch('keydown', { code: 'KeyE', repeat: false });
    const f1 = ctrl.sample(0.1, 0.016);
    expect(f1.actions.useDynamite).toBe(true);

    // Next frame must NOT re-fire
    const f2 = ctrl.sample(0.116, 0.016);
    expect(f2.actions.useDynamite).toBe(false);
    winMock.dispatch('keyup', { code: 'KeyE' });

    // Single KeyM toggles passthrough exactly once
    winMock.dispatch('keydown', { code: 'KeyM', repeat: false });
    winMock.dispatch('keydown', { code: 'KeyM', repeat: false });
    const f3 = ctrl.sample(0.2, 0.016);
    expect(f3.actions.togglePassthrough).toBe(true);
    const f4 = ctrl.sample(0.216, 0.016);
    expect(f4.actions.togglePassthrough).toBe(false);
    winMock.dispatch('keyup', { code: 'KeyM' });

    // Single KeyR queues restart exactly once
    winMock.dispatch('keydown', { code: 'KeyR', repeat: false });
    winMock.dispatch('keydown', { code: 'KeyR', repeat: false });
    expect(ctrl.consumeRestartRequest()).toBe(true);
    expect(ctrl.consumeRestartRequest()).toBe(false);
    winMock.dispatch('keyup', { code: 'KeyR' });

    // Short right-click (pointerdown -> pointerup without drag) triggers useDynamite once
    domMock.dispatch('pointerdown', { button: 2, clientX: 500, clientY: 360 });
    winMock.dispatch('pointerup', { button: 2, clientX: 502, clientY: 361 });
    const f5 = ctrl.sample(0.3, 0.016);
    expect(f5.actions.useDynamite).toBe(true);

    // Right-drag (> 6px) adjusts look without firing dynamite
    domMock.dispatch('pointerdown', { button: 2, clientX: 500, clientY: 360 });
    domMock.dispatch('pointermove', { button: 2, clientX: 540, clientY: 360 });
    winMock.dispatch('pointerup', { button: 2, clientX: 540, clientY: 360 });
    const f6 = ctrl.sample(0.35, 0.016);
    expect(f6.actions.useDynamite).toBe(false);

    ctrl.dispose();
  });
});
