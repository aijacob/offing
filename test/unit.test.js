import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseYaml } from '../src/yaml.js';
import { parse, querySelectorAll, inlineText, decodeEntities } from '../src/html.js';
import { extractPage, findPrices } from '../src/extract.js';
import { comparePages, compareSitemaps, diffLines } from '../src/diff.js';
import { parseRobots, robotsAllows, parseSitemap } from '../src/fetch.js';
import { normalizeConfig } from '../src/config.js';
import { normalizeLine } from '../src/util.js';
import { looksLikeChallenge } from '../src/run.js';
import { toMarkdown } from '../src/report.js';
import { buildPrompt } from '../src/ai.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('yaml: nested maps, lists of maps, inline lists, comments, quotes', () => {
  const y = parseYaml(`
# comment
settings:
  respect_robots: true   # trailing comment
  delay: 1500
  notify_on: "high"
ai:
  context: "We sell #1 rated tools: fast, simple"
watches:
  - name: Acme pricing
    url: https://acme.com/pricing
    exclude: [".a", '.b']
    filter:
      - /blog/
      - "/lp/"
  - sitemap: https://acme.com/sitemap.xml
`);
  assert.equal(y.settings.respect_robots, true);
  assert.equal(y.settings.delay, 1500);
  assert.equal(y.settings.notify_on, 'high');
  assert.equal(y.ai.context, 'We sell #1 rated tools: fast, simple');
  assert.equal(y.watches.length, 2);
  assert.deepEqual(y.watches[0].exclude, ['.a', '.b']);
  assert.deepEqual(y.watches[0].filter, ['/blog/', '/lp/']);
  assert.equal(y.watches[1].sitemap, 'https://acme.com/sitemap.xml');
});

test('yaml: clear errors', () => {
  assert.throws(() => parseYaml('a: |\n  text'), /block scalars/);
  assert.throws(() => parseYaml('a: "open'), /unterminated/);
  assert.throws(() => parseYaml('a: 1\n    b: 2'), /indentation/);
});

test('html: tolerant parsing and selectors', () => {
  const root = parse('<div id="x" class="a b"><p>One<p>Two <b>bold</b><ul><li>i1<li>i2</ul></div><span data-k="v">S</span>');
  assert.equal(querySelectorAll(root, 'p').length, 2);
  assert.equal(querySelectorAll(root, 'li').length, 2);
  assert.equal(querySelectorAll(root, '#x.a.b').length, 1);
  assert.equal(querySelectorAll(root, 'div li').length, 2);
  assert.equal(querySelectorAll(root, '[data-k=v]').length, 1);
  assert.equal(querySelectorAll(root, '[data-k^=v], #x').length, 2);
  assert.equal(inlineText(querySelectorAll(root, 'p')[1]), 'Two bold');
  assert.equal(decodeEntities('A &amp; B &#8364; &#x41; &nbsp;'), 'A & B € A  ');
});

test('html: scripts are not parsed as markup', () => {
  const root = parse('<script>if (a < b) { document.write("<div>no</div>") }</script><div>yes</div>');
  assert.equal(querySelectorAll(root, 'div').length, 1);
});

test('prices: many formats', () => {
  const p = findPrices([
    'Pro $49 / month', 'AED 1,299 per year', '1,299 AED', '€19.99/mo', 'Rs. 499', '₹2,999', 'Save 20%', 'Only 9.99 USD per user',
  ]).map((x) => x.price);
  for (const expected of ['$49 / month', 'AED 1,299 per year', '1,299 AED', '€19.99/mo', 'Rs. 499', '₹2,999', '9.99 USD per user']) {
    assert.ok(p.includes(expected), `missing ${expected} in ${JSON.stringify(p)}`);
  }
  assert.ok(!p.some((x) => x.includes('20%')));
});

test('normalize: strips dates, times and copyright years', () => {
  assert.equal(normalizeLine('Updated 10:32 AM on Dec 10, 2026'), 'Updated on');
  assert.equal(normalizeLine('© 2025-2026 Acme Inc.'), 'Acme Inc.');
  assert.equal(normalizeLine('Published 2026-12-11T10:00:00Z by Sam'), 'Published by Sam');
});

test('extract: signals from a pricing page, cookie banners excluded', () => {
  const p = extractPage(fx('pricing-v1.html'));
  assert.equal(p.title, 'Pricing | Acme Analytics');
  assert.deepEqual(p.h1, ['Analytics that pays for itself']);
  assert.ok(p.ctas.includes('Book a demo'));
  assert.ok(p.ctas.includes('Start free trial'));
  assert.ok(p.ctas.includes('Contact sales'));
  assert.ok(!p.ctas.includes('Accept'), 'cookie banner button should be excluded');
  assert.deepEqual(p.prices.map((x) => x.price), ['$29 / month', '$49 / month']);
  assert.ok(p.pixels.includes('Meta Pixel'));
  assert.ok(p.pixels.includes('Google Analytics 4'));
  assert.ok(p.stack.includes('WordPress'));
  assert.ok(!p.lines.some((l) => /cookies/i.test(l)));
  assert.ok(!p.lines.some((l) => /screen reader junk/.test(l)));
});

test('extract: selector scoping', () => {
  const p = extractPage(fx('pricing-v1.html'), { selector: '.plans' });
  assert.ok(!p.lines.some((l) => l.includes('Loved by')));
  assert.ok(p.lines.some((l) => l.includes('Unlimited dashboards')));
  assert.throws(() => extractPage(fx('pricing-v1.html'), { selector: '.nope' }), /matched nothing/);
});

