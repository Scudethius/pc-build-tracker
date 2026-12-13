import type { HistoryFile } from '../src/types';
import { dateLabel, esc, money } from './util';

// Single-series price history. One series, so no legend: the latest value and the low are labelled directly,
// everything else lives in the crosshair tooltip and the table view. Drawn at the container's real pixel
// width (lazily, only when a row is expanded) so text is never scaled.

export interface HistPoint { date: string; bestAUD: number; retailer: string }
interface ChartData { pts: HistPoint[]; x: number[]; y: number[]; shop: (id: string) => string }
const store = new WeakMap<Element, ChartData>();

const short = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
};
const tick = (n: number) => '$' + Math.round(n).toLocaleString('en-AU');

export function historyPoints(history: HistoryFile | null, partId: string): HistPoint[] {
  return (history?.[partId] ?? []).filter(p => Number.isFinite(p.bestAUD)).sort((a, b) => a.date.localeCompare(b.date));
}

/** Placeholder markup; `drawCharts` fills it once it is in the DOM and has a width. */
export function chartSlot(history: HistoryFile | null, partId: string, shop: (id: string) => string, target?: number): string {
  const pts = historyPoints(history, partId);
  if (pts.length < 2) {
    const one = pts[0];
    return `<p class="hist-empty">${one ? `One price on record so far: <b class="num">${esc(money(one.bestAUD))}</b> at ${esc(shop(one.retailer))} on ${esc(dateLabel(one.date))}. ` : 'No price history yet. '}The trend line appears after a few more checks.</p>`;
  }
  const rows = pts.slice().reverse().map(p => `<tr><td>${esc(dateLabel(p.date))}</td><td class="num">${esc(money(p.bestAUD))}</td><td>${esc(shop(p.retailer))}</td></tr>`).join('');
  return `<figure class="hist" data-part="${esc(partId)}"${target ? ` data-target="${target}"` : ''}>
    <div class="hist-plot" tabindex="0" role="group" aria-roledescription="chart"></div>
    <div class="hist-tip" role="status" aria-live="polite" hidden></div>
    <details class="hist-table"><summary>Show as table</summary><div class="table-wrap"><table><thead><tr><th>Date</th><th class="num">Best total</th><th>Shop</th></tr></thead><tbody>${rows}</tbody></table></div></details>
  </figure>`;
}

export function drawCharts(root: ParentNode, history: HistoryFile | null, shop: (id: string) => string) {
  root.querySelectorAll<HTMLElement>('figure.hist').forEach(fig => {
    const plot = fig.querySelector<HTMLElement>('.hist-plot')!;
    const width = Math.round(plot.clientWidth);
    if (!width || plot.dataset.w === String(width)) return;
    plot.dataset.w = String(width);
    const pts = historyPoints(history, fig.dataset.part!);
    const target = fig.dataset.target ? Number(fig.dataset.target) : undefined;
    plot.innerHTML = svgFor(pts, width, target, shop, fig);
  });
}

