// The per-slot browse list: every part in the slot, sorted by quality score (docs/SCORING.md) by default,
// filters for price, stock, fit and plain facts (colour, RGB, glass), tap a score for its breakdown,
// pick up to 3 for a side-by-side spec table. No pre-filled picks and no opinions on looks.
// Pure string builders plus one DOM pass (drawScatter); all clicks are handled by main.ts via data-act.
import type { Selection } from '../src/compat';
import { byQuality, swapDelta, valueFrontier, type Candidate } from '../src/recommend';
import type { Quality } from '../src/score';
import type { AnyPart, Slot, SlotState } from '../src/types';
import { ICON, priceHtml } from './brand';
import {
  fmtSpec, keySpec, keySpecLabel, LEVEL_META, moneyDelta, pctDelta, pickupTag, SLOT_LABEL, SLOT_PLURAL,
  specLine, specRows, swatches,
} from './ui';
import { agoShort, esc, money } from './util';

export type SortKey = 'score' | 'price' | 'value' | 'spec' | 'name' | 'fresh';
export interface CmpState {
  slot: Slot;
  f: { white: boolean; black: boolean; silver: boolean; rgb: boolean; glass: boolean; fits: boolean; stock: boolean };
  maxPrice: number | null;
  sort: SortKey; dir: 1 | -1;
  picked: string[];
  view: 'list' | 'side';
  diffOnly: boolean;
  /** Show the extra columns (vs current, colour, checked), spec lines and the price/speed chart. */
  more: boolean;
  /** Part whose score breakdown is open. */
  openScore: string | null;
}
export const newCmp = (slot: Slot): CmpState => ({
  slot, f: { white: false, black: false, silver: false, rgb: false, glass: false, fits: true, stock: false }, maxPrice: null,
  sort: 'score', dir: 1, picked: [], view: 'list', diffOnly: false, more: false, openScore: null,
});
export const MAX_PICK = 3;
const COLOURS = ['white', 'black', 'silver'] as const;

export interface CmpCtx {
  cands: Candidate[];
  /** Current choice (bought/planned), if any. */
  base?: AnyPart;
  baseLabel: string;
  /** Selection with `base` in this slot, for deltas. */
  sel: Selection;
  st: SlotState;
  now: Date;
  checkedAt: (id: string) => string | null;
  priceOf: (id: string) => number | null;
}

export const shortName = (p: AnyPart) =>
  (p.name.toLowerCase().startsWith(p.brand.toLowerCase() + ' ') ? p.name.slice(p.brand.length + 1) : p.name)
    .replace(/\b(Radeon|GeForce|Graphics Card|Gaming)\b/gi, '').replace(/\s{2,}/g, ' ').trim() || p.name;

/** "8.4" with a confidence mark; a button that opens the breakdown. */
export const scoreBtn = (id: string, q: Quality, open: boolean) =>
  `<button class="score sc-${q.score >= 8 ? 'hi' : q.score >= 6.5 ? 'mid' : 'lo'}${q.confidence === 'low' ? ' sc-est' : ''}" data-act="score" data-id="${esc(id)}" data-k="sc-${esc(id)}" aria-expanded="${open}" aria-label="${esc(`Quality score ${q.score} out of 10${q.confidence === 'low' ? ', early estimate' : ''}. Show how it was worked out`)}"><b class="num">${q.score.toFixed(1)}</b><span class="sc-of">/10</span></button>`;

