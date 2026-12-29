# Changelog

## Unreleased

- The license is now Apache 2.0 instead of MIT, with a NOTICE file that credits Athul Iyju Jacob. Versions already released stay under MIT.

## 1.0.1 (2026-12-11)

- Terminal and Slack alerts show the top three reasons per change plus a count, instead of every reason.
- Colored output honors `FORCE_COLOR`, so CI logs can keep colors.
- README visuals: animated run, how-it-works diagram, peek, report and alert screenshots.

## 1.0.0 (2026-12-11)

First release.

- Watches competitor pages and sitemaps, and reports what changed since the last run.
- Detects price changes (with plan context), offers and launches, headlines, titles, meta descriptions, calls to action, section headings, copy edits, tracking pixels (19 ad and analytics tags), site stack, removed pages and redirects.
- Filters noise: dates, times, relative times, copyright years, tokens, cookie banners, hidden elements and bot-check pages.
- Grades every change as low, medium or high, and alerts only above your threshold.
- Markdown report grouped by competitor, JSON output, and history log.
- Optional AI briefing with Claude or OpenAI, with competitor content treated as untrusted data.
- Alerts to GitHub issues, Slack and any webhook.
- GitHub Action that runs on a schedule and commits snapshots so git keeps the history.
- Claude Code skill for setting up watches and reading reports.
- Honors robots.txt, identifies itself honestly and rate-limits per site.
- Optional Playwright rendering for JavaScript-heavy pages.
- Zero runtime dependencies.
