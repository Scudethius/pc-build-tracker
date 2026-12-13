// Polite HTTP client: honest UA, robots.txt (once per host per run), per-host serial
// requests with a random delay, 20 s timeout, max 1 retry (never on 401/403/429).
// A block (401/403/429 or a bot-challenge page) is NEVER worked around: the host is
// marked blocked for the rest of the run and callers record the source as failed.

export const USER_AGENT = 'Mozilla/5.0 (compatible; personal-pc-price-tracker/1.0)';
const UA_TOKEN = 'personal-pc-price-tracker';

export class BlockedError extends Error {
  constructor(public host: string, detail: string) { super(`blocked by ${host}: ${detail}`); }
}
export class RobotsDisallowedError extends Error {
  constructor(public url: string) { super(`robots.txt disallows ${url}`); }
}

// ---------- robots.txt ----------
interface Rule { allow: boolean; re: RegExp; len: number }
export type Robots = Rule[];

export function parseRobots(text: string): Robots {
  const groups: { agents: string[]; rules: { allow: boolean; pat: string }[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(); const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      if (cur && val !== '') cur.rules.push({ allow: key === 'allow', pat: val });
    } else lastWasAgent = false;
  }
  const specific = groups.filter(g => g.agents.some(a => a !== '*' && UA_TOKEN.includes(a)));
  const chosen = specific.length ? specific : groups.filter(g => g.agents.includes('*'));
  return chosen.flatMap(g => g.rules).map(({ allow, pat }) => {
    const anchored = pat.endsWith('$');
    const body = (anchored ? pat.slice(0, -1) : pat).split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return { allow, re: new RegExp('^' + body + (anchored ? '$' : '')), len: pat.length };
  });
}

export function robotsAllows(rules: Robots, pathAndQuery: string): boolean {
  let best: Rule | null = null;
  for (const r of rules) {
    if (!r.re.test(pathAndQuery)) continue;
    if (!best || r.len > best.len || (r.len === best.len && r.allow)) best = r;
  }
  return !best || best.allow;
}

// ---------- client ----------
export interface ClientOptions {
  fetchImpl?: typeof fetch;
  /** ms to wait between requests to one host. Default random 1500-3000. */
  delayMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Previously fetched robots.txt bodies (persisted between runs) so we do not re-request them every run. */
  robotsCache?: Record<string, { at: string; text: string }>;
  /** How long a cached robots.txt is trusted. Default 24 h. */
  robotsTtlMs?: number;
}

export interface Conditional { etag?: string; lastModified?: string }
export interface ConditionalResult extends Conditional { status: 200 | 304; body: string }

const CHALLENGE_RE = /captcha|cf-chl|cf-challenge|just a moment\.\.\.|attention required|verify you are (a )?human|are you a robot|access denied/i;

export class PoliteClient {
  private lastAt = new Map<string, number>();
  private robots = new Map<string, Robots>();
  private blocked = new Map<string, string>();
  private fetchImpl: typeof fetch;
  private delayMs: () => number;
  private sleep: (ms: number) => Promise<void>;
  private timeoutMs: number;
  /** One in-flight request per host: different hosts run concurrently, one host never does. */
  private chains = new Map<string, Promise<unknown>>();
  private robotsIn: Record<string, { at: string; text: string }>;
  private robotsTtlMs: number;
  /** robots.txt bodies seen/used this run, for the caller to persist. */
  robotsOut: Record<string, { at: string; text: string }> = {};
  requests = 0;
  requestsByHost: Record<string, number> = {};

  constructor(o: ClientOptions = {}) {
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.delayMs = o.delayMs ?? (() => 1500 + Math.random() * 1500);
    this.sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
    this.timeoutMs = o.timeoutMs ?? 20_000;
    this.robotsIn = o.robotsCache ?? {};
    this.robotsTtlMs = o.robotsTtlMs ?? 24 * 3600e3;
  }

  isBlocked(host: string) { return this.blocked.has(host); }

  private raw(url: string, accept: string, extra: Record<string, string>): Promise<{ status: number; body: string; headers: Headers }> {
    const host = new URL(url).host;
    const job = (this.chains.get(host) ?? Promise.resolve()).catch(() => {}).then(() => this.rawNow(url, host, accept, extra));
    this.chains.set(host, job);
    return job;
  }

