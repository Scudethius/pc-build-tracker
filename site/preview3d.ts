// Interactive 3D preview of the finished PC. This file is small and three.js-free: it draws the frame,
// the controls and a skeleton, then lazy-loads ./preview3d/engine (three.js) on first mount.
import type { Selection } from '../src/compat';
import { keySize, layoutFor, PART_LABEL, partOf, type PartKey } from './preview3d/spec';
import type { Engine, RgbMode } from './preview3d/engine';

export interface RigPreview { update(sel: Selection): void; destroy(): void }

const CSS = `
.rig3d { position: relative; height: 100%; background: var(--surface, #191B20); border: 1px solid var(--line, #2A2D35); border-radius: var(--r-surface, 14px); overflow: hidden; color: var(--ink, #ECEDF1); isolation: isolate; }
.rig3d-stage { position: relative; height: var(--rig-h, clamp(360px, 60svh, 620px)); overflow: hidden;
  background: radial-gradient(90% 75% at 50% 42%, #272A34 0%, #1C1E25 45%, #141519 100%); }
.rig3d-stage > canvas { position: absolute; inset: 0; display: block; width: 100%; height: 100%; outline: none; touch-action: none; }
.rig3d-stage > canvas:focus-visible { box-shadow: inset 0 0 0 2px var(--accent, #A796FF); }
.rig3d-note { position: absolute; left: 16px; top: 14px; z-index: 2; max-width: calc(100% - 32px); font-size: 12px; line-height: 1.35; color: var(--ink-3, #8A8F9B); pointer-events: none; }
.rig3d-labels { position: absolute; inset: 0; z-index: 1; pointer-events: none; overflow: hidden; }
.rig3d-tag { position: absolute; left: 0; top: 0; visibility: hidden; display: flex; align-items: baseline; gap: 6px; max-width: 240px;
  padding: 4px 8px; border-radius: 8px; background: rgba(25, 27, 32, .88); border: 1px solid var(--line, #2A2D35);
  font-size: 12px; line-height: 1.3; white-space: nowrap; }
.rig3d-leaders { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.rig3d-leaders polyline { fill: none; stroke: rgba(236, 237, 241, .28); stroke-width: 1; }
.rig3d-leaders circle { fill: var(--ink, #ECEDF1); stroke: rgba(236, 237, 241, .2); stroke-width: 3; }
.rig3d-tag b { font-weight: 600; color: var(--ink, #ECEDF1); }
.rig3d-tag span { color: var(--ink-2, #AEB2BD); overflow: hidden; text-overflow: ellipsis; }
.rig3d-tag.is-ghost { border-style: dashed; border-color: var(--line-2, #3A3E49); background: rgba(18, 19, 23, .8); }
.rig3d-labels.is-narrow .rig3d-tag:not(.is-ghost) span { display: none; }
.rig3d-tag.is-ghost span { color: var(--ink-3, #8A8F9B); }
@media (max-width: 520px) { .rig3d-dim { display: none; } }
.rig3d-dim { position: absolute; left: 0; top: 0; visibility: hidden; translate: -50% -50%; padding: 1px 6px; border-radius: 4px; background: rgba(18, 19, 23, .8);
  color: var(--ink-3, #8A8F9B); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rig3d-info { position: absolute; left: 12px; top: 12px; z-index: 4; width: min(320px, calc(100% - 24px)); display: grid; grid-template-columns: 1fr auto; gap: 2px 8px;
  padding: 12px 8px 12px 14px; border-radius: 14px; background: rgba(34, 37, 44, .96); border: 1px solid var(--line, #2A2D35); box-shadow: 0 12px 32px rgba(0, 0, 0, .4); }
.rig3d-info[hidden] { display: none; }
.rig3d-info .rig3d-k { grid-column: 1; font-size: 12px; color: var(--ink-3, #8A8F9B); }
.rig3d-info .rig3d-n { grid-column: 1; font-weight: 600; font-size: 14px; line-height: 1.3; }
.rig3d-info .rig3d-s { grid-column: 1; font-size: 14px; color: var(--ink-2, #AEB2BD); font-variant-numeric: tabular-nums; }
.rig3d-info .rig3d-s.bad { color: var(--bad, #F27D74); }
.rig3d-info .rig3d-x { grid-column: 2; grid-row: 1 / span 3; align-self: start; width: 36px; height: 36px; border: 0; border-radius: 8px; background: transparent; color: var(--ink-2, #AEB2BD); font-size: 20px; line-height: 1; }
.rig3d-info .rig3d-x:hover { background: var(--raised, #22252C); color: var(--ink, #ECEDF1); }
/* controls float over the scene: icon buttons, details in small popovers */
.rig3d-ctl { position: absolute; z-index: 3; bottom: 12px; display: flex; gap: 8px; align-items: flex-end; }
.rig3d-ctl.l { left: 12px; } .rig3d-ctl.r { right: 12px; }
.rig3d-ib { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 40px; height: 40px; padding: 0 10px; border-radius: 8px;
  border: 1px solid var(--line, #2A2D35); background: rgba(25, 27, 32, .86); color: var(--ink-2, #AEB2BD); font-size: 14px; font-weight: 550; -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); }
.rig3d-ib:hover, .rig3d-ib[aria-expanded="true"] { color: var(--ink, #ECEDF1); background: rgba(40, 43, 51, .92); }
.rig3d-ib[aria-pressed="true"] { color: var(--ink, #ECEDF1); border-color: var(--ink-3, #8A8F9B); }
.rig3d-ib:disabled { opacity: .5; cursor: default; }
.rig3d-ib svg { width: 18px; height: 18px; }
.rig3d-dotc { width: 14px; height: 14px; border-radius: 50%; background: var(--c, #A796FF); box-shadow: 0 0 0 2px rgba(255, 255, 255, .12); }
.rig3d-dotc.off { background: transparent; box-shadow: inset 0 0 0 1.5px var(--ink-3, #8A8F9B); }
.rig3d-dotc.rainbow { background: conic-gradient(#ff6b8b, #ffb35c, #f2f06a, #5be0a4, #4fc3f7, #a796ff, #ff6b8b); }
.rig3d-pop { position: absolute; bottom: calc(100% + 8px); z-index: 5; min-width: 200px; padding: 6px; display: grid; gap: 2px; border-radius: 14px;
  background: rgba(34, 37, 44, .97); border: 1px solid var(--line, #2A2D35); box-shadow: 0 16px 40px rgba(0, 0, 0, .45); }
.rig3d-ctl.l .rig3d-pop { left: 0; } .rig3d-ctl.r .rig3d-pop { right: 0; }
.rig3d-pop[hidden] { display: none; }
.rig3d-mi { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 40px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--ink, #ECEDF1); font-size: 14px; text-align: left; }
.rig3d-mi:hover { background: var(--raised, #2A2D35); }
.rig3d-mi[aria-pressed="true"]::after { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--ink, #ECEDF1); }
.rig3d-mi:disabled { opacity: .5; }
.rig3d-sep { height: 1px; background: var(--line, #2A2D35); margin: 4px 6px; }
.rig3d-tog { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 40px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--ink, #ECEDF1); font-size: 14px; }
.rig3d-tog i { position: relative; width: 36px; height: 22px; border-radius: 11px; background: var(--raised, #2A2D35); border: 1px solid var(--line-2, #3A3E49); transition: background-color .16s; }
.rig3d-tog i::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--ink-2, #AEB2BD); transition: transform .16s var(--ease, ease); }
.rig3d-tog[aria-checked="true"] i { background: var(--ink, #ECEDF1); border-color: var(--ink, #ECEDF1); }
.rig3d-tog[aria-checked="true"] i::after { transform: translateX(14px); background: var(--bg, #121317); }
.rig3d-sws { display: flex; gap: 4px; padding: 4px; }
.rig3d-sw { width: 40px; height: 40px; padding: 0; border-radius: 50%; border: 2px solid transparent; display: grid; place-items: center; background: transparent; }
.rig3d-sw i { width: 24px; height: 24px; border-radius: 50%; background: var(--c); }
.rig3d-sw.rainbow i { background: conic-gradient(#ff6b8b, #ffb35c, #f2f06a, #5be0a4, #4fc3f7, #a796ff, #ff6b8b); }
.rig3d-sw[aria-pressed="true"] { border-color: var(--ink, #ECEDF1); }
.rig3d-sw:disabled { opacity: .35; }
.rig3d-skel { position: absolute; inset: 0; display: grid; place-items: center; align-content: center; gap: 14px; color: var(--ink-3, #8A8F9B); font-size: 14px; }
.rig3d-skel i { display: block; width: 92px; height: 120px; border-radius: 8px; border: 1.5px solid var(--line-2, #3A3E49);
  background: linear-gradient(100deg, transparent 30%, rgba(236, 237, 241, .08) 50%, transparent 70%) -120px 0 / 300% 100% no-repeat, linear-gradient(var(--raised, #22252C), var(--surface, #191B20));
  animation: rig3d-sheen 1.6s linear infinite; }
@keyframes rig3d-sheen { to { background-position: 180px 0, 0 0; } }
.rig3d-fallback { position: absolute; inset: 0; display: grid; place-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--ink-2, #AEB2BD); font-size: 14px; }
.rig3d-fallback b { color: var(--ink, #ECEDF1); font-size: 17px; }
@media (max-width: 640px) { .rig3d-tag { max-width: 170px; font-size: 11px; padding: 3px 7px; } .rig3d-ib .t { display: none; } }
@media (pointer: coarse), (max-width: 860px) {
  .rig3d-ib { min-width: 44px; height: 44px; } .rig3d-mi, .rig3d-tog { min-height: 44px; }
  .rig3d-sw { width: 44px; height: 44px; } .rig3d-sw i { width: 28px; height: 28px; } .rig3d-hint-mouse { display: none; }
}
@media (pointer: fine) and (min-width: 861px) { .rig3d-hint-touch { display: none; } }
@media (prefers-reduced-motion: reduce) { .rig3d-skel i { animation: none; } .rig3d-tog i, .rig3d-tog i::after { transition: none; } }
`;

