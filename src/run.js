// Runs every watch: fetch politely, extract, compare with the last snapshot, save.

import { fetchText, renderText, allowedByRobots, fetchSitemap, DEFAULT_UA, FetchError } from './fetch.js';
import { extractPage } from './extract.js';
import { comparePages, compareSitemaps } from './diff.js';
import { Store } from './store.js';
import { sleep, sevRank, maxSev, hostOf } from './util.js';

const SNAPSHOT_VERSION = 1;

// Bot walls return a 200 with a challenge page. Saving it would wipe the baseline.
const CHALLENGE = [
  /<title>\s*just a moment\.{0,3}\s*<\/title>/i,
  /attention required!\s*\|\s*cloudflare/i,
  /enable javascript and cookies to continue/i,
  /cf-browser-verification|cf_chl_opt|challenge-platform/i,
  /<title>\s*access denied\s*<\/title>/i,
  /px-captcha|perimeterx/i,
  /datadome/i,
  /are you a robot\??/i,
];

export function looksLikeChallenge(html) {
  const head = String(html).slice(0, 60000);
  return CHALLENGE.some((re) => re.test(head));
}

async function checkPage(watch, settings, prev) {
  const ua = settings.userAgent || DEFAULT_UA;
  const res = watch.render
    ? await renderText(watch.url, { userAgent: ua, waitFor: watch.waitFor })
    : await fetchText(watch.url, { userAgent: ua, timeout: settings.timeout });

  if (!res.ok) {
    const gone = res.status === 404 || res.status === 410;
    if (gone && prev && prev.status < 400) {
      return {
        severity: 'high',
        reasons: [`page returns HTTP ${res.status}: removed or moved`],
        changes: { status: { from: prev.status, to: res.status } },
        keepPrevious: true,
      };
    }
    const hint = res.status === 403 || res.status === 429 || res.status === 503
      ? ' The site may be blocking automated requests; try render: true or a different user_agent.'
      : '';
    throw new FetchError(`HTTP ${res.status}.${hint}`, { status: res.status, code: 'HTTP' });
  }
  if (!/html|xml|text\/plain/i.test(res.contentType) && res.contentType) {
    throw new FetchError(`expected an HTML page, got ${res.contentType}`, { code: 'NOT_HTML' });
  }
  if (looksLikeChallenge(res.body)) {
    throw new FetchError('got a bot check page instead of the real page. Try render: true, or watch a different URL.', { code: 'CHALLENGE' });
  }

  const page = extractPage(res.body, { selector: watch.selector, exclude: watch.exclude, ignore: watch.ignore });
  if (!page.lines.length) {
    throw new FetchError('the page has no readable text (it may be rendered by JavaScript). Try render: true.', { code: 'EMPTY' });
  }
  const snapshot = {
    v: SNAPSHOT_VERSION,
    kind: 'page',
    id: watch.id,
    name: watch.name,
    competitor: watch.competitor,
    url: watch.url,
    finalUrl: res.url,
    status: res.status,
    fetchedAt: new Date().toISOString(),
    ...page,
  };
  const result = comparePages(prev, snapshot);
  return { ...result, snapshot };
}

async function checkSitemap(watch, settings, prev) {
  const urls = await fetchSitemap(watch.url, {
    userAgent: settings.userAgent || DEFAULT_UA,
    timeout: settings.timeout,
  });
  if (!urls.length) throw new FetchError('sitemap has no URLs', { code: 'EMPTY' });
  const snapshot = {
    v: SNAPSHOT_VERSION,
    kind: 'sitemap',
    id: watch.id,
    name: watch.name,
    competitor: watch.competitor,
    url: watch.url,
    fetchedAt: new Date().toISOString(),
    count: urls.length,
    urls,
  };
  const result = compareSitemaps(prev, snapshot, { filter: watch.filter });
  return { ...result, snapshot };
}

/**
 * @param {{settings: object, watches: object[]}} config
 * @param {{only?: string[], save?: boolean, onProgress?: Function}} opts
 */
export async function runChecks(config, opts = {}) {
  const { settings } = config;
  const save = opts.save !== false;
  const store = new Store(opts.store || settings.store);
  const onProgress = opts.onProgress || (() => {});

  let watches = config.watches;
  if (opts.only?.length) {
    const wanted = opts.only.map((s) => s.toLowerCase());
    watches = watches.filter((w) => wanted.includes(w.id) || wanted.includes(w.name.toLowerCase()) || wanted.includes(w.competitor.toLowerCase()));
    if (!watches.length) throw new Error(`no watch matches: ${opts.only.join(', ')}`);
  }

  const lastHit = new Map();
  const results = [];
  const startedAt = new Date().toISOString();

  for (const watch of watches) {
    const host = hostOf(watch.url);
    const wait = (lastHit.get(host) || 0) + settings.delay - Date.now();
    if (wait > 0) await sleep(wait);

    const prev = store.load(watch.id);
    const base = { id: watch.id, name: watch.name, competitor: watch.competitor, url: watch.url, kind: watch.kind, tags: watch.tags };
    onProgress({ type: 'start', watch });

    try {
      if (settings.respectRobots && !(await allowedByRobots(watch.url, { userAgent: settings.userAgent || DEFAULT_UA }))) {
        throw new FetchError('robots.txt asks bots not to read this URL (set respect_robots: false to override at your own discretion)', { code: 'ROBOTS' });
      }
      const outcome = watch.kind === 'sitemap'
        ? await checkSitemap(watch, settings, prev)
        : await checkPage(watch, settings, prev);

      const result = {
        ...base,
        severity: outcome.severity,
        reasons: outcome.reasons,
        changes: outcome.changes,
        baseline: Boolean(outcome.baseline),
        previousAt: prev?.fetchedAt || null,
      };
      if (save && outcome.snapshot && !outcome.keepPrevious) store.save(watch.id, outcome.snapshot);
      if (save && sevRank(outcome.severity) > 0) {
        store.log({ at: new Date().toISOString(), id: watch.id, name: watch.name, competitor: watch.competitor, url: watch.url, severity: outcome.severity, reasons: outcome.reasons });
      }
      results.push(result);
      onProgress({ type: 'done', watch, result });
    } catch (err) {
      const result = { ...base, severity: 'none', error: err.message || String(err), errorCode: err.code || 'ERROR', reasons: [], changes: {} };
      results.push(result);
      onProgress({ type: 'error', watch, result });
    }
    lastHit.set(host, Date.now());
  }

  const changed = results.filter((r) => sevRank(r.severity) > 0);
  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    results,
    changed,
    errors: results.filter((r) => r.error),
    baselines: results.filter((r) => r.baseline),
    severity: changed.reduce((s, r) => maxSev(s, r.severity), 'none'),
    store,
  };
}
