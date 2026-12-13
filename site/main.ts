import { checkBuild, estimateDrawW, worst, type Check, type Selection } from '../src/compat';
import { bestOffer, rankOffers, STALE_HOURS, type RankedOffer } from '../src/pricing';
import {
  buildPresets, candidatesFor, estimateFps, meaningfulAlternatives, pickDefault, PRETTY_THEME, selectionFrom, swapDelta, tiersFor,
  type Alternative, type Candidate, type Preset, type PresetKey, type Prefs, type SwapDelta, type Theme, type Tier,
} from '../src/recommend';
import { dataUrl, SLOTS, type AnyPart, type BuildState, type HistoryFile, type PricesFile, type Retailer, type Slot, type SlotState } from '../src/types';
import { ICON, lockupSvg, markSvg, priceHtml, ringSvg, SLOT_ICON, thumbHtml, type RingState } from './brand';
const imgOf = (id: string | undefined) => (id ? prices?.parts[id]?.image?.url : undefined);
import { chartSlot, drawCharts, wireCharts } from './chart';
import { compareHtml, drawScatter, MAX_PICK, newCmp, shortName, type CmpCtx, type CmpState, type SortKey } from './compare';
import { initRig, updateRig, type RigState } from './rig3d';
import { ext, liveUrl, plural, SLOT_LABEL, specLine, userNote } from './ui';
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
/** Looks count toward "worth a look" only when the build is going white. */
const theme = (): Theme => (uiPrefs.white ? PRETTY_THEME : { colour: null, rgb: false, glass: false });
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
  /** Worst fit problem for shownPart against the whole shown build (only warn/fail matter by default). */
  issue: 'warn' | 'fail' | null;
  fit: Check[];              // compatibility checks that involve shownPart
  /** 0–2 alternatives that really win (see meaningfulAlternatives). */
  alts: Alternative[];
  checkedAt: string | null;
  stale: boolean;
}
interface Derived {
  sel: Selection; rigSel: Selection; now: Date; checks: Check[];
  /** Checks over everything shown (bought, planned, suggested, previewed). */
  fitChecks: Check[];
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
    if (shownPart && !rigSel[slot] && st.status !== 'skip') (rigSel as Record<string, AnyPart>)[slot] = shownPart;
    const offers = shownPart ? rankOffers(prices?.parts[shownPart.id]?.offers ?? [], retailers, now) : [];
    const offer = offers.find(o => !o.stale) ?? offers[0] ?? null;
    const checkedAt = shownPart ? checkedAtFor(shownPart.id) : null;
    const stale = checkedAt ? hoursAgo(checkedAt, now) > STALE_HOURS : false;
    const baseCand = base ? cands.find(c => c.part.id === base.id) : undefined;
    const alts = st.status === 'bought' || st.status === 'skip' ? [] : meaningfulAlternatives(baseCand, cands, theme());
    rows[slot] = { slot, st, part, base, shownPart, previewing, baseSel, delta, cands, tiers, offers, offer, issue: null, fit: [], alts, checkedAt, stale };
    if (st.status === 'bought') spent += st.paidAUD ?? 0;
    else if (st.status !== 'skip') {
      const fresh = offer && !offer.stale ? offer : null;
      if (fresh) estimate += fresh.totalAUD; else missing++;
    }
  }
  const fitChecks = checkBuild(rigSel);
  for (const slot of SLOTS) {
    const r = rows[slot];
    if (!r.shownPart || r.st.status === 'skip') continue;
    r.fit = fitChecks.filter(c => c.partIds.includes(r.shownPart!.id));
    const w = r.fit.length ? worst(r.fit) : null;
    r.issue = w === 'fail' || w === 'warn' ? w : null;
  }
  const d = { sel, rigSel, now, checks, fitChecks, rows, price, estimate, missing, spent, previewDelta };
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
  const fd = document.querySelector<HTMLElement>('.fresh-dot');
  if (fd && prices) fd.setAttribute('aria-label', `Prices checked ${ago(prices.updatedAt, now)}. Show sources`);
}
const signedMoney = (n: number) => `${n < 0 ? '−' : '+'}${money(Math.abs(Math.round(n)))}`;
const nameOf = (r: Row) => (r.shownPart ? r.shownPart.name : r.st.status === 'skip' ? 'Not buying this one' : 'Nothing that fits has a price yet');

