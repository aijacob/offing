// Compares two snapshots and decides how much the change matters.

import { maxSev, uniq } from './util.js';

// Line diff: trims the shared head and tail, then runs an LCS on what is left.
export function diffLines(a, b, { maxCells = 12_000_000 } = {}) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }

  const A = a.slice(start, endA + 1);
  const B = b.slice(start, endB + 1);
  if (!A.length && !B.length) return { added: [], removed: [], hunks: [] };

  // Very large rewrites: fall back to a set difference, which is good enough to report.
  if ((A.length + 1) * (B.length + 1) > maxCells) {
    const setA = new Set(A);
    const setB = new Set(B);
    const removed = A.filter((l) => !setB.has(l));
    const added = B.filter((l) => !setA.has(l));
    return { added, removed, hunks: [{ removed, added }] };
  }

  const n = A.length;
  const m = B.length;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = A[i] === B[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }

  const hunks = [];
  let cur = null;
  const flush = () => { if (cur && (cur.removed.length || cur.added.length)) hunks.push(cur); cur = null; };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { flush(); i++; j++; continue; }
    if (!cur) cur = { removed: [], added: [] };
    if (j < m && (i >= n || dp[i * w + j + 1] >= dp[(i + 1) * w + j])) { cur.added.push(B[j]); j++; }
    else { cur.removed.push(A[i]); i++; }
  }
  flush();

  return {
    added: hunks.flatMap((h) => h.added),
    removed: hunks.flatMap((h) => h.removed),
    hunks,
  };
}

export function setDiff(before = [], after = []) {
  const a = new Set(before);
  const b = new Set(after);
  return {
    added: uniq(after.filter((x) => !a.has(x))),
    removed: uniq(before.filter((x) => !b.has(x))),
  };
}

// Pair removed and added prices that sit in similar context so the report can say "$49 → $59".
function pairPrices(before = [], after = []) {
  const key = (p) => `${p.price}|${p.context}`;
  const aKeys = new Set(before.map(key));
  const bKeys = new Set(after.map(key));
  const removed = before.filter((p) => !bKeys.has(key(p)));
  const added = after.filter((p) => !aKeys.has(key(p)));

  const stripPrices = (s) => s.replace(/[$€£¥₹]?\s?\d[\d,.\s]*\s?(?:[A-Z]{3}|Dhs?)?/g, '#').replace(/\s+/g, ' ').trim();
  const changed = [];
  const usedAdded = new Set();
  const usedRemoved = new Set();
  removed.forEach((r, ri) => {
    const ai = added.findIndex((a, k) => !usedAdded.has(k) && stripPrices(a.context) === stripPrices(r.context));
    if (ai !== -1 && added[ai].price !== r.price) {
      usedAdded.add(ai);
      usedRemoved.add(ri);
      changed.push({ from: r.price, to: added[ai].price, context: added[ai].context });
    } else if (ai !== -1) {
      // Same price, context reworded: not a pricing change.
      usedAdded.add(ai);
      usedRemoved.add(ri);
    }
  });
  return {
    changed,
    added: added.filter((_, k) => !usedAdded.has(k)),
    removed: removed.filter((_, k) => !usedRemoved.has(k)),
  };
}

function textChange(before, after) {
  return before !== after ? { from: before || '', to: after || '' } : null;
}

/**
 * Compare two page snapshots.
 * @returns {{severity: string, reasons: string[], changes: object}|null}
 */
export function comparePages(prev, next, { minLines = 2 } = {}) {
  if (!prev) return { severity: 'none', baseline: true, reasons: ['first snapshot saved as the baseline'], changes: {} };

  const changes = {};
  const reasons = [];
  let severity = 'none';
  const bump = (s, reason) => { severity = maxSev(severity, s); reasons.push(reason); };

  if (prev.status !== next.status) {
    changes.status = { from: prev.status, to: next.status };
    bump('high', `HTTP status changed ${prev.status} → ${next.status}`);
  }
  if (prev.finalUrl && next.finalUrl && prev.finalUrl !== next.finalUrl) {
    changes.redirect = { from: prev.finalUrl, to: next.finalUrl };
    bump('high', 'page now redirects somewhere else');
  }

  const prices = pairPrices(prev.prices, next.prices);
  if (prices.changed.length || prices.added.length || prices.removed.length) {
    changes.prices = prices;
    bump('high', 'pricing changed');
  }

  const offers = setDiff(prev.offers, next.offers);
  if (offers.added.length || offers.removed.length) {
    changes.offers = offers;
    bump(offers.added.length ? 'high' : 'medium', offers.added.length ? 'new offer or launch language' : 'offer language removed');
  }

  for (const [field, label, sev] of [
    ['title', 'page title', 'high'],
    ['description', 'meta description', 'medium'],
    ['ogTitle', 'social title', 'low'],
  ]) {
    const c = textChange(prev[field], next[field]);
    if (c) { changes[field] = c; bump(sev, `${label} changed`); }
  }

  for (const [field, label, sev] of [
    ['h1', 'headline', 'high'],
    ['h2', 'section headings', 'medium'],
    ['h3', 'sub-headings', 'low'],
    ['ctas', 'calls to action', 'medium'],
  ]) {
    const d = setDiff(prev[field], next[field]);
    if (d.added.length || d.removed.length) { changes[field] = d; bump(sev, `${label} changed`); }
  }

  for (const [field, label] of [['pixels', 'tracking pixels'], ['stack', 'site stack']]) {
    const d = setDiff(prev[field], next[field]);
    if (d.added.length || d.removed.length) {
      changes[field] = d;
      bump(field === 'pixels' && d.added.length ? 'medium' : 'low', `${label} changed`);
    }
  }

  if (prev.hash !== next.hash) {
    const lines = diffLines(prev.lines || [], next.lines || []);
    const touched = lines.added.length + lines.removed.length;
    const ratio = touched / Math.max(1, (prev.lines || []).length);
    if (touched >= minLines) {
      changes.copy = { ...lines, ratio: Number(ratio.toFixed(3)) };
      const major = ratio >= 0.25 && touched >= 20;
      const sev = major ? 'high' : ratio >= 0.05 || touched >= 12 ? 'medium' : 'low';
      bump(sev, major ? `major rewrite (${Math.round(ratio * 100)}% of the page)` : `${touched} lines of copy changed`);
    }
  }

  return { severity, reasons: uniq(reasons), changes };
}

export function compareSitemaps(prev, next, { filter } = {}) {
  if (!prev) return { severity: 'none', baseline: true, reasons: [`baseline of ${next.urls.length} URLs saved`], changes: {} };
  const keep = (u) => !filter || filter.some((re) => { re.lastIndex = 0; return re.test(u); });
  const d = setDiff(prev.urls.filter(keep), next.urls.filter(keep));
  if (!d.added.length && !d.removed.length) return { severity: 'none', reasons: [], changes: {} };
  const severity = d.added.length >= 10 ? 'high' : d.added.length ? 'medium' : 'low';
  const reasons = [];
  if (d.added.length) reasons.push(`${d.added.length} new page${d.added.length === 1 ? '' : 's'} published`);
  if (d.removed.length) reasons.push(`${d.removed.length} page${d.removed.length === 1 ? '' : 's'} removed`);
  return { severity, reasons, changes: { urls: d } };
}
