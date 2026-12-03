// Minimal, safe XML parser for bank statements (CAMT.053). No dependencies, no network, no DTDs:
// - element and attribute names lose their namespace prefix ('ns2:Document' -> 'Document');
// - the five predefined entities and numeric character references are decoded; anything else
//   (including entities declared in a DOCTYPE) is left as literal text, so there is no entity
//   expansion attack surface;
// - CDATA, comments, processing instructions and the XML declaration are handled;
// - iterative (no recursion while parsing), with a nesting limit.

export class XmlError extends Error {}

export interface XmlElement {
  /** Local name (prefix stripped). */
  name: string;
  /** Attributes by local name; xmlns declarations are dropped. */
  attrs: Record<string, string>;
  children: XmlElement[];
  /** Concatenated character data directly inside this element (text + CDATA), untrimmed. */
  text: string;
}

const MAX_DEPTH = 256;

const PREDEFINED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decodes predefined entities and character references. Unknown entities stay literal. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][\w.-]*);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      const valid = cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
      return valid ? String.fromCodePoint(cp) : whole;
    }
    return PREDEFINED[body] ?? whole;
  });
}

function localName(qname: string): string {
  const i = qname.indexOf(':');
  return i >= 0 ? qname.slice(i + 1) : qname;
}

const NAME_START = /[A-Za-z_:À-￿]/;
const NAME_CHAR = /[A-Za-z0-9_:.\-·À-￿]/;

/**
 * Parses an XML document. Returns the top-level elements (normally exactly one; several roots are
 * tolerated because some banks concatenate documents). Throws XmlError on malformed input.
 */
export function parseXml(input: string): XmlElement[] {
  const s = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const n = s.length;
  const roots: XmlElement[] = [];
  const stack: XmlElement[] = [];
  let i = 0;

  function fail(msg: string): never {
    const line = s.slice(0, i).split('\n').length;
    throw new XmlError(`${msg} (regel ${line})`);
  }

  const appendText = (t: string) => {
    if (!t) return;
    const top = stack[stack.length - 1];
    if (top) top.text += t;
    else if (t.trim()) fail('Tekst buiten het hoofdelement');
  };

  const readName = (): string => {
    const start = i;
    if (i >= n || !NAME_START.test(s[i])) fail('Ongeldige naam');
    i++;
    while (i < n && NAME_CHAR.test(s[i])) i++;
    return s.slice(start, i);
  };

  const skipSpace = () => {
    while (i < n && (s[i] === ' ' || s[i] === '\n' || s[i] === '\t' || s[i] === '\r')) i++;
  };

  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      appendText(decodeEntities(s.slice(i)));
      i = n;
      break;
    }
    if (lt > i) appendText(decodeEntities(s.slice(i, lt)));
    i = lt;

    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end < 0) fail('Commentaar niet afgesloten');
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end < 0) fail('CDATA-sectie niet afgesloten');
      if (!stack.length) fail('CDATA buiten het hoofdelement');
      stack[stack.length - 1].text += s.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end < 0) fail('Verwerkingsinstructie niet afgesloten');
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!DOCTYPE', i) || s.startsWith('<!doctype', i)) {
      // Skipped entirely, including an internal subset in [...]. Declared entities are never expanded.
      let depth = 0;
      let j = i + 9;
      let quote: string | null = null;
      for (; j < n; j++) {
        const c = s[j];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      if (j >= n) fail('DOCTYPE niet afgesloten');
      i = j + 1;
      continue;
    }
    if (s.startsWith('</', i)) {
      i += 2;
      const name = localName(readName());
      skipSpace();
      if (s[i] !== '>') fail('Ongeldige sluittag');
      i++;
      const top = stack.pop();
      if (!top) fail(`Onverwachte sluittag </${name}>`);
      if (top.name !== name) fail(`Sluittag </${name}> past niet bij <${top.name}>`);
      continue;
    }

    // Start tag
    i++;
    const el: XmlElement = { name: localName(readName()), attrs: {}, children: [], text: '' };
    let selfClosing = false;
    for (;;) {
      skipSpace();
      if (i >= n) fail(`Tag <${el.name}> niet afgesloten`);
      if (s[i] === '>') {
        i++;
        break;
      }
      if (s[i] === '/' && s[i + 1] === '>') {
        i += 2;
        selfClosing = true;
        break;
      }
      const qname = readName();
      skipSpace();
      if (s[i] !== '=') fail(`Attribuut ${qname} zonder waarde`);
      i++;
      skipSpace();
      const q = s[i];
      if (q !== '"' && q !== "'") fail(`Attribuut ${qname} zonder aanhalingstekens`);
      const end = s.indexOf(q, i + 1);
      if (end < 0) fail(`Attribuut ${qname} niet afgesloten`);
      const value = decodeEntities(s.slice(i + 1, end));
      i = end + 1;
      if (qname === 'xmlns' || qname.startsWith('xmlns:')) continue;
      el.attrs[localName(qname)] = value;
    }

    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(el);
    else roots.push(el);
    if (!selfClosing) {
      if (stack.length >= MAX_DEPTH) fail('Te diep geneste elementen');
      stack.push(el);
    }
  }

  if (stack.length) fail(`Element <${stack[stack.length - 1].name}> niet afgesloten`);
  if (!roots.length) throw new XmlError('Geen XML-elementen gevonden');
  return roots;
}