// ================= top bar =================
function freshState(now: Date): string {
  if (!prices) return 'none';
  const h = hoursAgo(prices.updatedAt, now);
  return h > STALE_HOURS ? 'stale' : pricesFrom === 'live' ? 'live' : 'cached';
}
function topbarHtml(d: Derived): string {
  const total = d.spent + d.estimate;
  const fs = freshState(d.now);
  const dirty = isDirty();
  const bud = build.budgetAUD && build.budgetAUD > 0 ? build.budgetAUD : null;
  const over = bud !== null && total > bud;
  const pv = d.previewDelta !== null && Math.round(d.previewDelta) !== 0
    ? `<span class="tb-d ${d.previewDelta < 0 ? 'good' : ''}">${esc(signedMoney(d.previewDelta))}</span>` : '';
  const freshLabel = prices ? `Prices checked ${ago(prices.updatedAt, d.now)}. Show sources` : 'No prices yet. Show sources';
  return `<div class="tb-inner">
    <a class="brand" href="#top" aria-label="OptiRig, back to top">${lockupSvg(26)}</a>
    <button class="tb-total${over ? ' over' : ''}" data-act="costs" data-k="costs" aria-haspopup="dialog" aria-label="${esc(`Projected total ${money(total)}${over ? ', over budget' : ''}. Show breakdown`)}">
      <span class="tb-l">${d.previewDelta !== null ? 'If you swap' : over ? 'Over budget' : 'Projected'}</span><span class="tb-v">${priceHtml(total)}${pv}</span></button>
    <button class="icon-btn fresh-dot" data-act="sources" data-k="sources" aria-label="${esc(freshLabel)}" title="${esc(freshLabel.replace('. Show sources', ''))}"><span class="dot dot-${fs}" aria-hidden="true"></span></button>
    <button class="icon-btn gear${dirty ? ' has-dot' : ''}" data-act="settings" data-k="settings" aria-label="Settings${dirty ? ' (edits not saved to GitHub)' : ''}">${ICON.gear}</button>
  </div>`;
}
function costsPop(d: Derived): string {
  const bud = build.budgetAUD && build.budgetAUD > 0 ? build.budgetAUD : null;
  const total = d.spent + d.estimate;
  const line = (k: string, v: string, cls = '') => `<div class="pop-row${cls ? ' ' + cls : ''}"><span>${k}</span>${v}</div>`;
  return `<div class="pop-body">
    ${line('Spent', priceHtml(d.spent))}
    ${line('To finish', d.estimate === 0 && d.missing ? '<span class="price none">–</span>' : priceHtml(d.estimate))}
    ${d.missing ? `<p class="pop-note">${esc(plural(d.missing, 'part'))} without a current price.</p>` : ''}
    ${bud ? line(total > bud ? 'Over budget by' : 'Left in budget', priceHtml(Math.abs(bud - total)), total > bud ? 'bad' : '') : ''}
    <button class="mi" data-act="settings" data-k="pop-budget">${bud ? `Budget ${esc(money(bud))}: change` : 'Set a budget'}</button></div>`;
}

// ================= hero =================
function heroHtml(d: Derived): string {
  const active = SLOTS.filter(s => build.slots[s].status !== 'skip');
  const bought = active.filter(s => build.slots[s].status === 'bought').length;
  const needed = active.filter(s => build.slots[s].status === 'needed').length;
  const nextPlanned = active.find(s => build.slots[s].status === 'planned');
  let line: string, cta = '';
  if (bought === active.length) line = 'Every part is bought. Time to build.';
  else if (needed) line = `${bought} of ${active.length} parts bought. Pick a starting point for the other ${needed}.`;
  else {
    line = `${bought} of ${active.length} parts bought. Next up: the ${SLOT_LABEL[nextPlanned!].toLowerCase()}.`;
    cta = `<button class="btn primary" data-act="open" data-slot="${nextPlanned}" data-k="hero-next">Buy the ${esc(SLOT_LABEL[nextPlanned!].toLowerCase())}</button>`;
  }
  const fps = needed ? null : estimateFps(d.rigSel);
  return `<h1 id="h-build">${esc(build.name)}</h1><p class="lede">${esc(line)}</p>
    ${fps ? `<p class="perf">Overwatch at 1440p: about <span class="num">${fps}</span> fps</p>` : ''}${cta ? `<div class="hero-act">${cta}</div>` : ''}`;
}

// ================= presets =================
let presetSel: PresetKey = 'balanced';
/** True after the user taps a preset: the 3D rig shows that preset until it is applied. */
let presetPreview = false;
let presetsOpen = false;
function presetsHtml(d: Derived): string {
  lastPresets = buildPresets(build, catalog, prices, retailers, d.now);
  const open = SLOTS.filter(s => build.slots[s].status === 'needed' || build.slots[s].status === 'planned');
  if (!open.length) return '';
  const needed = SLOTS.some(s => build.slots[s].status === 'needed');
  if (!needed && !presetsOpen) return `<button class="btn ghost sm presets-toggle" data-act="presets" data-k="presets-open">Try a preset</button>`;
  const total = d.spent + d.estimate;
  const matches = (p: Preset) => (Object.entries(p.picks) as [Slot, AnyPart][]).every(([s, part]) => d.rows[s].base?.id === part.id) && !p.missing.length;
  const segs = lastPresets.map(p => {
    const m = matches(p);
    const delta = p.totalAUD - total;
    const sub = m ? 'Current' : Math.abs(delta) < 1 ? 'Same price' : signedMoney(delta);
    const on = p.key === presetSel;
    return `<button class="pseg${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-act="preset" data-preset="${p.key}" data-k="preset-${p.key}">
      <span class="pseg-n">${esc(p.label)}</span><span class="pseg-d${!m && delta < -0.5 ? ' good' : ''}">${esc(sub)}</span></button>`;
  }).join('');
  const p = lastPresets.find(x => x.key === presetSel) ?? lastPresets[0]!;
  const m = matches(p);
  const changes = (Object.entries(p.picks) as [Slot, AnyPart][]).filter(([s, part]) => !(build.slots[s].status === 'planned' && build.slots[s].partId === part.id)).length;
  const facts = [
    p.fps ? `Overwatch about <span class="num">${p.fps}</span> fps` : esc(p.perfLabel),
    p.looks.of ? `<span class="num">${p.looks.white}</span> of <span class="num">${p.looks.of}</span> parts white` : '',
    p.level === 'fail' ? '<span class="bad">Something won’t fit</span>' : p.level === 'warn' ? '<span class="warn">One thing to check</span>' : '',
  ].filter(Boolean).map(f => `<li>${f}</li>`).join('');
  const act = changes === 0 ? '<span class="cap">This is your plan.</span>'
    : `<button class="btn primary preset-apply" data-act="apply-preset" data-preset="${p.key}" data-k="apply-${p.key}">${m ? `Plan these ${plural(changes, 'part')}` : `Use ${esc(p.label)}`}</button>`;
  return `<section class="presets" aria-labelledby="h-presets"><h2 id="h-presets" class="sr">Start from a preset</h2>
    <div class="psegs" role="radiogroup" aria-label="Presets">${segs}</div>
    <div class="pdet"><p class="pblurb">${esc(p.blurb)}</p><ul class="pfacts">${facts}</ul><div class="pact">${act}</div></div></section>`;
}

