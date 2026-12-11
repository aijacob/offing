// Polite fetching: honest user agent, timeouts, size caps, robots.txt.

import { VERSION, HOMEPAGE } from './util.js';

export const DEFAULT_UA = `offing/${VERSION} (+${HOMEPAGE})`;
const MAX_BYTES = 8 * 1024 * 1024;

export class FetchError extends Error {
  constructor(message, { status = 0, code = 'FETCH_FAILED' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readCapped(res) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  const type = res.headers.get('content-type') || '';
  const charset = /charset=([^;]+)/i.exec(type)?.[1]?.trim().toLowerCase();
  try {
    return new TextDecoder(charset && charset !== 'utf8' ? charset : 'utf-8').decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

export async function fetchText(url, { userAgent = DEFAULT_UA, timeout = 25000, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeout),
      headers: {
        'user-agent': userAgent,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        ...headers,
      },
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new FetchError(
      timedOut ? `timed out after ${Math.round(timeout / 1000)}s` : `network error: ${err?.cause?.code || err?.message || err}`,
      { code: timedOut ? 'TIMEOUT' : 'NETWORK' },
    );
  }
  const body = await readCapped(res);
  return { status: res.status, ok: res.ok, url: res.url || url, body, contentType: res.headers.get('content-type') || '' };
}

// Optional: render JavaScript-heavy pages when Playwright is installed.
export async function renderText(url, { userAgent = DEFAULT_UA, timeout = 45000, waitFor } = {}) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new FetchError(
      'render: true needs Playwright. Run "npm i -D playwright && npx playwright install chromium", or remove render for this watch.',
      { code: 'NO_PLAYWRIGHT' },
    );
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ userAgent });
    const res = await page.goto(url, { waitUntil: 'networkidle', timeout });
    if (waitFor) await page.waitForSelector(waitFor, { timeout: 15000 }).catch(() => {});
    const body = await page.content();
    const status = res?.status() ?? 200;
    return { status, ok: status < 400, url: page.url(), body, contentType: 'text/html' };
  } finally {
    await browser.close();
  }
}

// ---------- robots.txt ----------

const robotsCache = new Map();

export function parseRobots(txt) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const rawLine of String(txt).split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!current) continue;
      if (key === 'allow' || key === 'disallow') current.rules.push({ allow: key === 'allow', path: value });
    }
  }
  return groups;
}

function ruleMatches(pattern, path) {
  if (!pattern) return false;
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(`^${body.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}${anchored ? '$' : ''}`);
  return re.test(path);
}

export function robotsAllows(groups, agent, path) {
  const name = agent.toLowerCase();
  let group = groups.find((g) => g.agents.some((a) => a !== '*' && name.includes(a)));
  if (!group) group = groups.find((g) => g.agents.includes('*'));
  if (!group) return true;
  let best = null;
  for (const r of group.rules) {
    if (r.path === '' && !r.allow) continue; // "Disallow:" with no path allows everything
    if (ruleMatches(r.path, path)) {
      if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
    }
  }
  return best ? best.allow : true;
}

export async function allowedByRobots(url, opts = {}) {
  let u;
  try { u = new URL(url); } catch { return true; }
  const key = u.origin;
  if (!robotsCache.has(key)) {
    const p = fetchText(`${u.origin}/robots.txt`, { ...opts, timeout: 10000 })
      .then((r) => (r.ok ? parseRobots(r.body) : []))
      .catch(() => []);
    robotsCache.set(key, p);
  }
  const groups = await robotsCache.get(key);
  return robotsAllows(groups, 'offing', u.pathname + u.search);
}

// ---------- sitemaps ----------

export function parseSitemap(xml) {
  const locs = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml))) locs.push(m[1].replace(/&amp;/g, '&').trim());
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  return { isIndex, locs };
}

export async function fetchSitemap(url, { maxSitemaps = 25, maxUrls = 50000, ...opts } = {}) {
  const queue = [url];
  const seen = new Set();
  const urls = new Set();
  let fetched = 0;
  while (queue.length && fetched < maxSitemaps && urls.size < maxUrls) {
    const next = queue.shift();
    if (seen.has(next)) continue;
    seen.add(next);
    const res = await fetchText(next, opts);
    fetched++;
    if (!res.ok) {
      if (fetched === 1) throw new FetchError(`sitemap returned HTTP ${res.status}`, { status: res.status, code: 'HTTP' });
      continue;
    }
    const { isIndex, locs } = parseSitemap(res.body);
    if (isIndex) queue.push(...locs);
    else for (const l of locs) { if (urls.size >= maxUrls) break; urls.add(l); }
  }
  return [...urls].sort();
}
