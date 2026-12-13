import type { AnyPart, Part, Slot } from './types';

export type Level = 'ok' | 'info' | 'unverified' | 'warn' | 'fail';
export interface Check { rule: string; level: Level; message: string; partIds: string[] }

/** The chosen part per slot (bought or planned). Missing slot = nothing chosen yet. */
export type Selection = Partial<{ [S in Slot]: Part<S> }>;

const RANK: Record<Level, number> = { ok: 0, info: 1, unverified: 2, warn: 3, fail: 4 };
export const worst = (checks: Check[]): Level =>
  checks.reduce<Level>((w, c) => (RANK[c.level] > RANK[w] ? c.level : w), 'ok');

/** Rest of system (board, RAM, SSD, fans, USB) – conservative allowance in watts. */
export const SYSTEM_BASE_W = 75;
/** Recommended PSU headroom over estimated peak draw (transient spikes, ageing, efficiency sweet spot). */
export const PSU_HEADROOM = 1.4;

export function estimateDrawW(sel: Selection): number | null {
  if (!sel.cpu || !sel.gpu) return null;
  return sel.cpu.specs.maxPowerW + sel.gpu.specs.boardPowerW + SYSTEM_BASE_W;
}

export function checkBuild(sel: Selection): Check[] {
  const out: Check[] = [];
  const add = (rule: string, level: Level, message: string, ...parts: (AnyPart | undefined)[]) => {
    const ps = parts.filter(Boolean) as AnyPart[];
    // A passing check that relies on unchecked specs is only "unverified", never "ok".
    if (level === 'ok' && ps.some(p => !p.verified)) level = 'unverified';
    out.push({ rule, level, message, partIds: ps.map(p => p.id) });
  };
  const { cpu, ram, motherboard: mb, gpu, psu, case: cs, cooler, ssd } = sel;

  // --- CPU ↔ motherboard
  if (cpu && mb) {
    if (cpu.specs.socket !== mb.specs.socket)
      add('socket', 'fail', `${cpu.name} needs socket ${cpu.specs.socket}; ${mb.name} is ${mb.specs.socket}.`, cpu, mb);
    else add('socket', 'ok', `Socket ${mb.specs.socket} matches.`, cpu, mb);

    if (cpu.specs.socket === 'LGA1700' && cpu.specs.generation >= 13) {
      if (/^[BHZ]6\d\d$/.test(mb.specs.chipset))
        add('bios', mb.specs.biosFlashback ? 'warn' : 'fail',
          `${mb.specs.chipset} boards may ship with a BIOS too old for a ${cpu.specs.generation}th-gen CPU. ` +
          (mb.specs.biosFlashback ? 'This board has BIOS Flashback, so you can update it from a USB stick without a CPU.'
            : 'This board has no BIOS Flashback: it may not start at all. Choose a 700-series board.'), cpu, mb);
      else add('bios', 'info',
        'Before installing Windows, update the motherboard BIOS to the latest version (Intel 13th/14th-gen stability microcode).', cpu, mb);
    }
  }

  // --- Memory
  if (ram && mb) {
    if (ram.specs.type !== mb.specs.memType)
      add('memtype', 'fail', `${ram.name} is ${ram.specs.type} but ${mb.name} takes ${mb.specs.memType}. Look for the DDR5 version (no "D4"/"DDR4" in the name).`, ram, mb);
    else add('memtype', 'ok', `${ram.specs.type} memory matches the motherboard.`, ram, mb);
    if (ram.specs.modules > mb.specs.memSlots)
      add('memslots', 'fail', `${ram.specs.modules} memory sticks but only ${mb.specs.memSlots} slots.`, ram, mb);
  }
  if (ram && cpu && !cpu.specs.memTypes.includes(ram.specs.type))
    add('cpumem', 'fail', `${cpu.name} does not support ${ram.specs.type}.`, cpu, ram);

  // --- Case fit
  if (cs && mb) {
    if (!cs.specs.boards.includes(mb.specs.formFactor))
      add('boardfit', 'fail', `${cs.name} does not fit a ${mb.specs.formFactor} motherboard.`, cs, mb);
    else add('boardfit', 'ok', `${mb.specs.formFactor} motherboard fits the case.`, cs, mb);
  }
  if (cs && gpu) {
    const spare = cs.specs.maxGpuMm - gpu.specs.lengthMm;
    if (spare < 0) add('gpufit', 'fail', `${gpu.name} is ${gpu.specs.lengthMm} mm; ${cs.name} fits up to ${cs.specs.maxGpuMm} mm.`, cs, gpu);
    else if (spare < 15) add('gpufit', 'warn', `Graphics card fits with only ${spare} mm to spare (front fans/radiator can reduce it).`, cs, gpu);
    else add('gpufit', 'ok', `Graphics card fits (${spare} mm spare).`, cs, gpu);
  }
  if (cs && cooler) {
    const spare = cs.specs.maxCoolerMm - cooler.specs.heightMm;
    if (spare < 0) add('coolerfit', 'fail', `${cooler.name} is ${cooler.specs.heightMm} mm tall; the case allows ${cs.specs.maxCoolerMm} mm.`, cs, cooler);
    else if (spare < 5) add('coolerfit', 'warn', `CPU cooler fits with only ${spare} mm to spare.`, cs, cooler);
    else add('coolerfit', 'ok', `CPU cooler fits the case (${spare} mm spare).`, cs, cooler);
  }
  if (cs && psu) {
    if (!cs.specs.psuFormFactors.includes(psu.specs.formFactor))
      add('psufit', 'fail', `${cs.name} does not take an ${psu.specs.formFactor} power supply.`, cs, psu);
    else add('psufit', 'ok', 'Power supply fits the case.', cs, psu);
  }

  // --- Cooler ↔ CPU / RAM
  if (cooler && cpu) {
    if (!cooler.specs.sockets.includes(cpu.specs.socket))
      add('coolersocket', 'fail', `${cooler.name} has no mounting kit for ${cpu.specs.socket}.`, cooler, cpu);
    else add('coolersocket', 'ok', `Cooler mounts on ${cpu.specs.socket}.`, cooler, cpu);
    if (cooler.specs.ratedW && cooler.specs.ratedW < cpu.specs.maxPowerW)
      add('coolerpower', 'warn', `Cooler is rated ${cooler.specs.ratedW} W; the CPU can draw ${cpu.specs.maxPowerW} W.`, cooler, cpu);
  }
  if (cooler && ram && cooler.specs.ramClearanceMm !== undefined && ram.specs.heightMm > cooler.specs.ramClearanceMm)
    add('ramclearance', 'warn', `Memory is ${ram.specs.heightMm} mm tall; the cooler's front fan clears ${cooler.specs.ramClearanceMm} mm. Raise the fan slightly.`, cooler, ram);
  if (!cooler && cpu?.specs.boxCooler)
    add('cooler', 'info', `No cooler chosen: the boxed Intel cooler works but is louder. A $40–60 tower cooler is quieter and looks better.`, cpu);

  // --- Graphics
  if (cpu && !cpu.specs.hasIgpu && !gpu)
    add('needsgpu', 'warn', `${cpu.name} has no built-in graphics: you must buy a graphics card.`, cpu);

  // --- Power
  if (psu) {
    const draw = estimateDrawW(sel);
    if (draw !== null && gpu) {
      const want = Math.max(Math.ceil((draw * PSU_HEADROOM) / 50) * 50, gpu.specs.recommendedPsuW);
      if (psu.specs.watts < draw)
        add('psuwatts', 'fail', `${psu.specs.watts} W is below the estimated peak draw of ${draw} W.`, psu, cpu, gpu);
      else if (psu.specs.watts < want)
        add('psuwatts', 'warn', `${psu.specs.watts} W works but is tight; ${want} W recommended (peak ≈ ${draw} W).`, psu, cpu, gpu);
      else add('psuwatts', 'ok', `${psu.specs.watts} W is plenty (peak ≈ ${draw} W, recommended ${want} W).`, psu, cpu, gpu);
    }
    if (gpu) {
      const c = gpu.specs.connectors;
      if (c.type === '12v-2x6' && !psu.specs.has12v2x6)
        add('gpupower', 'warn', `${gpu.name} uses a 12V-2x6 plug; this PSU lacks one, so you'd rely on the card's adapter. An ATX 3.x PSU is better.`, psu, gpu);
      else if (c.type === '8pin' && psu.specs.pcie8pinCount < c.count)
        add('gpupower', 'fail', `${gpu.name} needs ${c.count}× 8-pin PCIe cables; this PSU has ${psu.specs.pcie8pinCount}.`, psu, gpu);
      else add('gpupower', 'ok', 'Power supply has the right graphics card cables.', psu, gpu);
    }
  }

  // --- Storage
  if (ssd && mb) {
    if (mb.specs.m2Slots < 1) add('m2', 'fail', `${mb.name} has no M.2 slot.`, ssd, mb);
    else add('m2', 'ok', `M.2 SSD fits (board has ${mb.specs.m2Slots} M.2 slots).`, ssd, mb);
  }

  return out;
}

/** Checks that a candidate part would trigger with the rest of the selection (used for recommendations). */
export function checkCandidate(sel: Selection, candidate: AnyPart): Check[] {
  const next = { ...sel, [candidate.slot]: candidate } as Selection;
  return checkBuild(next).filter(c => c.partIds.includes(candidate.id));
}
