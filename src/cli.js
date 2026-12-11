import { writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadConfig, STARTER_CONFIG, STARTER_WORKFLOW, ConfigError } from './config.js';
import { runChecks } from './run.js';
import { toMarkdown, toJSON, progressLine, c, sevColor } from './report.js';
import { summarize, aiAvailable } from './ai.js';
import { worthNotifying, notifySlack, notifyWebhook, openGithubIssue } from './notify.js';
import { fetchText, renderText, DEFAULT_UA } from './fetch.js';
import { extractPage } from './extract.js';
import { looksLikeChallenge } from './run.js';
import { Store } from './store.js';
import { VERSION, sevRank, SEVERITY, plural, truncate } from './util.js';

const HELP = `
${c.bold('offing')} ${c.gray(`v${VERSION}`)}  see what your competitors change, before your customers do

${c.bold('Usage')}
  offing init                 create offing.yml and a daily GitHub workflow
  offing check                check every watch, report what changed
  offing peek <url>           preview what offing reads from a page
  offing history              recent changes from .offing/history.jsonl
  offing list                 show configured watches

${c.bold('check options')}
  -c, --config <file>         config file (default: offing.yml)
  -o, --only <names>          comma-separated watch names, ids or competitors
  -r, --report <file>         also write the Markdown report here
      --json                  print the run as JSON
      --dry-run               compare without saving new snapshots
      --no-ai                 skip the AI briefing
      --no-notify             skip Slack, webhook and GitHub issue alerts
      --fail-on <level>       exit 1 when a change of this level appears (low|medium|high)
  -q, --quiet                 only print the summary

${c.bold('peek options')}
      --selector <css>        only read this part of the page
      --render                render with Playwright (for JavaScript sites)

${c.bold('Environment')}
  ANTHROPIC_API_KEY           AI briefing with Claude (or OPENAI_API_KEY with ai.provider: openai)
  OFFING_SLACK_WEBHOOK        post alerts to Slack
  OFFING_WEBHOOK_URL          POST a JSON payload anywhere (Zapier, Make, n8n)
  GITHUB_TOKEN                with GITHUB_REPOSITORY, open an issue per run with changes

Docs: https://github.com/aijacob/offing
`;

function parseArgs(argv) {
  const args = { _: [] };
  const alias = { c: 'config', o: 'only', r: 'report', q: 'quiet', h: 'help', v: 'version' };
  const flags = new Set(['json', 'dry-run', 'quiet', 'help', 'version', 'force', 'render', 'no-ai', 'no-notify', 'no-workflow']);
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    if (a === '--') { args._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') || (a.startsWith('-') && a.length === 2)) {
      let key = a.replace(/^-+/, '');
      let val;
      if (key.includes('=')) [key, val] = [key.slice(0, key.indexOf('=')), key.slice(key.indexOf('=') + 1)];
      key = alias[key] || key;
      if (flags.has(key)) { args[key] = true; continue; }
      if (val === undefined) {
        val = argv[i + 1];
        if (val === undefined || val.startsWith('-')) throw new Error(`--${key} needs a value`);
        i++;
      }
      args[key] = val;
    } else args._.push(a);
  }
  return args;
}

function writeGithubOutputs(values) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const lines = Object.entries(values).map(([k, v]) => {
    const s = String(v ?? '');
    if (!s.includes('\n')) return `${k}=${s}`;
    const delim = `OFFING_${Math.random().toString(36).slice(2)}`;
    return `${k}<<${delim}\n${s}\n${delim}`;
  });
  appendFileSync(file, `${lines.join('\n')}\n`);
}

async function cmdInit(args) {
  const cfg = resolve('offing.yml');
  const wf = resolve('.github/workflows/offing.yml');
  const wrote = [];
  if (existsSync(cfg) && !args.force) console.log(c.yellow(`offing.yml already exists (use --force to overwrite)`));
  else { writeFileSync(cfg, STARTER_CONFIG); wrote.push('offing.yml'); }
  if (!args['no-workflow']) {
    if (existsSync(wf) && !args.force) console.log(c.yellow('.github/workflows/offing.yml already exists'));
    else { mkdirSync(dirname(wf), { recursive: true }); writeFileSync(wf, STARTER_WORKFLOW); wrote.push('.github/workflows/offing.yml'); }
  }
  for (const f of wrote) console.log(`${c.green('created')} ${f}`);
  console.log(`\nNext: replace the example URLs in offing.yml, then run ${c.bold('offing check')} to save the first baseline.`);
  return 0;
}