function svgFor(pts: HistPoint[], W: number, target: number | undefined, shop: (id: string) => string, fig: HTMLElement): string {
  const H = 132, L = 44, R = 62, T = 14, B = 24;
  const t = pts.map(p => new Date(p.date).getTime());
  const t0 = Math.min(...t), t1 = Math.max(...t);
  const ys = pts.map(p => p.bestAUD);
  let lo = Math.min(...ys, target ?? Infinity), hi = Math.max(...ys, target ?? -Infinity);
  const pad = Math.max((hi - lo) * 0.15, hi * 0.02, 5);
  lo -= pad; hi += pad;
  // Clean ticks: 3 lines on a round step.
  const raw = (hi - lo) / 2;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const ticks: number[] = []; for (let v = lo; v <= hi + 1e-6; v += step) ticks.push(v);
  const x = (i: number) => L + (t1 === t0 ? i / (pts.length - 1) : (t[i]! - t0) / (t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const X = pts.map((_, i) => x(i)), Y = pts.map(p => y(p.bestAUD));
  store.set(fig, { pts, x: X, y: Y, shop });
  const line = X.map((xx, i) => `${i ? 'L' : 'M'}${xx.toFixed(1)} ${Y[i]!.toFixed(1)}`).join('');
  const area = `${line}L${X[X.length - 1]!.toFixed(1)} ${H - B}L${X[0]!.toFixed(1)} ${H - B}Z`;
  const last = pts.length - 1;
  const minV = Math.min(...ys), minI = ys.lastIndexOf(minV);
  const label = `Best price for this part, ${dateLabel(pts[0]!.date)} to ${dateLabel(pts[last]!.date)}. Lowest ${money(minV)}, highest ${money(Math.max(...ys))}, latest ${money(ys[last]!)}. Use left and right arrow keys to read each point.`;
  const grid = ticks.map(v => `<line class="g" x1="${L}" x2="${W - R + 8}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="ax" x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(tick(v))}</text>`).join('');
  const ref = target ? `<line class="ref" x1="${L}" x2="${W - R + 8}" y1="${y(target).toFixed(1)}" y2="${y(target).toFixed(1)}"/><text class="ax" x="${W - R + 12}" y="${(y(target) + 4).toFixed(1)}">Target ${esc(tick(target))}</text>` : '';
  const lowLbl = minI !== last
    ? `<circle class="lowdot" cx="${X[minI]!.toFixed(1)}" cy="${Y[minI]!.toFixed(1)}" r="4"/><text class="lbl" x="${X[minI]!.toFixed(1)}" y="${(Y[minI]! + 18).toFixed(1)}" text-anchor="middle">Low ${esc(tick(minV))}</text>` : '';
  const bands = X.map((xx, i) => {
    const a = i ? (X[i - 1]! + xx) / 2 : L, b = i < last ? (xx + X[i + 1]!) / 2 : W - R + 8;
    return `<rect class="hit" data-i="${i}" x="${a.toFixed(1)}" y="${T}" width="${Math.max(1, b - a).toFixed(1)}" height="${H - T - B}"/>`;
  }).join('');
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
    ${grid}${ref}
    <path class="area" d="${area}"/>
    <path class="line" d="${line}"/>
    ${lowLbl}
    <line class="xh" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
    <circle class="hov" r="4" cx="0" cy="0" visibility="hidden"/>
    <circle class="enddot" cx="${X[last]!.toFixed(1)}" cy="${Y[last]!.toFixed(1)}" r="4"/>
    <text class="lbl strong" x="${(X[last]! + 10).toFixed(1)}" y="${(Y[last]! + 4).toFixed(1)}">${esc(tick(ys[last]!))}</text>
    <text class="ax" x="${L}" y="${H - 6}">${esc(short(pts[0]!.date))}</text>
    <text class="ax" x="${(W - R).toFixed(1)}" y="${H - 6}" text-anchor="end">${esc(short(pts[last]!.date))}</text>
    ${bands}
  </svg>`;
}

function show(fig: HTMLElement, i: number) {
  const d = store.get(fig); if (!d) return;
  i = Math.max(0, Math.min(d.pts.length - 1, i));
  fig.dataset.i = String(i);
  const svg = fig.querySelector('svg')!;
  const xh = svg.querySelector('.xh')!, hov = svg.querySelector('.hov')!;
  const x = d.x[i]!.toFixed(1), y = d.y[i]!.toFixed(1);
  xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
  hov.setAttribute('cx', x); hov.setAttribute('cy', y); hov.setAttribute('visibility', 'visible');
  const tip = fig.querySelector<HTMLElement>('.hist-tip')!;
  const p = d.pts[i]!;
  tip.replaceChildren();
  const v = document.createElement('b'); v.className = 'num'; v.textContent = money(p.bestAUD);
  const s = document.createElement('span'); s.textContent = `${dateLabel(p.date)}, ${d.shop(p.retailer)}`;
  tip.append(v, s);
  tip.hidden = false;
  const plotW = fig.querySelector<HTMLElement>('.hist-plot')!.clientWidth;
  const left = Math.min(Math.max(d.x[i]! - tip.offsetWidth / 2, 0), plotW - tip.offsetWidth);
  tip.style.transform = `translate(${left.toFixed(0)}px, 0)`;
}
function hide(fig: HTMLElement) {
  const svg = fig.querySelector('svg'); if (!svg) return;
  svg.querySelector('.xh')?.setAttribute('visibility', 'hidden');
  svg.querySelector('.hov')?.setAttribute('visibility', 'hidden');
  fig.querySelector<HTMLElement>('.hist-tip')!.hidden = true;
}

let wired = false;
/** Delegated hover/keyboard handling for every chart, wired once. */
export function wireCharts() {
  if (wired) return; wired = true;
  document.addEventListener('pointerover', e => {
    const r = (e.target as Element).closest?.('rect.hit'); if (!r) return;
    show(r.closest<HTMLElement>('figure.hist')!, Number((r as SVGElement).dataset.i));
  });
  document.addEventListener('pointerout', e => {
    const fig = (e.target as Element).closest?.<HTMLElement>('figure.hist');
    if (fig && !fig.contains(e.relatedTarget as Node | null) && document.activeElement?.closest('figure.hist') !== fig) hide(fig);
  });
  document.addEventListener('keydown', e => {
    const plot = (e.target as Element).closest?.('.hist-plot'); if (!plot) return;
    const fig = plot.closest<HTMLElement>('figure.hist')!;
    const d = store.get(fig); if (!d) return;
    const cur = fig.dataset.i ? Number(fig.dataset.i) : d.pts.length - 1;
    if (e.key === 'ArrowLeft') { show(fig, cur - 1); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { show(fig, cur + 1); e.preventDefault(); }
    else if (e.key === 'Home') { show(fig, 0); e.preventDefault(); }
    else if (e.key === 'End') { show(fig, d.pts.length - 1); e.preventDefault(); }
  });
  document.addEventListener('focusin', e => {
    const plot = (e.target as Element).closest?.('.hist-plot'); if (!plot) return;
    const fig = plot.closest<HTMLElement>('figure.hist')!; const d = store.get(fig);
    if (d) show(fig, d.pts.length - 1);
  });
  document.addEventListener('focusout', e => {
    const plot = (e.target as Element).closest?.('.hist-plot'); if (plot) hide(plot.closest<HTMLElement>('figure.hist')!);
  });
}
