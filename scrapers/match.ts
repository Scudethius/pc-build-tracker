import type { Part } from '../src/types';

/** lowercase, hyphens/underscores -> spaces, collapse whitespace. */
export function normalize(s: string): string {
  return s.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}
const squash = (s: string) => normalize(s).replace(/ /g, '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A required word is present as normalised text OR with all spaces removed ("9060XT" ~ "9060 xt"). */
export function hasWord(title: string, word: string): boolean {
  const nt = normalize(title), nw = normalize(word);
  if (!nw) return true;
  return nt.includes(nw) || squash(title).includes(squash(word));
}

/**
 * A forbidden word is present. Short tokens (<=3 chars, or written with a trailing space such as "8g ")
 * need word boundaries so "xt" does not hit "next"; spaceless matching only for tokens that contain a
 * space or are >=4 chars ("9070 xt" ~ "9070xt").
 */
export function hasForbidden(title: string, word: string): boolean {
  const nt = normalize(title), nw = normalize(word);
  if (!nw) return false;
  if (nw.length <= 3 || /\s$/.test(word)) return new RegExp(`(^|[^a-z0-9])${esc(nw)}([^a-z0-9]|$)`).test(nt);
  if (nt.includes(nw)) return true;
  return (nw.includes(' ') || nw.length >= 4) && squash(title).includes(squash(word));
}

export function matchesPart(title: string, part: Pick<Part, 'mustMatch' | 'mustNotMatch'>): boolean {
  return part.mustMatch.every(w => hasWord(title, w)) && !(part.mustNotMatch ?? []).some(w => hasForbidden(title, w));
}
