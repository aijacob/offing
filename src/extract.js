// Turns a page into a snapshot: clean text lines plus the marketing signals
// that matter when a competitor changes something.

import {
  parse, querySelectorAll, compileSelector, textContent, inlineText, elements, classList,
  matches as matchSel, decodeEntities,
} from './html.js';
import { normalizeLine, sha1, uniq } from './util.js';

// Cookie banners, consent walls and hidden chrome produce noise, not signal.
export const DEFAULT_EXCLUDE = [
  '#onetrust-consent-sdk', '#onetrust-banner-sdk', '#CybotCookiebotDialog', '#cookiebanner',
  '#cookie-banner', '#cookie-notice', '#cookie-law-info-bar', '.cc-window', '.cookie-banner',
  '.cookie-notice', '.cky-consent-container', '#hs-eu-cookie-confirmation', '#usercentrics-root',
  '[aria-hidden=true]', '[role=dialog]', '.skip-link', '[role=tooltip]',
];

// ---------- prices ----------

// Symbols can touch a word ("Plus$10" after inline tags are joined); letter codes cannot.
const SYMBOL_CUR = String.raw`(?:\$|€|£|¥|₹|₩|₺|₦|₱|₫|฿|﷼)`;
const CODE_CUR = String.raw`(?:US\$|A\$|C\$|S\$|HK\$|NZ\$|R\$|AED|USD|EUR|GBP|INR|SAR|QAR|KWD|BHD|OMR|EGP|JPY|CNY|AUD|CAD|SGD|CHF|ZAR|PKR|Dhs?\.?|Rs\.?|د\.إ)`;
const AMOUNT = String.raw`\d{1,3}(?:[,  ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const PERIOD = String.raw`(?:\s*(?:\/|per\s*|a\s+)\s*(?:mo(?:nth)?|yr|year|annum|week|wk|day|user|seat|member|license|month\s*\/\s*user)\b)?`;
const PRICE_RE = new RegExp(
  String.raw`(?:(?<![\p{L}\d])${CODE_CUR}\s?(?:${AMOUNT})|${SYMBOL_CUR}\s?(?:${AMOUNT})|(?<![\p{L}\d.,])(?:${AMOUNT})\s?(?:${SYMBOL_CUR}|${CODE_CUR}(?![\p{L}])))${PERIOD}`,
  'giu',
);

export function findPrices(lines) {
  const out = [];
  lines.forEach((line, idx) => {
    const matches = line.match(PRICE_RE);
    if (!matches) return;
    // A price on its own line ("$49 / month") needs its label, usually the plan name above it.
    let context = line;
    const bare = line.replace(PRICE_RE, '').replace(/[^\p{L}]/gu, '').length < 4;
    if (bare) {
      for (let k = idx - 1; k >= Math.max(0, idx - 3); k--) {
        const prev = lines[k];
        if (prev && !PRICE_RE.test(prev) && prev.length <= 80) { context = `${prev} · ${line}`; break; }
        PRICE_RE.lastIndex = 0;
      }
      PRICE_RE.lastIndex = 0;
    }
    for (const raw of matches) {
      const price = raw.replace(/\s+/g, ' ').replace(/(\d)(per\b)/i, '$1 $2').replace(/\u00a0|\u202f/g, ' ').trim();
      if (!/\d/.test(price)) continue;
      out.push({ price, context: context.length > 140 ? `${context.slice(0, 137)}...` : context });
    }
  });
  // Keep order, drop exact duplicates.
  const seen = new Set();
  return out.filter((p) => {
    const k = `${p.price}|${p.context}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------- offers ----------

const OFFER_RE = /(\b\d{1,2}\s?%\s?off\b|\bsave\s+(?:up\s+to\s+)?\d|\bfree\s+(?:trial|shipping|delivery|month|plan|forever)\b|\blimited[-\s]time\b|\bpromo(?:tion)?\s*code\b|\bcoupon\b|\bdiscount\b|\bsale\b|\bblack\s+friday\b|\bcyber\s+monday\b|\bbogo\b|\bbuy\s+one\b|\bends\s+(?:soon|today|tonight)\b|\bnew\s*:|\bnow\s+available\b|\blaunch(?:ed|ing)?\b|\bintroducing\b)/i;

export function findOffers(lines) {
  return uniq(lines.filter((l) => l.length <= 220 && OFFER_RE.test(l)));
}

// ---------- tracking and stack ----------

