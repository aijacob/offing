// Markdown, JSON and terminal output for a run.

import { sevRank, plural, truncate } from './util.js';

const LABEL = { high: 'High', medium: 'Medium', low: 'Low', none: 'No change' };

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const q = (s) => `"${truncate(String(s).replace(/"/g, "'"), 140)}"`;

function listChange(label, d, { max = 8 } = {}) {
  if (!d) return [];
  const out = [];
  const parts = [];
  if (d.added?.length) parts.push(`added ${d.added.slice(0, max).map(q).join(', ')}${d.added.length > max ? ` and ${d.added.length - max} more` : ''}`);
  if (d.removed?.length) parts.push(`removed ${d.removed.slice(0, max).map(q).join(', ')}${d.removed.length > max ? ` and ${d.removed.length - max} more` : ''}`);
  if (parts.length) out.push(`- **${label}:** ${parts.join('; ')}`);
  return out;
}

export function changeMarkdown(r, { maxCopyLines = 12 } = {}) {
  const c = r.changes || {};
  const lines = [];

  if (c.status) lines.push(`- **Status:** HTTP ${c.status.from} → ${c.status.to}`);
  if (c.redirect) lines.push(`- **Redirect:** now lands on ${c.redirect.to}`);

  if (c.prices) {
    const p = c.prices;
    if (p.changed.length) {
      lines.push('- **Price changes:**', '', '  | Was | Now | Where |', '  | --- | --- | --- |');
      for (const x of p.changed.slice(0, 15)) lines.push(`  | ${esc(x.from)} | ${esc(x.to)} | ${esc(truncate(x.context, 90))} |`);
      lines.push('');
    }
    if (p.added.length) lines.push(`- **New prices:** ${p.added.slice(0, 10).map((x) => `${x.price} (${q(truncate(x.context, 70))})`).join('; ')}`);
    if (p.removed.length) lines.push(`- **Prices removed:** ${p.removed.slice(0, 10).map((x) => `${x.price} (${q(truncate(x.context, 70))})`).join('; ')}`);
  }

  if (c.title) lines.push(`- **Page title:** ${q(c.title.from)} → ${q(c.title.to)}`);
  if (c.description) lines.push(`- **Meta description:** ${q(c.description.from)} → ${q(c.description.to)}`);
  if (c.ogTitle) lines.push(`- **Social title:** ${q(c.ogTitle.from)} → ${q(c.ogTitle.to)}`);
  lines.push(...listChange('Headline', c.h1));
  lines.push(...listChange('Offers and launches', c.offers));
  lines.push(...listChange('Calls to action', c.ctas));
  lines.push(...listChange('Section headings', c.h2));
  lines.push(...listChange('Sub-headings', c.h3, { max: 5 }));
  lines.push(...listChange('Tracking pixels', c.pixels));
  lines.push(...listChange('Site stack', c.stack));

  if (c.urls) {
    const { added, removed } = c.urls;
    if (added.length) {
      lines.push(`- **New pages (${added.length}):**`);
      for (const u of added.slice(0, 25)) lines.push(`  - ${u}`);
      if (added.length > 25) lines.push(`  - and ${added.length - 25} more`);
    }
    if (removed.length) {
      lines.push(`- **Removed pages (${removed.length}):**`);
      for (const u of removed.slice(0, 10)) lines.push(`  - ${u}`);
      if (removed.length > 10) lines.push(`  - and ${removed.length - 10} more`);
    }
  }

  if (c.copy && (c.copy.added.length || c.copy.removed.length)) {
    const total = c.copy.added.length + c.copy.removed.length;
    const body = [];
    let shown = 0;
    for (const h of c.copy.hunks) {
      for (const l of h.removed) { if (shown++ < maxCopyLines * 2) body.push(`- ${truncate(l, 200)}`); }
      for (const l of h.added) { if (shown++ < maxCopyLines * 2) body.push(`+ ${truncate(l, 200)}`); }
    }
    if (total > shown) body.push(`# ${total - shown} more changed lines not shown`);
    lines.push('', `<details><summary>Copy changes (${plural(total, 'line')})</summary>`, '', '```diff', ...body, '```', '', '</details>');
  }
  return lines;
}

