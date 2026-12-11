// A small, tolerant HTML parser with just enough selector support for offing.
// No dependencies. It is not a spec-complete parser; it is built to read
// marketing pages reliably and to survive messy markup.

const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
]);

const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'xmp']);

// Opening one of these closes an open sibling of the listed kinds.
const AUTO_CLOSE = {
  p: ['p'],
  li: ['li'],
  dt: ['dt', 'dd'],
  dd: ['dt', 'dd'],
  option: ['option'],
  tr: ['tr', 'td', 'th'],
  td: ['td', 'th'],
  th: ['td', 'th'],
};

// Opening one of these implicitly ends an open <p>, as browsers do.
const CLOSES_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'menu',
  'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);

// Block-level tags start a new line in extracted text.
export const BLOCK = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'dialog', 'div',
  'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section',
  'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', 'button',
  'option', 'label', 'caption', 'body', 'html',
]);

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-',
  hellip: '...', copy: '(c)', reg: '(R)', trade: '(TM)', euro: '€', pound: '£', yen: '¥',
  cent: '¢', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', bull: '·', middot: '·',
  times: 'x', laquo: '«', raquo: '»', rarr: '→', larr: '←', check: '✓', thinsp: ' ',
  ensp: ' ', emsp: ' ', zwj: '', zwnj: '', shy: '', deg: '°', frac12: '½', para: '¶',
  sect: '§', dollar: '$', percnt: '%', num: '#', excl: '!', quest: '?', colon: ':',
  comma: ',', period: '.', lpar: '(', rpar: ')', plus: '+', equals: '=', sol: '/',
};

export function decodeEntities(str) {
  if (!str || str.indexOf('&') === -1) return str;
  return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    const v = NAMED_ENTITIES[body.toLowerCase()];
    return v === undefined ? m : v;
  });
}

function parseAttrs(src) {
  const attrs = {};
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1].toLowerCase();
    if (name in attrs) continue;
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decodeEntities(val);
  }
  return attrs;
}

function el(tag, attrs, parent) {
  return { type: 'el', tag, attrs, children: [], parent };
}

export function parse(html) {
  const root = el('#root', {}, null);
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const s = String(html || '');
  let i = 0;
  const n = s.length;

  const pushText = (text) => {
    if (!text) return;
    top().children.push({ type: 'text', text, parent: top() });
  };

  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt === -1) { pushText(s.slice(i)); break; }
    if (lt > i) pushText(s.slice(i, lt));
    i = lt;

    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      pushText(s.slice(i + 9, end === -1 ? n : end));
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (s[i + 1] === '!' || s[i + 1] === '?') {
      const end = s.indexOf('>', i);
      i = end === -1 ? n : end + 1;
      continue;
    }

    // End tag
    if (s[i + 1] === '/') {
      const m = /^<\/\s*([a-zA-Z][\w:-]*)[^>]*>/.exec(s.slice(i, i + 200));
      if (!m) { pushText('<'); i += 1; continue; }
      const tag = m[1].toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag) { stack.length = k; break; }
      }
      i += m[0].length;
      continue;
    }

    // Start tag: find the closing '>' while respecting quoted attribute values.
    const nameMatch = /^<([a-zA-Z][\w:-]*)/.exec(s.slice(i, i + 100));
    if (!nameMatch) { pushText('<'); i += 1; continue; }
    let j = i + nameMatch[0].length;
    let quote = null;
    while (j < n) {
      const c = s[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    const tag = nameMatch[1].toLowerCase();
    let attrSrc = s.slice(i + nameMatch[0].length, j);
    const selfClosing = /\/\s*$/.test(attrSrc);
    if (selfClosing) attrSrc = attrSrc.replace(/\/\s*$/, '');
    i = j + 1;

    const closes = AUTO_CLOSE[tag];
    if (closes && closes.includes(top().tag)) stack.pop();
    else if (CLOSES_P.has(tag) && top().tag === 'p') stack.pop();

    const node = el(tag, parseAttrs(attrSrc), top());
    top().children.push(node);

    if (VOID.has(tag) || selfClosing) continue;

    if (RAW_TEXT.has(tag)) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = s.slice(i);
      const cm = closeRe.exec(rest);
      const content = cm ? rest.slice(0, cm.index) : rest;
      if (content) node.children.push({ type: 'text', text: content, parent: node, raw: true });
      i += cm ? cm.index + cm[0].length : rest.length;
      continue;
    }
    stack.push(node);
  }
  return root;
}

