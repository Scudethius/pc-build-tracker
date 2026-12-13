import { checkBuild, estimateDrawW, worst, type Level, type Selection } from '../src/compat';
import { bestOffer, rankOffers, STALE_HOURS, type RankedOffer } from '../src/pricing';
import { betterDeals, candidatesFor, selectionFrom, type Candidate, type Prefs } from '../src/recommend';
import { SLOTS, type AnyPart, type BuildState, type HistoryFile, type PricesFile, type Retailer, type Slot, type SlotState } from '../src/types';
import { historyChart } from './chart';
import { ago, dateLabel, dispatchWorkflow, esc, guessRepo, hoursAgo, money, safeUrl, saveFileToGitHub, todayISO } from './util';

// ================= state =================
const LS = { build: 'pcbt.build', settings: 'pcbt.settings', prefs: 'pcbt.prefs' };
interface Settings { owner: string; repo: string; token: string }
interface UiPrefs { white: boolean; rgb: boolean }

let catalog: AnyPart[] = [];
let retailers: Retailer[] = [];
let build: BuildState;
let published = '';           // JSON of build.json as published in the repo
let prices: PricesFile | null = null;
let history: HistoryFile | null = null;
let settings: Settings = { ...guessRepo(), token: '' };
let uiPrefs: UiPrefs = { white: true, rgb: false };
let pickerSlot: Slot | null = null;
let boughtCtx: { slot: Slot; partId: string } | null = null;
let offersPart: string | null = null;

const SLOT_LABEL: Record<Slot, string> = {
  cpu: 'Processor (CPU)', ram: 'Memory (RAM)', motherboard: 'Motherboard', gpu: 'Graphics card (GPU)', psu: 'Power supply',
  case: 'Case', cooler: 'CPU cooler', ssd: 'Storage (SSD)', os: 'Windows',
};
const STATUS_LABEL: Record<SlotState['status'], string> = { bought: 'Bought', planned: 'Planned', needed: 'Needed', skip: 'Skipped' };
const LEVELS: Level[] = ['fail', 'warn', 'unverified', 'info', 'ok'];
const LEVEL_META: Record<Level, { label: string; icon: string; blurb: string }> = {
  fail: { label: "Won't work", icon: '✕', blurb: 'These parts cannot be used together. Fix before buying.' },
  warn: { label: 'Check this', icon: '!', blurb: 'Should work, but something is tight or needs care.' },
  unverified: { label: 'Not yet confirmed', icon: '?', blurb: 'Looks fine, but the part specs have not been checked against the manufacturer page yet.' },
  info: { label: 'Good to know', icon: 'i', blurb: 'Not a problem, just something to remember.' },
  ok: { label: 'All good', icon: '✓', blurb: 'Checked and compatible.' },
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const byId = (id: string | null | undefined) => (id ? catalog.find(p => p.id === id) : undefined);
const userNote = (n?: string) => (n ?? '').split(/\s*SPEC CHECK/)[0].trim();
const prefsObj = (): Prefs => ({ colour: uiPrefs.white ? 'white' : null, rgb: uiPrefs.rgb });

function loadLS<T>(key: string): T | null {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : null; } catch { return null; }
}
function saveLS(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }

async function fetchJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) return null;
    return JSON.parse(await res.text()) as T; // dev servers may answer 200 + HTML for a missing file: parse failure => null
  } catch { return null; }
}
const validBuild = (b: unknown): b is BuildState =>
  !!b && typeof b === 'object' && !!(b as BuildState).slots && SLOTS.every(s => !!(b as BuildState).slots[s]);

function persist() { saveLS(LS.build, build); }
function toast(msg: string, err = false) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
  window.clearTimeout((toast as unknown as { h?: number }).h);
  (toast as unknown as { h?: number }).h = window.setTimeout(() => { t.className = 'toast'; }, err ? 7000 : 3500);
}
const buildJson = () => JSON.stringify(build, null, 2) + '\n';
const isDirty = () => buildJson().trim() !== published.trim();

// ================= derived data =================
interface Derived {
  sel: Selection; now: Date;
  cands: Partial<Record<Slot, Candidate[]>>;
  best: Partial<Record<Slot, RankedOffer | null>>;
  estimate: number; missing: number; spent: number;
}
function derive(): Derived {
  const now = new Date();
  const sel = selectionFrom(build, catalog);
  const cands: Derived['cands'] = {}; const best: Derived['best'] = {};
  let estimate = 0, missing = 0, spent = 0;
  for (const slot of SLOTS) {
    const st = build.slots[slot];
    if (st.status === 'bought') { spent += st.paidAUD ?? 0; continue; }
    if (st.status === 'skip') continue;
    if (st.status === 'planned' && st.partId) {
      const offers = prices?.parts[st.partId]?.offers ?? [];
      const b = bestOffer(offers, retailers, now); best[slot] = b;
      if (b) estimate += b.totalAUD; else missing++;
    } else { // needed: cheapest compatible candidate
      const c = candidatesFor(slot, sel, catalog, prices, retailers, prefsObj(), now);
      cands[slot] = c;
      const cheap = c.filter(x => x.level !== 'fail' && x.best).sort((a, b2) => a.best!.totalAUD - b2.best!.totalAUD)[0];
      best[slot] = cheap?.best ?? null;
      if (cheap?.best) estimate += cheap.best.totalAUD; else missing++;
    }
  }
  return { sel, now, cands, best, estimate, missing, spent };
}
function cheapestFor(d: Derived, slot: Slot): Candidate | undefined {
  return d.cands[slot]?.filter(x => x.level !== 'fail' && x.best).sort((a, b) => a.best!.totalAUD - b.best!.totalAUD)[0];
}

