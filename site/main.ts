import { checkBuild, estimateDrawW, worst, type Check, type Level, type Selection } from '../src/compat';
import { bestOffer, rankOffers, STALE_HOURS, type RankedOffer } from '../src/pricing';
import {
  betterDeals, buildPresets, candidatesFor, estimateFps, perfLabel, pickDefault, selectionFrom, swapDelta, tiersFor,
  type Candidate, type Preset, type Prefs, type SwapDelta, type Tier, type TierKey,
} from '../src/recommend';
import { dataUrl, SLOTS, type AnyPart, type BuildState, type HistoryFile, type PricesFile, type Retailer, type Slot, type SlotState } from '../src/types';
import { ICON, markSvg, SLOT_ICON, wordmarkSvg } from './brand';
import { chartSlot, drawCharts, wireCharts } from './chart';
import { compareHtml, drawScatter, MAX_PICK, newCmp, shortName, type CmpCtx, type CmpState, type SortKey } from './compare';
import { initRig, updateRig, type RigState } from './rig3d';
import {
  badge, ext, LEVEL_META, LEVELS, liveUrl, moneyDelta, pctDelta, pickupTag, plural, SLOT_LABEL, specLine, STATUS_LABEL, tags, userNote,
} from './ui';
import { ago, agoShort, dateLabel, DEFAULT_REPO, dispatchWorkflow, esc, guessRepo, hoursAgo, money, safeUrl, saveFileToGitHub, todayISO } from './util';

// ================= state =================
const LS = { build: 'pcbt.build', settings: 'pcbt.settings', prefs: 'pcbt.prefs' };
interface Settings { owner: string; repo: string; token: string }
interface UiPrefs { white: boolean; rgb: boolean }

const REFRESH_MS = 2 * 60e3;
const POLL_MS = 20e3;
const POLL_MAX_MS = 6 * 60e3;

let catalog: AnyPart[] = [];
let retailers: Retailer[] = [];
let build: BuildState;
let published = '';           // JSON of build.json as published in the repo
let prices: PricesFile | null = null;
let history: HistoryFile | null = null;
let pricesFrom: 'live' | 'bundled' | null = null;
let pricesRaw = '';
let lastFetch = 0;
let settings: Settings = { owner: '', repo: '', token: '' };
let uiPrefs: UiPrefs = { white: true, rgb: false };
let boughtCtx: { slot: Slot; partId: string } | null = null;
/** A swap being previewed in its row (totals, checks and the 3D rig show it) until confirmed or cancelled. */
let preview: { slot: Slot; partId: string } | null = null;
/** Compare view state while the dialog is open. */
let cmp: CmpState | null = null;
let lastD: Derived | null = null;
let lastPresets: Preset[] = [];
const openRows = new Set<Slot>();
const openDetails = new Set<string>();
/** "Check now" requests waiting for the scraper: partId → click time (ms). */
const pending = new Map<string, number>();

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const dlg = (id: string) => $<HTMLDialogElement>(id);
const byId = (id: string | null | undefined) => (id ? catalog.find(p => p.id === id) : undefined);
const prefsObj = (): Prefs => ({ colour: uiPrefs.white ? 'white' : null, rgb: uiPrefs.rgb });
const shopName = (id: string) => retailers.find(r => r.id === id)?.name ?? id;
const repoRef = () => {
  const g = guessRepo();
  return { owner: settings.owner || g.owner || DEFAULT_REPO.owner, repo: settings.repo || g.repo || DEFAULT_REPO.repo };
};
const withPart = (sel: Selection, p: AnyPart): Selection => ({ ...sel, [p.slot]: p });

function loadLS<T>(key: string): T | null {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : null; } catch { return null; }
}
function saveLS(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }

async function fetchText(path: string): Promise<string | null> {
  try {
    const res = await fetch(path, { cache: 'no-store' });
    return res.ok ? await res.text() : null;
  } catch { return null; }
}
const parse = <T>(txt: string | null): T | null => { try { return txt ? (JSON.parse(txt) as T) : null; } catch { return null; } };
async function fetchJson<T>(path: string): Promise<T | null> { return parse<T>(await fetchText(path)); }

const validBuild = (b: unknown): b is BuildState =>
  !!b && typeof b === 'object' && !!(b as BuildState).slots && SLOTS.every(s => !!(b as BuildState).slots[s]);
const validPrices = (p: PricesFile | null): p is PricesFile => !!p && typeof p === 'object' && !!p.parts && !!p.updatedAt;

function persist() { saveLS(LS.build, build); }
let toastTimer = 0;
let toastUndo: (() => void) | null = null;
function toast(msg: string, err = false, undo?: () => void) {
  const t = $('toast');
  toastUndo = undo ?? null;
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button class="toast-act" data-act="undo" data-k="undo">Undo</button>' : ''}`;
  t.className = 'toast show' + (err ? ' err' : '') + (undo ? ' has-act' : '');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.className = 'toast'; toastUndo = null; }, err ? 7000 : undo ? 8000 : 3800);
}
/** Run a build edit with an Undo button in the toast. */
function undoable(msg: string, fn: () => void) {
  const before = JSON.stringify(build);
  fn();
  persist(); render();
  toast(msg, false, () => { build = JSON.parse(before) as BuildState; preview = null; persist(); render(); toast('Undone.'); });
}
const buildJson = () => JSON.stringify(build, null, 2) + '\n';
const isDirty = () => buildJson().trim() !== published.trim();

// ================= prices: live data branch, bundled fallback =================
const minuteStamp = () => Math.floor(Date.now() / 60e3);
async function loadPrices(): Promise<{ text: string | null; hist: HistoryFile | null; from: 'live' | 'bundled' | null }> {
  const { owner, repo } = repoRef();
  const q = `?t=${minuteStamp()}`;
  const [lt, lh] = await Promise.all([fetchText(dataUrl(owner, repo, 'prices/latest.json') + q), fetchJson<HistoryFile>(dataUrl(owner, repo, 'prices/history.json') + q)]);
  if (validPrices(parse<PricesFile>(lt))) return { text: lt, hist: lh, from: 'live' };
  const [bt, bh] = await Promise.all([fetchText('./prices/latest.json'), fetchJson<HistoryFile>('./prices/history.json')]);
  if (validPrices(parse<PricesFile>(bt))) return { text: bt, hist: lh ?? bh, from: 'bundled' };
  return { text: null, hist: lh ?? bh, from: null };
}

function bestMap(now = new Date()): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of catalog) {
    const b = prices?.parts[p.id] ? bestOffer(prices.parts[p.id]!.offers, retailers, now) : null;
    if (b) m.set(p.id, b.totalAUD);
  }
  return m;
}

/** Fetch prices; re-render only if something changed, keeping open rows, focus and scroll, then flash changed prices. */
async function refreshPrices(manual = false): Promise<boolean> {
  const r = await loadPrices();
  lastFetch = Date.now();
  const histChanged = JSON.stringify(r.hist) !== JSON.stringify(history);
  if (r.text === pricesRaw && !histChanged && r.from === pricesFrom) {
    tickLabels();
    if (manual) toast('Prices are up to date.');
    return false;
  }
  const before = bestMap();
  pricesRaw = r.text ?? '';
  prices = parse<PricesFile>(r.text);
  if (!validPrices(prices)) prices = null;
  history = r.hist && typeof r.hist === 'object' ? r.hist : null;
  pricesFrom = r.from;
  render();
  const after = bestMap();
  const changed = [...after].filter(([id, v]) => before.has(id) && before.get(id) !== v).map(([id]) => id);
  flash(changed);
  if (manual) toast(changed.length ? `${plural(changed.length, 'price')} changed.` : 'Prices refreshed.');
  return true;
}

function flash(ids: string[]) {
  for (const id of ids) {
    document.querySelectorAll<HTMLElement>(`[data-flash="${CSS.escape(id)}"]`).forEach(el => {
      el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
      window.setTimeout(() => el.classList.remove('flash'), 2600);
    });
  }
}

let refreshTimer = 0;
function scheduleRefresh() {
  window.clearTimeout(refreshTimer);
  if (document.hidden) return;
  refreshTimer = window.setTimeout(() => { void refreshPrices().finally(scheduleRefresh); }, REFRESH_MS);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { window.clearTimeout(refreshTimer); return; }
  if (Date.now() - lastFetch >= REFRESH_MS) void refreshPrices().finally(scheduleRefresh); else scheduleRefresh();
  tickLabels();
});

// ================= derived data =================
interface Row {
  slot: Slot; st: SlotState;
  part?: AnyPart;            // chosen part (bought / planned)
  base?: AnyPart;            // chosen part, or the best-value suggestion for "to choose"
  shownPart?: AnyPart;       // base, or the part being previewed
  previewing: boolean;
  /** Selection with `base` in this slot: the reference point for swap deltas. */
  baseSel: Selection;
  delta: SwapDelta | null;   // shownPart vs base while previewing
  cands: Candidate[];
  tiers: Tier[];
  offers: RankedOffer[];     // for shownPart
  offer: RankedOffer | null; // best fresh offer, else the newest stale one
  level: Level | null;
  fit: Check[];              // compatibility checks that involve shownPart
  checkedAt: string | null;
  stale: boolean;
}
interface Derived {
  sel: Selection; rigSel: Selection; now: Date; checks: Check[];
  rows: Record<Slot, Row>;
  price: Map<string, number>;
  estimate: number; missing: number; spent: number;
  /** Change in projected total caused by the preview. */
  previewDelta: number | null;
}
function checkedAtFor(partId: string): string | null {
  const p = prices?.parts[partId]; if (!p) return null;
  if (p.checkedAt) return p.checkedAt;
  const seen = p.offers.map(o => o.seenAt).filter(Boolean).sort();
  return seen[seen.length - 1] ?? null;
}
function derive(): Derived {
  const now = new Date();
  const price = bestMap(now);
  const priceOf = (id: string) => price.get(id) ?? null;
  const chosen = selectionFrom(build, catalog);
  const pv = preview && build.slots[preview.slot].status !== 'bought' ? byId(preview.partId) : undefined;
  if (preview && !pv) preview = null;
  const sel: Selection = pv ? withPart(chosen, pv) : chosen;
  const checks = checkBuild(sel);
  const rows = {} as Record<Slot, Row>;
  const rigSel: Selection = { ...sel };
  let estimate = 0, missing = 0, spent = 0, previewDelta: number | null = null;
  for (const slot of SLOTS) {
    const st = build.slots[slot];
    const part = st.status === 'bought' || st.status === 'planned' ? byId(st.partId) : undefined;
    const cands = st.status === 'skip' ? [] : candidatesFor(slot, chosen, catalog, prices, retailers, prefsObj(), now);
    const tiers = st.status === 'skip' ? [] : tiersFor(cands);
    const sugg = !part && st.status === 'needed' ? pickDefault(cands) : null;
    const base = part ?? sugg?.part;
    const previewing = !!pv && pv.slot === slot;
    const shownPart = previewing ? pv : base;
    const baseSel: Selection = base ? withPart(chosen, base) : chosen;
    const delta = previewing && pv ? swapDelta(baseSel, pv, priceOf) : null;
    if (previewing && delta) previewDelta = delta.priceAUD;
    let level: Level | null = null, fit: Check[] = [];
    if (part || previewing) {
      fit = checks.filter(c => c.partIds.includes(shownPart!.id));
      level = fit.length ? worst(fit) : null;
    } else if (sugg) { fit = sugg.checks; level = sugg.checks.length ? sugg.level : null; }
    if (shownPart && !rigSel[slot] && st.status !== 'skip') (rigSel as Record<string, AnyPart>)[slot] = shownPart;
    const offers = shownPart ? rankOffers(prices?.parts[shownPart.id]?.offers ?? [], retailers, now) : [];
    const offer = offers.find(o => !o.stale) ?? offers[0] ?? null;
    const checkedAt = shownPart ? checkedAtFor(shownPart.id) : null;
    const stale = checkedAt ? hoursAgo(checkedAt, now) > STALE_HOURS : false;
    rows[slot] = { slot, st, part, base, shownPart, previewing, baseSel, delta, cands, tiers, offers, offer, level, fit, checkedAt, stale };
    if (st.status === 'bought') spent += st.paidAUD ?? 0;
    else if (st.status !== 'skip') {
      const fresh = offer && !offer.stale ? offer : null;
      if (fresh) estimate += fresh.totalAUD; else missing++;
    }
  }
  const d = { sel, rigSel, now, checks, rows, price, estimate, missing, spent, previewDelta };
  lastD = d;
  return d;
}
const baseLabel = (r: Row) => (r.st.status === 'bought' ? 'Bought' : r.part ? 'Yours' : 'Suggested');

