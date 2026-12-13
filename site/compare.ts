// The per-slot Compare view: filters, sortable candidates, pick up to 3 for a side-by-side spec table,
// and (for slots with a performance rating) a price-vs-speed scatter with the value frontier.
// Pure string builders plus one DOM pass (drawScatter); all clicks are handled by main.ts via data-act.
import type { Selection } from '../src/compat';
import { swapDelta, valueFrontier, type Candidate, type Tier, type TierKey } from '../src/recommend';
import type { AnyPart, Slot, SlotState } from '../src/types';
import { ICON } from './brand';
import {
  badge, fmtSpec, keySpec, keySpecLabel, LEVEL_META, moneyDelta, pctDelta, pickupTag, qualityDots, SLOT_LABEL, SLOT_PLURAL,
  specLine, specRows, swatches,
} from './ui';
import { agoShort, esc, money } from './util';

export type SortKey = 'value' | 'price' | 'spec' | 'quality' | 'looks' | 'fresh';
export interface CmpState {
  slot: Slot;
  f: { white: boolean; rgb: boolean; glass: boolean; fits: boolean; stock: boolean };
  maxPrice: number | null;
  sort: SortKey; dir: 1 | -1;
  picked: string[];
  view: 'list' | 'side';
  diffOnly: boolean;
}
export const newCmp = (slot: Slot): CmpState => ({
  slot, f: { white: false, rgb: false, glass: false, fits: false, stock: false }, maxPrice: null,
  sort: 'value', dir: 1, picked: [], view: 'list', diffOnly: false,
});
export const MAX_PICK = 3;

export interface CmpCtx {
  cands: Candidate[];
  tiers: Tier[];
  /** Current choice (bought/planned) or the suggested part. */
  base?: AnyPart;
  baseLabel: string;
  /** Selection with `base` in this slot, for deltas. */
  sel: Selection;
  st: SlotState;
  now: Date;
  checkedAt: (id: string) => string | null;
  priceOf: (id: string) => number | null;
  prefs: { white: boolean; rgb: boolean };
}

export const shortName = (p: AnyPart) =>
  (p.name.toLowerCase().startsWith(p.brand.toLowerCase() + ' ') ? p.name.slice(p.brand.length + 1) : p.name)
    .replace(/\b(Radeon|GeForce|Graphics Card|Gaming)\b/gi, '').replace(/\s{2,}/g, ' ').trim() || p.name;

const tierMap = (tiers: Tier[]) => {
  const m = new Map<string, TierKey[]>();
  for (const t of tiers) m.set(t.candidate.part.id, [...(m.get(t.candidate.part.id) ?? []), t.key]);
  return m;
};
export const tierPills = (keys: TierKey[] | undefined, tiers: Tier[]) =>
  (keys ?? []).map(k => `<span class="tier tier-${k}">${esc(tiers.find(t => t.key === k)!.label)}</span>`).join('');

function filtered(s: CmpState, ctx: CmpCtx): Candidate[] {
  const { f } = s;
  const list = ctx.cands.filter(c =>
    (!f.white || c.part.colour === 'white') && (!f.rgb || c.part.rgb) && (!f.glass || c.part.glass) &&
    (!f.fits || c.level !== 'fail') && (!f.stock || !!c.best) &&
    (s.maxPrice === null || (c.best ? c.best.totalAUD <= s.maxPrice : !f.stock)));
  const order = new Map(ctx.cands.map((c, i) => [c.part.id, i]));
  const num = (v: number | null | undefined) => (v === null || v === undefined ? null : v);
  const key = (c: Candidate): number | null => {
    switch (s.sort) {
      case 'value': return order.get(c.part.id)!;
      case 'price': return num(c.best?.totalAUD);
      case 'spec': return num(keySpec(c.part).value);
      case 'quality': return c.part.quality;
      case 'looks': return (c.part.colour === 'white' ? 2 : 0) + (c.part.rgb ? 1 : 0) + (c.part.glass ? 1 : 0);
      case 'fresh': { const t = ctx.checkedAt(c.part.id); return t ? new Date(t).getTime() : null; }
    }
  };
  // Natural direction: value/price ascending; spec/quality/looks/fresh descending. `dir` flips it.
  const natural = s.sort === 'value' || s.sort === 'price' ? 1 : -1;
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
  const natural = key === 'value' || key === 'price' ? 1 : -1;
  const asc = on ? natural * s.dir === 1 : false;
  return `<th class="${cls}" aria-sort="${on ? (asc ? 'ascending' : 'descending') : 'none'}"><button class="th-sort${on ? ' on' : ''}" data-act="cmp-sort" data-sort="${key}" data-k="sort-${key}">${esc(label)}<span class="arr" aria-hidden="true">${on ? (asc ? '↑' : '↓') : ''}</span></button></th>`;
};