export const PIXELS = [
  ['Meta Pixel', /connect\.facebook\.net\/[^"']*fbevents\.js|fbq\(\s*['"]init/i],
  ['Google Analytics 4', /googletagmanager\.com\/gtag\/js\?id=G-|gtag\(\s*['"]config['"]\s*,\s*['"]G-/i],
  ['Google Tag Manager', /googletagmanager\.com\/gtm\.js|GTM-[A-Z0-9]{4,}/],
  ['Google Ads', /gtag\(\s*['"]config['"]\s*,\s*['"]AW-|googleadservices\.com\/pagead\/conversion/i],
  ['TikTok Pixel', /analytics\.tiktok\.com|ttq\.load\(/i],
  ['LinkedIn Insight', /snap\.licdn\.com\/li\.lms-analytics|_linkedin_partner_id/i],
  ['Snap Pixel', /sc-static\.net\/scevent|snaptr\(\s*['"]init/i],
  ['X (Twitter) Pixel', /static\.ads-twitter\.com|twq\(\s*['"]init|twq\(\s*['"]config/i],
  ['Pinterest Tag', /s\.pinimg\.com\/ct\/core\.js|pintrk\(\s*['"]load/i],
  ['Reddit Pixel', /redditstatic\.com\/ads\/pixel\.js|rdt\(\s*['"]init/i],
  ['Microsoft Ads (UET)', /bat\.bing\.com\/bat\.js/i],
  ['Hotjar', /static\.hotjar\.com|hotjar\.com\/c\/hotjar-/i],
  ['Microsoft Clarity', /clarity\.ms\/tag/i],
  ['Yandex Metrica', /mc\.yandex\.(?:ru|com)\/metrika|ym\(\s*\d+\s*,\s*['"]init/i],
  ['Segment', /cdn\.segment\.com\/analytics\.js/i],
  ['Mixpanel', /cdn\.mxpnl\.com|mixpanel\.init\(/i],
  ['Amplitude', /cdn\.amplitude\.com|amplitude\.getInstance\(/i],
  ['PostHog', /posthog\.init\(|us-assets\.i\.posthog\.com|eu-assets\.i\.posthog\.com/i],
  ['Plausible', /plausible\.io\/js\//i],
];

export const STACK = [
  ['HubSpot', /js\.hs-scripts\.com|js\.hsforms\.net|hs-analytics\.net/i],
  ['Intercom', /widget\.intercom\.io|intercomSettings/i],
  ['Drift', /js\.driftt\.com/i],
  ['Zendesk', /static\.zdassets\.com/i],
  ['Tawk.to', /embed\.tawk\.to/i],
  ['Crisp', /client\.crisp\.chat/i],
  ['Klaviyo', /static\.klaviyo\.com|klaviyo\.js/i],
  ['Mailchimp', /chimpstatic\.com|list-manage\.com/i],
  ['Optimizely', /cdn\.optimizely\.com/i],
  ['VWO', /dev\.visualwebsiteoptimizer\.com/i],
  ['Stripe', /js\.stripe\.com/i],
  ['Shopify', /cdn\.shopify\.com|Shopify\.theme/i],
  ['WordPress', /\/wp-content\/|\/wp-includes\//i],
  ['Elementor', /elementor-frontend|\/elementor\//i],
  ['Webflow', /webflow\.(?:js|com)|data-wf-page/i],
  ['Wix', /static\.wixstatic\.com|wix-bolt/i],
  ['Squarespace', /static1\.squarespace\.com/i],
  ['Framer', /framerusercontent\.com|__framer/i],
  ['Next.js', /\/_next\/static\//i],
  ['Nuxt', /\/_nuxt\//i],
  ['Cloudflare', /cdnjs\.cloudflare\.com|\/cdn-cgi\//i],
];

export function detect(html, table) {
  return table.filter(([, re]) => re.test(html)).map(([name]) => name);
}

// ---------- CTAs ----------

const CTA_CLASS = /(^|[-_])(btn|button|cta)([-_]|$)/i;
// Menu toggles, carousels and steppers are buttons, but they are not calls to action.
const NOT_CTA = /^(close|open|toggle)\b|^(menu|search|next|prev(ious)?|back|more|less|show more|show less|read more|navigation( menu)?|skip to content|play|pause|mute|unmute|copy|share|[<>←→‹›×+\-])$|^(increase|decrease)\b|\bdescription$|\bcookie/i;

const CTA_VERB = /^(get|start|try|sign\s?up|join|book|buy|shop|order|subscribe|download|install|contact|request|talk|schedule|claim|reserve|register|enroll|apply|upgrade|see\s+(plans|pricing)|compare\s+plans|create|build|launch|add\s+to\s+cart|chat\s+with|speak|call|whatsapp|explore\s+plans|choose|select|go\s+pro|unlock|redeem|enquire|inquire)\b/i;

function isToggle(node) {
  const a = node.attrs || {};
  return 'aria-expanded' in a || 'aria-haspopup' in a || 'aria-controls' in a || a.role === 'tab' || a.role === 'switch';
}

export function findCtas(root, exclude) {
  const out = [];
  for (const node of elements(root)) {
    if (exclude && excluded(node, exclude)) continue;
    let text = '';
    if (node.tag === 'button') text = inlineText(node);
    else if (node.tag === 'input' && /^(submit|button)$/i.test(node.attrs.type || '')) text = node.attrs.value || '';
    else if (node.tag === 'a') {
      const t = inlineText(node);
      const styled = classList(node).some((c) => CTA_CLASS.test(c)) || node.attrs.role === 'button';
      // Utility-class sites (Tailwind and friends) have no "btn" class, so read the verb instead.
      if (styled || (t.length <= 40 && CTA_VERB.test(t))) text = t;
    }
    text = text.replace(/\s+/g, ' ').trim();
    if (!text || text.length < 2 || text.length > 60) continue;
    if (node.tag === 'button' && isToggle(node)) continue;
    if (NOT_CTA.test(text)) continue;
    out.push(text);
  }
  return uniq(out).slice(0, 40);
}

function excluded(node, compiled) {
  let cur = node;
  while (cur && cur.tag !== '#root') {
    if (cur.type === 'el' && compiled.some((chain) => chain.length && matchOne(cur, chain))) return true;
    cur = cur.parent;
  }
  return false;
}

function matchOne(node, chain) { return matchSel(node, [chain]); }

// ---------- meta ----------

function meta(root, key) {
  for (const m of elements(root, 'meta')) {
    const n = (m.attrs.name || m.attrs.property || '').toLowerCase();
    if (n === key) return (m.attrs.content || '').trim();
  }
  return '';
}

function title(root) {
  const t = elements(root, 'title')[0];
  if (!t) return '';
  return decodeEntities(t.children.map((c) => c.text || '').join('')).replace(/\s+/g, ' ').trim();
}

// ---------- main ----------

export function toLines(text, ignore = []) {
  const lines = [];
  let prev = null;
  for (const raw of text.split(/\n+/)) {
    const line = normalizeLine(raw, ignore);
    if (!line || line.length < 2) continue;
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    if (line === prev) continue;
    lines.push(line);
    prev = line;
  }
  return lines;
}

/**
 * Build a snapshot from raw HTML.
 * @param {string} html
 * @param {{selector?: string, exclude?: string|string[], ignore?: RegExp[], url?: string}} opts
 */
export function extractPage(html, opts = {}) {
  const root = parse(html);
  const excludeList = [...DEFAULT_EXCLUDE, ...[].concat(opts.exclude || [])].join(', ');
  const exclude = compileSelector(excludeList);

  let scopes = [root];
  if (opts.selector) {
    scopes = querySelectorAll(root, opts.selector);
    if (!scopes.length) {
      const err = new Error(`selector "${opts.selector}" matched nothing on the page`);
      err.code = 'SELECTOR_EMPTY';
      throw err;
    }
  }

  const text = scopes.map((s) => textContent(s, { exclude })).join('\n');
  const lines = toLines(text, opts.ignore);

  const headingsOf = (tag) => uniq(
    scopes.flatMap((s) => querySelectorAll(s, tag))
      .filter((h) => !excluded(h, exclude))
      .map((h) => normalizeLine(inlineText(h), opts.ignore))
      .filter(Boolean),
  );

  const canonical = elements(root, 'link').find((l) => (l.attrs.rel || '').toLowerCase() === 'canonical');
  const robotsMeta = meta(root, 'robots');

  return {
    title: normalizeLine(title(root), opts.ignore),
    description: normalizeLine(meta(root, 'description'), opts.ignore),
    ogTitle: normalizeLine(meta(root, 'og:title'), opts.ignore),
    ogImage: meta(root, 'og:image'),
    canonical: canonical?.attrs.href || '',
    robots: robotsMeta,
    h1: headingsOf('h1'),
    h2: headingsOf('h2').slice(0, 40),
    h3: headingsOf('h3').slice(0, 60),
    ctas: scopes.flatMap((s) => findCtas(s, exclude)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 40),
    prices: findPrices(lines),
    offers: findOffers(lines),
    pixels: detect(html, PIXELS),
    stack: detect(html, STACK),
    lines,
    wordCount: lines.join(' ').split(/\s+/).filter(Boolean).length,
    hash: sha1(lines.join('\n')),
  };
}
