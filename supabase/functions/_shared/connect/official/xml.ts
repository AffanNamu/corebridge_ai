// A small XML reader for AWS's answers (STS, EC2, S3). Elements become objects; repeated children become arrays; text
// becomes strings. No attributes, no DTDs, no entities beyond the five standard ones and numeric ones. Size-capped by
// the caller (OfficialClient reads at most a few MB).

export type XmlValue = string | XmlObject | XmlValue[];
export interface XmlObject {
  [name: string]: XmlValue;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e] ?? m;
  });
}

/** Parses a document; the result has the root element's name as its only key. Throws on malformed input. */
export function parseXml(text: string): XmlObject {
  const src = text.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) throw new Error('XML with a DTD is not read.');
  const tag = /<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>|<!\[CDATA\[([\s\S]*?)\]\]>/g;
  type Frame = { name: string; children: [string, XmlValue][]; text: string };
  const root: Frame = { name: '#root', children: [], text: '' };
  const stack: Frame[] = [root];
  let last = 0;
  let depth = 0;
  for (let m = tag.exec(src); m; m = tag.exec(src)) {
    const top = stack[stack.length - 1];
    top.text += decode(src.slice(last, m.index));
    last = tag.lastIndex;
    if (m[5] !== undefined) {
      top.text += m[5];
      continue;
    }
    const [, close, name, , self] = m;
    if (close) {
      const done = stack.pop();
      if (!done || done.name !== name || !stack.length) throw new Error('Malformed XML.');
      stack[stack.length - 1].children.push([name, value(done)]);
      depth--;
    } else if (self) {
      top.children.push([name, '']);
    } else {
      if (++depth > 64) throw new Error('XML nested too deeply.');
      stack.push({ name, children: [], text: '' });
    }
  }
  if (stack.length !== 1 || root.children.length !== 1) throw new Error('Malformed XML.');
  const [name, v] = root.children[0];
  return { [name]: v };
}

function value(f: { children: [string, XmlValue][]; text: string }): XmlValue {
  if (!f.children.length) return f.text.trim();
  const out: XmlObject = {};
  const lists = new Set<string>();
  for (const [k, v] of f.children) {
    if (!Object.hasOwn(out, k)) out[k] = v;
    else if (lists.has(k)) (out[k] as XmlValue[]).push(v);
    else {
      out[k] = [out[k], v];
      lists.add(k);
    }
  }
  return out;
}

/** The value at a path of element names, or undefined. */
export function at(v: XmlValue | undefined, ...path: string[]): XmlValue | undefined {
  let cur = v;
  for (const p of path) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as XmlObject)[p];
  }
  return cur;
}

/** A list element's items: AWS writes them as repeated <item> (or <member>, <Bucket>) children. */
export function items(v: XmlValue | undefined, child: string): XmlValue[] {
  const x = at(v, child);
  if (x === undefined) return [];
  return Array.isArray(x) ? x : [x];
}

export const text = (v: XmlValue | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