// ================= small renderers =================
function agoSpan(iso: string | null, fmt: 'short' | 'long', now: Date, prefix = '') {
  if (!iso) return '';
  return `<span data-ago="${esc(iso)}" data-fmt="${fmt}" data-prefix="${esc(prefix)}">${esc(prefix + (fmt === 'short' ? agoShort(iso, now) : ago(iso, now)))}</span>`;
}
function tickLabels() {
  const now = new Date();
  document.querySelectorAll<HTMLElement>('[data-ago]').forEach(el => {
    el.textContent = (el.dataset.prefix ?? '') + (el.dataset.fmt === 'short' ? agoShort(el.dataset.ago!, now) : ago(el.dataset.ago!, now));
  });
  document.querySelectorAll<HTMLElement>('[data-elapsed]').forEach(el => {
    const s = Math.max(0, Math.round((Date.now() - Number(el.dataset.elapsed)) / 1000));
    el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  });
}

// ================= top bar =================
function meterHtml(d: Derived, cls = ''): string {
  const bud = build.budgetAUD && build.budgetAUD > 0 ? build.budgetAUD : null;
  const total = d.spent + d.estimate;
  const segs: string[] = [];
  for (const slot of SLOTS) {
    const r = d.rows[slot];
    if (r.st.status === 'bought' && r.st.paidAUD) segs.push(`<i class="seg paid" style="flex-grow:${r.st.paidAUD}" title="${esc(`${SLOT_LABEL[slot]}: ${money(r.st.paidAUD)} paid`)}"></i>`);
  }
  for (const slot of SLOTS) {
    const r = d.rows[slot];
    if ((r.st.status === 'planned' || r.st.status === 'needed') && r.offer && !r.offer.stale)
      segs.push(`<i class="seg est" style="flex-grow:${r.offer.totalAUD}" title="${esc(`${SLOT_LABEL[slot]}: about ${money(r.offer.totalAUD)} to go`)}"></i>`);
  }
  if (bud && bud > total) segs.push(`<i class="seg rest" style="flex-grow:${bud - total}" title="${esc(`${money(bud - total)} left in the budget`)}"></i>`);
  if (!segs.length) segs.push('<i class="seg rest" style="flex-grow:1"></i>');
  const over = bud && total > bud ? total - bud : 0;
  const marker = over ? `<b class="meter-over" style="left:${(bud! / total * 100).toFixed(2)}%" title="${esc(money(over))} over budget"></b>` : '';
  const label = bud
    ? `Spent ${money(d.spent)} and about ${money(d.estimate)} to finish, against a ${money(bud)} budget${over ? `: ${money(over)} over` : `: ${money(bud - total)} to spare`}.`
    : `Spent ${money(d.spent)} and about ${money(d.estimate)} to finish. No budget set.`;
  return `<div class="meter ${cls}${over ? ' over' : ''}" role="img" aria-label="${esc(label)}"><div class="meter-bar">${segs.join('')}${marker}</div></div>`;
}
function budgetCaption(d: Derived): string {
  const bud = build.budgetAUD && build.budgetAUD > 0 ? build.budgetAUD : null;
  const total = d.spent + d.estimate;
  if (!bud) return '<button class="linkish" data-act="settings" data-k="set-budget">Set a budget</button>';
  const over = total - bud;
  return over > 0 ? `<span class="over-txt">${money(over)} over the ${money(bud)} budget</span>` : `<span>${money(-over)} under the ${money(bud)} budget</span>`;
}
function freshState(now: Date): { cls: string } {
  if (!prices) return { cls: 'none' };
  const h = hoursAgo(prices.updatedAt, now);
  return { cls: h > STALE_HOURS ? 'stale' : pricesFrom === 'live' ? 'live' : 'cached' };
}
const previewFig = (d: Derived) => (d.previewDelta !== null && Math.round(d.previewDelta) !== 0
  ? `<span class="fig-d" title="Change if you use the part you're previewing">${moneyDelta(d.previewDelta)}</span>` : '');
function topbarHtml(d: Derived): string {
  const fs = freshState(d.now);
  const fresh = prices
    ? `<span class="dot dot-${fs.cls}" aria-hidden="true"></span><span class="fresh-txt"><span class="lbl-long">Prices </span>${agoSpan(prices.updatedAt, 'long', d.now)}</span>`
    : `<span class="dot dot-none" aria-hidden="true"></span><span class="fresh-txt">No prices yet</span>`;
  const hasToken = !!settings.token;
  const dirty = isDirty();
  const save = dirty
    ? hasToken ? `<button class="btn primary sm tb-save" data-act="save-gh" data-k="save-gh">${ICON.save}<span>Save to GitHub</span></button>`
      : `<button class="chip-btn tb-save" data-act="settings" data-k="dirty" title="Your edits are saved in this browser. Download build.json or add a GitHub token in Settings to keep them elsewhere.">Edits in this browser</button>`
    : '';
  const total = d.spent + d.estimate;
  return `<div class="tb-inner">
    <a class="brand" href="#top" aria-label="OptiRig, back to top">${markSvg(26)}${wordmarkSvg(17)}</a>
    <dl class="tb-figs">
      <div class="fig"><dt>Spent</dt><dd class="num">${money(d.spent)}</dd></div>
      <div class="fig"><dt>To finish</dt><dd class="num">${d.estimate === 0 && d.missing ? '–' : money(d.estimate)}</dd></div>
      <div class="fig fig-proj${d.previewDelta !== null ? ' is-prev' : ''}"><dt>Projected</dt><dd class="num">${money(total)}${previewFig(d)}</dd></div>
      <div class="fig fig-bud"><dt>Budget</dt><dd class="num">${build.budgetAUD ? `<span class="${total > build.budgetAUD ? 'over-txt' : ''}">${money(build.budgetAUD)}</span>` : '<button class="linkish" data-act="settings" data-k="tb-budget">Set one</button>'}</dd></div>
    </dl>
    <button class="fresh" data-act="sources" data-k="sources" aria-label="Price freshness and sources">${fresh}</button>
    ${save}
    <button class="icon-btn gear${dirty ? ' has-dot' : ''}" data-act="settings" data-k="settings" aria-label="Settings${dirty ? ' (you have edits not saved to GitHub)' : ''}">${ICON.gear}</button>
  </div>${meterHtml(d, 'tb-strip')}`;
}

// ================= parts list =================
type ChipKey = TierKey | 'alt';
/** Unique candidates from the tier picks, in tier order, each with all the tiers it holds;
 *  topped up with next-best-value "runner-up" parts so there are up to 3 alternatives besides the current one. */
function chipList(r: Row): { c: Candidate; keys: ChipKey[] }[] {
  const out: { c: Candidate; keys: ChipKey[] }[] = [];
  for (const t of r.tiers) {
    const e = out.find(x => x.c.part.id === t.candidate.part.id);
    if (e) e.keys.push(t.key); else out.push({ c: t.candidate, keys: [t.key] });
  }
  const others = () => out.filter(x => x.c.part.id !== r.base?.id).length;
  for (const c of r.cands) {
    if (others() >= 3) break;
    if (c.level === 'fail' || !c.best || c.part.id === r.base?.id || out.some(x => x.c.part.id === c.part.id)) continue;
    out.push({ c, keys: ['alt'] });
  }
  // Alternatives first; the current/suggested part closes the strip as the reference point.
  return [...out.filter(x => x.c.part.id !== r.base?.id), ...out.filter(x => x.c.part.id === r.base?.id)];
}
const CHIP_TIER: Record<ChipKey, string> = { budget: 'Budget', value: 'Best value', premium: 'Premium', pretty: 'Prettiest', alt: 'Runner-up' };
/** Shorter words when a chip holds several labels, so it stays two lines tall. */
const CHIP_TIER_SHORT: Record<ChipKey, string> = { budget: 'Budget', value: 'Value', premium: 'Premium', pretty: 'Pretty', alt: 'Runner-up' };

function boughtLine(r: Row): string {
  const paid = r.st.paidAUD ?? 0;
  const now = r.offer && !r.offer.stale ? r.offer : null;
  let verdict = '';
  if (now) {
    const diff = now.totalAUD - paid;
    verdict = diff >= 5 ? `<span class="verdict v-good">${ICON.check}Great deal: ${esc(money(diff))} under today's best</span>`
      : diff <= -5 ? `<span class="verdict v-warn">Price dropped ${esc(money(-diff))} since. Ask ${esc(r.st.boughtFrom || 'the shop')} for a price-match refund if it's within their policy.</span>`
        : '<span class="verdict">About what it costs today</span>';
  }
  return `<div class="palts paid-line"><span>You paid <b class="num">${money(paid)}</b>${r.st.boughtFrom ? ` at ${esc(r.st.boughtFrom)}` : ''}</span>${now ? `<span class="dim">Now <span class="num">${money(now.totalAUD)}</span> at ${esc(now.retailerName)}</span>` : ''}${verdict}</div>`;
}

