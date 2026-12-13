// Small render helpers shared by the parts list, the compare view and dialogs. Pure string builders.
import type { Level } from '../src/compat';
import type { AnyPart, Slot, SlotState } from '../src/types';
import { ICON } from './brand';
import { esc, money } from './util';

export const SLOT_LABEL: Record<Slot, string> = {
  cpu: 'Processor', ram: 'Memory', motherboard: 'Motherboard', gpu: 'Graphics card', psu: 'Power supply',
  case: 'Case', cooler: 'CPU cooler', ssd: 'Storage', os: 'Windows',
};
/** Plural, lower-case nouns for headings like "Compare graphics cards". */
export const SLOT_PLURAL: Record<Slot, string> = {
  cpu: 'processors', ram: 'memory kits', motherboard: 'motherboards', gpu: 'graphics cards', psu: 'power supplies',
  case: 'cases', cooler: 'CPU coolers', ssd: 'SSDs', os: 'Windows editions',
};
export const STATUS_LABEL: Record<SlotState['status'], string> = { bought: 'Bought', planned: 'Planned', needed: 'To choose', skip: 'Skipped' };
export const LEVELS: Level[] = ['fail', 'warn', 'unverified', 'info', 'ok'];
export const LEVEL_META: Record<Level, { label: string; glyph: string; blurb: string }> = {
  fail: { label: "Won't work", glyph: '✕', blurb: 'These parts cannot be used together. Fix before buying.' },
  warn: { label: 'Check this', glyph: '!', blurb: 'Should work, but something is tight or needs care.' },
  unverified: { label: 'Unconfirmed', glyph: '?', blurb: "Looks fine, but the part's specs have not been confirmed on the maker's page yet." },
  info: { label: 'Good to know', glyph: 'i', blurb: 'Not a problem, just something to remember.' },
  ok: { label: 'All good', glyph: '✓', blurb: 'Checked and compatible.' },
};

export const ext = 'target="_blank" rel="noopener noreferrer"';
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const userNote = (n?: string) => (n ?? '').split(/\s*SPEC CHECK/)[0]!.trim();
export const liveUrl = (p: AnyPart) => `https://www.staticice.com.au/cgi-bin/search.cgi?q=${encodeURIComponent(p.query)}&spos=3`;

export const badge = (l: Level, withLabel = false) =>
  `<span class="lv lv-${l}${withLabel ? ' lv-wide' : ''}" title="${esc(LEVEL_META[l].label + ': ' + LEVEL_META[l].blurb)}"><i aria-hidden="true">${LEVEL_META[l].glyph}</i>${withLabel ? esc(LEVEL_META[l].label) : `<span class="sr">${esc(LEVEL_META[l].label)}</span>`}</span>`;

export function tags(p: AnyPart, unverified = true): string {
  const t: string[] = [];
  if (p.colour !== 'other') t.push(`<span class="tag"><i class="sw sw-${p.colour}" aria-hidden="true"></i>${esc(p.colour[0]!.toUpperCase() + p.colour.slice(1))}</span>`);
  if (p.rgb) t.push('<span class="tag"><i class="sw sw-rgb" aria-hidden="true"></i>RGB</span>');
  if (p.glass) t.push('<span class="tag">Glass panel</span>');
  if (unverified && !p.verified) t.push('<span class="tag tag-unv" title="Specs not yet confirmed on the maker\'s page">Specs unconfirmed</span>');
  return t.length ? `<span class="tags">${t.join('')}</span>` : '';
}
/** Colour/RGB/glass as tiny swatches only (dense rows); the text equivalent goes in the label. */
export function swatches(p: AnyPart): string {
  const s: string[] = [];
  if (p.colour !== 'other') s.push(`<i class="sw sw-${p.colour}" title="${esc(p.colour)}"></i>`);
  if (p.rgb) s.push('<i class="sw sw-rgb" title="RGB"></i>');
  if (p.glass) s.push('<i class="sw sw-glass" title="Glass panel"></i>');
  const words = [p.colour !== 'other' ? p.colour : '', p.rgb ? 'RGB' : '', p.glass ? 'glass' : ''].filter(Boolean).join(', ');
  return s.length ? `<span class="sws" aria-label="${esc(words)}" role="img">${s.join('')}</span>` : '<span class="dim">–</span>';
}

export const pickupTag = `<span class="pickup" title="Free pickup in Brisbane">${ICON.pin}<span class="t">Pickup</span><span class="sr"> (free Brisbane pickup)</span></span>`;