// ================= fit =================
function fitHtml(d: Derived): string {
  const checks = d.fitChecks;
  if (!checks.length) return '';
  const bad = checks.filter(c => c.level === 'fail'), warn = checks.filter(c => c.level === 'warn');
  const unv = new Set(checks.filter(c => c.level === 'unverified').flatMap(c => c.partIds)).size;
  const draw = estimateDrawW(d.rigSel);
  const sum = bad.length ? `${plural(bad.length, 'thing')} won’t work together` : warn.length ? `${plural(warn.length, 'thing')} to check` : unv ? `Should fit · ${plural(unv, 'part')} to double-check` : 'Everything fits';
  const lvl = bad.length ? 'fail' : warn.length ? 'warn' : unv ? 'unverified' : 'ok';
  const items = [...bad, ...warn].map(c => `<li class="m-${c.level}">${esc(c.message)}</li>`).join('');
  const pv = preview ? byId(preview.partId) : undefined;
  return `<details class="fit fit-${lvl}" data-keep="fit"${openDetails.has('fit') || bad.length ? ' open' : ''}>
    <summary><span class="fit-ic" aria-hidden="true">${lvl === 'ok' ? ICON.check : lvl === 'unverified' ? '?' : '!'}</span><span class="fit-t">${esc(sum)}</span>${pv ? `<span class="cap">with ${esc(shortName(pv))}</span>` : ''}<span class="chev" aria-hidden="true">${ICON.chevron}</span></summary>
    <div class="fit-body">${items ? `<ul class="fit-list">${items}</ul>` : ''}
      ${draw !== null && d.rigSel.psu ? `<p>Peak power about <span class="num">${draw}</span> W, from a <span class="num">${d.rigSel.psu.specs.watts}</span> W power supply.</p>` : ''}
      ${unv ? `<p>${esc(plural(unv, 'part'))} still ${unv === 1 ? 'has' : 'have'} specs we haven’t confirmed on the maker’s page. They should fit; check the exact model on the shop page before you pay.</p>` : ''}
    </div></details>`;
}

// ================= deals banner =================
function relevantDeals() {
  return (prices?.deals ?? []).filter(x => x.partIds.some(id => byId(id))).sort((a, b) => b.postedAt.localeCompare(a.postedAt));
}
function dealsBanner(): string {
  const deals = relevantDeals();
  if (!deals.length) return '';
  return `<button class="banner" data-act="more" data-k="deals-banner">${ICON.tag}<span>${deals.length === 1 ? esc(deals[0]!.title) : `${deals.length} deals on your parts`}</span>${ICON.right}</button>`;
}

// ================= parts =================
const ringState = (r: Row): RingState => (r.st.status === 'skip' ? 'skip' : r.st.status === 'bought' ? 'bought' : r.st.status === 'planned' && !r.previewing ? 'planned' : 'suggested');
const statusWord = (r: Row) => (r.previewing ? 'Previewing' : r.st.status === 'bought' ? 'Bought' : r.st.status === 'planned' ? 'Planned' : r.st.status === 'skip' ? 'Skipped' : r.shownPart ? 'Suggested' : 'To choose');

function rowHint(r: Row): string {
  const busy = r.shownPart && pending.has(r.shownPart.id);
  if (busy) return '<span class="hint"><i class="spin" aria-hidden="true"></i>Checking prices</span>';
  if (r.st.status === 'bought') {
    const now = r.offer && !r.offer.stale ? r.offer.totalAUD : null;
    const paid = r.st.paidAUD ?? 0;
    return now !== null && paid - now >= 5 ? `<span class="hint warn">Now ${esc(money(Math.round(paid - now)))} cheaper: ask for a price match</span>` : '';
  }
  if (r.st.status === 'skip' || r.previewing) return '';
  const a = r.alts[0];
  if (a) return `<span class="hint ${a.kind === 'better-for-less' ? 'good' : ''}">${a.kind === 'better-for-less' ? ICON.sparkle : ''}${esc(a.headline)}</span>`;
  if (r.stale) return '<span class="hint">Price may be out of date</span>';
  return '';
}

