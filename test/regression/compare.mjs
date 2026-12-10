// SCROLL regression net — additive-only comparison.
//
// A baseline ("golden") records what a released version exposes or does. The current tree may
// ADD (new keys, new enum members, new exports) but must not REMOVE or CHANGE anything the
// baseline recorded. `compareAdditive` returns one human-readable line per violation; an empty
// array means the current value is a compatible superset of the baseline.
//
// Encoding rules shared with the recorders:
//   · plain objects  → every baseline key must exist in current and compare recursively;
//   · { $set: [...] } → a serialized Set: every baseline member must still be a member;
//   · arrays of primitives → baseline elements must remain, in order (insertions allowed);
//   · other arrays   → same length, compared element by element;
//   · primitives     → strictly equal.

export function compareAdditive(baseline, current, at = '$', out = []) {
  if (out.length > 200) return out;
  if (baseline === null || typeof baseline !== 'object') {
    if (!Object.is(baseline, current)) out.push(`${at}: expected ${fmt(baseline)}, got ${fmt(current)}`);
    return out;
  }
  if (isSetEnc(baseline)) {
    if (!isSetEnc(current)) { out.push(`${at}: expected a set, got ${fmt(current)}`); return out; }
    const cur = new Set(current.$set.map((v) => JSON.stringify(v)));
    for (const m of baseline.$set) if (!cur.has(JSON.stringify(m))) out.push(`${at}: set member ${fmt(m)} was removed`);
    return out;
  }
  if (Array.isArray(baseline)) {
    if (!Array.isArray(current)) { out.push(`${at}: expected an array, got ${fmt(current)}`); return out; }
    if (baseline.every(isPrimitive) && current.every(isPrimitive)) {
      // Ordered: every baseline element must still appear, in the same relative order and with
      // the same multiplicity (a subsequence). Insertions pass; removals and reorders fail.
      let j = 0;
      for (const m of baseline) {
        const key = JSON.stringify(m);
        while (j < current.length && JSON.stringify(current[j]) !== key) j++;
        if (j >= current.length) {
          const want = baseline.filter((v) => JSON.stringify(v) === key).length;
          const have = current.filter((v) => JSON.stringify(v) === key).length;
          out.push(`${at}: element ${fmt(m)} ${have >= want ? 'moved out of its recorded order' : 'was removed'}`);
          return out;
        }
        j++;
      }
      return out;
    }
    if (baseline.length !== current.length) {
      out.push(`${at}: expected ${baseline.length} item(s), got ${current.length}`);
      return out;
    }
    baseline.forEach((b, i) => compareAdditive(b, current[i], `${at}[${i}]`, out));
    return out;
  }
  if (current === null || typeof current !== 'object' || Array.isArray(current)) {
    out.push(`${at}: expected an object, got ${fmt(current)}`);
    return out;
  }
  for (const k of Object.keys(baseline)) {
    if (!Object.prototype.hasOwnProperty.call(current, k)) { out.push(`${at}.${k}: was removed`); continue; }
    compareAdditive(baseline[k], current[k], `${at}.${k}`, out);
  }
  return out;
}

function isSetEnc(v) { return v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.$set) && Object.keys(v).length === 1; }
function isPrimitive(v) { return v === null || ['string', 'number', 'boolean'].includes(typeof v); }
function fmt(v) {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : (s.length > 120 ? s.slice(0, 117) + '...' : s);
}

// Serialize an arbitrary exported value into the golden encoding. Functions keep only their
// arity and kind (the signature is the contract, not the body); Sets and Maps become sorted
// arrays; cycles and very deep values are cut so huge registries cannot bloat the golden.
export function encodeValue(value, depth = 0, seen = new WeakSet()) {
  if (value === undefined) return { $undefined: true };
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
    return typeof value === 'number' && !Number.isFinite(value) ? { $number: String(value) } : value;
  }
  if (typeof value === 'bigint') return { $bigint: String(value) };
  if (typeof value === 'symbol') return { $symbol: String(value.description || '') };
  if (typeof value === 'function') {
    const src = Function.prototype.toString.call(value);
    const isClass = /^class[\s{]/.test(src);
    const enc = { $fn: isClass ? 'class' : 'function', arity: value.length };
    const params = isClass ? null : signatureOf(src);
    if (params) enc.params = params;
    return enc;
  }
  if (depth > 6) return { $deep: true };
  if (seen.has(value)) return { $cycle: true };
  seen.add(value);
  try { return encodeObject(value, depth, seen); } finally { seen.delete(value); }
}