const CONF_WORD = { high: 'High confidence', medium: 'Medium confidence', low: 'Early estimate: research pending' } as const;
export function scoreBreakdown(q: Quality): string {
  return `<div class="sbd"><p class="sbd-h"><b>${q.score.toFixed(1)}/10</b> · ${esc(CONF_WORD[q.confidence])}${q.researchedAt ? ` · researched ${esc(q.researchedAt)}` : ''}</p>
    <ul class="sbd-f">${q.factors.map(f => `<li><span class="sbd-l">${esc(f.label)}<span class="dim"> · ${Math.round(f.weight * 100)}%</span></span><span class="sbd-bar" aria-hidden="true"><i style="width:${f.value * 10}%"></i></span><b class="num">${f.value.toFixed(1)}</b>${f.detail ? `<span class="sbd-d">${esc(f.detail)}</span>` : ''}</li>`).join('')}</ul>
    ${q.sources.length ? `<p class="sbd-s">Sources: ${q.sources.map(x => `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.name)}</a>`).join(', ')}</p>` : ''}
    <p class="sbd-s dim">Colour and looks never count. <a href="https://github.com/Scudethius/pc-build-tracker/blob/main/docs/SCORING.md" target="_blank" rel="noopener noreferrer">How scores work</a></p></div>`;
}

function filtered(s: CmpState, ctx: CmpCtx): Candidate[] {
  const { f } = s;
  const cols: string[] = COLOURS.filter(k => f[k]); // chosen colours combine as "any of"
  const list = ctx.cands.filter(c =>
    (!cols.length || cols.includes(c.part.colour)) && (!f.rgb || c.part.rgb) && (!f.glass || c.part.glass) &&
    (!f.fits || c.level !== 'fail') && (!f.stock || !!c.best) &&
    (s.maxPrice === null || (c.best ? c.best.totalAUD <= s.maxPrice : !f.stock)));
  const byQ = ctx.cands.slice().sort(byQuality);
  const order = new Map(byQ.map((c, i) => [c.part.id, i]));
  const num = (v: number | null | undefined) => (v === null || v === undefined ? null : v);
  const key = (c: Candidate): number | null => {
    switch (s.sort) {
      case 'score': return order.get(c.part.id)!;
      case 'price': return num(c.best?.totalAUD);
      case 'value': return c.best ? c.q.score / c.best.totalAUD * 100 : null;
      case 'spec': return num(keySpec(c.part).value);
      case 'name': return null;
      case 'fresh': { const t = ctx.checkedAt(c.part.id); return t ? new Date(t).getTime() : null; }
    }
  };
  // Natural direction: score order/price ascending; value/spec/fresh descending. `dir` flips it.
  const natural = s.sort === 'score' || s.sort === 'price' ? 1 : -1;
  if (s.sort === 'name') return list.slice().sort((a, b) => a.part.name.localeCompare(b.part.name) * s.dir);
  return list.slice().sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (ka === null && kb === null) return order.get(a.part.id)! - order.get(b.part.id)!;
    if (ka === null) return 1;
    if (kb === null) return -1;
    return (ka - kb) * natural * s.dir || order.get(a.part.id)! - order.get(b.part.id)!;
  });
}

function priceRange(ctx: CmpCtx): [number, number] | null {
  const ps = ctx.cands.map(c => c.best?.totalAUD).filter((x): x is number => typeof x === 'number');
  if (!ps.length) return null;
  return [Math.floor(Math.min(...ps) / 10) * 10, Math.ceil(Math.max(...ps) / 10) * 10];
}

const sortTh = (s: CmpState, key: SortKey, label: string, cls = '') => {
  const on = s.sort === key;
  const natural = key === 'score' || key === 'price' || key === 'name' ? 1 : -1;
  const asc = on ? natural * s.dir === 1 : false;
  return `<th class="${cls}" aria-sort="${on ? (asc ? 'ascending' : 'descending') : 'none'}"><button class="th-sort${on ? ' on' : ''}" data-act="cmp-sort" data-sort="${key}" data-k="sort-${key}">${esc(label)}<span class="arr" aria-hidden="true">${on ? (asc ? '↑' : '↓') : ''}</span></button></th>`;
};

const FIT_WORD = (l: Candidate['level']) => (l === 'fail' ? '<span class="bad">Won’t fit</span>' : l === 'warn' ? '<span class="warn">Check</span>' : '<span class="good">Fits</span>');