// ================= rendering =================
function specLine(p: AnyPart): string {
  switch (p.slot) {
    case 'cpu': return `${p.specs.socket}, up to ${p.specs.maxPowerW} W, ${p.specs.hasIgpu ? 'built-in graphics' : 'no built-in graphics'}`;
    case 'ram': return `${p.specs.capacityGB} GB ${p.specs.type}-${p.specs.speedMT}, ${p.specs.modules} sticks`;
    case 'motherboard': return `${p.specs.chipset}, ${p.specs.formFactor}, ${p.specs.memType}${p.specs.wifi ? ', Wi-Fi' : ''}`;
    case 'gpu': return `${p.specs.vramGB} GB, ${p.specs.lengthMm} mm long, ${p.specs.boardPowerW} W`;
    case 'psu': return `${p.specs.watts} W ${p.specs.efficiency}${p.specs.atx3 ? ', ATX 3' : ''}`;
    case 'case': return `Fits ${p.specs.boards.join('/')}, GPU up to ${p.specs.maxGpuMm} mm, ${p.specs.includedFans} fans included`;
    case 'cooler': return `${p.specs.heightMm} mm tall`;
    case 'ssd': return `${p.specs.capacityGB >= 1000 ? p.specs.capacityGB / 1000 + ' TB' : p.specs.capacityGB + ' GB'}, PCIe ${p.specs.pcieGen}.0`;
    case 'os': return p.specs.edition;
  }
}
function tagChips(p: AnyPart): string {
  const c = p.colour === 'other' ? '' : `<span class="chip">${esc(p.colour[0]!.toUpperCase() + p.colour.slice(1))}</span>`;
  return `<div class="tags">${c}${p.rgb ? '<span class="chip rgbtag">RGB</span>' : ''}${p.glass ? '<span class="chip">Glass panel</span>' : ''}` +
    `${p.verified ? '' : '<span class="chip lvl-unverified" title="Specs not yet confirmed against the manufacturer page">Specs unconfirmed</span>'}</div>`;
}
function priceBlock(o: RankedOffer | null, fallback: string): string {
  if (!o) return `<div class="price"><span class="muted">${fallback}</span></div>`;
  const shipping = o.pickup ? '<span class="chip free">Free Brisbane pickup</span>' : o.shippingEstimated ? '<span class="small muted">shipping estimated</span>' : `<span class="small muted">incl. ${money(o.shippingAUD ?? 0)} shipping</span>`;
  return `<div class="price${o.stale ? ' stale' : ''}"><span class="big">${money(o.totalAUD)}</span>
    <div class="row"><span class="small">${esc(o.retailerName)}</span>${shipping}</div>
    ${o.stale ? `<span class="small">Price is out of date. Last seen ${esc(ago(o.seenAt))}.</span>` : `<span class="small muted">Seen ${esc(ago(o.seenAt))}</span>`}</div>`;
}
function slotCard(slot: Slot, d: Derived): string {
  const st = build.slots[slot];
  const part = byId(st.partId);
  const offers = part ? rankOffers(prices?.parts[part.id]?.offers ?? [], retailers, d.now) : [];
  const shown = offers.find(o => !o.stale) ?? offers[0] ?? null;
  let body = '';
  if (st.status === 'bought' && part) {
    body = `<div class="price"><span class="big">${money(st.paidAUD ?? 0)}</span><span class="small muted">Paid${st.boughtFrom ? ' at ' + esc(st.boughtFrom) : ''}${st.boughtOn ? ' on ' + esc(dateLabel(st.boughtOn)) : ''}</span></div>` +
      (shown ? `<p class="small muted">Right now: ${money(shown.totalAUD)} at ${esc(shown.retailerName)}${shown.stale ? ' (old price)' : ''}</p>` : '');
  } else if (st.status === 'planned' && part) {
    body = priceBlock(shown, 'No price yet. First price check pending.');
  } else if (st.status === 'needed') {
    const ch = cheapestFor(d, slot);
    body = ch?.best
      ? `<p class="small muted">Cheapest part that fits your build right now</p><p><b>${esc(ch.part.name)}</b></p>${priceBlock(ch.best, '')}`
      : `<p class="muted">${prices ? 'No in-stock price found for a compatible part yet.' : 'No prices yet. First price check pending.'}</p>`;
  } else if (st.status === 'skip') body = '<p class="muted">Not buying this one.</p>';
  const link = (st.status === 'planned' ? shown : st.status === 'needed' ? cheapestFor(d, slot)?.best : shown) ?? null;
  const histPart = part ?? (st.status === 'needed' ? cheapestFor(d, slot)?.part : undefined);
  return `<article class="card st-${st.status}" id="slot-${slot}" aria-labelledby="h-${slot}">
    <div class="card-head"><h3 id="h-${slot}">${SLOT_LABEL[slot]}</h3><span class="chip st-${st.status}">${STATUS_LABEL[st.status]}</span></div>
    ${part ? `<div><div class="part-name">${esc(part.name)}</div><div class="spec">${esc(specLine(part))}</div>${tagChips(part)}</div>` : ''}
    ${userNote(part?.notes) && st.status !== 'skip' ? `<p class="small muted">${esc(userNote(part?.notes))}</p>` : ''}
    ${st.note ? `<p class="note">${esc(st.note)}</p>` : ''}
    ${body}
    ${histPart && st.status !== 'skip' ? historyChart(history, histPart.id) : ''}
    <div class="actions">
      <button class="primary sm" data-act="pick" data-slot="${slot}">${part ? 'Change part' : 'Choose a part'}</button>
      ${link ? `<a class="btn sm" href="${esc(safeUrl(link.url))}" target="_blank" rel="noopener noreferrer">Open at ${esc(link.retailerName)}</a>` : ''}
      ${histPart && (prices?.parts[histPart.id]?.offers.length) ? `<button class="sm" data-act="offers" data-id="${esc(histPart.id)}">All offers</button>` : ''}
      ${st.status === 'planned' && part ? `<button class="sm" data-act="bought" data-slot="${slot}" data-id="${esc(part.id)}">Mark as bought</button>` : ''}
      ${st.status === 'bought' && part ? `<button class="sm" data-act="bought" data-slot="${slot}" data-id="${esc(part.id)}">Edit purchase</button>` : ''}
      ${st.status !== 'skip' && st.status !== 'bought' ? `<button class="sm quiet" data-act="skip" data-slot="${slot}">Skip</button>` : ''}
      ${st.status === 'skip' || st.status === 'planned' ? `<button class="sm quiet" data-act="needed" data-slot="${slot}">${st.status === 'skip' ? 'Need this after all' : 'Unplan'}</button>` : ''}
    </div></article>`;
}

