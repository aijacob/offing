<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="offing" width="360">
  </picture>
</p>

<p align="center"><em>See what your competitors change, before your customers do.</em></p>

<p align="center">
  <a href="https://github.com/aijacob/offing/actions/workflows/ci.yml"><img src="https://github.com/aijacob/offing/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/marketplace/actions/offing-competitor-watch"><img src="https://img.shields.io/badge/Marketplace-offing-0E1A2B?logo=github" alt="GitHub Marketplace"></a>
  <img src="https://img.shields.io/badge/dependencies-0-B08A4E" alt="Zero dependencies">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-0E1A2B" alt="Apache 2.0 license"></a>
</p>

<p align="center">
  <img src="assets/screenshots/check.gif" alt="offing check running against four competitors: two high-level changes, six new pages, one unchanged page and one bot-check page reported honestly" width="860">
</p>

**offing** watches your competitors' websites and tells you when something that matters moves: a price goes up, a plan disappears, a Black Friday offer goes live, the headline gets rewritten, a TikTok pixel appears, or twelve new landing pages show up overnight.

It runs as a **GitHub Action** on a schedule, a **CLI**, or a **Claude Code skill**. It has no dependencies, needs no server and no account, and keeps every snapshot in git so you get a full history of each competitor for free.

> *In the offing*: visible on the horizon, about to happen.

<p align="center">
  <img src="assets/screenshots/how-it-works.png" alt="How offing works: fetch politely, clean out noise, read the marketing signals, compare with the last snapshot, grade and alert" width="100%">
</p>

## What it catches

| Signal | Example | Level |
| --- | --- | --- |
| Price changes | Pro `$49 / month` → `$59 / month` | High |
| New offers and launches | "Black Friday: 40% off annual plans" | High |
| Headline and title | H1 rewritten around AI | High |
| Page removed or redirected | `/pricing` now returns 404 | High |
| Calls to action | "Book a demo" became "Start free trial" | Medium |
| Section headings and meta description | New "Enterprise" section | Medium |
| Ad and analytics pixels | TikTok Pixel added (new paid channel) | Medium |
| New pages in the sitemap | 14 new `/lp/` pages | Medium to High |
| Copy edits | Feature list changed | Low to Medium |
| Site stack | Moved from WordPress to Webflow | Low |

**It stays quiet when nothing real changed.** Dates, times, "5 minutes ago", copyright years, session tokens, cookie banners, hidden elements and bot-check pages are filtered out before anything is compared. A competitor's page that did not change produces no alert.

## Quick start: GitHub Action

1. Create a repository (private is fine) for your competitor watch.
2. Add `offing.yml`:

```yaml
ai:
  context: "We sell project management software to agencies."

watches:
  - name: Acme pricing
    competitor: Acme
    url: https://acme.com/pricing
    selector: main

  - name: Acme homepage
    competitor: Acme
    url: https://acme.com/

  - name: Acme new pages
    competitor: Acme
    sitemap: https://acme.com/sitemap.xml
    filter: ["/blog/", "/solutions/"]
```

3. Add `.github/workflows/offing.yml`:

```yaml
name: offing
on:
  schedule:
    - cron: "17 5 * * *"   # daily
  workflow_dispatch:

permissions:
  contents: write   # commit snapshots
  issues: write     # open an issue when something changes

jobs:
  watch:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: aijacob/offing@v1.0.1
        with:
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}   # optional
          slack-webhook: ${{ secrets.OFFING_SLACK_WEBHOOK }}     # optional
```

The first run saves a baseline. From then on, every change opens an issue with the full report, posts to Slack if you added a webhook, and commits the new snapshots to `.offing/`.

## Quick start: CLI

Requires Node 20 or newer.

```bash
npx github:aijacob/offing init      # writes offing.yml and the workflow
npx github:aijacob/offing peek https://acme.com/pricing
npx github:aijacob/offing check
```

`peek` shows exactly what offing reads from a page (title, headline, CTAs, prices, offers, pixels, stack) so you can tune a watch before saving it:

<p align="center">
  <img src="assets/screenshots/peek.png" alt="offing peek output for a pricing page: title, description, headline, CTAs, prices, offers, tracking pixels and site stack" width="860">
</p>

## The report

Each run writes `.offing/REPORT.md`, grouped by competitor and sorted by importance. Price changes come with the plan they belong to, and line-by-line copy changes sit in a collapsible diff underneath:

<p align="center">
  <img src="assets/screenshots/report.png" alt="An offing report: Acme pricing marked High, with a price table showing $49 to $59 per month for Pro, a new Black Friday offer, a rewritten headline, a new CTA, a TikTok pixel and a copy diff" width="760">
</p>

### AI briefing (optional)

Set `ANTHROPIC_API_KEY` and offing adds a short briefing at the top of the report, written by Claude: the most important move first, then for each competitor what changed, why it likely matters, and one response worth considering. Add `ai.context` with a sentence about your own business so the briefing judges relevance against you. Prefer OpenAI? Set `ai.provider: openai`, `ai.model`, and `OPENAI_API_KEY`.