function rowHtml(c: Candidate, s: CmpState, ctx: CmpCtx, tm: Map<string, TierKey[]>): string {
  const p = c.part;
  const isBase = ctx.base?.id === p.id;
  const picked = s.picked.includes(p.id);
  const full = s.picked.length >= MAX_PICK && !picked;
  const d = ctx.base && !isBase ? swapDelta(ctx.sel, p, ctx.priceOf) : null;
  const msgs = c.checks.filter(x => x.level === 'fail' || x.level === 'warn');
  const note = msgs[0]?.message ?? c.why.find(w => !/^\d+% of an RTX/.test(w)) ?? '';
  const ks = keySpec(p);
  const t = ctx.checkedAt(p.id);
  const bought = ctx.st.status === 'bought';
  return `<tr class="crow${isBase ? ' is-base' : ''}${c.level === 'fail' ? ' failing' : ''}${picked ? ' is-picked' : ''}" id="c-${esc(p.id)}" data-id="${esc(p.id)}" data-price="${c.best?.totalAUD ?? ''}">
    <td class="cc-sel"><label class="cbx"><input type="checkbox" data-pick="${esc(p.id)}" data-k="pick-${esc(p.id)}" ${picked ? 'checked' : ''} ${full ? 'disabled' : ''}><span class="cbx-ui" aria-hidden="true"></span><span class="sr">Add ${esc(p.name)} to side-by-side comparison</span></label></td>
    <td class="cc-name"><div class="cn-top"><b class="cn">${esc(p.name)}</b>${isBase ? `<span class="base-mark">${esc(ctx.baseLabel)}</span>` : ''}</div>
      <div class="cn-tiers">${tierPills(tm.get(p.id), ctx.tiers)}${p.verified ? '' : '<span class="tag tag-unv" title="Specs not yet confirmed on the maker\'s page">Unconfirmed specs</span>'}</div>
      <p class="cn-spec">${esc(specLine(p))}</p>${note ? `<p class="cn-note${msgs[0] ? ' m-' + msgs[0].level : ''}">${esc(note)}</p>` : ''}</td>
    <td class="cc-pr num">${c.best ? `<b data-flash="${esc(p.id)}">${money(c.best.totalAUD)}</b><span class="cp-shop">${esc(c.best.retailerName)}${c.best.pickup ? pickupTag : ''}</span>` : '<span class="dim">No price</span>'}</td>
    <td class="cc-dl">${isBase ? `<span class="dim">${esc(ctx.baseLabel.toLowerCase())}</span>` : d ? `${moneyDelta(d.priceAUD)}${pctDelta(d.perfPct)}` : '<span class="dim">–</span>'}</td>
    <td class="cc-ks num"><span class="ks-l">${esc(ks.label)} </span>${esc(ks.text)}</td>
    <td class="cc-q">${qualityDots(p.quality)}</td>
    <td class="cc-fit">${badge(c.level, true)}</td>
    <td class="cc-lk">${swatches(p)}</td>
    <td class="cc-fr">${t ? `<span class="dim">${esc(agoShort(t, ctx.now))}</span>` : '<span class="dim">–</span>'}</td>
    <td class="cc-act">${!bought && !isBase ? `<button class="btn sm" data-act="preview" data-slot="${s.slot}" data-id="${esc(p.id)}" data-k="cprev-${esc(p.id)}">Preview</button>` : ''}
      ${isBase && ctx.st.status !== 'needed' ? '' : `<button class="btn sm primary" data-act="plan" data-slot="${s.slot}" data-id="${esc(p.id)}" data-k="cplan-${esc(p.id)}">Use this</button>`}</td>
  </tr>`;
}

