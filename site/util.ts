export const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export const money = (n: number): string =>
  n.toLocaleString('en-AU', { style: 'currency', currency: 'AUD',
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });

export const safeUrl = (u: string): string => (/^https?:\/\//i.test(u) ? u : '#');

export function hoursAgo(iso: string, now = new Date()): number {
  return (now.getTime() - new Date(iso).getTime()) / 3600e3;
}

export function ago(iso: string, now = new Date()): string {
  const h = hoursAgo(iso, now);
  if (!Number.isFinite(h)) return 'at an unknown time';
  if (h < 1) return 'less than an hour ago';
  if (h < 48) { const n = Math.round(h); return `${n} hour${n === 1 ? '' : 's'} ago`; }
  const d = Math.round(h / 24);
  return `${d} days ago`;
}

export function dateLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}

export const todayISO = (): string => new Date().toISOString().slice(0, 10);

/** UTF-8 safe base64 (btoa alone throws on non-Latin1). */
export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function guessRepo(): { owner: string; repo: string } {
  const host = location.hostname;
  if (host.endsWith('.github.io')) {
    return { owner: host.split('.')[0] ?? '', repo: location.pathname.split('/')[1] ?? '' };
  }
  return { owner: '', repo: '' };
}

// ---------- GitHub (the token is only ever sent to api.github.com) ----------
const API = 'https://api.github.com';
const headers = (token: string) => ({
  Accept: 'application/vnd.github+json',
  Authorization: `Bearer ${token}`,
  'X-GitHub-Api-Version': '2022-11-28',
});

async function gh(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(API + path, { ...init, headers: { ...headers(token), ...(init.headers ?? {}) } });
  if (!res.ok) {
    let detail = '';
    try { detail = ((await res.json()) as { message?: string }).message ?? ''; } catch { /* ignore */ }
    const hint = res.status === 401 ? ' (token rejected: check it has not expired)'
      : res.status === 403 || res.status === 404 ? ' (check the owner/repo and that the token has Contents and Actions write access to this repository)' : '';
    throw new Error(`GitHub said ${res.status}${detail ? ': ' + detail : ''}${hint}`);
  }
  return res;
}

export async function saveFileToGitHub(token: string, owner: string, repo: string, path: string, content: string, message: string): Promise<void> {
  const url = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}`;
  const cur = (await (await gh(token, url)).json()) as { sha: string };
  await gh(token, url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, content: toBase64(content), sha: cur.sha }),
  });
}

export async function dispatchWorkflow(token: string, owner: string, repo: string, workflow: string): Promise<void> {
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const info = (await (await gh(token, base)).json()) as { default_branch: string };
  await gh(token, `${base}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: info.default_branch }),
  });
}