function altsHtml(r: Row): string {
  if (r.st.status === 'skip') return '';
  if (r.st.status === 'bought') return boughtLine(r);
  const chips = chipList(r);
  const basePrice = r.base ? lastD?.price.get(r.base.id) ?? null : null;
  const html = chips.map(({ c, keys }) => {
    const p = c.part;
    const isBase = r.base?.id === p.id;
    const isPrev = r.previewing && r.shownPart?.id === p.id;
    const tiersTxt = keys.map(k => CHIP_TIER[k]).join(' + ');
    const pr = c.best?.totalAUD ?? null;
    const dPrice = !isBase && pr !== null && basePrice !== null ? pr - basePrice : null;
    const dPerf = !isBase && p.perf && r.base?.perf ? (p.perf / r.base.perf - 1) * 100 : null;
    const fig = `<span class="alt-fig"><b class="num">${pr !== null ? money(pr) : '–'}</b>${isBase ? '' : `<span class="alt-d">${moneyDelta(dPrice)}${pctDelta(dPerf)}</span>`}</span>`;
    const inner = `<span class="alt-tiers">${keys.map(k => `<span class="tier tier-${k}">${(keys.length > 1 ? CHIP_TIER_SHORT : CHIP_TIER)[k]}</span>`).join('')}</span>${fig}<span class="alt-name">${isBase ? `<span class="alt-cur">${esc(baseLabel(r))}</span>` : ''}${esc(shortName(p))}</span>`;
    const label = `${tiersTxt}: ${p.name}, ${pr !== null ? money(pr) : 'no price'}`;
    if (isBase && !r.previewing) return `<div class="alt is-base" title="${esc(p.name)}"><span class="sr">${esc(label)} (${esc(baseLabel(r).toLowerCase())})</span><span aria-hidden="true" class="alt-in">${inner}</span></div>`;
    if (isBase) return `<button class="alt is-base" data-act="cancel-preview" data-slot="${r.slot}" data-k="alt-${r.slot}-${esc(p.id)}" title="${esc(p.name)}" aria-label="${esc(`Back to ${p.name}`)}"><span class="alt-in">${inner}</span></button>`;
    return `<button class="alt${isPrev ? ' is-prev' : ''}${keys.includes('pretty') ? ' alt-pretty' : ''}" data-act="preview" data-slot="${r.slot}" data-id="${esc(p.id)}" data-k="alt-${r.slot}-${esc(p.id)}" aria-pressed="${isPrev}" title="${esc(p.name)}" aria-label="${esc(`Preview ${label}`)}"><span class="alt-in">${inner}</span></button>`;
  }).join('');
  const n = r.cands.length;
  if (chips.length === 1 && chips[0]!.c.part.id === r.base?.id && !r.previewing)
    return `<div class="palts palts-one"><span class="dim">${n > 1 ? `The ${esc(baseLabel(r).toLowerCase())} part is the budget, best-value and premium pick here.` : 'The only option in the catalogue for this slot.'}</span>${n > 1 ? `<button class="alt-more" data-act="pick" data-slot="${r.slot}" data-k="cmp-${r.slot}">Compare all ${n}</button>` : ''}</div>`;
  return `<div class="palts" role="group" aria-label="${esc(`Alternatives for ${SLOT_LABEL[r.slot]}`)}">${html}
    <button class="alt-more" data-act="pick" data-slot="${r.slot}" data-k="cmp-${r.slot}">Compare all ${n}<span class="sr"> ${esc(SLOT_LABEL[r.slot].toLowerCase())} options</span></button></div>`;
}

const hw = (w: number | null) => (w === null ? '–' : `${w} W`);
function confirmHtml(r: Row): string {
  const d = r.delta, p = r.shownPart!;
  if (!d) return '';
  const fit = (l: Level | null) => (l ? `${badge(l)}<span>${esc(LEVEL_META[l].label)}</span>` : '<span class="dim">No checks yet</span>');
  const facts = [
    `<li><span class="pc-k">Price</span><span class="pc-v">${moneyDelta(d.priceAUD) || '<span class="dim">unknown</span>'}</span></li>`,
    d.perfPct !== null ? `<li><span class="pc-k">Speed</span><span class="pc-v">${pctDelta(d.perfPct) || '<span class="d d-0">same</span>'}</span></li>` : '',
    `<li><span class="pc-k">Fit</span><span class="pc-v pc-fit">${!d.fit.from && !d.fit.to ? '<span class="dim">Nothing to check it against yet</span>'
      : `${r.base && d.fit.from !== d.fit.to ? `${fit(d.fit.from)}<span class="arrow" aria-label="becomes">→</span>` : ''}${fit(d.fit.to)}`}</span></li>`,
    d.headroomW.to !== null ? `<li><span class="pc-k">Power to spare</span><span class="pc-v num">${d.headroomW.from !== null && d.headroomW.delta ? `${hw(d.headroomW.from)} <span class="arrow" aria-label="becomes">→</span> ` : ''}<b>${hw(d.headroomW.to)}</b></span></li>` : '',
    `<li><span class="pc-k">Looks</span><span class="pc-v">${d.looks.notes.length ? d.looks.notes.map(n => `<span class="d ${/breaks|No /.test(n) ? 'd-cost' : 'd-good'}">${esc(n)}</span>`).join(' ') : '<span class="d d-0">no change</span>'}</span></li>`,
  ].join('');
  return `<div class="pconfirm" role="region" aria-label="${esc(`Previewing ${p.name}`)}">
    <p class="pc-head">${r.base ? `Swap <b>${esc(shortName(r.base))}</b> for <b>${esc(shortName(p))}</b>?` : `Use <b>${esc(p.name)}</b>?`} <span class="dim">Totals, fit checks and the rig above show it now.</span></p>
    <ul class="pc-facts">${facts}</ul>
    <div class="pc-act"><button class="btn primary sm" data-act="confirm-preview" data-slot="${r.slot}" data-k="pc-use-${r.slot}">Use this</button>
      <button class="btn sm" data-act="cancel-preview" data-slot="${r.slot}" data-k="pc-cancel-${r.slot}">${r.base ? `Keep ${esc(shortName(r.base))}` : 'Cancel'}</button>
      <button class="btn sm ghost" data-act="pick" data-slot="${r.slot}" data-k="pc-cmp-${r.slot}">Compare all</button></div></div>`;
}

function rowHtml(r: Row, d: Derived): string {
  const { slot, st, part, shownPart, offer } = r;
  const open = openRows.has(slot);
  const busy = shownPart && pending.has(shownPart.id);
  let name: string;
  if (r.previewing && shownPart) name = `<span class="pname">${esc(shownPart.name)}</span>`;
  else if (part) name = `<span class="pname">${esc(part.name)}</span>`;
  else if (st.status === 'skip') name = '<span class="pname dim">Not buying this one</span>';
  else if (shownPart) name = `<span class="pname sugg"><span class="pre">Suggested:</span> ${esc(shownPart.name)}</span>`;
  else name = `<span class="pname dim">${prices ? 'No in-stock price for a part that fits yet' : 'Not chosen yet'}</span>`;

  let price = '<span class="dim">–</span>', plabel = '';
  if (st.status === 'bought') { price = money(st.paidAUD ?? 0); plabel = 'paid'; }
  else if (st.status !== 'skip' && offer) { price = money(offer.totalAUD); plabel = r.previewing ? 'if swapped' : part ? (offer.shippingEstimated ? 'est. ship' : 'total') : 'best value'; }
  else if (st.status !== 'skip' && prices) plabel = 'no price';

  const shopTxt = st.status === 'bought' ? `<span class="shopname">${esc(st.boughtFrom ?? '')}</span>`
    : st.status !== 'skip' && offer ? `<span class="shopname">${esc(offer.retailerName)}</span>${offer.pickup ? pickupTag : ''}` : '';
  const fresh = busy ? `<span class="checking"><i aria-hidden="true"></i>Checking</span>`
    : st.status !== 'skip' && st.status !== 'bought' && r.checkedAt ? `<span class="${r.stale ? 'stale-txt' : ''}">${r.stale ? 'Stale ' : ''}${agoSpan(r.checkedAt, 'short', d.now)}</span>` : '';
  const status = r.previewing ? '<span class="pill pill-prev">Preview</span>'
    : `<span class="pill pill-${st.status}">${STATUS_LABEL[st.status]}</span>`;
  const summary = `${SLOT_LABEL[slot]}: ${r.previewing ? `previewing ${shownPart!.name}` : part ? part.name : st.status === 'skip' ? 'skipped' : shownPart ? `suggested ${shownPart.name}` : 'not chosen yet'}. ${st.status === 'bought' ? `Paid ${money(st.paidAUD ?? 0)}` : offer && st.status !== 'skip' ? `${money(offer.totalAUD)} at ${offer.retailerName}` : ''}`;
  const mini = r.previewing ? 'preview' : st.status === 'needed' ? (shownPart ? 'suggested' : '') : STATUS_LABEL[st.status].toLowerCase();
  return `<div class="prow st-${st.status}${open ? ' open' : ''}${r.previewing ? ' previewing' : ''}${r.stale && st.status !== 'bought' ? ' is-stale' : ''}" id="row-${slot}">
    <div class="pline">
      <button class="phit" data-act="toggle" data-slot="${slot}" data-k="toggle-${slot}" aria-expanded="${open}" aria-controls="det-${slot}"><span class="sr">${esc(summary)}. Show details</span></button>
      <span class="c-ic">${SLOT_ICON[slot]}</span>
      <span class="c-part"><span class="slot-name">${SLOT_LABEL[slot]}<span class="st-mini st-mini-${r.previewing ? 'prev' : st.status}">${mini}</span></span>${name}</span>
      <span class="c-status">${status}</span>
      <span class="c-price"><span class="num pr" ${shownPart ? `data-flash="${esc(shownPart.id)}"` : ''}>${price}</span><span class="plabel">${plabel}</span></span>
      <span class="c-shop">${shopTxt}</span>
      <span class="c-fresh">${fresh}</span>
      <span class="c-compat">${r.level ? badge(r.level) : ''}</span>
      <span class="c-more"><button class="icon-btn sm" data-act="menu" data-slot="${slot}" data-k="menu-${slot}" aria-haspopup="menu" aria-label="More actions for ${esc(SLOT_LABEL[slot])}">${ICON.more}</button></span>
      <span class="c-chev" aria-hidden="true">${ICON.chevron}</span>
    </div>
    ${altsHtml(r)}
    ${r.previewing ? confirmHtml(r) : ''}
    ${open ? `<div class="prow-det" id="det-${slot}">${detailHtml(r, d)}</div>` : ''}
  </div>`;
}