const gb = (n: number) => (n >= 1000 ? `${n / 1000} TB` : `${n} GB`);
export function specLine(p: AnyPart): string {
  switch (p.slot) {
    case 'cpu': return `${p.specs.socket}, up to ${p.specs.maxPowerW} W, ${p.specs.hasIgpu ? 'built-in graphics' : 'needs a graphics card'}`;
    case 'ram': return `${p.specs.capacityGB} GB ${p.specs.type}-${p.specs.speedMT}, ${p.specs.modules} sticks`;
    case 'motherboard': return `${p.specs.chipset}, ${p.specs.formFactor}, ${p.specs.memType}${p.specs.wifi ? ', Wi-Fi' : ''}${p.specs.biosFlashback ? ', BIOS Flashback' : ''}`;
    case 'gpu': return `${p.specs.vramGB} GB, ${p.specs.lengthMm} mm long, ${p.specs.boardPowerW} W`;
    case 'psu': return `${p.specs.watts} W ${p.specs.efficiency}${p.specs.atx3 ? ', ATX 3' : ''}`;
    case 'case': return `Fits ${p.specs.boards.join('/')}, GPU up to ${p.specs.maxGpuMm} mm, ${p.specs.includedFans} fans included`;
    case 'cooler': return `${p.specs.heightMm} mm tall${p.specs.ratedW ? `, rated ${p.specs.ratedW} W` : ''}`;
    case 'ssd': return `${gb(p.specs.capacityGB)}, PCIe ${p.specs.pcieGen}.0, ${p.specs.nand}`;
    case 'os': return p.specs.edition;
  }
}

/** The one number that matters most per slot, for the compare table's sortable "key spec" column. */
export interface KeySpec { label: string; value: number | null; text: string }
export function keySpecLabel(slot: Slot): string {
  return ({ gpu: 'Speed', cpu: 'Power', ram: 'Size', motherboard: 'M.2 slots', psu: 'Watts', case: 'Max GPU', cooler: 'Rated', ssd: 'Size', os: 'Edition' } as Record<Slot, string>)[slot];
}
export function keySpec(p: AnyPart): KeySpec {
  const l = keySpecLabel(p.slot);
  switch (p.slot) {
    case 'gpu': return { label: l, value: p.perf ?? null, text: p.perf ? `${Math.round(p.perf)}` : '–' };
    case 'cpu': return { label: l, value: p.specs.maxPowerW, text: `${p.specs.maxPowerW} W` };
    case 'ram': return { label: l, value: p.specs.capacityGB, text: `${p.specs.capacityGB} GB` };
    case 'motherboard': return { label: l, value: p.specs.m2Slots, text: `${p.specs.m2Slots}` };
    case 'psu': return { label: l, value: p.specs.watts, text: `${p.specs.watts} W` };
    case 'case': return { label: l, value: p.specs.maxGpuMm, text: `${p.specs.maxGpuMm} mm` };
    case 'cooler': return { label: l, value: p.specs.ratedW ?? null, text: p.specs.ratedW ? `${p.specs.ratedW} W` : '–' };
    case 'ssd': return { label: l, value: p.specs.capacityGB, text: gb(p.specs.capacityGB) };
    case 'os': return { label: l, value: null, text: p.specs.edition };
  }
}

