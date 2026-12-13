import type { HistoryFile } from '../src/types';
import { dateLabel, esc, money } from './util';

const W = 240, H = 64, PADX = 6, PADY = 10;

/** Single-series line chart as inline SVG. One series, so no legend; the lowest and latest values are labelled directly. */
export function historyChart(history: HistoryFile | null, partId: string): string {
  const pts = (history?.[partId] ?? []).filter(p => Number.isFinite(p.bestAUD)).sort((a, b) => a.date.localeCompare(b.date));
  if (pts.length < 2) {
    return `<p class="muted small">${pts.length === 1 ? `Only one price on record so far (${money(pts[0]!.bestAUD)}). ` : ''}The price history line appears after a few checks.</p>`;
  }
  const t = pts.map(p => new Date(p.date).getTime());
  const t0 = Math.min(...t), t1 = Math.max(...t);
  const ys = pts.map(p => p.bestAUD);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const span = hi - lo || 1;
  const x = (i: number) => PADX + (t1 === t0 ? i / (pts.length - 1) : (t[i]! - t0) / (t1 - t0)) * (W - 2 * PADX - 36);
  const y = (v: number) => PADY + (1 - (v - lo) / span) * (H - 2 * PADY);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.bestAUD).toFixed(1)}`).join('');
  const last = pts[pts.length - 1]!, lastI = pts.length - 1;
  const minI = ys.indexOf(lo);
  const label = `Price history, ${dateLabel(pts[0]!.date)} to ${dateLabel(last.date)}. Lowest ${money(lo)}, highest ${money(hi)}, latest ${money(last.bestAUD)}.`;
  const dots = pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.bestAUD).toFixed(1)}" r="7" fill="transparent"><title>${esc(dateLabel(p.date))}: ${esc(money(p.bestAUD))} at ${esc(p.retailer)}</title></circle>`).join('');
  return `<figure class="hist"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
    <line class="hist-grid" x1="${PADX}" x2="${W - 36}" y1="${y(lo)}" y2="${y(lo)}"/>
    <path class="hist-line" d="${line}"/>
    <circle class="hist-dot" cx="${x(lastI).toFixed(1)}" cy="${y(last.bestAUD).toFixed(1)}" r="4"/>
    ${minI !== lastI ? `<circle class="hist-low" cx="${x(minI).toFixed(1)}" cy="${y(lo).toFixed(1)}" r="3.5"/>` : ''}
    <text class="hist-text" x="${W - 32}" y="${(y(last.bestAUD) + 4).toFixed(1)}">${esc(money(last.bestAUD))}</text>
    ${dots}
  </svg>
  <figcaption class="muted small">Best price over time. Lowest ${esc(money(lo))} on ${esc(dateLabel(pts[minI]!.date))}.</figcaption></figure>`;
}
