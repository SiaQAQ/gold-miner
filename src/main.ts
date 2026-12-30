import type { IAssetFactory } from './types';
import { GreyboxAssetFactory, SceneController, type DebugInspectionAPI } from './scene';
import { detectWebXRSupport } from './xr';

declare global {
  interface Window {
    __GOLD_MINER__?: DebugInspectionAPI;
  }
}

let toastTimer: number | undefined;

function showToast(message: string): void {
  const el = document.getElementById('xr-toast');
  if (!el) {
    return;
  }
  el.textContent = message;
  el.classList.add('visible');
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    el.classList.remove('visible');
  }, 2800);
}

function bootstrap(): void {
  const container = document.getElementById('app');
  if (!container) {
    return;
  }

  const topBar = document.getElementById('top-bar');
  const btnVR = document.getElementById('btn-enter-vr') as HTMLButtonElement | null;
  const btnMR = document.getElementById('btn-enter-mr') as HTMLButtonElement | null;

  // Single-line IAssetFactory injection point (Phase 2B swaps GreyboxAssetFactory -> PbrAssetFactory)
  const factory: IAssetFactory = new GreyboxAssetFactory();

  let controller: SceneController;
  try {
    controller = new SceneController({
      container,
      factory,
      onXRModeChange: (mode, message) => {
        if (topBar) {
          topBar.classList.toggle('hidden', mode !== 'none');
        }
        if (message) {
          showToast(message);
        }
      },
      onStatusMessage: (msg) => showToast(msg),
    });
  } catch {
    showToast('WebGL unavailable');
    return;
  }

  controller.start();
  window.__GOLD_MINER__ = controller.getDebugAPI();

  let xrSupport = {
    hasNavigatorXR: false,
    immersiveVR: false,
    immersiveAR: false,
  };

  void detectWebXRSupport().then((status) => {
    xrSupport = status;
  });

  btnVR?.addEventListener('click', () => {
    if (!xrSupport.hasNavigatorXR || !xrSupport.immersiveVR) {
      showToast('WebXR VR unavailable here — use Quest 3S browser');
      return;
    }
    void controller.enterVR();
  });

  btnMR?.addEventListener('click', () => {
    if (xrSupport.hasNavigatorXR && (xrSupport.immersiveAR || xrSupport.immersiveVR)) {
      void controller.enterMR();
      return;
    }
    // On desktop browsers without WebXR MR, gracefully preview MR backdrop toggle
    const next = !controller.engine.getSnapshot().passthroughMode;
    controller.engine.setPassthroughMode(next);
    showToast(next ? 'MR Preview ON (M)' : 'VR Cavern ON (M)');
  });
}

bootstrap();