function headerHtml(d: Derived): string {
  const total = d.spent + d.estimate;
  const bud = build.budgetAUD;
  let budget: string;
  if (bud && bud > 0) {
    const pS = Math.min(100, d.spent / bud * 100), pE = Math.min(100 - pS, d.estimate / bud * 100);
    const over = total - bud;
    budget = `<div class="budget"><div class="row" style="justify-content:space-between"><b>Budget ${money(bud)}</b>
      <span class="${over > 0 ? '' : 'muted'}" ${over > 0 ? 'style="color:var(--red);font-weight:600"' : ''}>${over > 0 ? `${money(over)} over budget` : `${money(-over)} to spare`} (${money(total)} total)</span></div>
      <div class="bar" role="img" aria-label="Spent ${money(d.spent)}, estimated to finish ${money(d.estimate)}, of ${money(bud)} budget"><i class="b-spent" style="width:${pS}%"></i><i class="b-est" style="width:${pE}%"></i></div>
      <div class="bar-key small muted"><span><span class="dot lav"></span>Spent</span><span><span class="dot pink"></span>Estimated to finish</span></div></div>`;
  } else budget = `<p class="small muted budget">No budget set. <button class="quiet sm" data-act="settings">Set a budget</button></p>`;

  const srcs = prices ? Object.entries(prices.sources).map(([k, s]) =>
    `<span class="src ${s.ok ? 'ok' : 'bad'}" title="${esc(s.error ?? '')}${s.at ? ' Checked ' + esc(ago(s.at, d.now)) : ''}">${s.ok ? '✓' : '✕'} ${esc(k)} ${s.ok ? 'ok' : 'failed'}</span>`).join('') : '';
  const fresh = prices
    ? `<div class="fresh"><span>Prices last checked <b>${esc(ago(prices.updatedAt, d.now))}</b></span>${srcs}</div>
       ${hoursAgo(prices.updatedAt, d.now) > STALE_HOURS ? `<p class="small" style="color:var(--amber)">These prices are more than ${STALE_HOURS} hours old, so they are shown greyed out.</p>` : ''}`
    : `<div class="fresh"><span class="muted">No prices yet. First price check pending.</span></div>`;
  const hasToken = !!settings.token;
  return `<header class="hero"><div class="hero-top"><div><h1>${esc(build.name)}</h1>
      <p class="muted sub">A white, pastel, glass-and-RGB build for Overwatch. Prices in AUD, delivered to Brisbane.</p></div>
      ${isDirty() ? '<span class="chip st-planned" title="Your edits are saved in this browser. Save to GitHub or download build.json to keep them elsewhere.">Edits not saved to GitHub</span>' : ''}</div>
    <dl class="stats">
      <div class="stat"><dt>Spent so far</dt><dd>${money(d.spent)}</dd></div>
      <div class="stat"><dt>Estimated to finish</dt><dd>${d.estimate === 0 && d.missing ? 'n/a' : money(d.estimate)}<small>${d.missing ? `${d.missing} part${d.missing === 1 ? '' : 's'} with no price yet, not counted` : 'cheapest fresh prices'}</small></dd></div>
      <div class="stat"><dt>Projected total</dt><dd>${money(total)}</dd></div></dl>
    ${budget}${fresh}
    <div class="toolbar">
      ${hasToken ? '<button class="primary" data-act="save-gh">Save to GitHub</button><button data-act="scrape">Check prices now</button>' : '<button class="primary" data-act="download">Download build.json</button><button data-act="import">Import build.json</button>'}
      <button data-act="settings">Settings</button></div></header>`;
}

