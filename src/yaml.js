// A small YAML reader for offing config files: nested maps, lists, lists of maps,
// quoted and plain scalars, inline [a, b] lists and comments. Anchors, block
// scalars and multi-document files are not supported and raise a clear error.

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? `offing.yml line ${line}: ${message}` : message);
  }
}

function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q && s[i - 1] !== '\\') q = null; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function splitInline(src) {
  const out = [];
  let buf = '';
  let q = null;
  for (const c of src) {
    if (q) { buf += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; buf += c; continue; }
    if (c === ',') { out.push(buf.trim()); buf = ''; continue; }
    buf += c;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

export function scalar(raw, lineNo) {
  const v = raw.trim();
  if (v === '' || v === '~' || v === 'null') return null;
  if (v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === 'no' || v === 'off') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith('"')) {
    if (!v.endsWith('"') || v.length < 2) throw new YamlError('unterminated double-quoted string', lineNo);
    return JSON.parse(v);
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) throw new YamlError('unterminated single-quoted string', lineNo);
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v.startsWith('[')) {
    if (!v.endsWith(']')) throw new YamlError('unterminated inline list', lineNo);
    const inner = v.slice(1, -1).trim();
    return inner ? splitInline(inner).map((x) => scalar(x, lineNo)) : [];
  }
  if (v.startsWith('{')) {
    if (!v.endsWith('}')) throw new YamlError('unterminated inline map', lineNo);
    const obj = {};
    const inner = v.slice(1, -1).trim();
    for (const pair of inner ? splitInline(inner) : []) {
      const k = pair.indexOf(':');
      if (k === -1) throw new YamlError(`expected "key: value" in inline map, got "${pair}"`, lineNo);
      obj[pair.slice(0, k).trim()] = scalar(pair.slice(k + 1), lineNo);
    }
    return obj;
  }
  if (/^[|>][-+]?$/.test(v)) throw new YamlError('block scalars (| and >) are not supported; use a quoted string', lineNo);
  if (v.startsWith('&') || v.startsWith('*')) throw new YamlError('anchors and aliases are not supported', lineNo);
  return v;
}

function keyValue(content, lineNo) {
  // Key may be quoted. Find the first ": " (or trailing ":") outside quotes.
  let q = null;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === ':' && (i === content.length - 1 || content[i + 1] === ' ')) {
      let key = content.slice(0, i).trim();
      if (/^["'].*["']$/.test(key)) key = key.slice(1, -1);
      return { key, rest: content.slice(i + 1).trim() };
    }
  }
  return null;
}

export function parseYaml(text) {
  if (/^---\s*$/m.test(text.replace(/^---\s*\n/, ''))) throw new YamlError('multiple YAML documents are not supported');
  const lines = [];
  String(text).split(/\r?\n/).forEach((raw, idx) => {
    if (/^\s*---\s*$/.test(raw) && !lines.length) return;
    if (raw.includes('\t') && /^\s*\t/.test(raw)) throw new YamlError('tabs are not allowed for indentation', idx + 1);
    const noComment = stripComment(raw);
    if (!noComment.trim()) return;
    const indent = noComment.length - noComment.trimStart().length;
    lines.push({ indent, content: noComment.trim(), no: idx + 1 });
  });

  let pos = 0;

  function parseBlock(indent) {
    if (pos >= lines.length) return null;
    const first = lines[pos];
    if (first.content.startsWith('- ') || first.content === '-') return parseList(first.indent);
    return parseMap(indent);
  }

  function parseMap(indent) {
    const obj = {};
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent < indent) break;
      if (line.indent > indent) throw new YamlError('unexpected indentation', line.no);
      if (line.content.startsWith('- ')) break;
      const kv = keyValue(line.content, line.no);
      if (!kv) throw new YamlError(`expected "key: value", got "${line.content}"`, line.no);
      pos++;
      if (kv.rest === '') {
        const next = lines[pos];
        if (next && (next.indent > indent || (next.indent === indent && next.content.startsWith('- ')))) {
          obj[kv.key] = parseBlock(next.indent);
        } else obj[kv.key] = null;
      } else obj[kv.key] = scalar(kv.rest, line.no);
    }
    return obj;
  }

  function parseList(indent) {
    const arr = [];
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent !== indent || !(line.content.startsWith('- ') || line.content === '-')) {
        if (line.indent > indent) throw new YamlError('unexpected indentation', line.no);
        break;
      }
      const item = line.content === '-' ? '' : line.content.slice(2).trim();
      if (item === '') {
        pos++;
        const next = lines[pos];
        arr.push(next && next.indent > indent ? parseBlock(next.indent) : null);
        continue;
      }
      const kv = keyValue(item, line.no);
      if (kv && !/^["'[{]/.test(item)) {
        // A list item that starts a map: re-read it as a map at the item's indent.
        const itemIndent = indent + (line.content.length - item.length);
        lines[pos] = { indent: itemIndent, content: item, no: line.no };
        arr.push(parseMap(itemIndent));
      } else {
        pos++;
        arr.push(scalar(item, line.no));
      }
    }
    return arr;
  }

  const result = parseBlock(lines[0]?.indent ?? 0) ?? {};
  if (pos < lines.length) throw new YamlError('could not parse this line', lines[pos].no);
  return result;
}
