// Interactive 3D preview of the finished PC. This file is small and three.js-free: it draws the frame,
// the controls and a skeleton, then lazy-loads ./preview3d/engine (three.js) on first mount.
import type { Selection } from '../src/compat';
import { keySize, layoutFor, PART_LABEL, partOf, type PartKey } from './preview3d/spec';
import type { Engine, RgbMode } from './preview3d/engine';

export interface RigPreview { update(sel: Selection): void; destroy(): void }

const CSS = `
.rig3d { position: relative; display: grid; background: var(--s1, #191B20); border: 1px solid var(--line, #2A2D35); border-radius: 16px; overflow: hidden; color: var(--tx, #ECEDF1); isolation: isolate; }
.rig3d-stage { position: relative; height: clamp(360px, 60vh, 620px); overflow: hidden;
  background: radial-gradient(90% 75% at 50% 42%, #272A34 0%, #1C1E25 45%, #141519 100%); }
.rig3d-stage > canvas { position: absolute; inset: 0; display: block; width: 100%; height: 100%; outline: none; touch-action: none; }
.rig3d-stage > canvas:focus-visible { box-shadow: inset 0 0 0 2px var(--acc, #A796FF); }
.rig3d-note { position: absolute; left: 14px; top: 12px; z-index: 2; max-width: calc(100% - 28px); font-size: 12px; line-height: 1.35; color: var(--tx3, #9095A1); pointer-events: none; }
.rig3d-note b { color: var(--tx2, #AEB2BD); font-weight: 550; }
.rig3d-labels { position: absolute; inset: 0; z-index: 1; pointer-events: none; overflow: hidden; }
.rig3d-tag { position: absolute; left: 0; top: 0; visibility: hidden; display: flex; align-items: baseline; gap: 6px; max-width: 240px;
  padding: 4px 9px; border-radius: 7px; background: rgba(25, 27, 32, .9); border: 1px solid var(--line2, #383C47);
  font-size: 12px; line-height: 1.3; white-space: nowrap; box-shadow: 0 6px 18px rgba(0, 0, 0, .35); }
.rig3d-leaders { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.rig3d-leaders polyline { fill: none; stroke: rgba(188, 175, 255, .5); stroke-width: 1; }
.rig3d-leaders circle { fill: var(--acc, #A796FF); stroke: rgba(167, 150, 255, .3); stroke-width: 3; }
.rig3d-tag b { font-weight: 600; color: var(--tx, #ECEDF1); }
.rig3d-tag span { color: var(--tx2, #AEB2BD); overflow: hidden; text-overflow: ellipsis; }
.rig3d-tag.is-ghost { border-style: dashed; border-color: rgba(167, 150, 255, .55); background: rgba(22, 19, 42, .82); }
.rig3d-labels.is-narrow .rig3d-tag:not(.is-ghost) span { display: none; }
.rig3d-tag.is-ghost span { color: var(--acc-hi, #BCAFFF); }
.rig3d-dim { position: absolute; left: 0; top: 0; visibility: hidden; translate: -50% -50%; padding: 1px 6px; border-radius: 4px; background: rgba(18, 19, 23, .8);
  color: var(--tx3, #9095A1); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rig3d-info { position: absolute; left: 12px; bottom: 12px; z-index: 3; width: min(340px, calc(100% - 24px)); display: grid; grid-template-columns: 1fr auto; gap: 2px 10px;
  padding: 11px 8px 12px 14px; border-radius: 12px; background: rgba(32, 35, 42, .95); border: 1px solid var(--line2, #383C47); box-shadow: 0 10px 30px rgba(0, 0, 0, .4); }
.rig3d-info[hidden] { display: none; }
.rig3d-info .rig3d-k { grid-column: 1; font-size: 12px; color: var(--tx3, #9095A1); }
.rig3d-info .rig3d-n { grid-column: 1; font-weight: 600; font-size: 14px; line-height: 1.3; }
.rig3d-info .rig3d-s { grid-column: 1; font-size: 13px; color: var(--acc-hi, #BCAFFF); font-variant-numeric: tabular-nums; }
.rig3d-info .rig3d-s.bad { color: var(--fail, #F27D74); }
.rig3d-info .rig3d-x { grid-column: 2; grid-row: 1 / span 3; align-self: start; width: 32px; height: 32px; border: 0; border-radius: 8px; background: transparent; color: var(--tx2, #AEB2BD); font-size: 18px; line-height: 1; }
.rig3d-info .rig3d-x:hover { background: var(--s3, #282B33); color: var(--tx, #ECEDF1); }
.rig3d-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 12px; border-top: 1px solid var(--line, #2A2D35); }
.rig3d-grp { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border-radius: 10px; background: var(--bg, #121317); border: 1px solid var(--line, #2A2D35); }
.rig3d-b { min-height: 32px; padding: 0 11px; border: 0; border-radius: 7px; background: transparent; color: var(--tx2, #AEB2BD); font-size: 13px; font-weight: 550; white-space: nowrap; }
.rig3d-b:hover { color: var(--tx, #ECEDF1); background: var(--s2, #20232A); }
.rig3d-b[aria-pressed="true"] { background: var(--s3, #282B33); color: var(--tx, #ECEDF1); box-shadow: inset 0 -2px 0 var(--acc, #A796FF); }
.rig3d-b.solo { border: 1px solid var(--line2, #383C47); background: var(--s2, #20232A); color: var(--tx, #ECEDF1); }
.rig3d-b.solo:hover { background: var(--s3, #282B33); }
.rig3d-b.primary { background: var(--acc, #A796FF); color: var(--acc-ink, #16132A); border-color: var(--acc, #A796FF); }
.rig3d-b:disabled { opacity: .55; cursor: default; }
.rig3d-rgb { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; }
.rig3d-sw { position: relative; width: 26px; height: 26px; padding: 0; border-radius: 50%; border: 2px solid transparent; background: var(--c); background-clip: content-box; padding: 3px; }
.rig3d-sw[aria-pressed="true"] { border-color: var(--tx, #ECEDF1); }
.rig3d-sw:disabled { opacity: .35; }
.rig3d-sw.rainbow { --c: conic-gradient(#ff6b8b, #ffb35c, #f2f06a, #5be0a4, #4fc3f7, #a796ff, #ff6b8b); }
.rig3d-tog { display: inline-flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 10px 0 4px; border: 0; background: transparent; color: var(--tx2, #AEB2BD); font-size: 13px; font-weight: 550; }
.rig3d-tog i { position: relative; width: 34px; height: 20px; border-radius: 10px; background: var(--s3, #282B33); border: 1px solid var(--line2, #383C47); transition: background-color .15s; }
.rig3d-tog i::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--tx2, #AEB2BD); transition: transform .15s var(--ease, ease); }
.rig3d-tog[aria-checked="true"] i { background: var(--acc, #A796FF); border-color: var(--acc, #A796FF); }
.rig3d-tog[aria-checked="true"] i::after { transform: translateX(14px); background: var(--acc-ink, #16132A); }
.rig3d-exp { display: inline-flex; gap: 8px; }
.rig3d-skel { position: absolute; inset: 0; display: grid; place-items: center; align-content: center; gap: 14px; color: var(--tx3, #9095A1); font-size: 13px; }
.rig3d-skel i { display: block; width: 92px; height: 120px; border-radius: 8px; border: 1.5px solid var(--line2, #383C47);
  background: linear-gradient(100deg, transparent 30%, rgba(167, 150, 255, .14) 50%, transparent 70%) -120px 0 / 300% 100% no-repeat, linear-gradient(var(--s2, #20232A), var(--s1, #191B20));
  animation: rig3d-sheen 1.6s linear infinite; position: relative; }
.rig3d-skel i::before { content: ""; position: absolute; left: 12px; right: 30px; top: 16px; height: 40px; border-radius: 3px; border: 1px dashed var(--line2, #383C47); }
.rig3d-skel i::after { content: ""; position: absolute; right: 8px; top: 12px; bottom: 12px; width: 12px; border-radius: 3px; background: var(--s3, #282B33); }
@keyframes rig3d-sheen { to { background-position: 180px 0, 0 0; } }
.rig3d-fallback { position: absolute; inset: 0; display: grid; place-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--tx2, #AEB2BD); font-size: 14px; }
.rig3d-fallback b { color: var(--tx, #ECEDF1); font-size: 15px; }
.rig3d-status { position: absolute; right: 12px; top: 10px; z-index: 2; font-size: 12px; color: var(--tx3, #9095A1); }
@media (max-width: 640px) {
  .rig3d-stage { height: clamp(340px, 108vw, 520px); }
  .rig3d-rgb { margin-left: 0; width: 100%; justify-content: space-between; }
  .rig3d-grp { flex: 1 1 auto; justify-content: space-between; }
  .rig3d-b { padding: 0 8px; }
  .rig3d-exp { width: 100%; }
  .rig3d-exp .rig3d-b { flex: 1; }
  .rig3d-tag { max-width: 190px; font-size: 11px; padding: 3px 7px; }
  .rig3d-hint { display: none; }
}
@media (pointer: coarse) { .rig3d-b, .rig3d-tog { min-height: 44px; } .rig3d-sw { width: 34px; height: 34px; } }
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
  note.innerHTML = '<b>Stylised model, drawn to scale</b><span class="rig3d-hint"><br>Drag to turn, scroll to zoom, click a part for its size.</span>';
  const labels = h('div', { class: 'rig3d-labels', 'aria-hidden': 'true' });
  const info = h('div', { class: 'rig3d-info', role: 'status', 'aria-live': 'polite' }); info.hidden = true;
  const skel = h('div', { class: 'rig3d-skel' }); skel.append(h('i'), h('span', {}, 'Loading 3D preview…'));
  stage.append(labels, note, info, skel);

  const bar = h('div', { class: 'rig3d-bar', role: 'toolbar', 'aria-label': '3D view controls' });
  const views = h('div', { class: 'rig3d-grp', role: 'group', 'aria-label': 'Camera' });
  const mk = (label: string, act: string, cls = 'rig3d-b') => { const b = h('button', { type: 'button', class: cls, 'data-act': act }, label); b.disabled = true; return b; };
  const bFront = mk('Front', 'front'), bSide = mk('Side', 'side'), bTop = mk('Top', 'top');
  const bExplode = mk('Exploded view', 'explode'); bExplode.setAttribute('aria-pressed', 'false');
  const bReset = mk('Reset', 'home');
  views.append(bFront, bSide, bTop, bExplode, bReset);

  const rgb = h('div', { class: 'rig3d-rgb', role: 'group', 'aria-label': 'RGB lighting' });
  const tog = h('button', { type: 'button', class: 'rig3d-tog', role: 'switch', 'aria-checked': 'true', 'data-act': 'rgb' });
  tog.append(h('i', { 'aria-hidden': 'true' }), document.createTextNode('RGB'));
  tog.disabled = true;
  const sws = h('div', { class: 'rig3d-exp' });
  const swBtns = SWATCHES.map(s => {
    const b = h('button', { type: 'button', class: 'rig3d-sw' + (s.mode === 'rainbow' ? ' rainbow' : ''), 'aria-pressed': s.mode === 'violet' ? 'true' : 'false', 'aria-label': `RGB colour: ${s.label}${s.mode === 'rainbow' && reduced ? ' (still, because reduced motion is on)' : ''}`, title: s.label, 'data-mode': s.mode });
    if (s.c) b.style.setProperty('--c', s.c);
    b.disabled = true; sws.append(b); return b;
  });
  rgb.append(tog, sws);

  const exp = h('div', { class: 'rig3d-exp' });
  const bGlb = mk('Download 3D model (.glb)', 'glb', 'rig3d-b solo');
  exp.append(bGlb);
  // AR Quick Look (iPhone/iPad): the browser says so through rel="ar" support.
  const quickLook = (() => { try { return document.createElement('a').relList.supports('ar'); } catch { return false; } })();
  let bAr: HTMLButtonElement | null = null;
  if (quickLook) { bAr = mk('View on your desk (AR)', 'ar', 'rig3d-b primary'); exp.prepend(bAr); }
  bar.append(views, rgb, exp);
  root.append(stage, bar);
  el.append(root);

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
    if (!b || !engine || !bar.contains(b)) return;
    const act = b.dataset.act;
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
      engine?.destroy(); engine = null;
      root.remove();
    },
  };
}
