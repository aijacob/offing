import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, writeFileSync, existsSync, readFileSync as rf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeConfig } from '../src/config.js';
import { runChecks } from '../src/run.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const BIN = new URL('../bin/offing.js', import.meta.url).pathname;

function startServer(state) {
  return new Promise((resolve) => {
    const hooks = [];
    const server = createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => { hooks.push(JSON.parse(body)); res.end('ok'); });
        return;
      }
      const send = (code, type, body) => { res.writeHead(code, { 'content-type': type }); res.end(body); };
      switch (req.url) {
        case '/robots.txt': return send(200, 'text/plain', 'User-agent: *\nDisallow: /secret\n');
        case '/pricing': return send(200, 'text/html; charset=utf-8', fx(state.version === 1 ? 'pricing-v1.html' : 'pricing-v2.html'));
        case '/secret': return send(200, 'text/html', '<p>nope</p>');
        case '/blocked': return send(200, 'text/html', '<html><head><title>Just a moment...</title></head></html>');
        case '/gone': return send(state.version === 1 ? 200 : 404, 'text/html', '<h1>Old landing page</h1><p>Some copy here</p>');
        case '/sitemap.xml': return send(200, 'application/xml', fx('sitemap-index.xml').replaceAll('__BASE__', base));
        case '/sitemap-pages.xml': return send(200, 'application/xml', `<urlset><url><loc>${base}/pricing</loc></url><url><loc>${base}/about</loc></url></urlset>`);
        case '/sitemap-posts.xml': {
          const posts = state.version === 1 ? ['a'] : ['a', 'b', 'c'];
          return send(200, 'application/xml', `<urlset>${posts.map((p) => `<url><loc>${base}/blog/${p}</loc></url>`).join('')}</urlset>`);
        }
        default: return send(404, 'text/html', 'not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}`, hooks }));
  });
}

test('runChecks: baseline, then real changes, robots, bot walls and removed pages', async () => {
  const state = { version: 1 };
  const { server, base } = await startServer(state);
  const store = mkdtempSync(join(tmpdir(), 'offing-'));
  try {
    const config = normalizeConfig({
      settings: { delay: 0, store },
      watches: [
        { name: 'Pricing', competitor: 'Acme', url: `${base}/pricing` },
        { name: 'Secret', competitor: 'Acme', url: `${base}/secret` },
        { name: 'Blocked', competitor: 'Acme', url: `${base}/blocked` },
        { name: 'Landing', competitor: 'Acme', url: `${base}/gone` },
        { name: 'Blog', competitor: 'Acme', sitemap: `${base}/sitemap.xml`, filter: ['/blog/'] },
      ],
    });

    const first = await runChecks(config);
    assert.equal(first.baselines.length, 3);
    assert.equal(first.changed.length, 0);
    const errs = Object.fromEntries(first.errors.map((r) => [r.name, r.errorCode]));
    assert.equal(errs.Secret, 'ROBOTS');
    assert.equal(errs.Blocked, 'CHALLENGE');

    state.version = 2;
    const second = await runChecks(config);
    const by = Object.fromEntries(second.results.map((r) => [r.name, r]));
    assert.equal(by.Pricing.severity, 'high');
    assert.equal(by.Landing.severity, 'high');
    assert.match(by.Landing.reasons[0], /404/);
    assert.deepEqual(by.Blog.changes.urls.added, [`${base}/blog/b`, `${base}/blog/c`]);
    assert.equal(second.severity, 'high');

    // Snapshot for the removed page is kept so the baseline is not lost.
    const snap = JSON.parse(rf(join(store, 'snapshots', 'landing.json'), 'utf8'));
    assert.equal(snap.status, 200);

    const third = await runChecks(config);
    assert.equal(third.results.find((r) => r.name === 'Pricing').severity, 'none');
    assert.equal(third.results.find((r) => r.name === 'Blog').severity, 'none');
  } finally {
    server.close();
  }
});

test('cli: init, check, webhook alert, GitHub outputs and --fail-on', async () => {
  const state = { version: 1 };
  const { server, base, hooks } = await startServer(state);
  const dir = mkdtempSync(join(tmpdir(), 'offing-cli-'));
  const ghOut = join(dir, 'gh-output.txt');
  const ghSummary = join(dir, 'summary.md');
  const env = {
    ...process.env, NO_COLOR: '1', OFFING_WEBHOOK_URL: `${base}/hook`, GITHUB_OUTPUT: ghOut, GITHUB_STEP_SUMMARY: ghSummary,
    ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GITHUB_TOKEN: '',
  };
  const run = (...args) => {
    return new Promise((resolve) => {
      import('node:child_process').then(({ spawn }) => {
        const p = spawn(process.execPath, [BIN, ...args], { cwd: dir, env });
        let out = '';
        p.stdout.on('data', (d) => { out += d; });
        p.stderr.on('data', (d) => { out += d; });
        p.on('close', (code) => resolve({ code, out }));
      });
    });
  };
  try {
    let r = await run('init');
    assert.equal(r.code, 0);
    assert.ok(existsSync(join(dir, 'offing.yml')));
    assert.ok(existsSync(join(dir, '.github/workflows/offing.yml')));

    writeFileSync(join(dir, 'offing.yml'), `settings:\n  delay: 0\nwatches:\n  - name: Acme pricing\n    competitor: Acme\n    url: ${base}/pricing\n    selector: main\n`);
    r = await run('check');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /baseline saved/);

    state.version = 2;
    r = await run('check', '--fail-on', 'high', '--report', 'out/report.md');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Acme pricing/);
    const md = readFileSync(join(dir, 'out/report.md'), 'utf8');
    assert.match(md, /\$49 \/ month \| \$59 \/ month/);
    assert.ok(existsSync(join(dir, '.offing/REPORT.md')));
    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].source, 'offing');
    assert.equal(hooks[0].severity, 'high');
    const outputs = readFileSync(ghOut, 'utf8');
    assert.match(outputs, /changed=1/);
    assert.match(outputs, /severity=high/);
    assert.match(readFileSync(ghSummary, 'utf8'), /offing/);

    r = await run('history');
    assert.match(r.out, /high\s+Acme · Acme pricing/);
    r = await run('list');
    assert.match(r.out, /Acme · Acme pricing \[page main\]/);
  } finally {
    server.close();
  }
});