test('compare: the same page twice is not a change, even with new dates', () => {
  const a = extractPage(fx('pricing-v1.html'));
  const html2 = fx('pricing-v1.html').replace('Dec 10, 2026', 'Dec 12, 2026').replace('10:32 AM', '4:15 PM');
  const b = extractPage(html2);
  const r = comparePages({ ...a, status: 200 }, { ...b, status: 200 });
  assert.equal(r.severity, 'none');
});

test('compare: pricing page changes are classified', () => {
  const a = { ...extractPage(fx('pricing-v1.html')), status: 200 };
  const b = { ...extractPage(fx('pricing-v2.html')), status: 200 };
  const r = comparePages(a, b);
  assert.equal(r.severity, 'high');
  assert.deepEqual(r.changes.prices.changed.map((x) => [x.from, x.to]), [['$49 / month', '$59 / month']]);
  assert.ok(r.changes.offers.added.some((l) => /40% off/.test(l)));
  assert.deepEqual(r.changes.h1.added, ['Analytics with an AI analyst built in']);
  assert.ok(r.changes.ctas.added.includes('Try Pro free for 14 days'));
  assert.deepEqual(r.changes.pixels.added, ['TikTok Pixel']);
  assert.ok(r.changes.description);
  assert.ok(r.changes.copy.added.includes('AI analyst'));
});

test('compare: first run is a baseline', () => {
  const r = comparePages(null, extractPage(fx('pricing-v1.html')));
  assert.equal(r.baseline, true);
  assert.equal(r.severity, 'none');
});

test('diffLines: minimal edits', () => {
  const d = diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']);
  assert.deepEqual(d.removed, ['b']);
  assert.deepEqual(d.added, ['x', 'e']);
  assert.equal(d.hunks.length, 2);
});

test('sitemaps: parse index and compare with filter', () => {
  const { isIndex, locs } = parseSitemap('<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>');
  assert.equal(isIndex, true);
  assert.deepEqual(locs, ['https://a.com/s1.xml']);
  const r = compareSitemaps(
    { urls: ['https://a.com/blog/1', 'https://a.com/about'] },
    { urls: ['https://a.com/blog/1', 'https://a.com/blog/2', 'https://a.com/careers/x', 'https://a.com/about'] },
    { filter: [/\/blog\//g] },
  );
  assert.deepEqual(r.changes.urls.added, ['https://a.com/blog/2']);
  assert.equal(r.severity, 'medium');
});

test('robots: groups, longest match, allow overrides', () => {
  const g = parseRobots(`
User-agent: Googlebot
Disallow: /

User-agent: *
User-agent: offing
Disallow: /private
Allow: /private/pricing
Disallow: /*.pdf$
Disallow:
`);
  assert.equal(robotsAllows(g, 'offing', '/pricing'), true);
  assert.equal(robotsAllows(g, 'offing', '/private/x'), false);
  assert.equal(robotsAllows(g, 'offing', '/private/pricing'), true);
  assert.equal(robotsAllows(g, 'offing', '/doc.pdf'), false);
  assert.equal(robotsAllows(g, 'googlebot', '/pricing'), false);
});

test('config: validation and defaults', () => {
  const cfg = normalizeConfig({ watches: [{ url: 'https://www.acme.com/pricing' }, { name: 'Blog', sitemap: 'https://acme.com/sitemap.xml', filter: ['/blog/'] }] });
  assert.equal(cfg.watches[0].competitor, 'acme.com');
  assert.equal(cfg.watches[0].name, 'www.acme.com/pricing');
  assert.equal(cfg.watches[1].kind, 'sitemap');
  assert.ok(cfg.watches[1].filter[0] instanceof RegExp);
  assert.equal(cfg.settings.respectRobots, true);
  assert.throws(() => normalizeConfig({ watches: [] }), /at least one/);
  assert.throws(() => normalizeConfig({ watches: [{ url: 'ftp://x.com' }] }), /http or https/);
  assert.throws(() => normalizeConfig({ watches: [{ url: 'https://x.com', selector: 'div > p' }] }), /Unsupported selector/);
  assert.throws(() => normalizeConfig({ settings: { notify_on: 'loud' }, watches: [{ url: 'https://x.com' }] }), /notify_on/);
});

test('challenge pages are detected', () => {
  assert.ok(looksLikeChallenge('<html><head><title>Just a moment...</title></head></html>'));
  assert.ok(!looksLikeChallenge(fx('pricing-v1.html')));
});

test('report: markdown has no em dashes and shows the price table', () => {
  const a = { ...extractPage(fx('pricing-v1.html')), status: 200 };
  const b = { ...extractPage(fx('pricing-v2.html')), status: 200 };
  const r = { id: 'acme', name: 'Acme pricing', competitor: 'Acme', url: 'https://acme.com/pricing', ...comparePages(a, b) };
  const run = { results: [r], changed: [r], errors: [], baselines: [], finishedAt: '2026-12-11T05:00:00Z' };
  const md = toMarkdown(run);
  assert.ok(md.includes('| $49 / month | $59 / month |'));
  assert.ok(md.includes('## Acme'));
  assert.ok(!md.includes('—'), 'no em dashes');
  const prompt = buildPrompt(run, { context: 'We sell analytics.' });
  assert.ok(prompt.includes('<changes>') && prompt.includes('We sell analytics.'));
});