function rowHtml(r: Row): string {
  const { slot, st, shownPart, offer } = r;
  const open = openRows.has(slot) && !isPhone();
  const price = st.status === 'bought' ? st.paidAUD ?? 0 : st.status !== 'skip' && offer ? offer.totalAUD : null;
  const shop = st.status === 'bought' ? st.boughtFrom ?? '' : st.status !== 'skip' && offer ? offer.retailerName : '';
  const pickup = st.status !== 'bought' && st.status !== 'skip' && offer?.pickup;
  const summary = `${SLOT_LABEL[slot]}, ${statusWord(r).toLowerCase()}: ${nameOf(r)}${price !== null ? `, ${money(Math.round(price))}${shop ? ` at ${shop}` : ''}` : ''}${r.issue ? `. ${r.issue === 'fail' ? 'Won’t fit' : 'Check fit'}` : ''}`;
  return `<div class="prow st-${st.status}${open ? ' open' : ''}${r.previewing ? ' previewing' : ''}${r.stale && st.status !== 'bought' ? ' is-stale' : ''}" id="row-${slot}">
    <button class="pline" data-act="open" data-slot="${slot}" data-k="open-${slot}" aria-expanded="${open}" aria-label="${esc(summary)}">
      ${thumbHtml(ringState(r), SLOT_ICON[slot]!, r.issue, imgOf(shownPart?.id), '')}
      <span class="pmain"><span class="pslot">${esc(SLOT_LABEL[slot])}<span class="pst">${esc(statusWord(r))}</span></span>
        <span class="pname">${esc(nameOf(r))}</span>${open ? '' : rowHint(r)}</span>
      <span class="pfig">${price !== null ? `<span ${shownPart ? `data-flash="${esc(shownPart.id)}"` : ''}>${priceHtml(price)}</span>` : ''}
        ${shop ? `<span class="pshop">${esc(shop)}${pickup ? `<span class="pick" title="Free pickup in Brisbane">${ICON.pin}<span class="sr">, free Brisbane pickup</span></span>` : ''}</span>` : ''}</span>
      <span class="pchev" aria-hidden="true">${ICON.chevron}</span>
    </button>
    ${open ? `<div class="prow-det" id="det-${slot}">${detailHtml(r)}</div>` : ''}
  </div>`;
}

function confirmHtml(r: Row): string {
  const d = r.delta, p = r.shownPart!;
  if (!d) return '';
  const notes: string[] = [];
  if (d.fit.to === 'fail') notes.push('<span class="bad">Won’t fit with your parts</span>');
  else if (d.fit.to === 'warn') notes.push('<span class="warn">Needs a fit check</span>');
  else notes.push('Fits');
  notes.push(...d.looks.notes.map(n => esc(n)));
  return `<div class="pconfirm" role="region" aria-label="${esc(`Previewing ${p.name}`)}">
    <p class="pc-head">${r.base ? `Swap to <b>${esc(shortName(p))}</b>?` : `Use <b>${esc(p.name)}</b>?`}</p>
    <p class="pc-notes">${notes.join('<span class="sep" aria-hidden="true"></span>')}</p>
    <div class="pc-act"><button class="btn primary" data-act="confirm-preview" data-slot="${r.slot}" data-k="pc-use-${r.slot}">Use this</button>
      <button class="btn" data-act="cancel-preview" data-slot="${r.slot}" data-k="pc-cancel-${r.slot}">${r.base ? `Keep ${esc(shortName(r.base))}` : 'Cancel'}</button></div></div>`;
}

function optsHtml(r: Row): string {
  if (r.st.status === 'skip' || r.st.status === 'bought') return '';
  const n = r.cands.length;
  const cmp = n > 1 ? `<button class="linkish" data-act="pick" data-slot="${r.slot}" data-k="cmp-${r.slot}">Compare all ${n}</button>` : '';
  const shown = r.alts.map(a => {
    const p = a.candidate.part;
    const on = r.previewing && r.shownPart?.id === p.id;
    return `<button class="opt${on ? ' on' : ''}" data-act="preview" data-slot="${r.slot}" data-id="${esc(p.id)}" data-k="opt-${r.slot}-${esc(p.id)}" aria-pressed="${on}" aria-label="${esc(`Preview ${p.name}: ${a.headline}`)}">
      <span class="opt-n">${esc(shortName(p))}</span><span class="opt-h ${!on && a.kind === 'better-for-less' ? 'good' : ''}">${on ? 'Previewing' : esc(a.headline)}</span></button>`;
  }).join('');
  if (!shown) return `<div class="opts none"><p class="cap">Nothing here beats it right now.</p>${cmp}</div>`;
  return `<div class="opts" role="group" aria-label="Worth a look"><p class="cap">Worth a look</p>${shown}${cmp}</div>`;
}

function offersTable(offers: RankedOffer[], d: Derived): string {
  if (!offers.length) return `<p class="cap">${prices ? 'No in-stock offers from trusted shops right now.' : 'Waiting for the first price check.'}</p>`;
  return `<div class="table-wrap"><table class="offers"><thead><tr><th>Shop</th><th class="num">Total</th><th class="hide-s">Checked</th><th><span class="sr">Link</span></th></tr></thead><tbody>
    ${offers.map((o, i) => `<tr class="${o.stale ? 'stale' : ''}${i === 0 && !o.stale ? ' best' : ''}"><td>${esc(o.retailerName)}${o.pickup ? ` <span class="pick" title="Free pickup in Brisbane">${ICON.pin}<span class="sr">free Brisbane pickup</span></span>` : ''}</td>
      <td class="num">${money(o.totalAUD)}${o.shippingEstimated ? '<span class="cap" title="Shipping unknown: $15 estimate included"> est.</span>' : ''}${o.stale ? '<span class="cap"> old</span>' : ''}</td>
      <td class="hide-s cap">${agoSpan(o.seenAt, 'short', d.now)}</td>
      <td class="lnk"><a class="icon-btn sm" href="${esc(safeUrl(o.url))}" ${ext} aria-label="Open ${esc(o.retailerName)} listing in a new tab">${ICON.external}</a></td></tr>`).join('')}
    </tbody></table></div>`;
}

