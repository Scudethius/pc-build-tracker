// Pure layout maths for the 3D preview (no three.js here, so the main bundle can use it too).
// Units are millimetres. World axes: x = case width (glass side is -x), y = up, z = case depth (front is +z).
import type { Selection } from '../../src/compat';
import type { FormFactor, Slot } from '../../src/types';

export const DEFAULT_CASE = { h: 460, w: 230, d: 450 };
export const BOARD_MM: Record<FormFactor, { h: number; w: number }> = {
  ATX: { h: 305, w: 244 }, mATX: { h: 244, w: 244 }, ITX: { h: 170, w: 170 },
};
export const PSU_MM = { w: 150, h: 86, d: 140 };
export const DEFAULT_GPU = { lengthMm: 260, heightMm: 120, slotWidth: 2.5 };
export const DEFAULT_COOLER = { heightMm: 155, fanMm: 120 };
export const DEFAULT_RAM_H = 42;

/** Model parts the preview knows about, in the order they are listed. */
export type PartKey = 'case' | 'motherboard' | 'cpu' | 'cooler' | 'ram' | 'gpu' | 'ssd' | 'psu';
export const PART_KEYS: PartKey[] = ['case', 'motherboard', 'cpu', 'cooler', 'ram', 'gpu', 'ssd', 'psu'];
export const PART_LABEL: Record<PartKey, string> = {
  case: 'Case', motherboard: 'Motherboard', cpu: 'CPU', cooler: 'CPU cooler', ram: 'Memory', gpu: 'Graphics card', ssd: 'SSD', psu: 'Power supply',
};
export const SHORT_LABEL: Record<PartKey, string> = {
  case: 'Case', motherboard: 'Board', cpu: 'CPU', cooler: 'Cooler', ram: 'RAM', gpu: 'GPU', ssd: 'SSD', psu: 'PSU',
};

/** Everything the 3D model needs, resolved from the selection with labelled defaults. */
export interface Layout {
  caseDims: { h: number; w: number; d: number }; caseDimsKnown: boolean;
  caseColour: 'white' | 'black'; glass: 'side' | 'panoramic' | 'none'; frontFans: number; rearFans: number; caseFanMm: number; caseRgb: boolean;
  board: { ff: FormFactor; h: number; w: number; colour: 'white' | 'black' | 'silver' };
  /** board origin: top-rear corner of the PCB, in world mm; the board faces -x */
  boardX: number; boardTop: number; boardRear: number;
  ram: { count: number; heightMm: number; rgb: boolean; colour: 'white' | 'black' };
  cooler: { heightMm: number; fans: number; fanMm: number; colour: 'white' | 'black'; rgb: boolean; towers: number };
  gpu: { lengthMm: number; heightMm: number; thickMm: number; fans: number; colour: 'white' | 'black'; rgb: boolean };
  psuColour: 'white' | 'black';
  shroudH: number;
}

const tone = (c: string | undefined, fallback: 'white' | 'black'): 'white' | 'black' => (c === 'white' ? 'white' : c === 'black' ? 'black' : fallback);

export function layoutFor(sel: Selection): Layout {
  const cs = sel.case?.specs;
  const caseDims = cs?.dimensionsMm ?? DEFAULT_CASE;
  const caseColour = tone(sel.case?.colour, 'black');
  const ff: FormFactor = sel.motherboard?.specs.formFactor ?? 'ATX';
  const bdim = BOARD_MM[ff];
  const included = cs?.includedFans ?? 0;
  const frontFans = Math.min(3, included);
  const rearFans = Math.min(1, Math.max(0, included - frontFans));
  // two front fans in a tall case are usually 140 mm; three are usually 120 mm
  const caseFanMm = frontFans <= 2 && caseDims.h >= 430 ? 140 : 120;
  const shroudH = Math.max(PSU_MM.h + 14, 96);
  const boardTop = caseDims.h - 28;
  const g = sel.gpu?.specs;
  const lengthMm = g?.lengthMm ?? DEFAULT_GPU.lengthMm;
  const cl = sel.cooler?.specs;
  const fanMm = cl?.fanMm ?? DEFAULT_COOLER.fanMm;
  const coolerFans = cl?.fans ?? (sel.cooler && /assassin|dual|PA120/i.test(sel.cooler.name) ? 2 : 1);
  return {
    caseDims, caseDimsKnown: !!cs?.dimensionsMm,
    caseColour, glass: cs?.glass ?? (sel.case ? (sel.case.glass === false ? 'none' : 'side') : 'side'),
    frontFans, rearFans, caseFanMm, caseRgb: !!sel.case?.rgb,
    board: { ff, ...bdim, colour: sel.motherboard?.colour === 'white' ? 'white' : sel.motherboard?.colour === 'silver' ? 'silver' : 'black' },
    boardX: caseDims.w / 2 - 32, boardTop, boardRear: -caseDims.d / 2 + 18,
    ram: { count: sel.ram?.specs.modules ?? 2, heightMm: sel.ram?.specs.heightMm ?? DEFAULT_RAM_H, rgb: !!sel.ram?.rgb, colour: tone(sel.ram?.colour, 'black') },
    cooler: { heightMm: cl?.heightMm ?? DEFAULT_COOLER.heightMm, fans: coolerFans, fanMm, colour: tone(sel.cooler?.colour, 'black'), rgb: !!sel.cooler?.rgb, towers: coolerFans >= 2 ? 2 : 1 },
    gpu: {
      lengthMm, heightMm: g?.heightMm ?? DEFAULT_GPU.heightMm, thickMm: (g?.slotWidth ?? DEFAULT_GPU.slotWidth) * 20,
      fans: g?.fans ?? (lengthMm >= 268 ? 3 : 2), colour: tone(sel.gpu?.colour, 'black'), rgb: !!sel.gpu?.rgb,
    },
    psuColour: tone(sel.psu?.colour, 'black'),
    shroudH,
  };
}

