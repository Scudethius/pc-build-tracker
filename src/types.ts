// Shared data model. The scrapers, the site and the logic all use these types.

export type Slot =
  | 'cpu' | 'ram' | 'motherboard' | 'gpu' | 'psu'
  | 'case' | 'cooler' | 'ssd' | 'os';

export const SLOTS: Slot[] = ['cpu', 'ram', 'motherboard', 'gpu', 'psu', 'case', 'cooler', 'ssd', 'os'];

export type FormFactor = 'ATX' | 'mATX' | 'ITX';
export type MemType = 'DDR4' | 'DDR5';
export type PowerConnector = '8pin' | '12v-2x6';

export interface CpuSpecs { socket: string; memTypes: MemType[]; basePowerW: number; maxPowerW: number; hasIgpu: boolean; boxCooler: boolean; generation: number }
export interface RamSpecs { type: MemType; speedMT: number; capacityGB: number; modules: number; heightMm: number; /** CAS latency, when confirmed */ cl?: number }
export interface BoardSpecs { socket: string; chipset: string; formFactor: FormFactor; memType: MemType; memSlots: number; m2Slots: number; wifi: boolean; biosFlashback: boolean }
export interface GpuSpecs { /** card height (bracket to top edge) for 3D preview */ heightMm?: number; fans?: number; lengthMm: number; slotWidth: number; boardPowerW: number; recommendedPsuW: number; connectors: { type: PowerConnector; count: number }; vramGB: number }
export interface PsuSpecs { watts: number; formFactor: 'ATX' | 'SFX'; atx3: boolean; has12v2x6: boolean; pcie8pinCount: number; efficiency: string; tier?: string }
export interface CaseSpecs { /** outside size for 3D preview: height × width × depth */ dimensionsMm?: { h: number; w: number; d: number }; /** 'side' = glass side panel; 'panoramic' = glass front+side */ glass?: 'side' | 'panoramic' | 'none'; boards: FormFactor[]; maxGpuMm: number; maxCoolerMm: number; psuFormFactors: ('ATX' | 'SFX')[]; includedFans: number }
export interface CoolerSpecs { fans?: number; fanMm?: number; heightMm: number; sockets: string[]; ramClearanceMm?: number; ratedW?: number }
export interface SsdSpecs { pcieGen: number; formFactor: 'M.2 2280'; capacityGB: number; nand: 'TLC' | 'QLC'; dram: boolean }
export interface OsSpecs { edition: string; retailOnly: true }

export interface SpecsBySlot {
  cpu: CpuSpecs; ram: RamSpecs; motherboard: BoardSpecs; gpu: GpuSpecs; psu: PsuSpecs;
  case: CaseSpecs; cooler: CoolerSpecs; ssd: SsdSpecs; os: OsSpecs;
}

export interface Part<S extends Slot = Slot> {
  id: string;
  slot: S;
  name: string;
  brand: string;
  colour: 'white' | 'black' | 'silver' | 'other';
  rgb: boolean;
  glass?: boolean;
  /** Relative performance (GPU: 1440p raster, RTX 5060 Ti 16GB = 100). Only where meaningful. */
  perf?: number;
  /** Curated quality score 1–5 (build quality, reviews, warranty). */
  quality: number;
  specs: SpecsBySlot[S];
  /** true only once every spec field was checked against the manufacturer page in specSource. */
  verified: boolean;
  specSource?: string;
  /** Search text used by StaticICE / shop scrapers. */
  query: string;
  /** Words that MUST appear in a listing title to count as this exact part (avoids wrong variants). */
  mustMatch: string[];
  /** Words that must NOT appear (e.g. "D4" for DDR5 boards, "8GB" for 16GB cards). */
  mustNotMatch?: string[];
  danawaQuery?: string;
  notes?: string;
  /** Researched quality inputs for the score (see docs/SCORING.md). Every number has a source. */
  review?: ReviewData;
  /** What the weekly research compares this part with (scrapers/research.ts). Written once by hand. */
  refs?: PartRefs;
}

