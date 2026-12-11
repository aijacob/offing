// Programmatic API.
export { loadConfig, normalizeConfig } from './config.js';
export { runChecks, looksLikeChallenge } from './run.js';
export { extractPage, findPrices, findOffers } from './extract.js';
export { comparePages, compareSitemaps, diffLines } from './diff.js';
export { toMarkdown, toJSON } from './report.js';
export { summarize } from './ai.js';
export { parse, querySelectorAll } from './html.js';
export { parseYaml } from './yaml.js';
