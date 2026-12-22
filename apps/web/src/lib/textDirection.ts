/** The side a message starts from: right to left when most of its letters are (Arabic, Hebrew, Urdu, Fulfulde in Adlam…), so a product name
 *  at the start of an Arabic answer doesn't turn the whole answer around. */
export function directionOf(text: string): 'rtl' | 'ltr' {
  const t = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, ' ');
  const rtl = t.match(/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{1E900}-\u{1E95F}]/gu)?.length ?? 0;
  return rtl > (t.match(/\p{L}/gu)?.length ?? 0) - rtl ? 'rtl' : 'ltr';
}