async function cmdCheck(args) {
  const config = loadConfig(args.config);
  if (!args.quiet && !args.json) {
    console.log(`${c.bold('offing')} ${c.gray(`v${VERSION}`)} · checking ${plural(config.watches.length, 'watch', 'watches')}${args['dry-run'] ? c.gray(' (dry run)') : ''}`);
  }
  const run = await runChecks(config, {
    only: args.only ? String(args.only).split(',').map((s) => s.trim()).filter(Boolean) : null,
    save: !args['dry-run'],
    onProgress: (evt) => {
      if (args.quiet || args.json) return;
      const line = progressLine(evt);
      if (line) console.log(line);
    },
  });

  let summary = null;
  if (!args['no-ai'] && run.changed.length && aiAvailable(config.ai)) {
    try {
      summary = await summarize(run, config.ai);
    } catch (err) {
      if (!args.json) console.error(c.yellow(`AI briefing skipped: ${err.message}`));
    }
  }

  const markdown = toMarkdown(run, { summary, maxCopyLines: config.settings.maxCopyLines });
  if (!args['dry-run']) run.store.writeReport(markdown);
  if (args.report) {
    mkdirSync(dirname(resolve(args.report)), { recursive: true });
    writeFileSync(resolve(args.report), markdown);
  }

  // Alerts
  let issueUrl = '';
  const list = worthNotifying(run, config.settings.notifyOn);
  if (!args['no-notify'] && !args['dry-run'] && list.length) {
    const env = process.env;
    const jobs = [];
    if (env.OFFING_SLACK_WEBHOOK) jobs.push(['Slack', () => notifySlack(env.OFFING_SLACK_WEBHOOK, run, list, { summary, reportUrl: env.OFFING_REPORT_URL })]);
    if (env.OFFING_WEBHOOK_URL) jobs.push(['webhook', () => notifyWebhook(env.OFFING_WEBHOOK_URL, run, list, { summary, markdown })]);
    if (env.GITHUB_TOKEN && env.GITHUB_REPOSITORY && env.OFFING_GITHUB_ISSUE !== 'false') {
      jobs.push(['GitHub issue', async () => {
        issueUrl = await openGithubIssue({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, api: env.GITHUB_API_URL }, list, markdown);
      }]);
    }
    for (const [name, job] of jobs) {
      try {
        await job();
        if (!args.json && !args.quiet) console.log(c.gray(`  sent ${name} alert`));
      } catch (err) {
        console.error(c.yellow(`  ${name} alert failed: ${err.message}`));
      }
    }
  }

  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  writeGithubOutputs({
    changed: run.changed.length,
    severity: run.severity,
    errors: run.errors.length,
    'issue-url': issueUrl,
    report: args.report ? resolve(args.report) : resolve(config.settings.store, 'REPORT.md'),
  });

  if (args.json) console.log(toJSON(run, { summary }));
  else {
    const sev = run.severity;
    const parts = [
      run.changed.length ? sevColor(sev)(`${plural(run.changed.length, 'change')} (top: ${sev})`) : c.green('no changes'),
      run.baselines.length ? c.cyan(`${run.baselines.length} new baseline${run.baselines.length === 1 ? '' : 's'}`) : null,
      run.errors.length ? c.red(plural(run.errors.length, 'error')) : null,
    ].filter(Boolean);
    console.log(`\n${parts.join(c.gray(' · '))}`);
    if (run.changed.length && !args['dry-run']) console.log(c.gray(`Report: ${config.settings.store}/REPORT.md${args.report ? ` and ${args.report}` : ''}`));
    if (summary && !args.quiet) console.log(`\n${summary}\n`);
  }

  if (args['fail-on']) {
    if (!SEVERITY.includes(args['fail-on']) || args['fail-on'] === 'none') throw new Error('--fail-on must be low, medium or high');
    if (sevRank(run.severity) >= sevRank(args['fail-on'])) return 1;
  }
  return run.errors.length === run.results.length && run.results.length ? 2 : 0;
}