/** Rows for the side-by-side spec table. `better`: which direction wins (for highlighting the best value in a row). */
export interface SpecRow { label: string; get: (p: AnyPart) => string | number | boolean | null | undefined; better?: 'high' | 'low' }
const yes = (b: boolean | undefined) => (b === undefined ? null : b);
export function specRows(slot: Slot): SpecRow[] {
  const common: SpecRow[] = [
    { label: 'Quality (of 5)', get: p => p.quality, better: 'high' },
    { label: 'Colour', get: p => p.colour },
    { label: 'RGB', get: p => p.rgb },
  ];
  const s = <S extends Slot>(f: (p: AnyPart & { slot: S }) => unknown) => (p: AnyPart) => f(p as never) as string | number | boolean | null;
  const by: Record<Slot, SpecRow[]> = {
    gpu: [{ label: 'Speed (5060 Ti = 100)', get: p => p.perf ?? null, better: 'high' },
      { label: 'Video memory', get: s<'gpu'>(p => `${p.specs.vramGB} GB`) },
      { label: 'Length (mm)', get: s<'gpu'>(p => p.specs.lengthMm), better: 'low' },
      { label: 'Thickness (slots)', get: s<'gpu'>(p => p.specs.slotWidth), better: 'low' },
      { label: 'Board power (W)', get: s<'gpu'>(p => p.specs.boardPowerW), better: 'low' },
      { label: 'Power plug', get: s<'gpu'>(p => `${p.specs.connectors.count}× ${p.specs.connectors.type === '8pin' ? '8-pin' : '12V-2x6'}`) },
      { label: 'Recommended PSU (W)', get: s<'gpu'>(p => p.specs.recommendedPsuW), better: 'low' }],
    cpu: [{ label: 'Socket', get: s<'cpu'>(p => p.specs.socket) }, { label: 'Max power', get: s<'cpu'>(p => p.specs.maxPowerW), better: 'low' },
      { label: 'Built-in graphics', get: s<'cpu'>(p => p.specs.hasIgpu) }, { label: 'Cooler in box', get: s<'cpu'>(p => p.specs.boxCooler) }],
    ram: [{ label: 'Capacity (GB)', get: s<'ram'>(p => p.specs.capacityGB), better: 'high' }, { label: 'Speed (MT/s)', get: s<'ram'>(p => p.specs.speedMT), better: 'high' },
      { label: 'Sticks', get: s<'ram'>(p => p.specs.modules) }, { label: 'Height (mm)', get: s<'ram'>(p => p.specs.heightMm), better: 'low' }],
    motherboard: [{ label: 'Chipset', get: s<'motherboard'>(p => p.specs.chipset) }, { label: 'Size', get: s<'motherboard'>(p => p.specs.formFactor) },
      { label: 'Memory', get: s<'motherboard'>(p => p.specs.memType) }, { label: 'M.2 slots', get: s<'motherboard'>(p => p.specs.m2Slots), better: 'high' },
      { label: 'Wi-Fi', get: s<'motherboard'>(p => p.specs.wifi) }, { label: 'BIOS Flashback', get: s<'motherboard'>(p => p.specs.biosFlashback) }],
    psu: [{ label: 'Watts (W)', get: s<'psu'>(p => p.specs.watts), better: 'high' }, { label: 'Efficiency', get: s<'psu'>(p => p.specs.efficiency) },
      { label: 'ATX 3', get: s<'psu'>(p => p.specs.atx3) }, { label: '12V-2x6 plug', get: s<'psu'>(p => p.specs.has12v2x6) },
      { label: '8-pin PCIe cables', get: s<'psu'>(p => p.specs.pcie8pinCount), better: 'high' }, { label: 'Tier', get: s<'psu'>(p => p.specs.tier ?? null) }],
    case: [{ label: 'Glass', get: s<'case'>(p => p.specs.glass ?? yes(p.glass)) }, { label: 'Boards', get: s<'case'>(p => p.specs.boards.join(', ')) },
      { label: 'Max GPU length (mm)', get: s<'case'>(p => p.specs.maxGpuMm), better: 'high' }, { label: 'Max cooler height (mm)', get: s<'case'>(p => p.specs.maxCoolerMm), better: 'high' },
      { label: 'Fans included', get: s<'case'>(p => p.specs.includedFans), better: 'high' },
      { label: 'Size (h × w × d mm)', get: s<'case'>(p => (p.specs.dimensionsMm ? `${p.specs.dimensionsMm.h} × ${p.specs.dimensionsMm.w} × ${p.specs.dimensionsMm.d}` : null)) }],
    cooler: [{ label: 'Height (mm)', get: s<'cooler'>(p => p.specs.heightMm), better: 'low' }, { label: 'Rated (W)', get: s<'cooler'>(p => p.specs.ratedW ?? null), better: 'high' },
      { label: 'Fans', get: s<'cooler'>(p => p.specs.fans ?? null) }, { label: 'RAM clearance (mm)', get: s<'cooler'>(p => p.specs.ramClearanceMm ?? null), better: 'high' }],
    ssd: [{ label: 'Capacity (GB)', get: s<'ssd'>(p => p.specs.capacityGB), better: 'high' }, { label: 'PCIe', get: s<'ssd'>(p => `Gen ${p.specs.pcieGen}`) },
      { label: 'Flash type', get: s<'ssd'>(p => p.specs.nand) }, { label: 'DRAM cache', get: s<'ssd'>(p => p.specs.dram) }],
    os: [{ label: 'Edition', get: s<'os'>(p => p.specs.edition) }],
  };
  return [...by[slot], ...common, { label: 'Specs confirmed', get: p => p.verified }];
}
export function fmtSpec(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined || v === '') return '–';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

export const qualityDots = (q: number) =>
  `<span class="qd" role="img" aria-label="Quality ${q} of 5">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= q ? 'on' : ''}"></i>`).join('')}</span>`;

/** Signed money delta, coloured only by meaning (saving vs. cost). */
export function moneyDelta(n: number | null, zero = 'same price'): string {
  if (n === null) return '';
  const r = Math.round(n);
  if (Math.abs(r) < 1) return `<span class="d d-0">${zero}</span>`;
  return `<span class="d ${r < 0 ? 'd-good' : 'd-cost'}">${r < 0 ? '−' : '+'}${esc(money(Math.abs(r)))}</span>`;
}
export function pctDelta(n: number | null, what = 'speed'): string {
  if (n === null || Math.abs(n) < 0.5) return '';
  return `<span class="d ${n > 0 ? 'd-good' : 'd-cost'}">${n > 0 ? '+' : '−'}${Math.abs(Math.round(n))}% ${what}</span>`;
}
