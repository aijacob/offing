import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { parseYaml } from './yaml.js';
import { slugify, toRegexList, hostOf, SEVERITY } from './util.js';
import { compileSelector } from './html.js';

export const CONFIG_NAMES = ['offing.yml', 'offing.yaml', '.offing.yml', 'offing.json'];

export class ConfigError extends Error {}

export function findConfig(cwd = process.cwd()) {
  for (const n of CONFIG_NAMES) {
    const p = resolve(cwd, n);
    if (existsSync(p)) return p;
  }
  return null;
}

export function loadConfig(path) {
  const file = path ? resolve(path) : findConfig();
  if (!file || !existsSync(file)) {
    throw new ConfigError(path ? `config not found: ${path}` : 'no offing.yml found. Run "offing init" to create one.');
  }
  const text = readFileSync(file, 'utf8');
  let raw;
  try {
    raw = extname(file) === '.json' ? JSON.parse(text) : parseYaml(text);
  } catch (err) {
    throw new ConfigError(err.message);
  }
  return { file, ...normalizeConfig(raw) };
}

function bool(v, d) { return v === undefined || v === null ? d : Boolean(v); }

export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('config must be a map with a "watches" list');
  const s = raw.settings || {};
  const settings = {
    respectRobots: bool(s.respect_robots, true),
    userAgent: s.user_agent || null,
    delay: Number.isFinite(s.delay) ? s.delay : 1500,
    timeout: (Number.isFinite(s.timeout) ? s.timeout : 25) * 1000,
    notifyOn: s.notify_on || 'medium',
    store: s.store || '.offing',
    maxCopyLines: Number.isFinite(s.max_copy_lines) ? s.max_copy_lines : 12,
  };
  if (!SEVERITY.includes(settings.notifyOn) || settings.notifyOn === 'none') {
    throw new ConfigError(`settings.notify_on must be low, medium or high (got "${settings.notifyOn}")`);
  }

  const a = raw.ai || {};
  const ai = {
    enabled: a.enabled === undefined ? 'auto' : a.enabled,
    provider: (a.provider || 'anthropic').toLowerCase(),
    model: a.model || null,
    context: a.context || '',
    maxTokens: a.max_tokens || 1200,
  };
  if (!['anthropic', 'openai'].includes(ai.provider)) throw new ConfigError(`ai.provider must be "anthropic" or "openai" (got "${ai.provider}")`);

  if (!Array.isArray(raw.watches) || !raw.watches.length) throw new ConfigError('config needs a "watches" list with at least one entry');

  const names = new Set();
  const watches = raw.watches.map((w, i) => {
    if (!w || typeof w !== 'object') throw new ConfigError(`watches[${i}] must be a map`);
    const kind = w.sitemap ? 'sitemap' : 'page';
    const url = w.sitemap || w.url;
    if (!url) throw new ConfigError(`watches[${i}] needs a "url" (or "sitemap")`);
    let parsed;
    try { parsed = new URL(url); } catch { throw new ConfigError(`watches[${i}] has an invalid URL: ${url}`); }
    if (!/^https?:$/.test(parsed.protocol)) throw new ConfigError(`watches[${i}] must use http or https: ${url}`);

    const name = w.name || `${hostOf(url)}${parsed.pathname === '/' ? '' : parsed.pathname}`;
    let id = slugify(w.id || name);
    while (names.has(id)) id = `${id}-${i}`;
    names.add(id);

    for (const field of ['selector', 'exclude']) {
      const v = w[field];
      if (!v) continue;
      try { compileSelector([].concat(v).join(', ')); } catch (err) {
        throw new ConfigError(`watches[${i}] (${name}) ${field}: ${err.message}`);
      }
    }

    let ignore;
    let filter;
    try {
      ignore = toRegexList(w.ignore);
      filter = toRegexList(w.filter);
    } catch (err) {
      throw new ConfigError(`watches[${i}] (${name}) has an invalid pattern: ${err.message}`);
    }

    return {
      id,
      name,
      kind,
      url,
      competitor: w.competitor || hostOf(url).replace(/^www\./, ''),
      selector: w.selector || null,
      exclude: w.exclude || null,
      ignore,
      filter: filter.length ? filter : null,
      render: Boolean(w.render),
      waitFor: w.wait_for || null,
      tags: [].concat(w.tags || []),
    };
  });

  return { settings, ai, watches };
}

export const STARTER_CONFIG = `# offing: see what your competitors change, before your customers do.
# Docs: https://github.com/aijacob/offing

settings:
  respect_robots: true     # skip pages a site asks bots not to read
  notify_on: medium        # low | medium | high
  delay: 1500              # ms between requests to the same site

ai:
  # Uses ANTHROPIC_API_KEY (or OPENAI_API_KEY with provider: openai) when set.
  provider: anthropic
  context: "We are a <what you sell> for <who>. Our main rivals are <names>."

watches:
  # A pricing page: price, plan and offer changes are flagged as high.
  - name: Acme pricing
    competitor: Acme
    url: https://example.com/pricing
    selector: main          # optional: only watch this part of the page
    exclude: [".testimonials", ".logo-wall"]

  # A homepage: headline, CTA and positioning changes.
  - name: Acme homepage
    competitor: Acme
    url: https://example.com/

  # A sitemap: every new landing page, blog post or product they publish.
  - name: Acme new pages
    competitor: Acme
    sitemap: https://example.com/sitemap.xml
    filter: ["/blog/", "/solutions/", "/lp/"]
`;

export const STARTER_WORKFLOW = `name: offing

on:
  schedule:
    - cron: "17 5 * * *"   # every day at 05:17 UTC
  workflow_dispatch:

permissions:
  contents: write   # commit snapshots so history lives in git
  issues: write     # open an issue when something changes

concurrency:
  group: offing
  cancel-in-progress: false

jobs:
  watch:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: aijacob/offing@v1.0.0
        with:
          anthropic-api-key: \${{ secrets.ANTHROPIC_API_KEY }}   # optional, adds an AI briefing
          slack-webhook: \${{ secrets.OFFING_SLACK_WEBHOOK }}     # optional
`;