function rowHtml(c: Candidate, s: CmpState, ctx: CmpCtx): string {
  const p = c.part;
  const isBase = ctx.base?.id === p.id;
  const picked = s.picked.includes(p.id);
  const full = s.picked.length >= MAX_PICK && !picked;
  const d = s.more && ctx.base && !isBase ? swapDelta(ctx.sel, p, ctx.priceOf) : null;
  const msg = c.checks.find(x => x.level === 'fail' || x.level === 'warn');
  const ks = keySpec(p);
  const t = ctx.checkedAt(p.id);
  const bought = ctx.st.status === 'bought';
  const more = s.more ? `
    <td class="cc-dl">${isBase ? `<span class="dim">${esc(ctx.baseLabel.toLowerCase())}</span>` : d ? `${moneyDelta(d.priceAUD)}${pctDelta(d.perfPct)}` : '<span class="dim">–</span>'}</td>
    <td class="cc-lk">${swatches(p)}</td>
    <td class="cc-fr">${t ? `<span class="dim">${esc(agoShort(t, ctx.now))}</span>` : '<span class="dim">–</span>'}</td>` : '';
  return `<tr class="crow${isBase ? ' is-base' : ''}${c.level === 'fail' ? ' failing' : ''}${picked ? ' is-picked' : ''}" id="c-${esc(p.id)}" data-id="${esc(p.id)}" data-price="${c.best?.totalAUD ?? ''}">
    <td class="cc-sel"><label class="cbx"><input type="checkbox" data-pick="${esc(p.id)}" data-k="pick-${esc(p.id)}" ${picked ? 'checked' : ''} ${full ? 'disabled' : ''}><span class="sr">Add ${esc(p.name)} to side-by-side comparison</span></label></td>
    <td class="cc-name"><div class="cn-top"><b class="cn">${esc(p.name)}</b>${isBase ? `<span class="base-mark">${esc(ctx.baseLabel)}</span>` : ''}</div>
      ${s.more ? `<p class="cn-spec">${esc(specLine(p))}</p>` : ''}${msg ? `<p class="cn-note m-${msg.level}">${esc(msg.message)}</p>` : ''}</td>
    <td class="cc-pr num">${c.best ? `<b data-flash="${esc(p.id)}">${priceHtml(c.best.totalAUD)}</b><span class="cp-shop">${esc(c.best.retailerName)}${c.best.pickup ? pickupTag : ''}</span>` : '<span class="dim">No price</span>'}</td>
    <td class="cc-ks num"><span class="ks-l">${esc(ks.label)} </span>${esc(ks.text)}</td>
    <td class="cc-sc">${scoreBtn(p.id, c.q, s.openScore === p.id)}</td>
    <td class="cc-fit">${FIT_WORD(c.level)}</td>${more}
    <td class="cc-act">${!bought && !isBase ? `<button class="btn sm" data-act="preview" data-slot="${s.slot}" data-id="${esc(p.id)}" data-k="cprev-${esc(p.id)}">Preview</button>` : ''}
      ${isBase && ctx.st.status !== 'needed' ? '' : `<button class="btn sm" data-act="plan" data-slot="${s.slot}" data-id="${esc(p.id)}" data-k="cplan-${esc(p.id)}">Choose</button>`}</td>
  </tr>${s.openScore === p.id ? `<tr class="sbd-row"><td colspan="${s.more ? 10 : 7}">${scoreBreakdown(c.q)}</td></tr>` : ''}`;
}

