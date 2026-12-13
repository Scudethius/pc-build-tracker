// OptiRig brand marks and the small line icons used across the UI. Everything is inline SVG: no requests, no fonts.

/** The mark: an open ring (the rig, seen from the front) with a falling price line leaving through the gap. */
export const markSvg = (size = 28, cls = 'mark') => `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
  <path d="M18.85 26.6A11 11 0 1 1 26.6 18.85" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
  <path d="M10 15l3.6 3.6 3.6-3.6 10.1 10.1" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="27.3" cy="25.1" r="2.6" fill="var(--accent)"/>
</svg>`;

/**
 * The wordmark: monoline geometric letters drawn on a 2.4-unit stroke so it renders identically everywhere
 * (no web font). Baseline y=18, x-height 10, cap height 14. The two i-dots carry the accent.
 */
export const wordmarkSvg = (height = 18) => {
  const w = 86, h = 26;
  return `<svg class="wordmark" height="${height}" width="${(height * w / h).toFixed(1)}" viewBox="0 0 ${w} ${h}" role="img" aria-label="OptiRig">
  <g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="8.2" cy="11" r="6.8"/>
    <path d="M20.6 8.2V23.4"/><circle cx="25.3" cy="13.2" r="4.7"/>
    <path d="M35 4.6V14.8Q35 18 38.2 18H38.8M32.2 8.4H38.6"/>
    <path d="M43.4 8.4V18"/>
    <path d="M49.8 18V4.4H55.4A4.3 4.3 0 0 1 55.4 13H49.8M54.6 13L59.6 18"/>
    <path d="M64.4 8.4V18"/>
    <circle cx="74.3" cy="12.9" r="4.7"/><path d="M79 8.2V19.8A4 4 0 0 1 75 23.8H71.2"/>
  </g>
  <g fill="var(--accent)"><circle cx="43.4" cy="4" r="1.7"/><circle cx="64.4" cy="4" r="1.7"/></g>
</svg>`;
};

/** The lockup: mark + wordmark at the BRAND.md ratio (wordmark ≈ 0.66 × mark height, gap 0.35 × mark height). */
export const lockupSvg = (h = 26) =>
  `<span class="lockup" style="--lk-gap:${Math.round(h * 0.35)}px">${markSvg(h)}${wordmarkSvg(Math.round(h * 0.66))}</span>`;

export type RingState = 'bought' | 'planned' | 'suggested' | 'skip';
/**
 * The signature ring around a slot icon: closed = bought, open (the logo's gap) = planned, dashed = suggested.
 * `issue` tints it amber/red when the part has a fit problem.
 */
export function ringSvg(state: RingState, icon: string, issue: 'warn' | 'fail' | null = null): string {
  // r=17 → circumference ≈ 106.8. The planned gap sits at the lower right, like the mark's.
  const dash = state === 'planned' ? 'stroke-dasharray="88 18.8" transform="rotate(62 20 20)"'
    : state === 'suggested' ? 'stroke-dasharray="2.6 4.07"' : '';
  const ring = state === 'skip' ? '' : `<circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" stroke-width="${state === 'bought' ? 2.2 : 1.6}" stroke-linecap="round" ${dash}/>`;
  return `<span class="ring ring-${state}${issue ? ' ring-' + issue : ''}" aria-hidden="true"><svg viewBox="0 0 40 40" width="40" height="40">${ring}</svg>${icon}</span>`;
}

/**
 * Product photo on a light tile, with the status ring as a small badge (the brand signature stays).
 * Falls back to the plain ring + icon if there is no photo or it fails to load.
 * Photos are the shop's own published image, hotlinked (never copied into the repo).
 */
export function thumbHtml(state: RingState, icon: string, issue: 'warn' | 'fail' | null, url: string | undefined, alt: string): string {
  const ok = !!url && /^https:\/\//.test(url);
  const img = ok ? `<img src="${url!.replace(/"/g, '%22')}" alt="${alt.replace(/"/g, '&quot;')}" width="56" height="56" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.parentElement.classList.add('noimg')">` : '';
  return `<span class="thumb${ok ? '' : ' noimg'}${issue ? ' thumb-' + issue : ''}">${img}<span class="thumb-ic">${icon}</span><span class="thumb-badge">${ringSvg(state, '', issue)}</span></span>`;
}

