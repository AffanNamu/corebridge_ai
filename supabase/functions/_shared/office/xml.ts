// XML helpers shared by the XLSX and PPTX writers.

/** Escapes text for XML and drops characters XML 1.0 does not allow (they make Office refuse the file). */
export function esc(s: string): string {
  return s
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/**
 * Checks that an XML part is well formed: one root, every tag closed in order, attributes quoted, entities known.
 * Returns the problem, or null. This is the check ARO runs on every part of a file before saving it.
 */
export function xmlProblem(xml: string): string | null {
  let i = 0;
  if (xml.startsWith('<?xml')) {
    const end = xml.indexOf('?>');
    if (end < 0) return 'The XML declaration is not closed.';
    i = end + 2;
  }
  const stack: string[] = [];
  let roots = 0;
  const name = /^[A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?/;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    const text = xml.slice(i, lt < 0 ? xml.length : lt);
    if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(text)) return 'Text has an unescaped "&".';
    if (!stack.length && text.trim()) return 'There is text outside the root element.';
    if (lt < 0) break;
    const close = xml.indexOf('>', lt);
    if (close < 0) return 'A tag is not closed.';
    const tag = xml.slice(lt + 1, close);
    i = close + 1;
    if (tag.startsWith('/')) {
      const n = tag.slice(1).trim();
      if (stack.pop() !== n) return `</${n}> does not match the open tag.`;
      continue;
    }
    if (tag.startsWith('?') || tag.startsWith('!')) continue;
    const selfClosing = tag.endsWith('/');
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const m = name.exec(body);
    if (!m) return `<${body.slice(0, 20)}> is not a valid tag.`;
    const attrs = body.slice(m[0].length);
    if (!/^(\s+[A-Za-z_][\w.\-:]*\s*=\s*("[^"<]*"|'[^'<]*'))*\s*$/.test(attrs)) return `<${m[0]}> has a malformed attribute.`;
    if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(attrs)) return `<${m[0]}> has an unescaped "&" in an attribute.`;
    if (!stack.length) roots++;
    if (roots > 1) return 'There is more than one root element.';
    if (!selfClosing) stack.push(m[0]);
  }
  if (stack.length) return `<${stack[stack.length - 1]}> is never closed.`;
  if (!roots) return 'There is no root element.';
  return null;
}
