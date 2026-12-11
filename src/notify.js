// Alerts: Slack, any webhook, and GitHub issues (used by the Action).

import { sevRank, truncate, plural } from './util.js';

export function worthNotifying(run, minSeverity) {
  return run.changed.filter((r) => sevRank(r.severity) >= sevRank(minSeverity));
}

function headline(list) {
  const comps = [...new Set(list.map((r) => r.competitor))];
  return `${plural(list.length, 'competitor change')} at ${comps.slice(0, 3).join(', ')}${comps.length > 3 ? ` and ${comps.length - 3} more` : ''}`;
}

export async function notifySlack(webhook, run, list, { summary, reportUrl } = {}) {
  const lines = list.slice(0, 12).map((r) => `• *${r.competitor}* · <${r.url}|${r.name}> · _${r.severity}_: ${r.reasons.slice(0, 3).join('; ')}${r.reasons.length > 3 ? ` +${r.reasons.length - 3} more` : ''}`);
  if (list.length > 12) lines.push(`• and ${list.length - 12} more`);
  const blocks = [
    { type: 'header', text: { type: 'plain_text', text: truncate(`offing: ${headline(list)}`, 150) } },
    { type: 'section', text: { type: 'mrkdwn', text: truncate(lines.join('\n'), 2900) } },
  ];
  if (summary) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: truncate(summary.replace(/\*\*/g, '*').replace(/^#+\s*/gm, '*').replace(/^- /gm, '• '), 2900) } });
  if (reportUrl) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `<${reportUrl}|Full report>` }] });
  const res = await fetch(webhook, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: `offing: ${headline(list)}`, blocks }),
  });
  if (!res.ok) throw new Error(`Slack webhook returned HTTP ${res.status}`);
}

export async function notifyWebhook(url, run, list, { summary, markdown } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/json', 'user-agent': 'offing' },
    body: JSON.stringify({
      source: 'offing',
      headline: headline(list),
      severity: list.reduce((s, r) => (sevRank(r.severity) > sevRank(s) ? r.severity : s), 'none'),
      at: run.finishedAt,
      changes: list.map(({ id, name, competitor, url, severity, reasons, changes }) => ({ id, name, competitor, url, severity, reasons, changes })),
      summary: summary || null,
      markdown: markdown || null,
    }),
  });
  if (!res.ok) throw new Error(`webhook returned HTTP ${res.status}`);
}

export async function openGithubIssue({ token, repo, api = 'https://api.github.com' }, list, markdown) {
  const date = new Date().toISOString().slice(0, 10);
  const title = `offing: ${headline(list)} (${date})`;
  const body = truncate(markdown, 64000);
  const post = (payload) => fetch(`${api}/repos/${repo}/issues`, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'offing',
    },
    body: JSON.stringify(payload),
  });
  let res = await post({ title, body, labels: ['offing'] });
  if (res.status === 422 || res.status === 403) res = await post({ title, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`GitHub issue: HTTP ${res.status} ${data?.message || ''}`.trim());
  return data.html_url;
}