function sideHtml(s: CmpState, ctx: CmpCtx): string {
  const parts = s.picked.map(id => ctx.cands.find(c => c.part.id === id)).filter((c): c is Candidate => !!c);
  type CRow = { label: string; vals: (string | number | boolean | null)[]; better?: 'high' | 'low'; fmt: (v: string | number | boolean | null | undefined) => string };
  const rows: CRow[] = [
    { label: 'Quality score', vals: parts.map(c => c.q.score), better: 'high', fmt: v => (typeof v === 'number' ? `${v.toFixed(1)}/10` : '–') },
    { label: 'Best price', vals: parts.map(c => c.best?.totalAUD ?? null), better: 'low', fmt: v => (typeof v === 'number' ? money(v) : '–') },
    { label: 'Fit with your parts', vals: parts.map(c => LEVEL_META[c.level].label), fmt: fmtSpec },
    ...specRows(s.slot).map(r => ({ label: r.label, vals: parts.map(c => r.get(c.part) ?? null), better: r.better, fmt: fmtSpec })),
  ];
  const body = rows.map(r => {
    const strs = r.vals.map(v => JSON.stringify(v));
    const diff = new Set(strs).size > 1;
    if (s.diffOnly && !diff) return '';
    let win = -1;
    if (diff && r.better && r.vals.every(v => typeof v === 'number')) {
      const nums = r.vals as number[];
      const target = r.better === 'high' ? Math.max(...nums) : Math.min(...nums);
      if (nums.filter(n => n === target).length === 1) win = nums.indexOf(target);
    }
    return `<tr class="${diff ? 'diff' : ''}"><th scope="row">${esc(r.label)}${diff ? '<span class="sr"> (differs)</span>' : ''}</th>${r.vals.map((v, i) =>
      `<td class="${i === win ? 'win' : ''}">${esc(r.fmt(v))}${i === win ? '<span class="sr"> (best)</span>' : ''}</td>`).join('')}</tr>`;
  }).join('');
  return `<div class="side">
    <div class="side-bar"><button class="btn sm ghost" data-act="cmp-list" data-k="cmp-list">${ICON.chevron}<span>Back to all ${esc(SLOT_PLURAL[s.slot])}</span></button>
      <label class="switch"><input type="checkbox" data-cmp="diffOnly" ${s.diffOnly ? 'checked' : ''}><span class="sw-ui" aria-hidden="true"></span>Only differences</label></div>
    <div class="table-wrap side-wrap"><table class="side-t"><caption class="sr">Side-by-side specs. Rows that differ are highlighted; the best value in a row is marked.</caption>
      <thead><tr><th scope="col"><span class="sr">Spec</span></th>${parts.map(c => `<th scope="col"><b>${esc(c.part.name)}</b></th>`).join('')}</tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><th scope="row"><span class="sr">Actions</span></th>${parts.map(c => `<td>${ctx.st.status !== 'bought' && ctx.base?.id !== c.part.id ? `<button class="btn sm" data-act="preview" data-slot="${s.slot}" data-id="${esc(c.part.id)}">Preview</button>` : ''}<button class="btn sm primary" data-act="plan" data-slot="${s.slot}" data-id="${esc(c.part.id)}">Choose</button></td>`).join('')}</tr></tfoot>
    </table></div>
    <p class="cap">A dot marks the best figure in a row.</p></div>`;
}

function scatterHtml(list: Candidate[], ctx: CmpCtx): string {
  const pts = list.filter(c => c.best && c.part.perf).map(c => ({ id: c.part.id, name: c.part.name, short: shortName(c.part), price: c.best!.totalAUD, perf: c.part.perf!, base: ctx.base?.id === c.part.id, front: false }));
  if (pts.length < 2) return '';
  const fr = new Set(valueFrontier(pts).map(p => p.id));
  pts.forEach(p => { p.front = fr.has(p.id); });
  return `<figure class="scat" data-pts="${esc(JSON.stringify(pts))}" data-base-label="${esc(ctx.baseLabel)}">
    <figcaption><b>Price against speed</b><span class="scat-key"><span><i class="kd kd-front"></i>Best value</span><span><i class="kd"></i>Others</span>${ctx.base ? `<span><i class="kd kd-base"></i>${esc(ctx.baseLabel)}</span>` : ''}</span></figcaption>
    <div class="scat-plot"></div><div class="hist-tip scat-tip" role="status" aria-live="polite" hidden></div>
    <p class="cap">Higher and further left is better value. Speed: RTX 5060 Ti = 100.</p></figure>`;
}