function offersTable(offers: RankedOffer[], d: Derived): string {
  if (!offers.length) return `<p class="empty">${prices ? 'No in-stock offers from trusted shops right now.' : 'Waiting for the first price check.'}</p>`;
  return `<div class="table-wrap"><table class="offers"><thead><tr><th>Shop</th><th class="num hide-s">Item</th><th class="num hide-s">Shipping</th><th class="num">Total</th><th class="hide-s">Seen</th><th><span class="sr">Link</span></th></tr></thead><tbody>
    ${offers.map((o, i) => `<tr class="${o.stale ? 'stale' : ''}${i === 0 && !o.stale ? ' best' : ''}"><td><span class="shop">${esc(o.retailerName)}</span>${o.pickup ? `<span class="show-s">${pickupTag}</span>` : ''}</td>
      <td class="num hide-s">${money(o.priceAUD)}</td>
      <td class="num hide-s">${o.pickup ? pickupTag : o.shippingEstimated ? '<span class="muted" title="Shipping cost unknown: $15 estimate added">~$15</span>' : money(o.shippingAUD ?? 0)}</td>
      <td class="num"><b>${money(o.totalAUD)}</b>${o.stale ? '<span class="stale-txt small"> old</span>' : ''}</td>
      <td class="hide-s muted">${agoSpan(o.seenAt, 'short', d.now)}</td>
      <td class="lnk"><a class="btn sm ghost" href="${esc(safeUrl(o.url))}" ${ext} aria-label="Open ${esc(o.retailerName)} listing in a new tab">Open${ICON.external}</a></td></tr>`).join('')}
    </tbody></table></div>`;
}

function detailHtml(r: Row, d: Derived): string {
  const { slot, st, part, shownPart, offers, offer } = r;
  if (st.status === 'skip') {
    return `<p class="muted">You're not buying a ${esc(SLOT_LABEL[slot].toLowerCase())}. ${st.note ? esc(st.note) : ''}</p>
      <div class="det-actions"><button class="btn primary sm" data-act="needed" data-slot="${slot}" data-k="d-need-${slot}">I need this after all</button></div>`;
  }
  const p = shownPart;
  const busyAt = p ? pending.get(p.id) : undefined;
  const valueTier = r.tiers.find(t => t.key === 'value');
  const intro = !part && p && !r.previewing ? `<p class="det-intro">Best value for your build right now: <b>${esc(p.name)}</b>.${valueTier ? ` ${esc(valueTier.reason)}` : ''}</p>` : '';
  const bought = st.status === 'bought'
    ? `<p class="det-intro">Paid <b class="num">${money(st.paidAUD ?? 0)}</b>${st.boughtFrom ? ` at ${esc(st.boughtFrom)}` : ''}${st.boughtOn ? ` on ${esc(dateLabel(st.boughtOn))}` : ''}.${offer ? ` Today's best is <b class="num">${money(offer.totalAUD)}</b> at ${esc(offer.retailerName)}${!offer.stale && st.paidAUD && offer.totalAUD < st.paidAUD - 5 ? ', so ask the shop about a price-drop refund' : ''}.` : ''}</p>` : '';
  const fitList = r.fit.length ? `<ul class="fitlist">${LEVELS.flatMap(l => r.fit.filter(c => c.level === l)).map(c => `<li>${badge(c.level)}<span>${esc(c.message)}</span></li>`).join('')}</ul>` : '';
  const meta = p ? `<div class="det-meta"><p class="spec"><span class="spec-k">Specs</span> ${esc(specLine(p))}</p>${tags(p)}${userNote(p.notes) ? `<p class="note">${esc(userNote(p.notes))}</p>` : ''}${st.note ? `<p class="note mine">${esc(st.note)}</p>` : ''}${fitList}</div>` : st.note ? `<p class="note mine">${esc(st.note)}</p>` : '';
  const fresh = p && r.checkedAt ? `<span class="det-fresh${r.stale ? ' stale-txt' : ''}">${r.stale ? `Out of date: last checked ${esc(ago(r.checkedAt, d.now))}` : agoSpan(r.checkedAt, 'long', d.now, 'Checked ')}</span>` : '';
  const actions = [
    offer && st.status !== 'bought' ? `<a class="btn primary sm" href="${esc(safeUrl(offer.url))}" ${ext}>Open at ${esc(offer.retailerName)}${ICON.external}</a>` : '',
    !part && p && !r.previewing ? `<button class="btn sm" data-act="plan" data-slot="${slot}" data-id="${esc(p.id)}" data-k="d-plan-${slot}">Plan this</button>` : '',
    `<button class="btn sm" data-act="pick" data-slot="${slot}" data-k="d-pick-${slot}">Compare all</button>`,
    p ? `<a class="btn sm" href="${esc(liveUrl(p))}" ${ext} title="Real-time prices on StaticICE, opened in your browser">${ICON.live}Live prices</a>` : '',
    p ? busyAt ? `<button class="btn sm" disabled data-k="d-check-${slot}"><span class="spin" aria-hidden="true"></span>Checking <span data-elapsed="${busyAt}">0:00</span></button>`
      : `<button class="btn sm" data-act="check" data-id="${esc(p.id)}" data-k="d-check-${slot}">${ICON.refresh}Check now</button>` : '',
    p && st.status !== 'bought' ? `<button class="btn sm" data-act="bought" data-slot="${slot}" data-id="${esc(p.id)}" data-k="d-bought-${slot}">Mark as bought</button>` : '',
    part && st.status === 'bought' ? `<button class="btn sm" data-act="bought" data-slot="${slot}" data-id="${esc(part.id)}" data-k="d-bought-${slot}">Edit purchase</button>` : '',
  ].filter(Boolean).join('');
  return `${intro}${bought}
    <div class="det-grid">
      <section class="det-block"><h3 class="det-h">Where to buy ${fresh}</h3>${offersTable(offers, d)}</section>
      <section class="det-block"><h3 class="det-h">Price history</h3>${p ? chartSlot(history, p.id, shopName, build.targets?.[p.id]) : '<p class="hist-empty">Choose a part to see its price history.</p>'}</section>
    </div>${meta}
    <div class="det-actions">${actions}</div>`;
}

function partsHtml(d: Derived): string {
  return `<section class="parts" aria-labelledby="h-parts">
    <div class="sec-head"><h2 id="h-parts">Parts</h2><p class="sec-sub">Best total price from trusted shops, including shipping or free Brisbane pickup. Tap an option under a part to preview the swap.</p></div>
    <div class="ptable" role="list">
      <div class="phead" aria-hidden="true"><span></span><span>Part</span><span>Status</span><span class="r">Price</span><span>Shop</span><span>Checked</span><span title="Compatibility">Fit</span></div>
      ${SLOTS.map(s => `<div role="listitem">${rowHtml(d.rows[s], d)}</div>`).join('')}
    </div></section>`;
}

// ================= hero: intro, rig bar, 3D rig =================
/** The rig bar: one block per part, sized by price, so the build reads like a receipt. */
function rigHtml(d: Derived): string {
  const bud = build.budgetAUD && build.budgetAUD > 0 ? build.budgetAUD : null;
  const total = d.spent + d.estimate;
  const blocks: string[] = [];
  const block = (cls: string, v: number, name: string, sub: string) =>
    `<div class="rseg ${cls}" style="flex-grow:${v}" title="${esc(`${name}: ${money(v)} ${sub}`)}"><i></i><span class="rseg-l"><b class="num">${money(v)}</b><span>${esc(name)}</span></span></div>`;
  for (const slot of SLOTS) {
    const r = d.rows[slot];
    if (r.st.status === 'bought' && r.st.paidAUD) blocks.push(block('paid', r.st.paidAUD, SLOT_LABEL[slot], 'paid'));
  }
  for (const slot of SLOTS) {
    const r = d.rows[slot];
    if ((r.st.status === 'planned' || r.st.status === 'needed') && r.offer && !r.offer.stale)
      blocks.push(block(`est${r.previewing ? ' prev' : ''}`, r.offer.totalAUD, SLOT_LABEL[slot], r.previewing ? 'if swapped' : r.part ? 'best price' : 'best value'));
  }
  if (bud && bud > total) blocks.push(block('rest', bud - total, 'Budget left', 'left in the budget'));
  const over = bud && total > bud ? total - bud : 0;
  const pos = over ? (bud! / total * 100).toFixed(2) : '0';
  const marker = over ? `<b class="rig-over" style="left:${pos}%" title="${esc(money(over))} over budget"></b><b class="budget-mark" style="left:${pos}%"><span>Budget ${esc(money(bud!))}</span></b>` : '';
  const label = bud
    ? `Spent ${money(d.spent)} and about ${money(d.estimate)} to finish, against a ${money(bud)} budget${over ? `: ${money(over)} over` : `: ${money(bud - total)} to spare`}.`
    : `Spent ${money(d.spent)} and about ${money(d.estimate)} to finish. No budget set.`;
  if (!blocks.length) return `<p class="fine">The rig bar fills in as parts get prices.</p>`;
  return `<div class="rig${over ? ' over' : ''}" role="img" aria-label="${esc(label)}">${blocks.join('')}${marker}</div>`;
}

function introHtml(d: Derived): string {
  const active = SLOTS.filter(s => build.slots[s].status !== 'skip');
  const bought = active.filter(s => build.slots[s].status === 'bought').length;
  const left = active.length - bought;
  let line: string;
  if (!left) line = 'Every part is bought. Time to build!';
  else {
    line = `${bought} of ${active.length} parts bought.`;
    if (d.estimate) line += ` About <b class="num">${money(d.estimate)}</b> to finish with the parts below`;
    line += d.missing ? `${d.estimate ? ',' : ''} ${plural(d.missing, 'part')} still without a price.` : d.estimate ? '.' : '';
  }
  const total = d.spent + d.estimate;
  const fps = estimateFps(d.rigSel);
  return `<div class="intro-text"><h1 id="h-build">${esc(build.name)}</h1><p class="lede">${line}</p>
      ${fps ? `<p class="perfline"><span class="perf-fps num">≈${fps} fps</span><span>Overwatch at 1440p High. ${esc(perfLabel(fps))}. <span class="dim">Rough estimate.</span></span></p>` : ''}</div>
    <dl class="figs">
      <div class="fig"><dt>Spent</dt><dd class="num">${money(d.spent)}</dd></div>
      <div class="fig"><dt>To finish</dt><dd class="num">${d.estimate === 0 && d.missing ? '–' : money(d.estimate)}</dd></div>
      <div class="fig fig-proj"><dt>Projected</dt><dd class="num">${money(total)}${previewFig(d)}</dd></div>
    </dl>
    ${rigHtml(d)}
    <div class="meter-key"><span><i class="k paid"></i>Spent</span><span><i class="k est"></i>To finish</span>${build.budgetAUD ? '<span><i class="k rest"></i>Budget left</span>' : ''}<span class="meter-cap${build.budgetAUD ? '' : ' nobud'}">${budgetCaption(d)}</span></div>`;
}