function encodeObject(value, depth, seen) {
  if (value instanceof Set) {
    return { $set: [...value].map((v) => encodeValue(v, depth + 1, seen)).sort(byJson) };
  }
  if (value instanceof Map) {
    const o = {};
    for (const [k, v] of [...value.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) o[String(k)] = encodeValue(v, depth + 1, seen);
    return { $map: o };
  }
  if (value instanceof RegExp) return { $regexp: String(value) };
  if (value instanceof Date) return { $date: true };
  if (Array.isArray(value)) return value.slice(0, 500).map((v) => encodeValue(v, depth + 1, seen));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return { $instance: proto?.constructor?.name || 'unknown' };
  const o = {};
  for (const k of Object.keys(value).sort()) o[k] = encodeValue(value[k], depth + 1, seen);
  return o;
}

function byJson(a, b) { const x = JSON.stringify(a); const y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; }

// Best-effort reading of a function's parameter list. Positional parameters are kept as
// { "#0": "<default source or empty>" }; a destructured options object contributes one key per option with the
// source text of its default ("" when none), so renaming or dropping an option, or changing a
// default, shows up as an incompatible change while adding an option stays additive.
// Remove // and /* */ comments from function source. A small lexer: strings, template literals
// (with nested ${ } expressions) and regex literals (with [ ] classes) are copied as they are.
function stripComments(src) {
  let out = '';
  const stack = []; // 'tpl' while inside a template literal, 'expr' for each ${ ... } / { ... } inside one
  let prevSig = ''; // last significant (non-space) character emitted outside comments
  const regexCanStart = () => prevSig === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prevSig) || /\b(?:return|typeof|case|do|else|in|of|new|void|delete|throw|yield|await)$/.test(out);
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    const top = stack[stack.length - 1];
    if (top === 'tpl') {
      out += ch;
      if (ch === '\\') { out += next || ''; i++; continue; }
      if (ch === '`') { stack.pop(); prevSig = '`'; continue; }
      if (ch === '$' && next === '{') { out += '{'; i++; stack.push('expr'); prevSig = '{'; }
      continue;
    }
    if (ch === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; continue; }
    if (ch === '/' && next === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; out += ' '; continue; }
    if (ch === "'" || ch === '"') {
      out += ch;
      for (i++; i < src.length; i++) { out += src[i]; if (src[i] === '\\') { out += src[i + 1] || ''; i++; continue; } if (src[i] === ch) break; }
      prevSig = ch; continue;
    }
    if (ch === '`') { out += ch; stack.push('tpl'); continue; }
    if (ch === '/' && regexCanStart()) {
      out += ch; let inClass = false;
      for (i++; i < src.length; i++) {
        const c = src[i]; out += c;
        if (c === '\\') { out += src[i + 1] || ''; i++; continue; }
        if (c === '[') inClass = true; else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
        else if (c === '\n') break;
      }
      prevSig = '/'; continue;
    }
    if (ch === '{' && stack.length) stack.push('expr');
    if (ch === '}' && top === 'expr') { stack.pop(); out += ch; prevSig = '}'; continue; }
    out += ch;
    if (!/\s/.test(ch)) prevSig = ch;
  }
  return out;
}

export function signatureOf(rawSrc) {
  const src = stripComments(rawSrc);
  const arrowSingle = src.match(/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/);
  if (arrowSingle) return { '#0': '' };
  const open = src.indexOf('(');
  if (open < 0) return null;
  const head = src.slice(0, open);
  if (/=>/.test(head)) return null;
  let depth = 0;
  let end = -1;
  let quote = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (quote) { if (ch === '\\') { i++; continue; } if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end < 0) return null;
  const inner = src.slice(open + 1, end);
  const out = {};
  splitTop(inner).forEach((part, idx) => {
    const p = part.trim();
    if (!p) return;
    if (p.startsWith('{')) {
      const close = matchClose(p, 0);
      const body = p.slice(1, close);
      for (const ent of splitTop(body)) {
        const e = ent.trim();
        if (!e || e.startsWith('...')) continue;
        const eq = topIndexOf(e, '=');
        const lhs = (eq < 0 ? e : e.slice(0, eq)).trim();
        const key = lhs.split(':')[0].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(key)) out[key] = eq < 0 ? '' : squash(e.slice(eq + 1));
      }
    } else {
      const eq = topIndexOf(p, '=');
      // Positional names are not part of the contract; only rest-ness and defaults are.
      out['#' + idx] = p.startsWith('...') ? '...' : (eq < 0 ? '' : squash(p.slice(eq + 1)));
    }
  });
  return out;
}

function squash(s) { return String(s).replace(/\s+/g, ' ').trim(); }
function matchClose(s, start) {
  let depth = 0; let quote = null;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (quote) { if (ch === '\\') { i++; continue; } if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') { depth--; if (depth === 0) return i; }
  }
  return s.length;
}
function splitTop(s) {
  const parts = []; let depth = 0; let quote = null; let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) { cur += ch; if (ch === '\\') { cur += s[++i] || ''; continue; } if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}
function topIndexOf(s, target) {
  let depth = 0; let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) { if (ch === '\\') { i++; continue; } if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') depth--;
    else if (ch === target && depth === 0 && s[i + 1] !== '>' && s[i - 1] !== '=' && s[i + 1] !== '=') return i;
  }
  return -1;
}
