import { createHash } from 'node:crypto';

export const VERSION = '1.0.1';
export const HOMEPAGE = 'https://github.com/aijacob/offing';

// Things that change on every request without meaning anything.
export const DEFAULT_IGNORE = [
  // Dates: 2026-12-11, 11/12/2026, 11.12.26
  /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
  /\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/g,
  // Dates: Dec 11, 2026 / 11 December 2026 / December 2026
  /\b(?:\d{1,2}(?:st|nd|rd|th)?\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?\d{4}\b/gi,
  // Times: 10:32, 10:32:05 AM
  /\b\d{1,2}:\d{2}(?::\d{2})?\s?(?:am|pm)?\b/gi,
  // Relative times
  /\b\d+\s+(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)\s+ago\b/gi,
  // Copyright years
  /(?:©|\(c\)|copyright)\s*(?:\d{4}\s*[-–]\s*)?\d{4}/gi,
  // Session ids, nonces, cache busters, hashes
  /\b[a-f0-9]{24,}\b/gi,
  /\b[A-Za-z0-9_-]{32,}\b/g,
];

export function normalizeLine(raw, extraIgnore = []) {
  if (!raw) return '';
  let s = String(raw).replace(/[​-‍﻿]/g, '').replace(/\s+/g, ' ').trim();
  for (const re of [...DEFAULT_IGNORE, ...(extraIgnore || [])]) {
    re.lastIndex = 0;
    s = s.replace(re, '');
  }
  return s.replace(/\s+/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
}

export function sha1(s) {
  return createHash('sha1').update(String(s)).digest('hex');
}

export function uniq(arr) {
  return [...new Set(arr)];
}

export function slugify(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'watch';
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const SEVERITY = ['none', 'low', 'medium', 'high'];
export const sevRank = (s) => Math.max(0, SEVERITY.indexOf(s));
export const maxSev = (...list) => list.reduce((a, b) => (sevRank(b) > sevRank(a) ? b : a), 'none');

export function toRegexList(list) {
  return [].concat(list || []).filter(Boolean).map((p) => {
    if (p instanceof RegExp) return p;
    const m = /^\/(.+)\/([a-z]*)$/.exec(String(p));
    const src = m ? m[1] : String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = m ? m[2] : 'i';
    return new RegExp(src, flags.includes('g') ? flags : `${flags}g`);
  });
}

export function plural(n, word, pluralWord) {
  return `${n} ${n === 1 ? word : (pluralWord || `${word}s`)}`;
}

export function truncate(s, n) {
  s = String(s);
  return s.length > n ? `${s.slice(0, n - 3)}...` : s;
}

export function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}