function sideHtml(s: CmpState, ctx: CmpCtx): string {
  const parts = s.picked.map(id => ctx.cands.find(c => c.part.id === id)).filter((c): c is Candidate => !!c);
  type CRow = { label: string; vals: (string | number | boolean | null)[]; better?: 'high' | 'low'; fmt: (v: string | number | boolean | null | undefined) => string };
  const rows: CRow[] = [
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
      <thead><tr><th scope="col"><span class="sr">Spec</span></th>${parts.map(c => `<th scope="col"><b>${esc(c.part.name)}</b>${tierPills(tierMap(ctx.tiers).get(c.part.id), ctx.tiers)}</th>`).join('')}</tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><th scope="row"><span class="sr">Actions</span></th>${parts.map(c => `<td>${ctx.st.status !== 'bought' && ctx.base?.id !== c.part.id ? `<button class="btn sm" data-act="preview" data-slot="${s.slot}" data-id="${esc(c.part.id)}">Preview</button>` : ''}<button class="btn sm primary" data-act="plan" data-slot="${s.slot}" data-id="${esc(c.part.id)}">Use this</button></td>`).join('')}</tr></tfoot>
    </table></div>
    <p class="fine">Highlighted rows differ. A dot marks the best figure where higher or lower is clearly better.</p></div>`;
}

function scatterHtml(list: Candidate[], ctx: CmpCtx): string {
  const pts = list.filter(c => c.best && c.part.perf).map(c => ({ id: c.part.id, name: c.part.name, short: shortName(c.part), price: c.best!.totalAUD, perf: c.part.perf!, base: ctx.base?.id === c.part.id, front: false }));
  if (pts.length < 2) return '';
  const fr = new Set(valueFrontier(pts).map(p => p.id));
  pts.forEach(p => { p.front = fr.has(p.id); });
  return `<figure class="scat" data-pts="${esc(JSON.stringify(pts))}" data-base-label="${esc(ctx.baseLabel)}">
    <figcaption><b>Price against speed</b><span class="scat-key"><span><i class="kd kd-front"></i>Best value line</span><span><i class="kd"></i>Other cards</span>${ctx.base ? `<span><i class="kd kd-base"></i>${esc(ctx.baseLabel)}</span>` : ''}</span></figcaption>
    <div class="scat-plot"></div><div class="hist-tip scat-tip" role="status" aria-live="polite" hidden></div>
    <p class="fine">Up and to the left is better value. The line joins cards that nothing else beats on both price and speed. Speed is 1440p gaming relative to an RTX 5060 Ti (100). Select a dot to jump to that card.</p></figure>`;
}

export function compareHtml(s: CmpState, ctx: CmpCtx): string {
  const tm = tierMap(ctx.tiers);
  const list = filtered(s, ctx);
  const range = priceRange(ctx);
  const max = s.maxPrice ?? range?.[1] ?? 0;
  const hasGlass = ctx.cands.some(c => c.part.glass);
  const hasLooks = ctx.cands.some(c => c.part.colour === 'white' || c.part.rgb);
  const chip = (k: keyof CmpState['f'], label: string) => `<button class="fchip" data-act="cmp-filter" data-f="${k}" aria-pressed="${s.f[k]}" data-k="f-${k}">${label}</button>`;
  const head = `<header class="dlg-head"><div><h2 id="compare-title">Compare ${esc(SLOT_PLURAL[s.slot])}</h2>
      <p class="dlg-sub">${ctx.base ? `${esc(ctx.baseLabel)}: ${esc(ctx.base.name)}. ` : ''}<span class="hide-s">Every option is checked against the parts you already have.</span></p></div>
    <button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header>`;
  if (s.view === 'side' && s.picked.length >= 2) return `<div class="grab" aria-hidden="true"></div>${head}<div class="dlg-body cmp-body">${sideHtml(s, ctx)}</div>`;

  const filters = `<div class="fbar" role="group" aria-label="Filter ${esc(SLOT_PLURAL[s.slot])}">
    ${hasLooks ? chip('white', '<i class="sw sw-white" aria-hidden="true"></i>White') + chip('rgb', '<i class="sw sw-rgb" aria-hidden="true"></i>RGB') : ''}${hasGlass ? chip('glass', 'Glass') : ''}
    ${chip('fits', 'Fits my parts')}${chip('stock', 'In stock')}
    ${range && range[1] > range[0] ? `<label class="frange"><span>Up to <output class="num" id="cmp-max-out">${money(max)}</output></span><input type="range" id="cmp-max" min="${range[0]}" max="${range[1]}" step="10" value="${max}" data-k="cmp-max" aria-valuetext="${esc(money(max))}"></label>` : ''}
    <label class="fsort"><span class="sr">Sort by</span><select id="cmp-sort" data-k="cmp-sort-sel">
      ${([['value', 'Best value'], ['price', 'Price'], ['spec', keySpecLabel(s.slot)], ['quality', 'Quality'], ['looks', 'Looks'], ['fresh', 'Recently checked']] as [SortKey, string][])
        .map(([k, l]) => `<option value="${k}" ${s.sort === k ? 'selected' : ''}>Sort: ${esc(l)}</option>`).join('')}</select></label></div>`;
  const count = `<p class="fcount" aria-live="polite"><span id="cmp-count">${list.length === ctx.cands.length ? `${list.length} ${esc(SLOT_PLURAL[s.slot])}` : `Showing ${list.length} of ${ctx.cands.length}`}</span>${Object.values(s.f).some(Boolean) || s.maxPrice !== null ? ' <button class="linkish" data-act="cmp-reset" data-k="cmp-reset">Clear filters</button>' : ''}</p>`;
  const table = list.length ? `<div class="table-wrap ctable-wrap"><table class="ctable"><caption class="sr">${esc(SLOT_LABEL[s.slot])} options. Column headers sort the table.</caption>
    <thead><tr><th class="cc-sel"><span class="sr">Select</span></th>${sortTh(s, 'value', 'Part (best value first)', 'cc-name')}${sortTh(s, 'price', 'Price', 'cc-pr')}<th class="cc-dl">vs ${esc(ctx.baseLabel.toLowerCase())}</th>
      ${sortTh(s, 'spec', keySpecLabel(s.slot), 'cc-ks')}${sortTh(s, 'quality', 'Quality', 'cc-q')}<th class="cc-fit">Fit</th>${sortTh(s, 'looks', 'Looks', 'cc-lk')}${sortTh(s, 'fresh', 'Checked', 'cc-fr')}<th class="cc-act"><span class="sr">Actions</span></th></tr></thead>
    <tbody>${list.map(c => rowHtml(c, s, ctx, tm)).join('')}</tbody></table></div>`
    : `<p class="empty">Nothing matches these filters. <button class="linkish" data-act="cmp-reset">Clear filters</button></p>`;
  const tierNotes = ctx.tiers.length ? `<ul class="tier-notes">${ctx.tiers.map(t => `<li><span class="tier tier-${t.key}">${esc(t.label)}</span><span><b>${esc(shortName(t.candidate.part))}</b>. ${esc(t.reason)}</span></li>`).join('')}</ul>` : '';
  const tray = `<div class="tray${s.picked.length ? ' on' : ''}" aria-live="polite">${s.picked.length
    ? `<span class="tray-t"><b>${s.picked.length}</b> of ${MAX_PICK} picked</span><button class="btn sm primary" data-act="cmp-side" data-k="cmp-side" ${s.picked.length < 2 ? 'disabled' : ''}>Compare side by side</button><button class="btn sm ghost" data-act="cmp-clear" data-k="cmp-clear">Clear</button>`
    : `<span class="tray-t dim">Tick up to ${MAX_PICK} to compare their specs side by side.</span>`}</div>`;
  const foot = `<div class="cmp-foot"><div class="prefs" role="group" aria-label="Best value ranking"><span class="prefs-l">Best value counts looks</span>
      <label class="switch"><input type="checkbox" data-pref="white" ${ctx.prefs.white ? 'checked' : ''}><span class="sw-ui" aria-hidden="true"></span>White</label>
      <label class="switch"><input type="checkbox" data-pref="rgb" ${ctx.prefs.rgb ? 'checked' : ''}><span class="sw-ui" aria-hidden="true"></span>RGB</label></div>
    <div class="dlg-foot">${ctx.st.status !== 'skip' && ctx.st.status !== 'bought' ? `<button class="btn sm ghost" data-act="skip" data-slot="${s.slot}">Skip this slot</button>` : ''}
      ${ctx.st.status === 'planned' ? `<button class="btn sm ghost" data-act="needed" data-slot="${s.slot}">Clear choice</button>` : ''}</div></div>`;
  return `<div class="grab" aria-hidden="true"></div>${head}
    <div class="dlg-body cmp-body">${filters}${count}${scatterHtml(list, ctx)}${table}${tierNotes}${foot}</div>${tray}`;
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
    const ring = base ? `<circle class="ring" cx="${X(base.price)}" cy="${Y(base.perf)}" r="9.5"/>` : '';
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