function detailHtml(r: Row): string {
  const d = lastD!;
  const { slot, st, part, shownPart: p, offers, offer } = r;
  if (st.status === 'skip') {
    return `<p class="cap">${st.note ? esc(st.note) : `You’re not buying a ${esc(SLOT_LABEL[slot].toLowerCase())}.`}</p>
      <div class="det-act"><button class="btn primary" data-act="needed" data-slot="${slot}" data-k="d-need-${slot}">I need this after all</button></div>`;
  }
  const more = `<button class="icon-btn" data-act="menu" data-slot="${slot}" data-k="menu-${slot}" aria-haspopup="menu" aria-label="More for ${esc(SLOT_LABEL[slot].toLowerCase())}">${ICON.more}</button>`;
  const shopLink = offer && p ? `<a class="btn${st.status === 'planned' && !r.previewing ? ' primary' : ''}" href="${esc(safeUrl(offer.url))}" ${ext}>Open at ${esc(offer.retailerName)}${ICON.external}</a>` : '';
  let acts = '';
  if (r.previewing) acts = shopLink;
  else if (st.status === 'bought') acts = `<button class="btn" data-act="bought" data-slot="${slot}" data-id="${esc(part!.id)}" data-k="d-bought-${slot}">Edit purchase</button>`;
  else if (st.status === 'planned') acts = `${shopLink}<button class="btn" data-act="bought" data-slot="${slot}" data-id="${esc(part!.id)}" data-k="d-bought-${slot}">Mark as bought</button>`;
  else if (p) acts = `<button class="btn primary" data-act="plan" data-slot="${slot}" data-id="${esc(p.id)}" data-k="d-plan-${slot}">Plan this</button>${shopLink}`;
  const paid = st.status === 'bought' ? `<p class="det-line">Paid at ${esc(st.boughtFrom || 'the shop')}${st.boughtOn ? ` on ${esc(dateLabel(st.boughtOn))}` : ''}.${offer && !offer.stale ? ` Today’s best: ${esc(money(Math.round(offer.totalAUD)))} at ${esc(offer.retailerName)}.` : ''}</p>` : '';
  const where = st.status !== 'bought' && offer ? `<p class="det-line">${offer.stale ? `Last seen ${agoSpan(offer.seenAt, 'long', d.now)} at ${esc(offer.retailerName)}` : `Best price at ${esc(offer.retailerName)}${offer.pickup ? ', free Brisbane pickup' : offer.shippingEstimated ? ', shipping estimated' : ', shipping included'}`}.</p>`
    : st.status !== 'bought' ? `<p class="det-line">${prices ? 'No current price from a trusted shop.' : 'Waiting for the first price check.'}</p>` : '';
  const issues = r.fit.filter(c => c.level === 'fail' || c.level === 'warn');
  const busyAt = p ? pending.get(p.id) : undefined;
  return `${r.previewing ? confirmHtml(r) : ''}
    ${paid}${where}
    <div class="det-act">${acts}${busyAt ? `<span class="cap"><i class="spin" aria-hidden="true"></i> Checking <span data-elapsed="${busyAt}">0:00</span></span>` : ''}${more}</div>
    ${issues.length ? `<ul class="fit-list">${issues.map(c => `<li class="m-${c.level}">${esc(c.message)}</li>`).join('')}</ul>` : ''}
    ${optsHtml(r)}
    ${p ? `<details class="sub" data-keep="shops-${slot}"${openDetails.has(`shops-${slot}`) ? ' open' : ''}><summary>All shops<span class="count">${offers.length}</span>${ICON.chevron}</summary>${offersTable(offers, d)}</details>
    <details class="sub" data-keep="hist-${slot}"${openDetails.has(`hist-${slot}`) ? ' open' : ''}><summary>Price history${ICON.chevron}</summary>${chartSlot(history, p.id, shopName, build.targets?.[p.id])}</details>
    <details class="sub" data-keep="spec-${slot}"${openDetails.has(`spec-${slot}`) ? ' open' : ''}><summary>Specs${ICON.chevron}</summary><p class="det-line">${esc(specLine(p))}</p>${userNote(p.notes) ? `<p class="det-line">${esc(userNote(p.notes))}</p>` : ''}${st.note ? `<p class="det-line mine">${esc(st.note)}</p>` : ''}</details>` : ''}`;
}

function partsHtml(d: Derived): string {
  return `<section class="parts" aria-labelledby="h-parts">
    <h2 id="h-parts" class="h2">Parts</h2>
    ${fitHtml(d)}
    <div class="plist" role="list">${SLOTS.map(s => `<div role="listitem">${rowHtml(d.rows[s])}</div>`).join('')}</div></section>`;
}