export function toMarkdown(run, { summary = null, maxCopyLines = 12, title = 'Competitor changes' } = {}) {
  const { results, changed, errors, baselines } = run;
  const counts = ['high', 'medium', 'low'].map((s) => [s, changed.filter((r) => r.severity === s).length]).filter(([, n]) => n);
  const head = [
    `# offing · ${title}`,
    '',
    [
      `**${fmtDate(run.finishedAt)}**`,
      plural(results.length, 'watch', 'watches'),
      changed.length ? `${changed.length} changed (${counts.map(([s, n]) => `${n} ${s}`).join(', ')})` : 'no changes',
      errors.length ? plural(errors.length, 'error') : null,
    ].filter(Boolean).join(' · '),
    '',
  ];

  const body = [];
  if (summary) body.push('## Briefing', '', summary.trim(), '');

  if (changed.length) {
    const byCompetitor = new Map();
    for (const r of [...changed].sort((a, b) => sevRank(b.severity) - sevRank(a.severity))) {
      if (!byCompetitor.has(r.competitor)) byCompetitor.set(r.competitor, []);
      byCompetitor.get(r.competitor).push(r);
    }
    for (const [competitor, list] of byCompetitor) {
      body.push(`## ${competitor}`, '');
      for (const r of list) {
        body.push(`### ${r.name} · ${LABEL[r.severity]}`, '');
        body.push(`${r.url}${r.previousAt ? ` · compared with ${fmtDate(r.previousAt)}` : ''}`, '');
        body.push(`_${r.reasons.join('; ')}_`, '');
        body.push(...changeMarkdown(r, { maxCopyLines }), '');
      }
    }
  } else if (!errors.length && !baselines.length) {
    body.push('Nothing moved since the last check.', '');
  }

  if (baselines.length) {
    body.push('## New baselines', '', 'First snapshot saved. Changes will be reported from the next run.', '');
    for (const r of baselines) body.push(`- ${r.name} (${r.url})`);
    body.push('');
  }
  if (errors.length) {
    body.push('## Could not check', '');
    for (const r of errors) body.push(`- **${r.name}** (${r.url}): ${r.error}`);
    body.push('');
  }

  body.push('---', '', '<sub>Generated by [offing](https://github.com/aijacob/offing). Snapshots live in `.offing/`.</sub>', '');
  return [...head, ...body].join('\n');
}

export function toJSON(run, { summary = null } = {}) {
  const { store, ...rest } = run;
  return JSON.stringify({ ...rest, summary }, null, 2);
}

// ---------- terminal ----------

const useColor = () => !process.env.NO_COLOR && (Boolean(process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') || process.stdout.isTTY);
const paint = (code) => (s) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = {
  dim: paint('2'), bold: paint('1'), red: paint('31'), yellow: paint('33'), green: paint('32'),
  blue: paint('34'), cyan: paint('36'), gray: paint('90'),
};

export function sevColor(sev) {
  return { high: c.red, medium: c.yellow, low: c.blue, none: c.gray }[sev] || c.gray;
}

export function progressLine(evt) {
  const { watch, result } = evt;
  if (evt.type === 'start') return null;
  if (evt.type === 'error') return `  ${c.red('✗')} ${watch.name} ${c.gray(`· ${result.error}`)}`;
  if (result.baseline) return `  ${c.cyan('○')} ${watch.name} ${c.gray('· baseline saved')}`;
  if (result.severity === 'none') return `  ${c.green('✓')} ${watch.name} ${c.gray('· no change')}`;
  const shown = result.reasons.slice(0, 3).join('; ');
  const more = result.reasons.length > 3 ? ` +${result.reasons.length - 3} more` : '';
  return `  ${sevColor(result.severity)('●')} ${watch.name} ${sevColor(result.severity)(`· ${LABEL[result.severity].toLowerCase()}`)} ${c.gray(`· ${shown}${more}`)}`;
}