/** Board-local (u from rear edge toward the front, v from the top edge downward) → world y/z. */
export const boardPoint = (L: Layout, u: number, v: number) => ({ y: L.boardTop - v, z: L.boardRear + u });

/** Key positions on the board for each form factor (u, v in mm from the board's top-rear corner). */
export function boardMap(L: Layout) {
  const { ff, h } = L.board;
  const socket = ff === 'ITX' ? { u: 62, v: 62 } : { u: 92, v: 78 };
  const ramU = ff === 'ITX' ? 130 : 168;
  const pcieV = ff === 'ITX' ? h - 22 : ff === 'mATX' ? 156 : 150;
  const m2 = ff === 'ITX' ? { u: 40, v: 108, len: 80 } : { u: 32, v: pcieV - 34, len: 80 };
  return { socket, ramU, ramV0: ff === 'ITX' ? 16 : 14, ramLen: 133, pcieV, m2 };
}

export const partOf = (sel: Selection, k: PartKey) => sel[k as Slot];

/** One-line size note for the info card, e.g. "240 mm long · fits with 135 mm spare". */
export function keySize(sel: Selection, k: PartKey, L: Layout): string {
  const cs = sel.case?.specs;
  switch (k) {
    case 'case': {
      const d = L.caseDims;
      return `${d.h} × ${d.w} × ${d.d} mm (H × W × D)${L.caseDimsKnown ? '' : ', typical mid-tower size'}`;
    }
    case 'gpu': {
      const len = L.gpu.lengthMm;
      if (!sel.gpu) return `Shown at a typical ${len} mm`;
      if (!cs) return `${len} mm long, choose a case to check the fit`;
      const spare = cs.maxGpuMm - len;
      return spare >= 0 ? `${len} mm long · fits with ${spare} mm spare` : `${len} mm long · ${-spare} mm too long for this case`;
    }
    case 'cooler': {
      const h = L.cooler.heightMm;
      if (!sel.cooler) return `Shown at a typical ${h} mm tall`;
      if (!cs) return `${h} mm tall, choose a case to check the fit`;
      const spare = cs.maxCoolerMm - h;
      return spare >= 0 ? `${h} mm tall · fits with ${spare} mm spare` : `${h} mm tall · ${-spare} mm too tall for this case`;
    }
    case 'ram': {
      const r = sel.ram?.specs;
      const base = `${L.ram.count} sticks, ${Math.round(L.ram.heightMm)} mm tall`;
      const clr = sel.cooler?.specs.ramClearanceMm;
      if (r && clr != null) return `${base} · ${clr - r.heightMm >= 0 ? `${Math.round(clr - r.heightMm)} mm under the cooler` : 'taller than the cooler allows'}`;
      return r ? `${base} · ${r.capacityGB} GB ${r.type}` : `Shown as ${base}`;
    }
    case 'motherboard': return `${L.board.ff} · ${L.board.h} × ${L.board.w} mm`;
    case 'cpu': return sel.cpu ? `Socket ${sel.cpu.specs.socket}` : 'Sits under the cooler';
    case 'ssd': return 'M.2 2280 · 80 × 22 mm';
    case 'psu': return sel.psu ? `${sel.psu.specs.watts} W · ${PSU_MM.w} × ${PSU_MM.h} × ${PSU_MM.d} mm` : `ATX size, ${PSU_MM.w} × ${PSU_MM.h} × ${PSU_MM.d} mm`;
  }
}

/** Screen-reader summary of the build for the canvas. */
export function describe(sel: Selection): string {
  const have = PART_KEYS.filter(k => partOf(sel, k)).map(k => `${PART_LABEL[k]}: ${partOf(sel, k)!.name}`);
  const missing = PART_KEYS.filter(k => !partOf(sel, k)).map(k => PART_LABEL[k]);
  return `3D model of your PC, stylised and to scale. ${have.length ? have.join('. ') + '.' : 'No parts chosen yet.'}` +
    (missing.length ? ` Not chosen yet, shown as outlines: ${missing.join(', ')}.` : '') +
    ' Use the arrow keys to turn the model and plus or minus to zoom.';
}