export interface PartRefs {
  /** Device name in Blender Open Data (CPU or GPU) */
  blender?: string;
  /** Blender device name of the part this one replaced */
  prev?: string;
  /** Main competitor: Blender name for CPUs, catalogue id for GPUs */
  rival?: string;
  /** A newer replacement is already on sale */
  succeeded?: boolean;
  /** "Brand|Model" row in the NewMaxx SSD spreadsheet */
  ssdSheet?: string;
}

/** Automatically gathered by the weekly research run (kept on the data branch inside latest.json). */
export interface PartResearch {
  classPerf?: number; classDetail?: string;
  generation?: number; generationNote?: string;
  sources: { name: string; url: string }[];
}
export interface ResearchFile { at: string; parts: Record<string, PartResearch>; errors?: string[] }

export interface ReviewSource { name: string; url: string; /** normalised 0–10 */ score?: number; note?: string }
export interface ReviewData {
  /** ISO date the research was done */
  researchedAt: string;
  /** Expert reviews; score is the outlet's verdict mapped to 0–10 */
  experts: ReviewSource[];
  /** 0–10: performance against everything else in the same category */
  classPerf?: number;
  /** 0–10: vs predecessor, successor and the competitor's equivalent (5 = par) */
  generation?: number;
  generationNote?: string;
  /** 0–10: warranty, known faults */
  reliability?: number;
  warrantyYears?: number;
}

export type AnyPart = { [S in Slot]: Part<S> }[Slot];

// ---------- build state (data/build.json) ----------
export type SlotStatus = 'bought' | 'planned' | 'needed' | 'skip';
export interface SlotState { status: SlotStatus; partId: string | null; paidAUD?: number; boughtFrom?: string; boughtOn?: string; note?: string }
export interface BuildState {
  name: string;
  budgetAUD: number | null;
  slots: Record<Slot, SlotState>;
  /** Alert when the best total price drops to or below this. */
  targets: Record<string, number>;
}

// ---------- prices (data/prices/latest.json) ----------
export interface Offer {
  retailer: string;          // id from data/retailers.json
  url: string;
  priceAUD: number;          // item price
  shippingAUD: number | null; // null = unknown
  inStock: boolean | null;   // null = unknown
  source: 'staticice' | 'shop' | 'manual';
  seenAt: string;            // ISO time
  title?: string;
  /** Product photo URL published by the shop in its own page data (hotlinked, never copied). */
  imageUrl?: string;
  /** Buyer star rating the shop publishes in its page data (schema.org AggregateRating, out of 5). */
  rating?: ShopRating;
}
export interface ShopRating { stars: number; count: number }
export interface KoreaPrice { priceKRW: number; priceAUD: number; url: string; seenAt: string; title?: string }
export interface Deal { title: string; url: string; postedAt: string; partIds: string[]; retailer?: string }
export interface SourceStatus { ok: boolean; at: string; error?: string; count?: number }
export interface PricesFile {
  updatedAt: string;
  sources: Record<string, SourceStatus>;
  fx: { KRW_AUD: number; at: string } | null;
  /** checkedAt = when this part's prices were last fetched (tiers check parts at different rates). */
  parts: Record<string, { offers: Offer[]; korea: KoreaPrice | null; checkedAt?: string; image?: { url: string; retailer: string };
    /** Buyer ratings per shop (kept between runs; a shop not re-read keeps its last rating). */
    ratings?: Record<string, ShopRating & { at: string }> }>;
  deals: Deal[];
  /** When the deals feed was last read. */
  dealsCheckedAt?: string;
  /** Which tier the last run did: 'deals' | 'needed' | 'full' | 'part:<id>'. */
  lastRun?: { tier: string; at: string };
  /** Weekly research for the quality score. */
  research?: ResearchFile;
}

/** Where the site reads live data: the `data` branch, served by raw.githubusercontent.com (≈5 min CDN cache). */
export const dataUrl = (owner: string, repo: string, file: string) =>
  `https://raw.githubusercontent.com/${owner}/${repo}/data/${file}`;
export type HistoryFile = Record<string, { date: string; bestAUD: number; retailer: string }[]>;

export interface Retailer {
  id: string;
  name: string;
  homepage: string;
  domains: string[];
  staticIceNames: string[];
  pickupBrisbane: boolean;
  priceBeat: string | null;
  shippingNote: string;
  trust: string;
}