export function compareHtml(s: CmpState, ctx: CmpCtx): string {
  const list = filtered(s, ctx);
  const range = priceRange(ctx);
  const max = s.maxPrice ?? range?.[1] ?? 0;
  const hasGlass = ctx.cands.some(c => c.part.glass);
  const hasRgb = ctx.cands.some(c => c.part.rgb);
  const chip = (k: keyof CmpState['f'], label: string) => `<button class="fchip" data-act="cmp-filter" data-f="${k}" aria-pressed="${s.f[k]}" data-k="f-${k}">${label}</button>`;
  const head = `<header class="dlg-head"><div><h2 id="compare-title">${ctx.base ? 'Compare' : 'Choose'} ${esc(ctx.base ? SLOT_PLURAL[s.slot] : `a ${SLOT_LABEL[s.slot].toLowerCase()}`)}</h2>
      ${ctx.base ? `<p class="dlg-sub">${esc(ctx.baseLabel)}: ${esc(ctx.base.name)}</p>` : ''}</div>
    <button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header>`;
  if (s.view === 'side' && s.picked.length >= 2) return `<div class="grab" aria-hidden="true"></div>${head}<div class="dlg-body cmp-body">${sideHtml(s, ctx)}</div>`;

  const filters = `<div class="fbar" role="group" aria-label="Filter ${esc(SLOT_PLURAL[s.slot])}">
    ${COLOURS.filter(k => ctx.cands.some(c => c.part.colour === k)).map(k => chip(k, `<i class="sw sw-${k}" aria-hidden="true"></i>${k[0]!.toUpperCase()}${k.slice(1)}`)).join('')}${hasRgb ? chip('rgb', '<i class="sw sw-rgb" aria-hidden="true"></i>RGB') : ''}${hasGlass ? chip('glass', 'Glass panel') : ''}
    ${chip('fits', 'Fits my parts')}${chip('stock', 'In stock')}
    ${range && range[1] > range[0] ? `<label class="frange"><span>Up to <output class="num" id="cmp-max-out">${money(max)}</output></span><input type="range" id="cmp-max" min="${range[0]}" max="${range[1]}" step="10" value="${max}" data-k="cmp-max" aria-valuetext="${esc(money(max))}"></label>` : ''}
    <label class="fsort"><span class="sr">Sort by</span><select id="cmp-sort" data-k="cmp-sort-sel">
      ${([['score', 'Quality score'], ['price', 'Lowest price'], ['value', 'Score per dollar'], ['spec', keySpecLabel(s.slot)], ['name', 'Name'], ['fresh', 'Recently checked']] as [SortKey, string][])
        .map(([k, l]) => `<option value="${k}" ${s.sort === k ? 'selected' : ''}>Sort: ${esc(l)}</option>`).join('')}</select></label></div>`;
  const count = `<div class="fcount"><p aria-live="polite"><span id="cmp-count">${list.length === ctx.cands.length ? `${list.length} ${esc(SLOT_PLURAL[s.slot])}${s.sort === 'score' ? ', highest score first' : ''}` : `Showing ${list.length} of ${ctx.cands.length}`}</span>${JSON.stringify(s.f) !== JSON.stringify(newCmp(s.slot).f) || s.maxPrice !== null ? ' <button class="linkish" data-act="cmp-reset" data-k="cmp-reset">Clear filters</button>' : ''}</p>
    <label class="switch"><input type="checkbox" data-cmp="more" ${s.more ? 'checked' : ''}><span class="sw-ui" aria-hidden="true"></span>More columns</label></div>`;
  const table = list.length ? `<div class="table-wrap ctable-wrap"><table class="ctable"><caption class="sr">${esc(SLOT_LABEL[s.slot])} options. Column headers sort the table.</caption>
    <thead><tr><th class="cc-sel"><span class="sr">Select</span></th>${sortTh(s, 'name', 'Part', 'cc-name')}${sortTh(s, 'price', 'Price', 'cc-pr')}
      ${sortTh(s, 'spec', keySpecLabel(s.slot), 'cc-ks')}${sortTh(s, 'score', 'Score', 'cc-sc')}<th class="cc-fit">Fit</th>${s.more ? `<th class="cc-dl">vs ${esc(ctx.baseLabel.toLowerCase())}</th><th class="cc-lk">Colour</th>${sortTh(s, 'fresh', 'Checked', 'cc-fr')}` : ''}<th class="cc-act"><span class="sr">Actions</span></th></tr></thead>
    <tbody>${list.map(c => rowHtml(c, s, ctx)).join('')}</tbody></table></div>`
    : `<p class="empty">Nothing matches these filters. <button class="linkish" data-act="cmp-reset">Clear filters</button></p>`;
  const tray = `<div class="tray${s.picked.length ? ' on' : ''}" aria-live="polite">${s.picked.length
    ? `<span class="tray-t"><b>${s.picked.length}</b> of ${MAX_PICK} picked</span><button class="btn sm primary" data-act="cmp-side" data-k="cmp-side" ${s.picked.length < 2 ? 'disabled' : ''}>Compare side by side</button><button class="btn sm ghost" data-act="cmp-clear" data-k="cmp-clear">Clear</button>`
    : `<span class="tray-t dim">Tick up to ${MAX_PICK} to see them side by side.</span>`}</div>`;
  const foot = `<div class="cmp-foot"><div class="dlg-foot">${ctx.st.status !== 'skip' && ctx.st.status !== 'bought' ? `<button class="btn sm ghost" data-act="skip" data-slot="${s.slot}">Skip this slot</button>` : ''}
      ${ctx.st.status === 'planned' ? `<button class="btn sm ghost" data-act="needed" data-slot="${s.slot}">Clear choice</button>` : ''}</div></div>`;
  return `<div class="grab" aria-hidden="true"></div>${head}
    <div class="dlg-body cmp-body">${filters}${count}${s.more ? scatterHtml(list, ctx) : ''}${table}${foot}</div>${tray}`;
}