const LOOK_SLOTS: Slot[] = ['case', 'gpu', 'cooler', 'ram', 'motherboard', 'psu'];
/** 2D stand-in for the 3D rig: the visible parts as colour tiles (white/black, RGB ring, glass sheen). */
function rigFallbackHtml(sel: Selection): string {
  const tiles = LOOK_SLOTS.map(s => {
    const p = sel[s] as AnyPart | undefined;
    if (!p) return `<li class="lt lt-none"><span class="lt-ic">${SLOT_ICON[s]}</span><span class="lt-t">${esc(SLOT_LABEL[s])}</span><span class="lt-s">Not chosen</span></li>`;
    const words = [p.colour !== 'other' ? p.colour : '', p.rgb ? 'RGB' : '', p.glass ? 'glass' : ''].filter(Boolean).join(', ') || 'neutral';
    return `<li class="lt lt-${p.colour}${p.rgb ? ' lt-rgb' : ''}${p.glass ? ' lt-glass' : ''}" title="${esc(p.name)}"><span class="lt-ic">${SLOT_ICON[s]}</span><span class="lt-t">${esc(SLOT_LABEL[s])}</span><span class="lt-s">${esc(words)}</span></li>`;
  }).join('');
  return `<ul class="lineup" aria-label="Colour line-up of the visible parts">${tiles}</ul>`;
}
function rigCaption(sel: Selection): string {
  const vis = LOOK_SLOTS.map(s => sel[s] as AnyPart | undefined).filter((p): p is AnyPart => !!p);
  const white = vis.filter(p => p.colour === 'white').length, rgb = vis.filter(p => p.rgb).length;
  return `<b>Your rig</b><span>${vis.length ? `${white} of ${vis.length} visible parts white, ${rgb} with RGB. ` : ''}Bought, planned and suggested parts. Hover or tap an option to try it here.</span>`;
}
function onRigState(s: RigState) {
  const host = $('rig3d'); if (!host) return;
  host.dataset.state = s;
  const note = host.querySelector<HTMLElement>('.hr-note');
  if (note) note.textContent = s === 'loading' ? 'Loading 3D preview…' : s === 'failed' ? '3D preview couldn\'t start on this device, so here is the colour line-up.' : s === 'missing' ? '' : '';
}

// ================= presets =================
function presetsHtml(d: Derived): string {
  lastPresets = buildPresets(build, catalog, prices, retailers, d.now);
  const open = SLOTS.filter(s => build.slots[s].status === 'needed' || build.slots[s].status === 'planned');
  if (!open.length) return '';
  const cards = lastPresets.map(p => {
    const changes = (Object.entries(p.picks) as [Slot, AnyPart][]).filter(([s, part]) => !(build.slots[s].status === 'planned' && build.slots[s].partId === part.id)).length;
    const active = changes === 0 && !p.missing.length && Object.keys(p.picks).length > 0;
    return `<article class="pcard pc-${p.key}${active ? ' active' : ''}" data-preset="${p.key}" aria-labelledby="pc-h-${p.key}">
      <h3 id="pc-h-${p.key}">${esc(p.label)}</h3><p class="pblurb">${esc(p.blurb)}</p>
      <p class="ptotal num">${money(p.totalAUD)}</p>
      <p class="psub"><span class="num">${money(p.toBuyAUD)}</span> still to buy${p.missing.length ? `, ${plural(p.missing.length, 'part')} without a price` : ''}</p>
      <dl class="pstats">
        <div><dt>Overwatch 1440p</dt><dd>${p.fps ? `<b class="num">≈${p.fps} fps</b> ${esc(p.perfLabel.replace('Smooth on a ', '').replace(' screen', ''))}` : esc(p.perfLabel)}</dd></div>
        <div><dt>Looks</dt><dd><span class="num">${p.looks.white}/${p.looks.of}</span> white, <span class="num">${p.looks.rgb}</span> RGB</dd></div>
        <div><dt>Fit</dt><dd>${badge(p.level, true)}</dd></div>
      </dl>
      <div class="pc-foot">${active ? `<span class="pill pill-planned">Your current plan</span>`
        : `<button class="btn sm${p.key === 'balanced' ? ' primary' : ''}" data-act="apply-preset" data-preset="${p.key}" data-k="preset-${p.key}">Apply ${esc(p.label)}</button><span class="pchg">${plural(changes, 'change')}</span>`}</div>
    </article>`;
  }).join('');
  return `<section class="presets" aria-labelledby="h-presets">
    <div class="sec-head"><h2 id="h-presets">Start from a preset</h2><p class="sec-sub">Each keeps the parts you've bought and fills the rest with parts that fit them. Apply one, then fine-tune any slot below.</p></div>
    <div class="pcards">${cards}</div></section>`;
}

// ================= rail =================
function bannerHtml(): string {
  const sug = betterDeals(build, catalog, prices, retailers);
  if (!sug.length) return '';
  return `<section class="better" aria-labelledby="h-better"><h2 id="h-better">${ICON.sparkle}Better for less</h2><ul>${sug.map(s =>
    `<li><span>${esc(s.message)}</span><span class="better-act"><button class="btn sm" data-act="preview" data-slot="${s.slot}" data-id="${esc(s.betterId)}" data-k="better-pv-${s.slot}">Preview swap</button><button class="btn sm ghost" data-act="pick" data-slot="${s.slot}" data-k="better-${s.slot}">Compare</button></span></li>`).join('')}</ul></section>`;
}