Competitor pages are treated as untrusted data in the prompt, so text planted on a page cannot steer the briefing.

## Configuration

```yaml
settings:
  respect_robots: true      # skip URLs a site's robots.txt disallows
  notify_on: medium         # minimum level for alerts: low | medium | high
  delay: 1500               # ms between requests to the same site
  timeout: 25               # seconds per request
  user_agent: "offing/1.0"  # defaults to an honest offing user agent
  store: .offing            # where snapshots live
  max_copy_lines: 12        # copy diff lines shown per watch in reports

ai:
  enabled: auto             # auto | true | false
  provider: anthropic       # anthropic | openai
  model: claude-sonnet-5-5  # optional override
  context: "Who you are and who you compete with."

watches:
  - name: Rival pricing       # shown in reports (defaults to host + path)
    competitor: Rival         # groups watches in reports (defaults to the domain)
    url: https://rival.com/pricing
    selector: main            # only read this part of the page
    exclude: [".testimonials", "#chat-widget"]
    ignore: ["/\\d+ teams use Rival/"]   # strip counters that tick every day
    render: false             # true renders JavaScript with Playwright
    wait_for: ".plans"        # with render: wait for this element

  - name: Rival new pages
    competitor: Rival
    sitemap: https://rival.com/sitemap.xml   # sitemap indexes are followed
    filter: ["/blog/", "/lp/"]               # only report matching URLs
```

Selectors support tags, `#id`, `.class`, `[attr]`, `[attr=value]` (plus `^=`, `$=`, `*=`), descendants and comma lists. `ignore` and `filter` take plain text or `/regex/flags`.

## Commands

| Command | What it does |
| --- | --- |
| `offing init` | Create `offing.yml` and a daily workflow |
| `offing check` | Check every watch, save snapshots, write the report, send alerts |
| `offing check --only acme` | Check watches by name, id or competitor |
| `offing check --dry-run` | Compare without saving |
| `offing check --fail-on high` | Exit 1 when a high-level change appears |
| `offing check --json` | Machine-readable output |
| `offing peek <url>` | Preview what offing reads from a page (`--selector`, `--render`) |
| `offing history` | Recent changes across all competitors |
| `offing list` | Configured watches and when each was last checked |

## Alerts

| Channel | How |
| --- | --- |
| GitHub issue | Automatic in the Action (`open-issue: true`). Locally: `GITHUB_TOKEN` + `GITHUB_REPOSITORY` |
| Slack | `OFFING_SLACK_WEBHOOK` or the `slack-webhook` input |
| Anything else | `OFFING_WEBHOOK_URL` receives a JSON payload. Works with Zapier, Make and n8n, so you can route alerts to email, WhatsApp or a CRM |

Alerts only fire for changes at or above `settings.notify_on`.

<p align="center">
  <img src="assets/screenshots/alert.png" alt="An offing alert in a team chat channel listing three competitor changes at Acme and Northwind with their levels" width="680">
</p>

### Action inputs and outputs

| Input | Default | |
| --- | --- | --- |
| `config` | `offing.yml` | Config path |
| `only` | | Comma-separated watches to check |
| `anthropic-api-key` / `openai-api-key` | | AI briefing |
| `slack-webhook` / `webhook-url` | | Alerts |
| `open-issue` | `true` | Open an issue when something changes |
| `commit` | `true` | Commit snapshots to the repo |
| `fail-on` | | Fail the job on `low`, `medium` or `high` |
| `render` | `false` | Install Playwright for `render: true` watches |

Outputs: `changed`, `severity`, `errors`, `issue-url`, `report`.

## Claude Code skill

`skills/offing/SKILL.md` teaches Claude Code to pick the right competitor URLs, tune selectors with `peek`, write the config, schedule it, and turn reports into a briefing with recommended responses. Copy the folder into `~/.claude/skills/` (or your project's `.claude/skills/`), then ask Claude to "set up a competitor watch for these three companies".

## Polite by design

offing reads public pages the way a person checking a competitor's site would, and no more:

- It honors `robots.txt` by default and identifies itself with an honest user agent.
- It waits between requests to the same site and caps page size and timeouts.
- It does not log in, solve captchas or work around bot protection. When a site serves a challenge page, offing reports it and keeps your existing baseline instead of overwriting it.

Watch pages you are allowed to read, and check each site's terms if you are unsure.

## Programmatic use

Install with `npm i github:aijacob/offing`, then:

```js
import { loadConfig, runChecks, toMarkdown } from 'offing';

const config = loadConfig('offing.yml');
const run = await runChecks(config, { save: true });
console.log(toMarkdown(run));
```

## Development

```bash
npm test        # unit and end-to-end tests, no network needed
npm run lint
```

## License

Apache 2.0 © [Athul Iyju Jacob](https://athuliyjujacob.com)

**Using offing in your own project?** If you share it or something built on it, keep the [NOTICE](https://github.com/aijacob/offing/blob/main/NOTICE) file with it, as the license asks. A visible credit is optional and always welcome:

```md
[![Made with offing](https://img.shields.io/badge/made_with-offing-0E1A2B)](https://github.com/aijacob/offing)
```
