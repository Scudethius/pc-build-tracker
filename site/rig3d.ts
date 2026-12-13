/// <reference types="vite/client" />
// Lazy "Your rig" 3D preview. site/preview3d.ts is built separately; we load it only when the hero scrolls
// into view, and only if it exists (import.meta.glob resolves to {} when the file is missing, so the build
// never breaks). Any failure leaves the 2D colour line-up fallback in place.
import type { Selection } from '../src/compat';

interface RigPreview { update(sel: Selection): void; destroy(): void }
interface PreviewModule { mountRigPreview(el: HTMLElement, sel: Selection, opts?: { reducedMotion?: boolean }): Promise<RigPreview> }

const loaders = import.meta.glob<PreviewModule>('./preview3d.ts');
const load = loaders['./preview3d.ts'] as (() => Promise<PreviewModule>) | undefined;

export type RigState = 'idle' | 'loading' | 'ready' | 'missing' | 'failed';
let state: RigState = load ? 'idle' : 'missing';
let inst: RigPreview | null = null;
let latest: Selection = {};
let frame = 0;
let onState: (s: RigState) => void = () => {};

export const rigState = () => state;

/** Watch `stage`; mount the 3D preview the first time it comes near the viewport. */
export function initRig(stage: HTMLElement, sel: Selection, cb: (s: RigState) => void) {
  latest = sel; onState = cb;
  cb(state);
  if (!load) return;
  const go = async () => {
    if (state !== 'idle') return;
    state = 'loading'; cb(state);
    try {
      const mod = await load();
      const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
      inst = await mod.mountRigPreview(stage, latest, { reducedMotion });
      state = 'ready';
      inst.update(latest);
    } catch (e) {
      console.warn('3D preview unavailable:', e);
      state = 'failed';
      try { inst?.destroy(); } catch { /* ignore */ }
      inst = null;
      stage.replaceChildren();
    }
    onState(state);
  };
  if (!('IntersectionObserver' in window)) { void go(); return; }
  const io = new IntersectionObserver(es => {
    if (es.some(e => e.isIntersecting)) { io.disconnect(); void go(); }
  }, { rootMargin: '200px' });
  io.observe(stage.closest('figure') ?? stage.parentElement ?? stage);
}

/** Show `sel` in the preview (coalesced to one update per frame). */
export function updateRig(sel: Selection) {
  latest = sel;
  if (!inst) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    try { inst?.update(latest); } catch (e) { console.warn('3D preview update failed:', e); }
  });
}