function compatHtml(d: Derived): string {
  const checks = d.checks;
  const w = worst(checks);
  const draw = estimateDrawW(d.sel);
  const groups = LEVELS.map(l => ({ l, items: checks.filter(c => c.level === l) })).filter(g => g.items.length);
  const sum = !checks.length ? 'Pick a few parts and we\'ll check they play nicely together.' :
    w === 'fail' ? 'Something here won\'t work together.' : w === 'warn' ? 'It works, with a few things to watch.' :
      w === 'unverified' ? 'Looks compatible. A few specs still need confirming on the maker\'s page.' : 'Everything clicks into place.';
  const grp = (g: { l: Level; items: Check[] }) => {
    const list = `<ul class="msgs">${g.items.map(c => `<li>${esc(c.message)}</li>`).join('')}</ul>`;
    const head = `${badge(g.l, true)}<span class="count">${g.items.length}</span>`;
    const key = `compat-${g.l}`;
    const open = g.l === 'fail' || g.l === 'warn' || openDetails.has(key);
    return `<details class="cgroup" data-keep="${key}"${open ? ' open' : ''}><summary>${head}</summary>${list}</details>`;
  };
  const pv = preview ? byId(preview.partId) : undefined;
  return `<section class="panel${pv ? ' is-prev' : ''}" id="compat" aria-labelledby="h-compat">
    <h2 id="h-compat">${ICON.plug}Will it all fit?</h2>
    ${pv ? `<p class="prev-note">Including the ${esc(shortName(pv))} you're previewing.</p>` : ''}
    <div class="csum">${checks.length ? badge(w) : ''}<p>${sum}</p></div>
    <p class="power">${draw !== null ? `Estimated peak power draw <b class="num">${draw} W</b>` : 'Power draw is estimated once a processor and graphics card are chosen.'}</p>
    ${groups.map(grp).join('')}
    <details class="legend" data-keep="legend"${openDetails.has('legend') ? ' open' : ''}><summary>What do these labels mean?</summary><dl>${LEVELS.map(l =>
      `<div><dt>${badge(l, true)}</dt><dd>${LEVEL_META[l].blurb}${l === 'unverified' ? ' Treat it as probably fine and re-check the exact model on the shop page before buying.' : ''}</dd></div>`).join('')}</dl></details>
  </section>`;
}

function dealsHtml(d: Derived): string {
  const deals = (prices?.deals ?? []).filter(x => x.partIds.some(id => byId(id))).sort((a, b) => b.postedAt.localeCompare(a.postedAt));
  const list = deals.length ? `<ul class="deals">${deals.map(x => `<li><a href="${esc(safeUrl(x.url))}" ${ext}>${esc(x.title)}</a>
      <span class="deal-meta">${x.retailer ? esc(shopName(x.retailer)) + ', posted ' : 'Posted '}${agoSpan(x.postedAt, 'long', d.now)}</span>
      <span class="tags">${x.partIds.map(id => byId(id)).filter(Boolean).map(p => `<span class="tag">${esc(p!.name)}</span>`).join('')}</span></li>`).join('')}</ul>`
    : `<p class="empty">${prices ? 'No deals on your parts right now. We\'ll keep an eye on OzBargain.' : 'Deals appear after the first price check.'}</p>`;
  const checked = prices?.dealsCheckedAt ? `<p class="fine">Deals feed checked ${agoSpan(prices.dealsCheckedAt, 'long', d.now)}.</p>` : '';
  return `<section class="panel" id="deals" aria-labelledby="h-deals"><h2 id="h-deals">${ICON.tag}Deals on your parts</h2>${list}
    <p class="fine">Community deals from OzBargain. Check the deal is still live and the exact model matches before buying.</p>${checked}</section>`;
}

function koreaHtml(d: Derived): string {
  // Danawa blocks automated requests, so we link to its search for you to open yourself.
  const todo = catalog.filter(p => p.slot !== 'os' && build.slots[p.slot].status !== 'bought' && build.slots[p.slot].status !== 'skip');
  const rows = todo.map(p => {
    const au = d.price.get(p.id);
    const url = `https://search.danawa.com/dsearch.php?query=${encodeURIComponent(p.danawaQuery ?? p.query)}`;
    return `<tr><td>${esc(p.name)}</td><td class="num">${au ? money(au) : '–'}</td><td class="lnk"><a href="${esc(url)}" ${ext}>Danawa</a></td></tr>`;
  }).join('');
  const table = rows ? `<div class="table-wrap"><table><thead><tr><th>Part</th><th class="num">Best AU</th><th><span class="sr">Korea link</span></th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="empty">Nothing left to buy.</p>';
  return `<section class="panel" id="korea"><details data-keep="korea"${openDetails.has('korea') ? ' open' : ''}><summary><h2>${ICON.globe}Buying in Korea?</h2><span class="sum-note">For reference</span></summary>
    <div class="korea-body">
    <p class="fine">Danawa, Korea's main price site, doesn't allow automatic checks, so open it yourself to compare.${prices?.fx ? ` 1,000 KRW is about ${money(prices.fx.KRW_AUD * 1000)} (rate from ${esc(dateLabel(prices.fx.at))}).` : ''}</p>
    ${table}
    <ul class="tips compact"><li>You can bring back up to <b>AU$900</b> of goods duty-free per person. Above that you pay GST and possibly duty.</li>
    <li>A Korean warranty may not be honoured in Australia.</li>
    <li>Korean-market Windows and keyboards differ from Australian ones.</li></ul></div></details></section>`;
}

const tipsHtml = () => `<section class="panel" id="tips" aria-labelledby="h-tips"><h2 id="h-tips">${ICON.bulb}Save money, build right</h2><ul class="tips">
  <li><b>Ask for a price match.</b> Many Australian PC shops will match a competitor's lower price. Ask before you pay.</li>
  <li><b>Use cashback.</b> ShopBack and Cashrewards are free and can return a few percent on PC parts.</li>
  <li><b>Update the BIOS first.</b> With a 14th-gen Intel processor, update the motherboard BIOS before installing Windows.</li>
  <li><b>Buy Windows from a trusted seller.</b> Only from Microsoft or a major retailer. Cheap marketplace keys can be revoked.</li>
  <li><b>Turn on XMP.</b> Enable XMP (or EXPO) in the BIOS so the memory runs at its advertised speed.</li></ul></section>`;

// ================= render =================
/** The page shell is built once so the 3D preview (mounted in #rig3d-stage) survives re-renders. */
function ensureShell() {
  if ($('hero')) return;
  $('app').innerHTML = `<main id="main" class="page" tabindex="-1">
    <section class="hero" id="hero" aria-labelledby="h-build">
      <div class="hero-main"><div class="intro" id="hero-text"></div><div id="presets"></div></div>
      <figure class="hero-rig" id="rig3d" aria-labelledby="rig3d-cap">
        <div class="hr-box"><div class="hr-stage" id="rig3d-stage"></div><div class="hr-fb" id="rig3d-fb"></div><p class="hr-note" aria-live="polite"></p></div>
        <figcaption id="rig3d-cap"></figcaption></figure>
    </section>
    <div class="grid">
      <div class="col-main" id="col-main"></div>
      <aside class="rail" id="rail" aria-label="Checks, deals and tips"></aside>
    </div>
    <footer class="foot">${markSvg(18)}<p><b>OptiRig.</b> Build smarter. Pay less. No ads, no tracking, no accounts. Prices come only from trusted Australian shops and can change at checkout, so confirm the exact model and price on the shop's page.</p></footer>
  </main>`;
}

function render() {
  ensureShell();
  const d = derive();
  const active = document.activeElement as HTMLElement | null;
  const key = active?.dataset?.k;
  const y = window.scrollY;
  $('topbar').innerHTML = topbarHtml(d);
  $('hero-text').innerHTML = introHtml(d);
  $('rig3d-fb').innerHTML = rigFallbackHtml(d.rigSel);
  $('rig3d-cap').innerHTML = rigCaption(d.rigSel);
  $('presets').innerHTML = presetsHtml(d);
  $('col-main').innerHTML = `${bannerHtml()}${partsHtml(d)}`;
  $('rail').innerHTML = `${compatHtml(d)}${dealsHtml(d)}${tipsHtml()}${koreaHtml(d)}`;
  drawCharts(document, history, shopName);
  updateRig(d.rigSel);
  window.scrollTo(0, y);
  if (key) document.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  if (cmp && dlg('dlg-compare').open) renderCompare();
  closeMenu();
}

// ================= compare =================
function renderCompare() {
  if (!cmp) return;
  const el = dlg('dlg-compare');
  const keep = el.querySelector('.dlg-body')?.scrollTop ?? 0;
  const key = (document.activeElement as HTMLElement | null)?.dataset?.k;
  const d = lastD ?? derive();
  const r = d.rows[cmp.slot];
  const cands = r.cands.length ? r.cands : candidatesFor(cmp.slot, selectionFrom(build, catalog), catalog, prices, retailers, prefsObj(), d.now);
  const ctx: CmpCtx = {
    cands, tiers: r.tiers.length ? r.tiers : tiersFor(cands), base: r.base, baseLabel: baseLabel(r), sel: r.baseSel, st: r.st, now: d.now,
    checkedAt: checkedAtFor, priceOf: id => d.price.get(id) ?? null, prefs: uiPrefs,
  };
  cmp.picked = cmp.picked.filter(id => cands.some(c => c.part.id === id));
  if (cmp.view === 'side' && cmp.picked.length < 2) cmp.view = 'list';
  el.innerHTML = compareHtml(cmp, ctx);
  const nb = el.querySelector('.dlg-body'); if (nb) nb.scrollTop = keep;
  drawScatter(el);
  if (key) el.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
function openCompare(slot: Slot) {
  if (!cmp || cmp.slot !== slot) cmp = newCmp(slot);
  cmp.view = 'list';
  const el = dlg('dlg-compare');
  renderCompare();
  if (!el.open) el.showModal();
  el.querySelector('.dlg-body')?.scrollTo(0, 0);
  drawScatter(el); // needs real width, which only exists once the dialog is open
  el.querySelector<HTMLElement>('.fchip, .icon-btn')?.focus({ preventScroll: true });
}

// ================= preview =================
function startPreview(slot: Slot, id: string, fromDialog = false) {
  if (preview?.slot === slot && preview.partId === id) { cancelPreview(); return; }
  const r = lastD?.rows[slot];
  if (r?.base?.id === id) { cancelPreview(); return; }
  preview = { slot, partId: id };
  if (fromDialog) dlg('dlg-compare').close();
  render();
  const row = $(`row-${slot}`);
  row?.querySelector<HTMLElement>('.alt.is-prev')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  if (fromDialog || !row?.querySelector(':focus')) row?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  if (fromDialog) document.querySelector<HTMLElement>(`[data-k="pc-use-${slot}"]`)?.focus({ preventScroll: true });
}
function cancelPreview() {
  if (!preview) return;
  const slot = preview.slot;
  preview = null;
  render();
  const r = lastD?.rows[slot];
  document.querySelector<HTMLElement>(`[data-k="alt-${slot}-${CSS.escape(r?.tiers[0]?.candidate.part.id ?? '')}"]`)?.focus({ preventScroll: true })
    ?? $(`row-${slot}`)?.querySelector<HTMLElement>('.alt, .alt-more')?.focus({ preventScroll: true });
}
function planPart(slot: Slot, id: string) {
  preview = null;
  dlg('dlg-compare').close();
  const p = byId(id);
  undoable(`Planned: ${p?.name ?? ''}.`, () => { setSlotRaw(slot, { status: 'planned', partId: id }); });
}

// ================= bought dialog =================
function checklistFor(part: AnyPart, sel: Selection): string[] {
  const items = [`The exact model on the shop page and the box matches "${part.name}".`];
  if (part.mustNotMatch?.length) items.push(`The listing title does not contain: ${part.mustNotMatch.join(', ')}.`);
  if (part.slot === 'motherboard' || part.slot === 'ram') items.push('It says DDR5 and has no "D4" or "DDR4" in the model code.');
  if (part.slot === 'gpu') items.push(sel.case ? `Card length ${part.specs.lengthMm} mm fits the case clearance (${sel.case.name}: up to ${sel.case.specs.maxGpuMm} mm).` : `Card length ${part.specs.lengthMm} mm fits the case you plan to buy (check its maximum GPU length).`);
  if (part.slot === 'case') items.push(sel.gpu ? `The case clears the graphics card (${sel.gpu.specs.lengthMm} mm) and the CPU cooler height.` : 'The case clears your graphics card length and CPU cooler height.');
  if (part.slot === 'psu') items.push('The power supply has the cables your graphics card needs (8-pin or 12V-2x6).');
  if (part.slot === 'cooler') items.push('The cooler includes a mounting kit for your CPU socket and fits under the case side panel.');
  if (part.slot === 'cpu') items.push('The motherboard BIOS supports this processor (update first if it is a 14th-gen chip on an older board).');
  if (part.slot === 'os') items.push('Bought from Microsoft or a major retailer, not a cheap marketplace key.');
  items.push('The seller is the shop itself, not a marketplace seller.', 'The total includes shipping and any fees.',
    'You have read the return policy (faulty goods are covered by Australian Consumer Law; change-of-mind is up to the shop).',
    'You asked whether the shop will price-match a cheaper competitor.');
  return items;
}
function openBought(slot: Slot, partId: string) {
  const part = byId(partId); if (!part) return;
  boughtCtx = { slot, partId };
  const d = derive();
  const st = build.slots[slot];
  const existing = st.status === 'bought' && st.partId === partId;
  const offer = bestOffer(prices?.parts[partId]?.offers ?? [], retailers, d.now);
  const price = existing ? st.paidAUD : offer?.totalAUD;
  const el = dlg('dlg-bought');
  el.innerHTML = `<form id="bought-form"><div class="grab" aria-hidden="true"></div><header class="dlg-head"><div><h2 id="bought-title">${existing ? 'Edit purchase' : 'Mark as bought'}</h2><p class="dlg-sub">${esc(part.name)}</p></div><button type="button" class="icon-btn" data-act="close" aria-label="Cancel">${ICON.close}</button></header>
    <div class="dlg-body"><fieldset class="checklist"><legend>Before you pay</legend>${checklistFor(part, d.sel).map((t, i) => `<label class="check"><input type="checkbox" id="chk-${i}"><span>${esc(t)}</span></label>`).join('')}</fieldset>
    <div class="form-grid">
      <div class="field"><label for="b-price">Price paid (AUD, total)</label><input id="b-price" type="number" step="0.01" min="0" required inputmode="decimal" value="${price ?? ''}"></div>
      <div class="field"><label for="b-shop">Shop</label><input id="b-shop" list="shops" required autocomplete="off" value="${esc(existing ? st.boughtFrom ?? '' : offer?.retailerName ?? '')}"><datalist id="shops">${retailers.map(r => `<option value="${esc(r.name)}">`).join('')}</datalist></div>
      <div class="field"><label for="b-date">Date bought</label><input id="b-date" type="date" required value="${esc(existing ? st.boughtOn ?? todayISO() : todayISO())}"></div></div>
    <div class="dlg-foot"><button class="btn primary" type="submit">Save purchase</button><button type="button" class="btn ghost" data-act="close">Cancel</button></div></div></form>`;
  el.showModal();
}

// ================= settings, sources, check help =================
function openSettings() {
  const el = dlg('dlg-settings');
  const g = repoRef();
  el.innerHTML = `<form id="settings-form"><div class="grab" aria-hidden="true"></div><header class="dlg-head"><h2 id="settings-title">Settings</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header><div class="dlg-body">
    <div class="form-grid"><div class="field"><label for="s-name">Build name</label><input id="s-name" value="${esc(build.name)}"></div>
      <div class="field"><label for="s-budget">Budget (AUD, optional)</label><input id="s-budget" type="number" min="0" step="10" inputmode="decimal" value="${build.budgetAUD ?? ''}" placeholder="e.g. 2000"></div></div>
    <h3 class="form-h">GitHub (optional)</h3>
    <p class="callout">Without a token your edits stay in this browser and you can download build.json. With a token, OptiRig can save build.json to your repository and start price checks. The token is stored only in this browser and is sent only to api.github.com. Use a fine-grained token for this one repository with Contents and Actions read/write access.</p>
    <div class="form-grid"><div class="field"><label for="s-owner">Owner</label><input id="s-owner" value="${esc(settings.owner)}" placeholder="${esc(g.owner)}" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
      <div class="field"><label for="s-repo">Repository</label><input id="s-repo" value="${esc(settings.repo)}" placeholder="${esc(g.repo)}" autocomplete="off" autocapitalize="off" spellcheck="false"></div></div>
    <div class="field"><label for="s-token">Personal access token</label><input id="s-token" type="password" value="${esc(settings.token)}" autocomplete="off" placeholder="github_pat_…" spellcheck="false"></div>
    <div class="dlg-foot"><button class="btn primary" type="submit">Save settings</button><button type="button" class="btn" data-act="download">Download build.json</button><button type="button" class="btn" data-act="import">Import build.json</button>
      <button type="button" class="btn ghost danger" data-act="reset">Discard my edits</button></div></div></form>`;
  el.showModal();
}

const SOURCE_LABEL: Record<string, string> = { staticice: 'StaticICE', shops: 'Shop websites', ozbargain: 'OzBargain deals', fx: 'Exchange rate' };
function openSources() {
  const el = dlg('dlg-sources');
  const now = new Date();
  const { owner, repo } = repoRef();
  const src = prices ? Object.entries(prices.sources).map(([k, s]) =>
    `<li><span class="lv lv-${s.ok ? 'ok' : 'fail'}"><i aria-hidden="true">${s.ok ? '✓' : '✕'}</i></span><span><b>${esc(SOURCE_LABEL[k] ?? k)}</b> ${s.ok ? 'working' : 'failed'}${s.count !== undefined ? `, ${s.count} found` : ''}<span class="fine"> ${esc(ago(s.at, now))}${s.error ? '. ' + esc(s.error) : ''}</span></span></li>`).join('') : '';
  el.innerHTML = `<div class="grab" aria-hidden="true"></div><header class="dlg-head"><div><h2 id="sources-title">Price freshness</h2><p class="dlg-sub">${prices ? `Last price run ${esc(ago(prices.updatedAt, now))}${prices.lastRun ? ` (${esc(prices.lastRun.tier.replace('part:', 'one part: '))})` : ''}.` : 'No prices have been checked yet.'}</p></div><button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header>
    <div class="dlg-body">
      <p class="callout">${pricesFrom === 'live' ? `Reading live data from ${esc(owner)}/${esc(repo)}. This page refreshes prices every 2 minutes while it's open.` : pricesFrom === 'bundled' ? `Couldn't reach the live data for ${esc(owner)}/${esc(repo)}, so these are the prices published with the site.` : 'No price file was found yet.'} Prices older than ${STALE_HOURS} hours are greyed out and never counted as current.</p>
      ${src ? `<ul class="sources">${src}</ul>` : ''}
      <div class="dlg-foot"><button class="btn" data-act="refresh">${ICON.refresh}Refresh now</button>${settings.token ? `<button class="btn" data-act="scrape-all">Check every part now</button>` : ''}</div>
    </div>`;
  el.showModal();
}

function openCheckHelp(partId: string) {
  const p = byId(partId); if (!p) return;
  const el = dlg('dlg-check');
  el.innerHTML = `<div class="grab" aria-hidden="true"></div><header class="dlg-head"><div><h2 id="check-title">Check this price now</h2><p class="dlg-sub">${esc(p.name)}</p></div><button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header>
    <div class="dlg-body"><p>An instant check asks GitHub to run the price checker for this one part. That needs a GitHub token, which you can add in Settings.</p>
    <p>Want it right now? <b>Live prices</b> opens StaticICE in a new tab with real-time prices from Australian shops, straight in your browser.</p>
    <div class="dlg-foot"><a class="btn primary" href="${esc(liveUrl(p))}" ${ext}>${ICON.live}Open live prices</a><button class="btn" data-act="settings">Add a token</button></div></div>`;
  el.showModal();
}

// ================= overflow menu =================
let menuFor: Slot | null = null;
let menuScrollY = 0;
function closeMenu() {
  const m = $('menu'); if (m.hidden) return;
  m.hidden = true; menuFor = null;
}
function openMenu(slot: Slot, btn: HTMLElement) {
  if (menuFor === slot) { closeMenu(); return; }
  const d = derive();
  const r = d.rows[slot];
  const p = r.shownPart;
  const items: string[] = [];
  const item = (act: string, label: string, extra = '') => `<button role="menuitem" class="mi" data-act="${act}" data-slot="${slot}" ${extra}>${label}</button>`;
  items.push(item('pick', r.part ? 'Compare and change' : 'Compare options'));
  if (r.part && r.st.status === 'planned') items.push(item('bought', 'Mark as bought', `data-id="${esc(r.part.id)}"`));
  if (r.part && r.st.status === 'bought') items.push(item('bought', 'Edit purchase', `data-id="${esc(r.part.id)}"`));
  if (p && r.st.status !== 'skip') {
    items.push(`<a role="menuitem" class="mi" href="${esc(liveUrl(p))}" ${ext}>Live prices${ICON.external}</a>`);
    if (!pending.has(p.id)) items.push(item('check', 'Check price now', `data-id="${esc(p.id)}"`));
  }
  if (r.st.status === 'planned') items.push(item('needed', 'Unplan'));
  if (r.st.status !== 'skip' && r.st.status !== 'bought') items.push(item('skip', 'Skip this slot'));
  if (r.st.status === 'skip') items.push(item('needed', 'I need this after all'));
  const m = $('menu');
  m.innerHTML = items.join('');
  m.hidden = false; menuFor = slot; menuScrollY = window.scrollY;
  const b = btn.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  const top = b.bottom + 6 + mh > innerHeight ? Math.max(8, b.top - mh - 6) : b.bottom + 6;
  m.style.top = `${top}px`;
  m.style.left = `${Math.max(8, Math.min(innerWidth - mw - 8, b.right - mw))}px`;
  m.querySelector<HTMLElement>('.mi')?.focus({ preventScroll: true });
}

// ================= actions =================
function setSlotRaw(slot: Slot, next: SlotState) {
  const note = build.slots[slot].note;
  build.slots[slot] = note && !next.note ? { ...next, note } : next;
}
function setSlot(slot: Slot, next: SlotState) {
  if (preview?.slot === slot) preview = null;
  setSlotRaw(slot, next);
  persist(); render();
}
function applyPreset(key: string) {
  const p = lastPresets.find(x => x.key === key); if (!p) return;
  const picks = Object.entries(p.picks) as [Slot, AnyPart][];
  preview = null;
  undoable(`Applied the ${p.label} preset: ${plural(picks.length, 'part')} planned.`, () => {
    for (const [slot, part] of picks) setSlotRaw(slot, { status: 'planned', partId: part.id });
  });
}
function ghReady(): boolean {
  if (!settings.token) { toast('Add a GitHub token in Settings first.', true); return false; }
  return true;
}
async function withBusy(btn: HTMLElement | null, fn: () => Promise<void>) {
  const b = btn as HTMLButtonElement | null; if (b) b.disabled = true;
  try { await fn(); } catch (e) { toast((e as Error).message, true); } finally { if (b?.isConnected) b.disabled = false; }
}
function download() {
  const url = URL.createObjectURL(new Blob([buildJson()], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'build.json' });
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  toast('Downloaded build.json. Commit it to data/build.json in the repo to keep it.');
}

let pollTimer = 0;
function schedulePoll() {
  window.clearTimeout(pollTimer);
  if (!pending.size) return;
  pollTimer = window.setTimeout(async () => {
    const r = await loadPrices();
    const next = parse<PricesFile>(r.text);
    const done: string[] = [];
    for (const [id, since] of pending) {
      const at = next?.parts[id]?.checkedAt;
      if (at && new Date(at).getTime() > since) done.push(id);
      else if (Date.now() - since > POLL_MAX_MS) {
        pending.delete(id);
        toast(`No new prices for ${byId(id)?.name ?? id} yet. The check may still be running; they'll appear on the next refresh. Live prices shows them now.`, true);
      }
    }
    done.forEach(id => pending.delete(id));
    if (done.length || r.text !== pricesRaw) await refreshPrices();
    else render();
    if (done.length) toast(done.length === 1 ? `Fresh prices for ${byId(done[0])?.name ?? done[0]}.` : `Fresh prices for ${done.length} parts.`);
    schedulePoll();
  }, POLL_MS);
}
async function checkNow(partId: string, btn: HTMLElement) {
  if (!settings.token) { openCheckHelp(partId); return; }
  const { owner, repo } = repoRef();
  await withBusy(btn, async () => {
    const since = Date.now();
    await dispatchWorkflow(settings.token, owner, repo, 'scrape.yml', { part: partId });
    pending.set(partId, since);
    render();
    toast(`Checking ${byId(partId)?.name ?? partId}. Fresh prices usually land in 2 to 4 minutes.`);
    schedulePoll();
  });
}