/** Brand price styling: tabular figures, whole dollars, a quiet currency sign. */
export const priceHtml = (n: number | null | undefined, cls = '') =>
  n === null || n === undefined || !Number.isFinite(n) ? `<span class="price none${cls ? ' ' + cls : ''}">–</span>`
    : `<span class="price${cls ? ' ' + cls : ''}"><span class="cur">$</span>${Math.round(n).toLocaleString('en-AU')}</span>`;

const ic = (body: string) => `<svg class="ic" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;

export const SLOT_ICON: Record<string, string> = {
  cpu: ic('<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>'),
  ram: ic('<rect x="2.5" y="7" width="19" height="8" rx="1.5"/><path d="M6 15v2.5M10 15v2.5M14 15v2.5M18 15v2.5M6 10h2.5M10.8 10h2.5M15.5 10H18"/>'),
  motherboard: ic('<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><rect x="7" y="7" width="5" height="5" rx="1"/><path d="M15 7v10M18 7v10M7 15.5h5"/>'),
  gpu: ic('<rect x="2.5" y="6" width="19" height="10" rx="1.5"/><circle cx="9" cy="11" r="3"/><circle cx="16" cy="11" r="2"/><path d="M5 16v2.5h8V16"/>'),
  psu: ic('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12.8 8.5L10 12.4h4L11.2 16"/>'),
  case: ic('<rect x="6" y="2.5" width="12" height="19" rx="2"/><circle cx="12" cy="14" r="3"/><path d="M9 6.5h6"/>'),
  cooler: ic('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="1.6"/><path d="M12 10.4C11 7 12.5 5.5 14.5 5.8M13.6 12.3c3.3.9 3.8 3 2.7 4.7M10.6 12.8c-2.5 2.4-4.6 1.8-5.4.1"/>'),
  ssd: ic('<rect x="2.5" y="8" width="19" height="8" rx="1.5"/><path d="M6 12h5"/><circle cx="17.5" cy="12" r="1"/>'),
  os: ic('<rect x="3.5" y="4.5" width="17" height="13" rx="1.5"/><path d="M8 20.5h8M12 17.5v3"/>'),
};

export const ICON = {
  gear: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  more: ic('<circle cx="5.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor"/>'),
  chevron: ic('<path d="M8 10l4 4 4-4"/>'),
  close: ic('<path d="M6 6l12 12M18 6L6 18"/>'),
  external: ic('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  refresh: ic('<path d="M20 11a8 8 0 0 0-14.7-4.3L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.7 4.3L20 15.5M20 20v-4.5h-4.5"/>'),
  pin: ic('<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>'),
  live: ic('<path d="M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>'),
  bolt: ic('<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>'),
  tag: ic('<path d="M3.5 12.3V4.5a1 1 0 0 1 1-1h7.8l8.2 8.2a1.4 1.4 0 0 1 0 2l-6 6a1.4 1.4 0 0 1-2 0z"/><circle cx="8" cy="8" r="1.3"/>'),
  plug: ic('<path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5V21"/>'),
  globe: ic('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  bulb: ic('<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>'),
  check: ic('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  sparkle: ic('<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9-1.9 5.1-1.9-5.1L5 10.5l5.1-1.9zM18.5 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>'),
  save: ic('<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>'),
  cube: ic('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  explode: ic('<rect x="8.5" y="8.5" width="7" height="7" rx="1.2"/><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  reset: ic('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9"/><path d="M4.5 4.5V9H9"/>'),
  light: ic('<circle cx="12" cy="12" r="3.2"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>'),
  right: ic('<path d="M10 7l5 5-5 5"/>'),
  guide: ic('<path d="M5 4.5h9.5a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h9.5"/>'),
};