// ================= part sheet (phones) =================
const isPhone = () => matchMedia('(max-width: 860px)').matches;
let sheetSlot: Slot | null = null;
function renderSheet() {
  const el = dlg('dlg-part');
  if (!sheetSlot || !el.open || !lastD) return;
  closeMenu();
  const r = lastD.rows[sheetSlot];
  const price = r.st.status === 'bought' ? r.st.paidAUD ?? 0 : r.offer && r.st.status !== 'skip' ? r.offer.totalAUD : null;
  const keep = el.querySelector('.dlg-body')?.scrollTop ?? 0;
  const key = (document.activeElement as HTMLElement | null)?.dataset?.k;
  el.innerHTML = `<div class="grab" aria-hidden="true"></div><header class="dlg-head part-head">${thumbHtml(ringState(r), SLOT_ICON[r.slot]!, r.issue, imgOf(r.shownPart?.id), '')}
    <div class="ph-t"><p class="pslot">${esc(SLOT_LABEL[r.slot])}<span class="pst">${esc(statusWord(r))}</span></p><h2 id="part-title">${esc(nameOf(r))}</h2></div>
    ${price !== null ? priceHtml(price, 'ph-price') : ''}<button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header>
    <div class="dlg-body">${detailHtml(r)}</div>`;
  const b = el.querySelector('.dlg-body'); if (b) b.scrollTop = keep;
  drawCharts(el, history, shopName);
  if (key) el.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
function openRow(slot: Slot) {
  if (isPhone()) {
    sheetSlot = slot;
    const el = dlg('dlg-part');
    if (!el.open) { el.innerHTML = ''; el.showModal(); }
    renderSheet();
    el.querySelector<HTMLElement>('.dlg-body .btn, .dlg-body .icon-btn')?.focus({ preventScroll: true });
    return;
  }
  if (openRows.has(slot)) openRows.delete(slot); else { openRows.clear(); openRows.add(slot); }
  render();
}

// ================= guides sheet =================
function openMore() {
  const el = dlg('dlg-more');
  const d = lastD ?? derive();
  const deals = relevantDeals();
  const dealList = deals.length ? `<ul class="deals">${deals.map(x => `<li><a href="${esc(safeUrl(x.url))}" ${ext}>${esc(x.title)}</a>
      <span class="cap">${x.retailer ? esc(shopName(x.retailer)) + ', ' : ''}${agoSpan(x.postedAt, 'long', d.now)}</span></li>`).join('')}</ul>
      <p class="cap">From OzBargain. Check the exact model before you buy.</p>`
    : `<p class="cap">${prices ? 'No deals on your parts right now.' : 'Deals appear after the first price check.'}</p>`;
  const todo = catalog.filter(p => p.slot !== 'os' && build.slots[p.slot].status !== 'bought' && build.slots[p.slot].status !== 'skip');
  const korea = todo.length ? `<div class="table-wrap"><table><thead><tr><th>Part</th><th class="num">Best here</th><th><span class="sr">Korea link</span></th></tr></thead><tbody>${todo.map(p => {
    const au = d.price.get(p.id);
    const url = `https://search.danawa.com/dsearch.php?query=${encodeURIComponent(p.danawaQuery ?? p.query)}`;
    return `<tr><td>${esc(p.name)}</td><td class="num">${au ? money(au) : '–'}</td><td class="lnk"><a href="${esc(url)}" ${ext}>Danawa</a></td></tr>`;
  }).join('')}</tbody></table></div>` : '<p class="cap">Nothing left to buy.</p>';
  el.innerHTML = `<div class="grab" aria-hidden="true"></div><header class="dlg-head"><h2 id="more-title">Guides</h2><button class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header>
    <div class="dlg-body">
      <section class="g-sec"><h3 class="h3">${ICON.tag}Deals on your parts</h3>${dealList}</section>
      <section class="g-sec"><h3 class="h3">${ICON.bulb}Save money, build right</h3><ul class="tips">
        <li><b>Ask for a price match.</b> Many Australian PC shops will match a cheaper competitor. Ask before you pay.</li>
        <li><b>Use cashback.</b> ShopBack and Cashrewards are free and return a few percent.</li>
        <li><b>Update the BIOS first.</b> A 14th-gen Intel chip needs it before you install Windows.</li>
        <li><b>Buy Windows from a trusted seller.</b> Cheap marketplace keys can be revoked.</li>
        <li><b>Turn on XMP.</b> One BIOS switch so the memory runs at its rated speed.</li></ul></section>
      <details class="g-sec sub" data-keep="korea"${openDetails.has('korea') ? ' open' : ''}><summary><span class="h3">${ICON.globe}Buying in Korea?</span>${ICON.chevron}</summary>
        <p class="cap">Danawa blocks automatic checks, so open it yourself.${prices?.fx ? ` 1,000 KRW is about ${esc(money(prices.fx.KRW_AUD * 1000))}.` : ''} You can bring back AU$900 of goods duty-free; Korean warranties may not apply here.</p>${korea}</details>
    </div>`;
  if (!el.open) el.showModal();
}

// ================= shell + render =================
const LOOK_SLOTS: Slot[] = ['case', 'gpu', 'cooler', 'ram', 'motherboard', 'psu'];
/** 2D stand-in for the 3D rig: the visible parts as colour tiles (white/black, RGB ring, glass sheen). */
function rigFallbackHtml(sel: Selection): string {
  const tiles = LOOK_SLOTS.map(s => {
    const p = sel[s] as AnyPart | undefined;
    if (!p) return `<li class="lt lt-none"><span class="lt-ic">${SLOT_ICON[s]}</span><span class="lt-t">${esc(SLOT_LABEL[s])}</span></li>`;
    return `<li class="lt lt-${p.colour}${p.rgb ? ' lt-rgb' : ''}${p.glass ? ' lt-glass' : ''}" title="${esc(p.name)}"><span class="lt-ic">${SLOT_ICON[s]}</span><span class="lt-t">${esc(SLOT_LABEL[s])}</span></li>`;
  }).join('');
  return `<ul class="lineup" aria-label="Colour line-up of the visible parts">${tiles}</ul>`;
}
function onRigState(s: RigState) {
  const host = $('rig3d'); if (!host) return;
  host.dataset.state = s;
}

/** The page shell is built once so the 3D preview (mounted in #rig3d-stage) survives re-renders. */
function ensureShell() {
  if ($('hero')) return;
  $('app').innerHTML = `<main id="main" class="page" tabindex="-1">
    <div class="col-text">
      <section class="hero" id="hero" aria-labelledby="h-build"><div id="hero-text"></div><div id="presets"></div></section>
      <div id="col-main"></div>
      <footer class="foot"><button class="foot-link" data-act="more" data-k="guides">${ICON.guide}<span>Guides: deals, money tips, buying in Korea</span>${ICON.right}</button>
        <p class="cap">${markSvg(16)}No ads, no tracking. Prices from trusted Australian shops; confirm on the shop’s page before you pay.</p></footer>
    </div>
    <figure class="hero-rig" id="rig3d" aria-label="Your rig in 3D">
      <div class="hr-box"><div class="hr-stage" id="rig3d-stage"></div><div class="hr-fb" id="rig3d-fb"></div></div>
    </figure>
  </main>`;
}

function render() {
  ensureShell();
  const d = derive();
  const active = document.activeElement as HTMLElement | null;
  const key = active?.closest('dialog') ? undefined : active?.dataset?.k;
  const y = window.scrollY;
  $('topbar').innerHTML = topbarHtml(d);
  $('hero-text').innerHTML = heroHtml(d);
  $('rig3d-fb').innerHTML = rigFallbackHtml(d.rigSel);
  $('presets').innerHTML = presetsHtml(d);
  $('col-main').innerHTML = `${dealsBanner()}${partsHtml(d)}`;
  drawCharts(document, history, shopName);
  const shownPreset = presetPreview ? lastPresets.find(x => x.key === presetSel) : undefined;
  updateRig(shownPreset ? { ...d.rigSel, ...shownPreset.sel } : d.rigSel);
  window.scrollTo(0, y);
  if (key) document.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  if (cmp && dlg('dlg-compare').open) renderCompare();
  renderSheet();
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
/** Preview a part in its slot: totals, fit and the 3D rig show it; the opened row (or sheet) asks to confirm. */
function startPreview(slot: Slot, id: string, fromDialog = false) {
  if (preview?.slot === slot && preview.partId === id) { cancelPreview(); return; }
  const r = lastD?.rows[slot];
  if (r?.base?.id === id) { cancelPreview(); return; }
  preview = { slot, partId: id };
  if (fromDialog) dlg('dlg-compare').close();
  if (isPhone()) { sheetSlot = slot; if (!dlg('dlg-part').open) dlg('dlg-part').showModal(); }
  else { openRows.clear(); openRows.add(slot); }
  render();
  const host = isPhone() ? dlg('dlg-part') : $(`row-${slot}`);
  if (!isPhone()) host?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  if (isPhone()) host?.querySelector('.dlg-body')?.scrollTo(0, 0);
  if (fromDialog) host?.querySelector<HTMLElement>(`[data-k="pc-use-${slot}"]`)?.focus({ preventScroll: true });
}
function cancelPreview() {
  if (!preview) return;
  const slot = preview.slot, id = preview.partId;
  preview = null;
  render();
  document.querySelector<HTMLElement>(`[data-k="opt-${slot}-${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}
function planPart(slot: Slot, id: string) {
  preview = null;
  dlg('dlg-compare').close();
  dlg('dlg-part').close();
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
  const dirty = isDirty(), tok = !!settings.token;
  const edits = dirty
    ? `<div class="set-edits"><p>${tok ? 'You have edits that aren’t on GitHub yet.' : 'Your edits are saved in this browser only.'}</p>
        ${tok ? '<button type="button" class="btn primary" data-act="save-gh" data-k="save-gh">Save to GitHub</button>' : ''}</div>` : '';
  el.innerHTML = `<form id="settings-form"><div class="grab" aria-hidden="true"></div><header class="dlg-head"><h2 id="settings-title">Settings</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">${ICON.close}</button></header><div class="dlg-body">
    ${edits}
    <div class="form-grid"><div class="field"><label for="s-name">Build name</label><input id="s-name" value="${esc(build.name)}"></div>
      <div class="field"><label for="s-budget">Budget in AUD (optional)</label><input id="s-budget" type="number" min="0" step="10" inputmode="decimal" value="${build.budgetAUD ?? ''}" placeholder="e.g. 2000"></div></div>
    <details class="sub" data-keep="gh"${openDetails.has('gh') || tok ? ' open' : ''}><summary>GitHub sync${ICON.chevron}</summary>
      <p class="cap">Optional. A token lets OptiRig save your build to the repository and run price checks. It stays in this browser and is only sent to api.github.com. Use a fine-grained token for this repository with Contents and Actions read/write.</p>
      <div class="form-grid"><div class="field"><label for="s-owner">Owner</label><input id="s-owner" value="${esc(settings.owner)}" placeholder="${esc(g.owner)}" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
        <div class="field"><label for="s-repo">Repository</label><input id="s-repo" value="${esc(settings.repo)}" placeholder="${esc(g.repo)}" autocomplete="off" autocapitalize="off" spellcheck="false"></div></div>
      <div class="field"><label for="s-token">Personal access token</label><input id="s-token" type="password" value="${esc(settings.token)}" autocomplete="off" placeholder="github_pat_…" spellcheck="false"></div></details>
    <div class="dlg-foot"><button class="btn${dirty && tok ? '' : ' primary'}" type="submit">Save settings</button></div>
    <div class="set-files"><button type="button" class="btn ghost" data-act="download">Download build.json</button><button type="button" class="btn ghost" data-act="import">Import build.json</button>
      ${dirty ? '<button type="button" class="btn ghost danger" data-act="reset">Discard my edits</button>' : ''}</div></div></form>`;
  if (!el.open) el.showModal();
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
let menuFor: Slot | 'costs' | null = null;
let menuScrollY = 0;
function closeMenu() {
  const m = $('menu');
  if (m.parentElement !== document.body) document.body.append(m);
  if (m.hidden) return;
  m.hidden = true; menuFor = null;
}
function placeMenu(btn: HTMLElement, align: 'right' | 'left' = 'right') {
  const m = $('menu');
  m.hidden = false; menuScrollY = window.scrollY;
  const b = btn.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  const top = b.bottom + 6 + mh > innerHeight ? Math.max(8, b.top - mh - 6) : b.bottom + 6;
  m.style.top = `${top}px`;
  m.style.left = `${Math.max(8, Math.min(innerWidth - mw - 8, align === 'right' ? b.right - mw : b.left))}px`;
  m.querySelector<HTMLElement>('.mi')?.focus({ preventScroll: true });
}
function openCosts(btn: HTMLElement) {
  if (menuFor === 'costs') { closeMenu(); return; }
  const m = $('menu');
  m.className = 'menu pop'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-label', 'Cost breakdown');
  m.innerHTML = costsPop(lastD ?? derive());
  menuFor = 'costs';
  placeMenu(btn);
}
function openMenu(slot: Slot, btn: HTMLElement) {
  if (menuFor === slot) { closeMenu(); return; }
  const d = lastD ?? derive();
  const r = d.rows[slot];
  const p = r.shownPart;
  const items: string[] = [];
  const item = (act: string, label: string, extra = '') => `<button role="menuitem" class="mi" data-act="${act}" data-slot="${slot}" ${extra}>${label}</button>`;
  items.push(item('pick', `Compare all ${r.cands.length}`));
  if (!r.part && p && r.st.status === 'needed') items.push(item('bought', 'Mark as bought', `data-id="${esc(p.id)}"`));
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
  m.className = 'menu'; m.setAttribute('role', 'menu'); m.removeAttribute('aria-label');
  // Inside a sheet the menu must live in the dialog's top layer to be visible and clickable.
  const host = btn.closest('dialog') ?? document.body;
  if (m.parentElement !== host) host.append(m);
  m.innerHTML = items.join('');
  menuFor = slot;
  placeMenu(btn);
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
  undoable(`Planned ${plural(picks.length, 'part')} from ${p.label}.`, () => {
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
  if (!target.closest('#menu') && !target.closest('[data-act="menu"], [data-act="costs"]')) closeMenu();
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
    case 'open': openRow(slot!); break;
    case 'costs': openCosts(el); break;
    case 'more': openMore(); break;
    case 'preset': presetSel = el.dataset.preset as PresetKey; presetPreview = true; render(); break;
    case 'presets': presetsOpen = true; render(); document.querySelector<HTMLElement>('.pseg.on')?.focus(); break;
    case 'menu': openMenu(slot!, el); break;
    case 'pick': openCompare(slot!); break;
    case 'preview': startPreview(slot!, id!, inCmp); break;
    case 'cancel-preview': cancelPreview(); break;
    case 'confirm-preview': if (preview) planPart(preview.slot, preview.partId); break;
    case 'plan': planPart(slot!, id!); break;
    case 'apply-preset': presetPreview = false; applyPreset(el.dataset.preset!); break;
    case 'undo': { const u = toastUndo; toastUndo = null; $('toast').className = 'toast'; u?.(); break; }
    case 'bought': dlg('dlg-compare').close(); openBought(slot!, id!); break;
    case 'skip': setSlot(slot!, { status: 'skip', partId: null }); dlg('dlg-compare').close(); dlg('dlg-part').close(); toast(`${SLOT_LABEL[slot!]} skipped.`); break;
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
      published = text; render(); dlg('dlg-settings').close(); toast('Saved to GitHub.');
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
  const alt = t.closest<HTMLElement>('.opt[data-id], .crow[data-id]');
  if (alt?.dataset.id && !alt.closest('dialog')) { const p = byId(alt.dataset.id); if (p) return withPart(d.rigSel, p); }
  const pc = t.closest<HTMLElement>('.pseg[data-preset], .preset-apply[data-preset]');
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
  const tp = presetPreview ? lastPresets.find(x => x.key === presetSel) : undefined;
  if (lastD) updateRig(tp ? { ...lastD.rigSel, ...tp.sel } : lastD.rigSel);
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
  if (t instanceof HTMLDetailsElement && t.dataset.keep) {
    if (t.open) openDetails.add(t.dataset.keep); else openDetails.delete(t.dataset.keep);
    if (t.open) drawCharts(t, history, shopName);
  }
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
  if (cmp && t.dataset.cmp === 'more') { cmp.more = t.checked; renderCompare(); return; }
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
    closeMenu();
    if ((e.target as HTMLElement).id === 'dlg-part') {
      const slot = sheetSlot; sheetSlot = null;
      if (preview && preview.slot === slot && !dlg('dlg-compare').open) { preview = null; render(); }
      if (slot) document.querySelector<HTMLElement>(`[data-k="open-${slot}"]`)?.focus({ preventScroll: true });
      return;
    }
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