function startTickers() {
  window.setInterval(tickLabels, 30e3);
  window.setInterval(() => { if (pending.size) tickLabels(); }, 1000);
}

document.addEventListener('click', e => {
  const target = e.target as Element;
  if (!target.closest('#menu') && !target.closest('[data-act="menu"]')) closeMenu();
  // Clicking the dimmed backdrop closes a dialog.
  if (target instanceof HTMLDialogElement && target.open) {
    const r = target.getBoundingClientRect();
    const me = e as MouseEvent;
    if (me.clientX < r.left || me.clientX > r.right || me.clientY < r.top || me.clientY > r.bottom) { target.close(); return; }
  }
  const el = target.closest<HTMLElement>('[data-act]'); if (!el) {
    if (target.closest('#menu a')) closeMenu();
    return;
  }
  if (el.closest('#rig3d-stage')) return; // the 3D preview handles its own buttons
  const act = el.dataset.act!, slot = el.dataset.slot as Slot | undefined, id = el.dataset.id;
  const inCmp = !!el.closest('#dlg-compare');
  if (el.closest('#menu')) closeMenu();
  switch (act) {
    case 'close': el.closest('dialog')?.close(); break;
    case 'toggle':
      if (openRows.has(slot!)) openRows.delete(slot!); else openRows.add(slot!);
      render(); break;
    case 'menu': openMenu(slot!, el); break;
    case 'pick': openCompare(slot!); break;
    case 'preview': startPreview(slot!, id!, inCmp); break;
    case 'cancel-preview': cancelPreview(); break;
    case 'confirm-preview': if (preview) planPart(preview.slot, preview.partId); break;
    case 'plan': planPart(slot!, id!); break;
    case 'apply-preset': applyPreset(el.dataset.preset!); break;
    case 'undo': { const u = toastUndo; toastUndo = null; $('toast').className = 'toast'; u?.(); break; }
    case 'bought': dlg('dlg-compare').close(); openBought(slot!, id!); break;
    case 'skip': setSlot(slot!, { status: 'skip', partId: null }); dlg('dlg-compare').close(); toast(`${SLOT_LABEL[slot!]} skipped.`); break;
    case 'needed': setSlot(slot!, { status: 'needed', partId: null }); dlg('dlg-compare').close(); break;
    case 'check': void checkNow(id!, el); break;
    case 'settings': dlg('dlg-check').close(); openSettings(); break;
    case 'sources': openSources(); break;
    case 'refresh': void withBusy(el, async () => { await refreshPrices(true); dlg('dlg-sources').close(); scheduleRefresh(); }); break;
    case 'scrape-all': if (ghReady()) void withBusy(el, async () => {
      const { owner, repo } = repoRef();
      await dispatchWorkflow(settings.token, owner, repo, 'scrape.yml');
      dlg('dlg-sources').close();
      toast('Full price check started. New prices appear here automatically in a few minutes.');
    }); break;
    case 'download': download(); break;
    case 'import': $<HTMLInputElement>('import-file').click(); break;
    case 'reset':
      if (confirm('Discard your edits in this browser and go back to the published build?')) {
        localStorage.removeItem(LS.build); build = JSON.parse(published) as BuildState; preview = null; dlg('dlg-settings').close(); render(); toast('Edits discarded.');
      } break;
    case 'save-gh': if (ghReady()) void withBusy(el, async () => {
      const { owner, repo } = repoRef();
      const text = buildJson();
      await saveFileToGitHub(settings.token, owner, repo, 'data/build.json', text, 'Update build from OptiRig');
      published = text; render(); toast('Saved to GitHub.');
    }); break;
    // ---- compare view
    case 'cmp-filter': if (cmp) { const f = el.dataset.f as keyof CmpState['f']; cmp.f[f] = !cmp.f[f]; renderCompare(); } break;
    case 'cmp-reset': if (cmp) { cmp.f = newCmp(cmp.slot).f; cmp.maxPrice = null; renderCompare(); dlg('dlg-compare').querySelector<HTMLElement>('.fchip')?.focus(); } break;
    case 'cmp-sort': if (cmp) {
      const k = el.dataset.sort as SortKey;
      if (cmp.sort === k) cmp.dir = cmp.dir === 1 ? -1 : 1; else { cmp.sort = k; cmp.dir = 1; }
      renderCompare();
    } break;
    case 'cmp-side': if (cmp && cmp.picked.length >= 2) { cmp.view = 'side'; renderCompare(); dlg('dlg-compare').querySelector<HTMLElement>('[data-k="cmp-list"]')?.focus(); } break;
    case 'cmp-list': if (cmp) { cmp.view = 'list'; renderCompare(); } break;
    case 'cmp-clear': if (cmp) { cmp.picked = []; renderCompare(); } break;
    case 'cmp-goto': {
      const row = dlg('dlg-compare').querySelector<HTMLElement>(`#c-${CSS.escape(id!)}`);
      if (row) {
        row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
        window.setTimeout(() => row.classList.remove('flash'), 2600);
        row.querySelector<HTMLElement>('input[data-pick]')?.focus({ preventScroll: true });
      }
      break;
    }
  }
});