// ---------- Navigation helpers ----------

/** First direct child with this local name. */
export function child(el: XmlElement | null | undefined, name: string): XmlElement | null {
  if (!el) return null;
  for (const c of el.children) if (c.name === name) return c;
  return null;
}

/** All direct children with this local name. */
export function childrenNamed(el: XmlElement | null | undefined, name: string): XmlElement[] {
  return el ? el.children.filter((c) => c.name === name) : [];
}

/** First element at a '/'-separated path of local names, e.g. at(stmt, 'Acct/Id/IBAN'). */
export function at(el: XmlElement | null | undefined, path: string): XmlElement | null {
  let cur: XmlElement | null = el ?? null;
  for (const part of path.split('/')) {
    cur = child(cur, part);
    if (!cur) return null;
  }
  return cur;
}

/** All elements matching a path (every branch is followed). */
export function allAt(el: XmlElement | null | undefined, path: string): XmlElement[] {
  let cur: XmlElement[] = el ? [el] : [];
  for (const part of path.split('/')) cur = cur.flatMap((c) => childrenNamed(c, part));
  return cur;
}

/** Trimmed text at a path, or null when the element is missing or empty. */
export function textAt(el: XmlElement | null | undefined, path: string): string | null {
  const t = at(el, path)?.text.trim();
  return t ? t : null;
}

/** Depth-first search for all descendants (and the element itself) with this local name. */
export function findAll(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const todo: XmlElement[] = [el];
  while (todo.length) {
    const cur = todo.pop()!;
    if (cur.name === name) out.push(cur);
    for (let k = cur.children.length - 1; k >= 0; k--) todo.push(cur.children[k]);
  }
  return out;
}

/**
 * Converts an element to a plain JSON-friendly object for raw_json: attributes as '@name', text as
 * '#text' (or the bare string for leaf elements without attributes), repeated children as arrays.
 */
export function toPlain(el: XmlElement, exclude: ReadonlySet<string> = new Set()): unknown {
  const text = el.text.trim();
  const attrs = Object.entries(el.attrs);
  const kids = el.children.filter((c) => !exclude.has(c.name));
  if (!kids.length && !attrs.length) return text;
  const o: Record<string, unknown> = {};
  for (const [k, v] of attrs) o[`@${k}`] = v;
  if (text) o['#text'] = text;
  for (const c of kids) {
    const v = toPlain(c, exclude);
    const prev = o[c.name];
    if (prev === undefined) o[c.name] = v;
    else if (Array.isArray(prev)) prev.push(v);
    else o[c.name] = [prev, v];
  }
  return o;
}