function compatHtml(d: Derived): string {
  const checks = checkBuild(d.sel);
  const w = worst(checks);
  const draw = estimateDrawW(d.sel);
  const groups = LEVELS.map(l => ({ l, items: checks.filter(c => c.level === l) })).filter(g => g.items.length);
  const sum = !checks.length ? 'Choose a few parts and the checks appear here.' :
    w === 'fail' ? 'Something in this build will not work.' : w === 'warn' ? 'Works, with a few things to watch.' :
      w === 'unverified' ? 'Looks compatible, but some part specs are not confirmed yet.' : 'Everything checked looks compatible.';
  const gh = (g: { l: Level; items: typeof checks }) => {
    const list = `<ul class="msgs">${g.items.map(c => `<li class="lvl-${g.l}">${esc(c.message)}</li>`).join('')}</ul>`;
    const head = `<h3><span class="chip lvl-${g.l}" title="${esc(LEVEL_META[g.l].blurb)}"><span aria-hidden="true">${LEVEL_META[g.l].icon}</span> ${LEVEL_META[g.l].label}</span> <span class="muted small">${g.items.length}</span></h3>`;
    return g.l === 'ok' ? `<details class="group"><summary>${head}</summary>${list}</details>` : `<div class="group">${head}${list}</div>`;
  };
  return `<section class="panel" id="compat" aria-labelledby="h-compat"><h2 id="h-compat">Will it all fit together?</h2>
    <p><b>${sum}</b></p>
    <p class="power muted">${draw !== null ? `Estimated peak power draw <b style="color:var(--ink)">${draw} W</b>` : 'Power draw is estimated once a CPU and graphics card are chosen.'}</p>
    ${groups.map(gh).join('')}
    <details class="legend"><summary>What do these labels mean?</summary><dl>${LEVELS.map(l =>
      `<div><dt><span class="chip lvl-${l}"><span aria-hidden="true">${LEVEL_META[l].icon}</span> ${LEVEL_META[l].label}</span></dt><dd>${LEVEL_META[l].blurb}${l === 'unverified' ? ' Treat it as probably fine and re-check the exact model on the shop page before buying.' : ''}</dd></div>`).join('')}</dl></details></section>`;
}

function dealsHtml(d: Derived): string {
  const deals = (prices?.deals ?? []).filter(x => x.partIds.some(id => byId(id))).sort((a, b) => b.postedAt.localeCompare(a.postedAt));
  const list = deals.length ? `<ul class="list">${deals.map(x => `<li><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a>
      <div class="small muted">Posted ${esc(dateLabel(x.postedAt))} (${esc(ago(x.postedAt, d.now))})${x.retailer ? ' at ' + esc(retailers.find(r => r.id === x.retailer)?.name ?? x.retailer) : ''}</div>
      <div class="tags">${x.partIds.map(id => byId(id)).filter(Boolean).map(p => `<span class="chip">${esc(p!.name)}</span>`).join('')}</div></li>`).join('')}</ul>`
    : `<p class="empty">${prices ? 'No deals match your parts right now.' : 'No deals yet. First price check pending.'}</p>`;
  return `<section class="panel" id="deals" aria-labelledby="h-deals"><h2 id="h-deals">Deals people have posted</h2>${list}
    <p class="small muted" style="margin-top:10px">Community deals from OzBargain. Check the deal is still live and the exact model matches before buying.</p></section>`;
}

