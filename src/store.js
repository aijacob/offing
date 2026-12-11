import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

export class Store {
  constructor(dir = '.offing') {
    this.dir = resolve(dir);
    this.snapDir = join(this.dir, 'snapshots');
  }

  ensure() {
    mkdirSync(this.snapDir, { recursive: true });
    const readme = join(this.dir, 'README.md');
    if (!existsSync(readme)) {
      writeFileSync(readme, [
        '# offing data',
        '',
        'Snapshots and run history written by [offing](https://github.com/aijacob/offing).',
        'Commit this folder: git history becomes your record of every competitor change.',
        '',
        '- `snapshots/` holds the latest version of each watched page or sitemap.',
        '- `history.jsonl` has one line per change offing detected.',
        '- `REPORT.md` is the most recent run.',
        '',
      ].join('\n'));
    }
  }

  path(id) { return join(this.snapDir, `${id}.json`); }

  load(id) {
    const p = this.path(id);
    if (!existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
  }

  save(id, snapshot) {
    this.ensure();
    writeFileSync(this.path(id), `${JSON.stringify(snapshot, null, 2)}\n`);
  }

  log(entry) {
    this.ensure();
    appendFileSync(join(this.dir, 'history.jsonl'), `${JSON.stringify(entry)}\n`);
  }

  history(limit = 50) {
    const p = join(this.dir, 'history.jsonl');
    if (!existsSync(p)) return [];
    return readFileSync(p, 'utf8').split('\n').filter(Boolean).slice(-limit).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  }

  writeReport(markdown) {
    this.ensure();
    writeFileSync(join(this.dir, 'REPORT.md'), markdown);
  }

  ids() {
    if (!existsSync(this.snapDir)) return [];
    return readdirSync(this.snapDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  }
}