// ---------- traversal ----------

export function* walk(node) {
  for (const child of node.children || []) {
    yield child;
    if (child.type === 'el') yield* walk(child);
  }
}

export function elements(node, tag) {
  const out = [];
  for (const c of walk(node)) if (c.type === 'el' && (!tag || c.tag === tag)) out.push(c);
  return out;
}

export function classList(node) {
  return (node.attrs?.class || '').split(/\s+/).filter(Boolean);
}

// ---------- selectors: tag, #id, .class, [attr], [attr=val], descendant combinator, commas ----------

function parseCompound(src) {
  const part = { tag: null, id: null, classes: [], attrs: [] };
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w:-]+)\s*(?:([*^$~|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*\]|(\*)/g;
  let m;
  let consumed = 0;
  while ((m = re.exec(src))) {
    if (m.index !== consumed) throw new Error(`Unsupported selector: "${src}"`);
    consumed = re.lastIndex;
    if (m[1]) part.tag = m[1].toLowerCase();
    else if (m[2]) part.id = m[2];
    else if (m[3]) part.classes.push(m[3]);
    else if (m[4]) part.attrs.push({ name: m[4].toLowerCase(), op: m[5] || null, value: m[6] ?? m[7] ?? m[8] ?? '' });
  }
  if (consumed !== src.length) throw new Error(`Unsupported selector: "${src}"`);
  return part;
}

export function compileSelector(selector) {
  return String(selector)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.split(/\s+/).map(parseCompound));
}

function matchesCompound(node, part) {
  if (node.type !== 'el') return false;
  if (part.tag && node.tag !== part.tag) return false;
  if (part.id && node.attrs.id !== part.id) return false;
  if (part.classes.length) {
    const cls = classList(node);
    for (const c of part.classes) if (!cls.includes(c)) return false;
  }
  for (const a of part.attrs) {
    if (!(a.name in node.attrs)) return false;
    const v = node.attrs[a.name];
    switch (a.op) {
      case null: break;
      case '=': if (v !== a.value) return false; break;
      case '*=': if (!v.includes(a.value)) return false; break;
      case '^=': if (!v.startsWith(a.value)) return false; break;
      case '$=': if (!v.endsWith(a.value)) return false; break;
      case '~=': if (!v.split(/\s+/).includes(a.value)) return false; break;
      case '|=': if (!(v === a.value || v.startsWith(`${a.value}-`))) return false; break;
      default: return false;
    }
  }
  return true;
}

function matchesChain(node, chain) {
  if (!matchesCompound(node, chain[chain.length - 1])) return false;
  let k = chain.length - 2;
  let cur = node.parent;
  while (k >= 0 && cur) {
    if (matchesCompound(cur, chain[k])) k--;
    cur = cur.parent;
  }
  return k < 0;
}

export function matches(node, compiled) {
  return compiled.some((chain) => matchesChain(node, chain));
}

export function querySelectorAll(root, selector) {
  const compiled = typeof selector === 'string' ? compileSelector(selector) : selector;
  const out = [];
  for (const c of walk(root)) if (c.type === 'el' && matches(c, compiled)) out.push(c);
  return out;
}

// ---------- text ----------

const SKIP_TEXT = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'canvas', 'head', 'title',
  'select', 'object', 'video', 'audio', 'picture', 'map',
]);

export function textContent(node, opts = {}) {
  const { exclude = null } = opts;
  const parts = [];
  const visit = (n) => {
    if (n.type === 'text') { if (!n.raw) parts.push(decodeEntities(n.text)); return; }
    if (n.type !== 'el') return;
    if (n.tag !== '#root' && SKIP_TEXT.has(n.tag)) return;
    if (exclude && n.tag !== '#root' && matches(n, exclude)) return;
    if (n.attrs?.hidden !== undefined) return;
    const block = BLOCK.has(n.tag);
    if (block) parts.push('\n');
    if (n.tag === 'img' && n.attrs.alt) parts.push(` ${n.attrs.alt} `);
    if (n.tag === 'input' && /^(submit|button)$/i.test(n.attrs.type || '') && n.attrs.value) parts.push(` ${n.attrs.value} `);
    for (const c of n.children) visit(c);
    if (block) parts.push('\n');
    else if (n.tag === 'span' || n.tag === 'a' || n.tag === 'strong' || n.tag === 'em') parts.push('');
  };
  visit(node);
  return parts.join('');
}

export function inlineText(node) {
  return textContent(node).replace(/\s+/g, ' ').trim();
}