function koreaHtml(d: Derived): string {
  // Danawa blocks automated requests, so we link to its search for you to open yourself.
  const todo = catalog.filter(p => p.slot !== 'os' && build.slots[p.slot].status !== 'bought' && build.slots[p.slot].status !== 'skip');
  const rows = todo.map(p => {
    const au = prices?.parts[p.id] ? bestOffer(prices.parts[p.id]!.offers, retailers, d.now) : null;
    const url = `https://search.danawa.com/dsearch.php?query=${encodeURIComponent(p.danawaQuery ?? p.query)}`;
    return `<tr><td>${esc(p.name)}</td><td class="num">${au ? money(au.totalAUD) : 'n/a'}</td>
      <td><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Check on Danawa</a></td></tr>`;
  }).join('');
  const table = rows ? `<div class="table-wrap"><table><thead><tr><th>Part</th><th class="num">Best AU</th><th>Korea</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="empty">Nothing left to buy.</p>';
  return `<section class="panel" id="korea"><details><summary><h2 style="display:inline">Korea prices (for reference)</h2></summary>
    <div style="margin-top:10px;display:grid;gap:10px">
    <p class="small muted">Danawa (Korea's main price site) doesn't allow automatic price checks, so open it yourself to compare.</p>
    ${prices?.fx ? `<p class="small muted">Exchange rate: 1,000 KRW = ${money(prices.fx.KRW_AUD * 1000)} (rate from ${esc(dateLabel(prices.fx.at))}).</p>` : ''}
    ${table}
    <ul class="tips small"><li>Australian duty-free limit for goods you bring back is AU$900 per person. Above that you pay GST and possibly duty.</li>
    <li>Korean warranty may not be honoured in Australia.</li>
    <li>Korean-market Windows and keyboards differ from Australian ones.</li></ul></div></details></section>`;
}

const tipsHtml = () => `<section class="panel" id="tips" aria-labelledby="h-tips"><h2 id="h-tips">Money-saving and set-up tips</h2><ul class="tips">
  <li><b>Ask for a price match.</b> Many AU PC shops will match a competitor's lower price; ask before buying (check each shop's current policy).</li>
  <li><b>Use cashback.</b> Cashback portals such as ShopBack and Cashrewards are free and can return a few percent on PC parts.</li>
  <li><b>Update the BIOS first.</b> With a 14th-gen Intel CPU, update the motherboard BIOS before installing Windows.</li>
  <li><b>Buy Windows from a trusted seller.</b> Buy Windows only from Microsoft or a major retailer. Cheap marketplace keys can be revoked.</li>
  <li><b>Turn on XMP.</b> Enable XMP (or EXPO) in the BIOS so the RAM runs at its advertised speed.</li></ul></section>`;

function bannerHtml(): string {
  const sug = betterDeals(build, catalog, prices, retailers);
  if (!sug.length) return '';
  return `<section class="banner" aria-labelledby="h-better"><h2 id="h-better">Better part for less</h2><ul>${sug.map(s =>
    `<li><span>${esc(s.message)}</span><button class="sm" data-act="pick" data-slot="${s.slot}">See it in ${esc(SLOT_LABEL[s.slot])}</button></li>`).join('')}</ul></section>`;
}

function render() {
  const d = derive();
  const app = $('app');
  const y = window.scrollY;
  app.innerHTML = `<div class="wrap">${headerHtml(d)}<main id="main" class="layout" tabindex="-1">
    <div id="banner">${bannerHtml()}</div>
    ${compatHtml(d)}
    <section id="slots" aria-labelledby="h-slots"><div class="slots-head"><h2 id="h-slots">Parts</h2><span class="muted small">Edits save in this browser straight away.</span></div>
      <div class="slots">${SLOTS.map(s => slotCard(s, d)).join('')}</div></section>
    ${dealsHtml(d)}${koreaHtml(d)}${tipsHtml()}</main>
    <footer class="small muted">No ads, no tracking, no accounts. Prices are checked every 6 hours and may differ at checkout. Always confirm the exact model and price on the shop's page.</footer></div>`;
  window.scrollTo(0, y);
  if (pickerSlot && $<HTMLDialogElement>('dlg-picker').open) renderPicker();
}