function injectCss() {
  if (document.getElementById('rig3d-css')) return;
  const s = document.createElement('style'); s.id = 'rig3d-css'; s.textContent = CSS;
  document.head.append(s);
}

function webglOk(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch { return false; }
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text) el.textContent = text;
  return el;
};

const SWATCHES: { mode: RgbMode; label: string; c: string }[] = [
  { mode: 'violet', label: 'Violet', c: '#A796FF' },
  { mode: 'pink', label: 'Pink', c: '#FF6FB5' },
  { mode: 'cyan', label: 'Cyan', c: '#45DDF0' },
  { mode: 'white', label: 'White', c: '#F2F2FF' },
  { mode: 'rainbow', label: 'Rainbow', c: '' },
];

export async function mountRigPreview(el: HTMLElement, sel: Selection, opts: { reducedMotion?: boolean } = {}): Promise<RigPreview> {
  injectCss();
  const reduced = opts.reducedMotion ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
  let current = sel;
  let destroyed = false;

  const root = h('section', { class: 'rig3d', 'aria-label': '3D preview of your PC' });
  const stage = h('div', { class: 'rig3d-stage' });
  const note = h('p', { class: 'rig3d-note' });
  note.innerHTML = '<span class="rig3d-hint-mouse">Drag to turn, scroll to zoom. Click a part for its size.</span><span class="rig3d-hint-touch">Drag to turn. Tap a part for its size.</span>';
  const labels = h('div', { class: 'rig3d-labels', 'aria-hidden': 'true' });
  const info = h('div', { class: 'rig3d-info', role: 'status', 'aria-live': 'polite' }); info.hidden = true;
  const skel = h('div', { class: 'rig3d-skel' }); skel.append(h('i'), h('span', {}, 'Loading your rig…'));

  // ---- controls: icon buttons floating over the scene; views and RGB open small popovers ----
  const svg = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</g></svg>`;
  const I = {
    cube: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
    explode: svg('<rect x="8.5" y="8.5" width="7" height="7" rx="1.2"/><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
    reset: svg('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/>'),
  };
  const ib = (html: string, act: string, label: string, extra: Record<string, string> = {}) => {
    const b = h('button', { type: 'button', class: 'rig3d-ib', 'data-act': act, 'aria-label': label, title: label, ...extra });
    b.innerHTML = html; b.disabled = true; return b;
  };
  const mi = (label: string, act: string) => { const b = h('button', { type: 'button', class: 'rig3d-mi', 'data-act': act }, label); b.disabled = true; return b; };

  const left = h('div', { class: 'rig3d-ctl l', role: 'toolbar', 'aria-label': '3D view' });
  const bViews = ib(`${I.cube}<span class="t">Views</span>`, 'views', 'Camera views', { 'aria-expanded': 'false', 'aria-haspopup': 'true' });
  const popViews = h('div', { class: 'rig3d-pop', role: 'group', 'aria-label': 'Camera views' }); popViews.hidden = true;
  const bFront = mi('Front', 'front'), bSide = mi('Side', 'side'), bTop = mi('Top', 'top');
  const bGlb = mi('Download 3D model', 'glb');
  const quickLook = (() => { try { return document.createElement('a').relList.supports('ar'); } catch { return false; } })();
  const bAr = quickLook ? mi('View on your desk (AR)', 'ar') : null;
  popViews.append(bFront, bSide, bTop, h('div', { class: 'rig3d-sep' }), ...(bAr ? [bAr] : []), bGlb);
  const wrapViews = h('div', { style: 'position:relative' }); wrapViews.append(popViews, bViews);
  const bExplode = ib(I.explode, 'explode', 'Exploded view', { 'aria-pressed': 'false' });
  const bReset = ib(I.reset, 'home', 'Reset view');
  left.append(wrapViews, bExplode, bReset);

  const right = h('div', { class: 'rig3d-ctl r', role: 'toolbar', 'aria-label': 'RGB lighting' });
  const bRgb = ib('<i class="rig3d-dotc"></i><span class="t">RGB</span>', 'rgbmenu', 'RGB lighting', { 'aria-expanded': 'false', 'aria-haspopup': 'true' });
  const popRgb = h('div', { class: 'rig3d-pop', role: 'group', 'aria-label': 'RGB lighting' }); popRgb.hidden = true;
  const tog = h('button', { type: 'button', class: 'rig3d-tog', role: 'switch', 'aria-checked': 'true', 'data-act': 'rgb' });
  tog.append(document.createTextNode('Lighting'), h('i', { 'aria-hidden': 'true' }));
  tog.disabled = true;
  const sws = h('div', { class: 'rig3d-sws' });
  const swBtns = SWATCHES.map(s => {
    const b = h('button', { type: 'button', class: 'rig3d-sw' + (s.mode === 'rainbow' ? ' rainbow' : ''), 'aria-pressed': s.mode === 'violet' ? 'true' : 'false', 'aria-label': `RGB colour: ${s.label}${s.mode === 'rainbow' && reduced ? ' (still, because reduced motion is on)' : ''}`, title: s.label, 'data-mode': s.mode });
    const dot = h('i', { 'aria-hidden': 'true' }); if (s.c) dot.style.setProperty('--c', s.c); b.append(dot);
    b.disabled = true; sws.append(b); return b;
  });
  popRgb.append(tog, sws);
  const wrapRgb = h('div', { style: 'position:relative' }); wrapRgb.append(popRgb, bRgb);
  right.append(wrapRgb);

  stage.append(labels, note, info, skel, left, right);
  const bar = stage; // all control clicks are delegated from the stage
  root.append(stage);
  el.append(root);

  const pops: [HTMLButtonElement, HTMLElement][] = [[bViews, popViews], [bRgb, popRgb]];
  const closePops = (except?: HTMLElement) => pops.forEach(([b, p]) => { if (p !== except) { p.hidden = true; b.setAttribute('aria-expanded', 'false'); } });
  const onDocDown = (e: PointerEvent) => { if (!(e.target as Element).closest?.('.rig3d-ctl')) closePops(); };
  const onDocKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    const open = pops.find(([, p]) => !p.hidden);
    if (open) { e.stopPropagation(); closePops(); open[0].focus(); }
  };
  document.addEventListener('pointerdown', onDocDown);
  document.addEventListener('keydown', onDocKey, true);

  const showInfo = (k: PartKey | null) => {
    info.textContent = '';
    if (!k) { info.hidden = true; return; }
    const p = partOf(current, k);
    const L = layoutFor(current);
    const size = keySize(current, k, L);
    info.append(h('span', { class: 'rig3d-k' }, PART_LABEL[k] + (p ? '' : ', not chosen yet')),
      h('span', { class: 'rig3d-n' }, p ? p.name : 'Shown as an outline at a typical size'),
      h('span', { class: 'rig3d-s' + (/too (long|tall)|taller than/.test(size) ? ' bad' : '') }, size));
    const x = h('button', { type: 'button', class: 'rig3d-x', 'aria-label': 'Close part details' }, '×');
    x.addEventListener('click', () => engine?.select(null));
    info.append(x); info.hidden = false;
  };

  let engine: Engine | null = null;
  const fail = (msg: string) => {
    skel.remove();
    const f = h('div', { class: 'rig3d-fallback' });
    f.append(h('b', {}, 'The 3D preview can’t start here'), h('span', {}, msg));
    stage.append(f);
  };

  if (!webglOk()) {
    fail('This browser has WebGL turned off or unavailable. Your parts list and fit checks still work.');
  } else {
    try {
      const mod = await import('./preview3d/engine');
      if (!destroyed) {
        engine = mod.createEngine(current, { stage, labels, info, onSelect: showInfo }, reduced);
        skel.remove();
        root.querySelectorAll<HTMLButtonElement>('button').forEach(b => { b.disabled = false; });
      }
    } catch (err) {
      console.warn('3D preview failed to start', err);
      fail('Your device couldn’t create a 3D view. Your parts list and fit checks still work.');
    }
  }

  let rgbOn = true, mode: RgbMode = 'violet';
  const syncRgb = () => {
    tog.setAttribute('aria-checked', String(rgbOn));
    const dot = bRgb.querySelector<HTMLElement>('.rig3d-dotc')!;
    dot.className = 'rig3d-dotc' + (!rgbOn ? ' off' : mode === 'rainbow' ? ' rainbow' : '');
    const sw = SWATCHES.find(x => x.mode === mode); if (sw?.c) dot.style.setProperty('--c', sw.c);
    swBtns.forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.mode === mode)); b.disabled = !rgbOn || !engine; });
    engine?.setRgb(rgbOn, mode);
  };
  const save = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  const onClick = async (e: MouseEvent) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b || !engine || !b.closest('.rig3d-ctl')) return;
    const act = b.dataset.act;
    if (act === 'views' || act === 'rgbmenu') {
      const pop = act === 'views' ? popViews : popRgb;
      const open = pop.hidden;
      closePops(pop);
      pop.hidden = !open; b.setAttribute('aria-expanded', String(open));
      if (open) pop.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
      return;
    }
    if (act === 'front' || act === 'side' || act === 'top') closePops();
    if (act === 'front' || act === 'side' || act === 'top' || act === 'home') {
      engine.setView(act);
      if (act === 'home') bExplode.setAttribute('aria-pressed', 'false');
    } else if (act === 'explode') {
      const on = bExplode.getAttribute('aria-pressed') !== 'true';
      bExplode.setAttribute('aria-pressed', String(on)); engine.setExploded(on);
    } else if (act === 'rgb') { rgbOn = !rgbOn; syncRgb(); }
    else if (b.dataset.mode) { mode = b.dataset.mode as RgbMode; syncRgb(); }
    else if (act === 'glb' || act === 'ar') {
      const label = b.textContent!;
      b.disabled = true; b.textContent = 'Preparing model…';
      try {
        if (act === 'glb') save(await engine.exportGlb(), 'optirig-build.glb');
        else {
          const url = URL.createObjectURL(await engine.exportUsdz());
          // Same hand-off model-viewer uses: an <a rel="ar"> with an <img> child opens AR Quick Look.
          const a = h('a', { rel: 'ar', href: url, download: 'optirig-build.usdz' }); a.append(h('img', { alt: '' }));
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
      } catch (err) { console.warn('3D export failed', err); b.textContent = 'Couldn’t create the model'; setTimeout(() => { b.textContent = label; }, 2500); b.disabled = false; return; }
      b.disabled = false; b.textContent = label;
    }
  };
  bar.addEventListener('click', onClick);
  syncRgb();

  return {
    update(next) {
      current = next;
      engine?.update(next);
    },
    destroy() {
      destroyed = true;
      bar.removeEventListener('click', onClick);
      document.removeEventListener('pointerdown', onDocDown);
      document.removeEventListener('keydown', onDocKey, true);
      engine?.destroy(); engine = null;
      root.remove();
    },
  };
}