async function cmdPeek(args) {
  const url = args._[1];
  if (!url) throw new Error('usage: offing peek <url> [--selector css] [--render]');
  const res = args.render ? await renderText(url, {}) : await fetchText(url, { userAgent: args['user-agent'] || DEFAULT_UA });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  if (looksLikeChallenge(res.body)) throw new Error('got a bot check page. Try --render.');
  const p = extractPage(res.body, { selector: args.selector });
  if (args.json) { console.log(JSON.stringify(p, null, 2)); return 0; }
  const row = (k, v) => console.log(`${c.gray(k.padEnd(12))} ${v || c.gray('none')}`);
  console.log(`${c.bold(res.url)} ${c.gray(`HTTP ${res.status}`)}\n`);
  row('title', p.title);
  row('description', truncate(p.description, 120));
  row('h1', p.h1.join(' | '));
  row('h2', truncate(p.h2.slice(0, 6).join(' | '), 160));
  row('CTAs', p.ctas.slice(0, 10).join(' | '));
  row('prices', p.prices.slice(0, 10).map((x) => x.price).join(', '));
  row('offers', truncate(p.offers.slice(0, 3).join(' | '), 160));
  row('pixels', p.pixels.join(', '));
  row('stack', p.stack.join(', '));
  row('text', `${p.lines.length} lines, ${p.wordCount} words`);
  if (p.lines.length < 5) console.log(c.yellow('\nAlmost no readable text: this page is probably built with JavaScript. Use --render here, and render: true in offing.yml.'));
  return 0;
}

async function cmdHistory(args) {
  const config = (() => { try { return loadConfig(args.config); } catch { return null; } })();
  const store = new Store(config?.settings.store || '.offing');
  const items = store.history(Number(args.limit) || 30);
  if (!items.length) { console.log(c.gray('No changes recorded yet.')); return 0; }
  for (const h of items.reverse()) {
    console.log(`${c.gray(h.at.slice(0, 16).replace('T', ' '))}  ${sevColor(h.severity)(h.severity.padEnd(6))}  ${c.bold(h.competitor)} · ${h.name} ${c.gray(`· ${h.reasons.join('; ')}`)}`);
  }
  return 0;
}

async function cmdList(args) {
  const config = loadConfig(args.config);
  const store = new Store(config.settings.store);
  for (const w of config.watches) {
    const snap = store.load(w.id);
    const when = snap ? c.gray(`last ${snap.fetchedAt.slice(0, 10)}`) : c.yellow('no baseline yet');
    console.log(`${c.bold(w.competitor)} · ${w.name} ${c.gray(`[${w.kind}${w.selector ? ` ${w.selector}` : ''}${w.render ? ' render' : ''}]`)} ${when}\n  ${c.gray(w.url)}`);
  }
  return 0;
}

export async function main(argv) {
  let args;
  try { args = parseArgs(argv); } catch (err) { console.error(c.red(err.message)); return 2; }
  if (args.version) { console.log(VERSION); return 0; }
  const cmd = args._[0];
  if (!cmd || args.help || cmd === 'help') { console.log(HELP); return 0; }
  try {
    switch (cmd) {
      case 'init': return await cmdInit(args);
      case 'check': case 'run': return await cmdCheck(args);
      case 'peek': return await cmdPeek(args);
      case 'history': return await cmdHistory(args);
      case 'list': case 'ls': return await cmdList(args);
      default:
        console.error(c.red(`unknown command "${cmd}"`));
        console.log(HELP);
        return 2;
    }
  } catch (err) {
    console.error(c.red(err instanceof ConfigError ? `config: ${err.message}` : err.message || String(err)));
    if (process.env.OFFING_DEBUG) console.error(err.stack);
    return 2;
  }
}