  private async rawNow(url: string, host: string, accept: string, extra: Record<string, string>) {
    const wait = (this.lastAt.get(host) ?? 0) + this.delayMs() - Date.now();
    if (wait > 0) await this.sleep(wait);
    this.lastAt.set(host, Date.now());
    this.requests++;
    this.requestsByHost[host] = (this.requestsByHost[host] ?? 0) + 1;
    const res = await this.fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Language': 'en-AU,en;q=0.8', ...extra },
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'follow',
    });
    return { status: res.status, body: await res.text(), headers: res.headers };
  }

  private async request(url: string, accept: string, extra: Record<string, string> = {}, attempt = 0): Promise<{ status: number; body: string; headers: Headers }> {
    const host = new URL(url).host;
    if (this.blocked.has(host)) throw new BlockedError(host, this.blocked.get(host)!);
    let r: { status: number; body: string; headers: Headers };
    try { r = await this.raw(url, accept, extra); }
    catch (e) {
      if (attempt < 1) return this.request(url, accept, extra, attempt + 1);
      throw e;
    }
    if ([401, 403, 429].includes(r.status)) {
      this.blocked.set(host, `HTTP ${r.status}`);
      throw new BlockedError(host, `HTTP ${r.status}`);
    }
    if (r.status >= 500 && attempt < 1) return this.request(url, accept, extra, attempt + 1);
    if (r.status < 400 && r.body.length < 30_000 && CHALLENGE_RE.test(r.body)) {
      this.blocked.set(host, 'bot challenge page');
      throw new BlockedError(host, 'bot challenge page');
    }
    return r;
  }

  private async robotsFor(origin: string): Promise<Robots> {
    const have = this.robots.get(origin);
    if (have) return have;
    const cached = this.robotsIn[origin];
    if (cached && Date.now() - new Date(cached.at).getTime() < this.robotsTtlMs && Date.now() >= new Date(cached.at).getTime()) {
      const rules = parseRobots(cached.text);
      this.robots.set(origin, rules);
      this.robotsOut[origin] = cached;
      return rules;
    }
    const r = await this.request(origin + '/robots.txt', 'text/plain');
    let rules: Robots;
    if (r.status === 404 || r.status === 410) { rules = []; this.robotsOut[origin] = { at: new Date().toISOString(), text: '' }; }
    else if (r.status >= 400) throw new Error(`robots.txt HTTP ${r.status} for ${origin}`);
    else { rules = parseRobots(r.body); this.robotsOut[origin] = { at: new Date().toISOString(), text: r.body }; }
    this.robots.set(origin, rules);
    return rules;
  }

  /** GET text after checking robots.txt. Throws on non-2xx. */
  async get(url: string, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5'): Promise<string> {
    const u = new URL(url);
    const rules = await this.robotsFor(u.origin);
    if (!robotsAllows(rules, u.pathname + u.search)) throw new RobotsDisallowedError(url);
    const r = await this.request(url, accept);
    if (r.status >= 400) throw new Error(`HTTP ${r.status} for ${url}`);
    return r.body;
  }

  /**
   * Conditional GET (If-None-Match / If-Modified-Since). 304 => { status: 304, body: '' } and the caller keeps
   * what it already has. Same robots/block rules as get().
   */
  async getConditional(url: string, cond: Conditional, accept = 'application/rss+xml,application/xml;q=0.9,*/*;q=0.5'): Promise<ConditionalResult> {
    const u = new URL(url);
    const rules = await this.robotsFor(u.origin);
    if (!robotsAllows(rules, u.pathname + u.search)) throw new RobotsDisallowedError(url);
    const extra: Record<string, string> = {};
    if (cond.etag) extra['If-None-Match'] = cond.etag;
    if (cond.lastModified) extra['If-Modified-Since'] = cond.lastModified;
    const r = await this.request(url, accept, extra);
    if (r.status === 304) return { status: 304, body: '', etag: cond.etag, lastModified: cond.lastModified };
    if (r.status >= 400) throw new Error(`HTTP ${r.status} for ${url}`);
    return { status: 200, body: r.body, etag: r.headers.get('etag') ?? undefined, lastModified: r.headers.get('last-modified') ?? undefined };
  }
}