// ================= picker =================
function candHtml(c: Candidate, slot: Slot): string {
  const st = build.slots[slot];
  const cur = st.partId === c.part.id;
  const msgs = c.checks.filter(x => x.level !== 'ok');
  return `<div class="cand ${cur ? 'current' : ''} ${c.level === 'fail' ? 'failing' : ''}">
    <div class="top"><div><b>${esc(c.part.name)}</b>${cur ? ` <span class="chip st-${st.status}">${STATUS_LABEL[st.status]}</span>` : ''}<div class="spec">${esc(specLine(c.part))}</div></div>
      <div style="text-align:right">${c.best ? `<div class="big" style="font-size:1.25rem;font-weight:700">${money(c.best.totalAUD)}</div><div class="small muted">${esc(c.best.retailerName)}${c.best.pickup ? ', free Brisbane pickup' : c.best.shippingEstimated ? ', shipping estimated' : ''}</div>` : '<span class="muted small">No price yet</span>'}</div></div>
    <div class="tags" style="margin:0"><span class="chip lvl-${c.level}" title="${esc(LEVEL_META[c.level].blurb)}"><span aria-hidden="true">${LEVEL_META[c.level].icon}</span> ${LEVEL_META[c.level].label}</span>
      ${c.part.colour !== 'other' ? `<span class="chip">${esc(c.part.colour)}</span>` : ''}${c.part.rgb ? '<span class="chip rgbtag">RGB</span>' : ''}${c.part.glass ? '<span class="chip">Glass panel</span>' : ''}</div>
    ${msgs.length ? `<ul class="msgs">${msgs.map(m => `<li class="lvl-${m.level}">${esc(m.message)}</li>`).join('')}</ul>` : c.checks.length ? '<p class="small" style="color:var(--mint)">Compatible with the parts you have chosen.</p>' : ''}
    ${c.why.length ? `<ul class="small muted" style="margin:0;padding-left:1.1rem">${c.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    ${userNote(c.part.notes) ? `<p class="small muted">${esc(userNote(c.part.notes))}</p>` : ''}
    <div class="actions"><button class="primary sm" data-act="plan" data-slot="${slot}" data-id="${esc(c.part.id)}"${cur && st.status === 'planned' ? ' disabled' : ''}>${cur && st.status === 'planned' ? 'Planned' : 'Plan this'}</button>
      <button class="sm" data-act="bought" data-slot="${slot}" data-id="${esc(c.part.id)}">Mark as bought</button></div></div>`;
}
function renderPicker() {
  if (!pickerSlot) return;
  const dlg = $<HTMLDialogElement>('dlg-picker');
  const keep = dlg.scrollTop;
  const d = derive();
  const cands = candidatesFor(pickerSlot, d.sel, catalog, prices, retailers, prefsObj(), d.now);
  dlg.innerHTML = `<div class="dlg-head"><div><h2 id="picker-title">Choose: ${SLOT_LABEL[pickerSlot]}</h2><p class="small muted">Best match first. Compatibility is checked against the parts you already chose.</p></div>
    <button class="sm" data-act="close">Close</button></div><div class="dlg-body">
    <div class="toggles"><span class="small"><b>Looks</b></span>
      <label class="check"><input type="checkbox" data-pref="white" ${uiPrefs.white ? 'checked' : ''}> Prefer white</label>
      <label class="check"><input type="checkbox" data-pref="rgb" ${uiPrefs.rgb ? 'checked' : ''}> Prefer RGB</label></div>
    ${cands.length ? cands.map(c => candHtml(c, pickerSlot!)).join('') : '<p class="empty">No parts in the catalogue for this slot.</p>'}
    <div class="actions"><button data-act="skip" data-slot="${pickerSlot}">Skip this slot</button>
      ${build.slots[pickerSlot].status !== 'needed' ? `<button data-act="needed" data-slot="${pickerSlot}">Clear (still needed)</button>` : ''}</div></div>`;
  dlg.scrollTop = keep;
}
function openPicker(slot: Slot) { pickerSlot = slot; renderPicker(); const d = $<HTMLDialogElement>('dlg-picker'); if (!d.open) d.showModal(); }

// ================= bought dialog =================
function checklistFor(part: AnyPart, sel: Selection): string[] {
  const items = [`The exact model on the shop page and the box matches "${part.name}".`];
  if (part.mustNotMatch?.length) items.push(`The listing title does not contain: ${part.mustNotMatch.join(', ')}.`);
  if (part.slot === 'motherboard' || part.slot === 'ram') items.push('Check it says DDR5 and has no "D4" or "DDR4" in the model code.');
  if (part.slot === 'gpu') items.push(sel.case ? `Card length ${part.specs.lengthMm} mm fits the case clearance (${sel.case.name}: up to ${sel.case.specs.maxGpuMm} mm).` : `Card length ${part.specs.lengthMm} mm fits the case you plan to buy (check the case's maximum GPU length).`);
  if (part.slot === 'case') items.push(sel.gpu ? `Case clears the graphics card (${sel.gpu.specs.lengthMm} mm) and the CPU cooler height.` : 'Case clears your graphics card length and CPU cooler height.');
  if (part.slot === 'psu') items.push('Power supply has the cables your graphics card needs (8-pin or 12V-2x6).');
  if (part.slot === 'cooler') items.push('Cooler includes a mounting kit for your CPU socket and fits under the case side panel.');
  if (part.slot === 'cpu') items.push('Motherboard BIOS supports this CPU (update first if it is a 14th-gen chip on an older board).');
  if (part.slot === 'os') items.push('Bought from Microsoft or a major retailer, not a cheap marketplace key.');
  items.push('The seller is the shop itself, not a marketplace seller.', 'Total price includes shipping and any fees.',
    'You have read the return and refund policy (faulty goods are covered by Australian Consumer Law; change-of-mind is up to the shop).',
    "You asked if the shop will price-match a cheaper competitor.");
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
  const dlg = $<HTMLDialogElement>('dlg-bought');
  dlg.innerHTML = `<form id="bought-form"><div class="dlg-head"><div><h2 id="bought-title">Mark as bought</h2><p class="muted small">${esc(part.name)}</p></div><button type="button" class="sm" data-act="close">Cancel</button></div>
    <div class="dlg-body"><div class="checklist"><h3>Before you buy</h3>${checklistFor(part, d.sel).map((t, i) => `<label class="check"><input type="checkbox" id="chk-${i}"> <span>${esc(t)}</span></label>`).join('')}</div>
    <div class="form-grid">
      <div class="field"><label for="b-price">Price paid (AUD, total)</label><input id="b-price" type="number" step="0.01" min="0" required inputmode="decimal" value="${price ?? ''}"></div>
      <div class="field"><label for="b-shop">Shop</label><input id="b-shop" list="shops" required autocomplete="off" value="${esc(existing ? st.boughtFrom ?? '' : offer?.retailerName ?? '')}"><datalist id="shops">${retailers.map(r => `<option value="${esc(r.name)}">`).join('')}</datalist></div>
      <div class="field"><label for="b-date">Date bought</label><input id="b-date" type="date" required value="${esc(existing ? st.boughtOn ?? todayISO() : todayISO())}"></div></div>
    <div class="actions"><button class="primary" type="submit">Save purchase</button></div></div></form>`;
  dlg.showModal();
}

// ================= offers dialog =================
function openOffers(partId: string) {
  const part = byId(partId); if (!part) return;
  const d = derive();
  const offers = rankOffers(prices?.parts[partId]?.offers ?? [], retailers, d.now);
  const dlg = $<HTMLDialogElement>('dlg-offers');
  dlg.innerHTML = `<div class="dlg-head"><div><h2 id="offers-title">All offers</h2><p class="small muted">${esc(part.name)}. Only in-stock offers from trusted shops are listed.</p></div><button class="sm" data-act="close">Close</button></div>
    <div class="dlg-body">${offers.length ? `<div class="table-wrap"><table><thead><tr><th>Shop</th><th class="num">Item</th><th class="num">Shipping</th><th class="num">Total</th><th>Seen</th><th><span class="sr">Link</span></th></tr></thead><tbody>
    ${offers.map(o => `<tr class="${o.stale ? 'stale' : ''}"><td>${esc(o.retailerName)}${o.pickup ? '<br><span class="chip free">Free Brisbane pickup</span>' : ''}</td><td class="num">${money(o.priceAUD)}</td>
      <td class="num">${o.pickup ? 'Free' : o.shippingEstimated ? 'estimated' : money(o.shippingAUD ?? 0)}</td><td class="num"><b>${money(o.totalAUD)}</b></td>
      <td>${o.stale ? 'Last seen ' : ''}${esc(ago(o.seenAt, d.now))}</td><td><a href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener noreferrer">Open</a></td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No offers yet.</p>'}
    <div>${historyChart(history, partId)}</div></div>`;
  dlg.showModal();
}

// ================= settings =================
function openSettings() {
  const dlg = $<HTMLDialogElement>('dlg-settings');
  dlg.innerHTML = `<form id="settings-form"><div class="dlg-head"><h2 id="settings-title">Settings</h2><button type="button" class="sm" data-act="close">Close</button></div><div class="dlg-body">
    <div class="form-grid"><div class="field"><label for="s-name">Build name</label><input id="s-name" value="${esc(build.name)}"></div>
      <div class="field"><label for="s-budget">Budget (AUD, optional)</label><input id="s-budget" type="number" min="0" step="10" inputmode="decimal" value="${build.budgetAUD ?? ''}"></div></div>
    <h3>Saving to GitHub (optional)</h3>
    <p class="callout">Without a token, your edits are saved in this browser and you can download build.json. With a token, this page can commit build.json to your repository and start a price check. The token is stored only in this browser's localStorage and is sent only to api.github.com. Use a fine-grained token limited to this one repository with Contents and Actions read/write permissions.</p>
    <div class="form-grid"><div class="field"><label for="s-owner">GitHub owner</label><input id="s-owner" value="${esc(settings.owner)}" autocomplete="off"></div>
      <div class="field"><label for="s-repo">Repository</label><input id="s-repo" value="${esc(settings.repo)}" autocomplete="off"></div></div>
    <div class="field"><label for="s-token">Personal access token</label><input id="s-token" type="password" value="${esc(settings.token)}" autocomplete="off" placeholder="github_pat_…"></div>
    <div class="actions"><button class="primary" type="submit">Save settings</button><button type="button" data-act="download">Download build.json</button><button type="button" data-act="import">Import build.json</button>
      <button type="button" class="danger" data-act="reset">Discard my edits</button></div></div></form>`;
  dlg.showModal();
}

// ================= actions =================
function setSlot(slot: Slot, next: SlotState) {
  const note = build.slots[slot].note;
  build.slots[slot] = note && !next.note ? { ...next, note } : next;
  persist(); render();
}
function ghReady(): boolean {
  if (!settings.token || !settings.owner || !settings.repo) { toast('Add your GitHub owner, repository and token in Settings first.', true); return false; }
  return true;
}
async function withBusy(btn: HTMLElement | null, fn: () => Promise<void>) {
  const b = btn as HTMLButtonElement | null; if (b) b.disabled = true;
  try { await fn(); } catch (e) { toast((e as Error).message, true); } finally { if (b) b.disabled = false; }
}
function download() {
  const url = URL.createObjectURL(new Blob([buildJson()], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'build.json' });
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  toast('Downloaded build.json. Commit it to data/build.json in the repo to keep it.');
}

document.addEventListener('click', e => {
  const el = (e.target as Element).closest<HTMLElement>('[data-act]'); if (!el) return;
  const act = el.dataset.act!, slot = el.dataset.slot as Slot | undefined, id = el.dataset.id;
  switch (act) {
    case 'close': el.closest('dialog')?.close(); break;
    case 'pick': $<HTMLDialogElement>('dlg-offers').close(); openPicker(slot!); break;
    case 'offers': openOffers(id!); break;
    case 'plan': setSlot(slot!, { status: 'planned', partId: id! }); $<HTMLDialogElement>('dlg-picker').close(); toast('Planned.'); break;
    case 'bought': $<HTMLDialogElement>('dlg-picker').close(); openBought(slot!, id!); break;
    case 'skip': setSlot(slot!, { status: 'skip', partId: null }); $<HTMLDialogElement>('dlg-picker').close(); break;
    case 'needed': setSlot(slot!, { status: 'needed', partId: null }); $<HTMLDialogElement>('dlg-picker').close(); break;
    case 'settings': openSettings(); break;
    case 'download': download(); break;
    case 'import': $<HTMLInputElement>('import-file').click(); break;
    case 'reset':
      if (confirm('Discard your edits in this browser and go back to the published build?')) {
        localStorage.removeItem(LS.build); build = JSON.parse(published) as BuildState; $<HTMLDialogElement>('dlg-settings').close(); render(); toast('Edits discarded.');
      } break;
    case 'save-gh': if (ghReady()) void withBusy(el, async () => {
      const text = buildJson();
      await saveFileToGitHub(settings.token, settings.owner, settings.repo, 'data/build.json', text, 'Update build from the tracker site');
      published = text; render(); toast('Saved to GitHub.');
    }); break;
    case 'scrape': if (ghReady()) void withBusy(el, async () => {
      await dispatchWorkflow(settings.token, settings.owner, settings.repo, 'scrape.yml');
      toast('Price check started. New prices usually appear in a few minutes; reload then.');
    }); break;
  }
});
document.addEventListener('change', e => {
  const t = e.target as HTMLInputElement;
  if (t.dataset.pref) { uiPrefs = { ...uiPrefs, [t.dataset.pref]: t.checked }; saveLS(LS.prefs, uiPrefs); renderPicker(); render(); }
  if (t.id === 'import-file' && t.files?.[0]) {
    void t.files[0].text().then(txt => {
      try {
        const b = JSON.parse(txt) as unknown;
        if (!validBuild(b)) throw new Error('missing slots');
        build = b; persist(); $<HTMLDialogElement>('dlg-settings').close(); render(); toast('Imported build.json.');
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
    $<HTMLDialogElement>('dlg-bought').close(); toast('Marked as bought.');
  }
  if (f.id === 'settings-form') {
    e.preventDefault();
    const v = (id: string) => (f.querySelector('#' + id) as HTMLInputElement).value.trim();
    settings = { owner: v('s-owner'), repo: v('s-repo'), token: v('s-token') };
    saveLS(LS.settings, settings);
    build.name = v('s-name') || build.name;
    const b = Number(v('s-budget')); build.budgetAUD = v('s-budget') && Number.isFinite(b) && b > 0 ? b : null;
    persist(); $<HTMLDialogElement>('dlg-settings').close(); render(); toast('Settings saved.');
  }
});

// ================= boot =================
async function boot() {
  const [cat, ret, pub, pr, hist] = await Promise.all([
    fetchJson<AnyPart[]>('./catalog.json'), fetchJson<Retailer[]>('./retailers.json'), fetchJson<BuildState>('./build.json'),
    fetchJson<PricesFile>('./prices/latest.json'), fetchJson<HistoryFile>('./prices/history.json'),
  ]);
  if (!cat || !ret || !pub) { $('app').innerHTML = '<p class="loading">Could not load the build data (catalog.json, retailers.json, build.json). Reload to try again.</p>'; return; }
  catalog = cat; retailers = ret; published = JSON.stringify(pub, null, 2);
  prices = pr && pr.parts && pr.updatedAt ? pr : null; history = hist && typeof hist === 'object' ? hist : null;
  const local = loadLS<BuildState>(LS.build);
  build = validBuild(local) ? local : pub;
  settings = { ...settings, ...(loadLS<Partial<Settings>>(LS.settings) ?? {}) };
  uiPrefs = { ...uiPrefs, ...(loadLS<Partial<UiPrefs>>(LS.prefs) ?? {}) };
  render();
}
void boot();