// Hovering or focusing an option shows it on the 3D rig without committing anything.
function hoverSel(t: Element | null): Selection | null {
  const d = lastD; if (!d || !t) return null;
  const alt = t.closest<HTMLElement>('.alt[data-id], .crow[data-id]');
  if (alt?.dataset.id && !alt.closest('dialog')) { const p = byId(alt.dataset.id); if (p) return withPart(d.rigSel, p); }
  const pc = t.closest<HTMLElement>('.pcard[data-preset]');
  if (pc) { const p = lastPresets.find(x => x.key === pc.dataset.preset); if (p) return { ...d.rigSel, ...p.sel }; }
  return null;
}
let hovering = false;
const onEnter = (e: Event) => { const s = hoverSel(e.target as Element); if (s) { hovering = true; updateRig(s); } };
const onLeave = (e: Event) => {
  if (!hovering) return;
  const to = (e as PointerEvent | FocusEvent).relatedTarget as Element | null;
  if (hoverSel(to)) return;
  hovering = false;
  if (lastD) updateRig(lastD.rigSel);
};
document.addEventListener('pointerover', onEnter);
document.addEventListener('pointerout', onLeave);
document.addEventListener('focusin', onEnter);
document.addEventListener('focusout', onLeave);

document.addEventListener('keydown', e => {
  const m = $('menu');
  if (m.hidden) {
    if (e.key === 'Escape' && preview && !document.querySelector('dialog[open]')) { e.preventDefault(); cancelPreview(); }
    return;
  }
  if (e.key === 'Escape') { const s = menuFor; closeMenu(); if (s) document.querySelector<HTMLElement>(`[data-k="menu-${s}"]`)?.focus(); e.preventDefault(); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const items = [...m.querySelectorAll<HTMLElement>('.mi')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    e.preventDefault();
  }
});
document.addEventListener('toggle', e => {
  const t = e.target as HTMLElement;
  if (t instanceof HTMLDetailsElement && t.dataset.keep) { if (t.open) openDetails.add(t.dataset.keep); else openDetails.delete(t.dataset.keep); }
}, true);
// Live price slider: filter rows in place while dragging; re-render (scatter, counts) when released.
document.addEventListener('input', e => {
  const t = e.target as HTMLInputElement;
  if (t.id !== 'cmp-max' || !cmp) return;
  const v = Number(t.value);
  const out = document.getElementById('cmp-max-out'); if (out) out.textContent = money(v);
  t.setAttribute('aria-valuetext', money(v));
  const rows = [...dlg('dlg-compare').querySelectorAll<HTMLElement>('tr.crow')];
  rows.forEach(r => { const p = Number(r.dataset.price); r.hidden = !!r.dataset.price && p > v; });
  const cnt = document.getElementById('cmp-count'); if (cnt) cnt.textContent = `Showing ${rows.filter(r => !r.hidden).length} of ${lastD?.rows[cmp.slot].cands.length ?? rows.length}`;
});
document.addEventListener('change', e => {
  const t = e.target as HTMLInputElement;
  if (t.dataset.pref) { uiPrefs = { ...uiPrefs, [t.dataset.pref]: t.checked }; saveLS(LS.prefs, uiPrefs); render(); dlg('dlg-compare').querySelector<HTMLElement>(`[data-pref="${t.dataset.pref}"]`)?.focus(); return; }
  if (cmp && t.id === 'cmp-max') { const v = Number(t.value); cmp.maxPrice = v >= Number(t.max) ? null : v; renderCompare(); return; }
  if (cmp && t.id === 'cmp-sort') { cmp.sort = (t as unknown as HTMLSelectElement).value as SortKey; cmp.dir = 1; renderCompare(); return; }
  if (cmp && t.dataset.pick) {
    const id = t.dataset.pick;
    cmp.picked = t.checked ? [...cmp.picked, id].slice(0, MAX_PICK) : cmp.picked.filter(x => x !== id);
    renderCompare(); return;
  }
  if (cmp && t.dataset.cmp === 'diffOnly') { cmp.diffOnly = t.checked; renderCompare(); return; }
  if (t.id === 'import-file' && t.files?.[0]) {
    void t.files[0].text().then(txt => {
      try {
        const b = JSON.parse(txt) as unknown;
        if (!validBuild(b)) throw new Error('missing slots');
        build = b; preview = null; persist(); dlg('dlg-settings').close(); render(); toast('Imported build.json.');
      } catch { toast('That file is not a valid build.json (it needs all nine slots).', true); }
      t.value = '';
    });
  }
});
document.addEventListener('submit', e => {
  const f = e.target as HTMLFormElement;
  if (f.id === 'bought-form') {
    e.preventDefault();
    if (!boughtCtx) return;
    const price = Number((f.querySelector('#b-price') as HTMLInputElement).value);
    if (!Number.isFinite(price) || price < 0) return;
    setSlot(boughtCtx.slot, { status: 'bought', partId: boughtCtx.partId, paidAUD: price,
      boughtFrom: (f.querySelector('#b-shop') as HTMLInputElement).value.trim(), boughtOn: (f.querySelector('#b-date') as HTMLInputElement).value });
    dlg('dlg-bought').close(); toast('Marked as bought. Nice one.');
  }
  if (f.id === 'settings-form') {
    e.preventDefault();
    const v = (id: string) => (f.querySelector('#' + id) as HTMLInputElement).value.trim();
    const repoChanged = v('s-owner') !== settings.owner || v('s-repo') !== settings.repo;
    settings = { owner: v('s-owner'), repo: v('s-repo'), token: v('s-token') };
    saveLS(LS.settings, settings);
    build.name = v('s-name') || build.name;
    const b = Number(v('s-budget')); build.budgetAUD = v('s-budget') && Number.isFinite(b) && b > 0 ? b : null;
    persist(); dlg('dlg-settings').close(); render(); toast('Settings saved.');
    if (repoChanged) void refreshPrices();
  }
});
dlgCloseHook();
function dlgCloseHook() {
  // Closing the compare view returns focus to the row that opened it.
  document.addEventListener('close', e => {
    if ((e.target as HTMLElement).id !== 'dlg-compare' || !cmp) return;
    const slot = cmp.slot;
    if (!preview || preview.slot !== slot) document.querySelector<HTMLElement>(`[data-k="cmp-${slot}"]`)?.focus({ preventScroll: true });
  }, true);
}
let resizeTimer = 0;
window.addEventListener('resize', () => {
  closeMenu();
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => { drawCharts(document, history, shopName); if (dlg('dlg-compare').open) drawScatter(dlg('dlg-compare')); }, 150);
});
window.addEventListener('scroll', () => { if (menuFor && Math.abs(window.scrollY - menuScrollY) > 48) closeMenu(); }, { passive: true });

// ================= boot =================
async function boot() {
  settings = { ...settings, ...(loadLS<Partial<Settings>>(LS.settings) ?? {}) };
  uiPrefs = { ...uiPrefs, ...(loadLS<Partial<UiPrefs>>(LS.prefs) ?? {}) };
  const [cat, ret, pub, pr] = await Promise.all([
    fetchJson<AnyPart[]>('./catalog.json'), fetchJson<Retailer[]>('./retailers.json'), fetchJson<BuildState>('./build.json'), loadPrices(),
  ]);
  if (!cat || !ret || !pub) {
    $('app').innerHTML = '<div class="boot"><p>Couldn\'t load the build data (catalog, shops and build files). Check your connection and reload.</p></div>';
    return;
  }
  lastFetch = Date.now();
  catalog = cat; retailers = ret; published = JSON.stringify(pub, null, 2);
  pricesRaw = pr.text ?? '';
  const p = parse<PricesFile>(pr.text);
  prices = validPrices(p) ? p : null;
  history = pr.hist && typeof pr.hist === 'object' ? pr.hist : null;
  pricesFrom = pr.from;
  const local = loadLS<BuildState>(LS.build);
  build = validBuild(local) ? local : pub;
  wireCharts();
  render();
  initRig($('rig3d-stage'), lastD!.rigSel, onRigState);
  scheduleRefresh();
  startTickers();
}
void boot();