// ---------- scatter ----------
const niceStep = (span: number, n: number) => {
  const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw;
};
interface SP { id: string; name: string; short: string; price: number; perf: number; base: boolean; front: boolean }

export function drawScatter(root: ParentNode) {
  root.querySelectorAll<HTMLElement>('figure.scat').forEach(fig => {
    const plot = fig.querySelector<HTMLElement>('.scat-plot')!;
    const tip = fig.querySelector<HTMLElement>('.scat-tip')!;
    const pts = JSON.parse(fig.dataset.pts ?? '[]') as SP[];
    const W = Math.max(280, Math.round(plot.clientWidth)), H = W < 500 ? 200 : 230;
    const m = { l: 44, r: 18, t: 18, b: 30 };
    const px = pts.map(p => p.price), py = pts.map(p => p.perf);
    let x0 = Math.min(...px), x1 = Math.max(...px), y0 = Math.min(...py), y1 = Math.max(...py);
    const xs = niceStep((x1 - x0) || 100, 4), ys = niceStep((y1 - y0) || 10, 3);
    x0 = Math.floor((x0 - xs * 0.3) / xs) * xs; x1 = Math.ceil((x1 + xs * 0.3) / xs) * xs;
    y0 = Math.floor((y0 - ys * 0.3) / ys) * ys; y1 = Math.ceil((y1 + ys * 0.3) / ys) * ys;
    const X = (v: number) => m.l + (v - x0) / (x1 - x0) * (W - m.l - m.r);
    const Y = (v: number) => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);
    const g: string[] = [];
    for (let v = y0; v <= y1 + 1e-9; v += ys) g.push(`<line class="g" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`);
    for (let v = x0; v <= x1 + 1e-9; v += xs) g.push(`<text class="ax" x="${X(v)}" y="${H - 8}" text-anchor="middle">$${Math.round(v).toLocaleString('en-AU')}</text>`);
    const front = pts.filter(p => p.front).sort((a, b) => a.price - b.price);
    const line = front.length > 1 ? `<polyline class="fline" points="${front.map(p => `${X(p.price)},${Y(p.perf)}`).join(' ')}"/>` : '';
    const ordered = pts.slice().sort((a, b) => Number(a.front) - Number(b.front));
    const dots = ordered.map(p => `<circle class="dot${p.front ? ' front' : ''}" cx="${X(p.price)}" cy="${Y(p.perf)}" r="5"/>`).join('');
    const base = pts.find(p => p.base);
    const ring = base ? `<circle class="basering" cx="${X(base.price)}" cy="${Y(base.perf)}" r="9.5"/>` : '';
    // Direct labels: frontier points and the current choice only, nudged to stay inside the plot.
    const labelled = pts.filter(p => p.front || p.base);
    // Try four spots around each point; keep the first that doesn't overlap a placed label or leave the plot.
    const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [];
    const labels = labelled.sort((a, b) => Number(b.base) - Number(a.base)).map(p => {
      const cx = X(p.price), cy = Y(p.perf);
      let txt = (p.base ? `${fig.dataset.baseLabel}: ` : '') + p.short;
      if (txt.length > 34) txt = txt.slice(0, 33) + '…';
      const w = txt.length * 6.1;
      const spots = [[1, -1], [-1, -1], [1, 1], [-1, 1]] as const;
      let pick: { x: number; y: number; anchor: string } | null = null;
      for (const [sx, sy] of spots) {
        const x = cx + sx * 9, y = cy + (sy < 0 ? -10 : 18);
        const b = { x0: sx > 0 ? x : x - w, x1: sx > 0 ? x + w : x, y0: y - 11, y1: y + 2 };
        if (b.x0 < m.l || b.x1 > W - 2 || b.y0 < 0 || b.y1 > H - m.b) continue;
        if (boxes.some(o => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0)) continue;
        if (pts.some(q => q !== p && X(q.price) > b.x0 - 5 && X(q.price) < b.x1 + 5 && Y(q.perf) > b.y0 - 5 && Y(q.perf) < b.y1 + 5)) continue;
        boxes.push(b); pick = { x, y, anchor: sx > 0 ? 'start' : 'end' }; break;
      }
      if (!pick) return '';
      return `<text class="lbl${p.base ? ' strong' : ''}" x="${pick.x}" y="${pick.y}" text-anchor="${pick.anchor}">${esc(txt)}</text>`;
    }).join('');
    const hits = pts.map(p => `<circle class="hit" tabindex="0" role="button" data-act="cmp-goto" data-id="${esc(p.id)}" data-tip="${esc(`${p.name}|${money(p.price)}|${p.perf}|${Math.round(p.price / p.perf * 100)}`)}" aria-label="${esc(`${p.name}: ${money(p.price)}, speed ${p.perf}${p.front ? ', on the best value line' : ''}${p.base ? ', ' + fig.dataset.baseLabel : ''}. Jump to it in the table.`)}" cx="${X(p.price)}" cy="${Y(p.perf)}" r="14"/>`).join('');
    plot.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Scatter chart of price against speed for ${pts.length} options">
      <text class="ax" x="${m.l}" y="10">Speed</text>${g.join('')}${line}${dots}${ring}${labels}${hits}</svg>`;
    const show = (el: Element) => {
      const [name, price, perf, per] = (el.getAttribute('data-tip') ?? '').split('|');
      tip.innerHTML = `<b>${esc(name)}</b><span>${esc(price)} · speed ${esc(perf)}</span><span>${esc(money(Number(per)))} per RTX 5060 Ti of speed</span>`;
      tip.hidden = false;
      const cx = Number(el.getAttribute('cx')), cy = Number(el.getAttribute('cy'));
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.max(0, Math.min(W - tw, cx - tw / 2))}px`;
      tip.style.top = `${Math.max(0, cy - tip.offsetHeight - 14) + plot.offsetTop}px`;
    };
    const hide = () => { tip.hidden = true; };
    plot.querySelectorAll('.hit').forEach(h => {
      h.addEventListener('pointerenter', () => show(h)); h.addEventListener('pointerleave', hide);
      h.addEventListener('focus', () => show(h)); h.addEventListener('blur', hide);
      h.addEventListener('keydown', e => { const k = (e as KeyboardEvent).key; if (k === 'Enter' || k === ' ') { e.preventDefault(); (h as unknown as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })); } });
    });
  });
}

