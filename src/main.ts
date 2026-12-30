import type { AssetFactoryStyle, IAssetFactory } from './types';
import { PbrAssetFactory } from './art';
import { GreyboxAssetFactory, SceneController, type DebugInspectionAPI } from './scene';
import { detectWebXRSupport } from './xr';

declare global {
  interface Window {
    __GOLD_MINER__?: DebugInspectionAPI;
  }
}

// Default to 'greybox' (DC = 80 <= 80); Stage 1 PBR measures ~89 DC prior to Phase 2B InstancedMesh batching
const DEFAULT_ART_STYLE: AssetFactoryStyle = 'greybox';

let toastTimer: number | undefined;

function resolveArtStyle(search: string): AssetFactoryStyle {
  const param = new URLSearchParams(search).get('art')?.trim().toLowerCase();
  if (param === 'pbr') {
    return 'pbr';
  }
  if (param === 'greybox') {
    return 'greybox';
  }
  return DEFAULT_ART_STYLE;
}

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
  const btnArt = document.getElementById('btn-toggle-art') as HTMLButtonElement | null;

  const artStyle = resolveArtStyle(window.location.search);
  if (btnArt) {
    btnArt.textContent = artStyle === 'pbr' ? 'Art: PBR' : 'Art: Greybox';
  }

  // Single-line IAssetFactory injection point switching between PbrAssetFactory and GreyboxAssetFactory
  const factory: IAssetFactory =
    artStyle === 'pbr' ? new PbrAssetFactory() : new GreyboxAssetFactory();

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

  btnArt?.addEventListener('click', () => {
    const nextStyle: AssetFactoryStyle = artStyle === 'pbr' ? 'greybox' : 'pbr';
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('art', nextStyle);
    window.location.assign(nextUrl.toString());
  });
}

bootstrap();
