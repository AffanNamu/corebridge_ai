// Workbooks and slide decks ARO makes (sheet.xlsx, slides.pptx): what was checked, in one line.

import type { Asset } from './api';

const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`);

export const isSpreadsheet = (mime: string | undefined) => !!mime && mime.includes('spreadsheetml');
export const isSlides = (mime: string | undefined) => !!mime && mime.includes('presentationml');

/** A text or a video with a picture beside it: a poster, a 3D render, or the sheet of an electronics design. */
export const hasThumbnail = (a: Pick<Asset, 'kind' | 'meta'>): boolean =>
  ((a.kind === 'video' || a.kind === 'text') && !!a.meta?.poster_path) || (a.kind === 'model3d' && !!a.meta?.thumbnail_path);

/** "Tested in software: 24 of 24 checks passed · rules proven · 110.4 MHz", for a circuit or chip ARO designed; null for others. */
export function electronicsSummary(a: Pick<Asset, 'meta'>): string | null {
  const c = a.meta?.checks as Record<string, unknown> | undefined;
  if (!c || (c.kind !== 'logic' && c.kind !== 'circuit' && c.kind !== 'board' && c.kind !== 'chip')) return null;
  return [`${c.passed === true ? (c.kind === 'board' || c.kind === 'chip' ? 'Checked in software' : 'Tested in software') : 'Not finished'}: ${c.met}`, c.proven === true && 'rules proven', c.mhz && `${c.mhz} MHz`].filter(Boolean).join(' · ');
}

/** "2 sheets · 14 formulas checked · 1 chart" or "9 slides · every slide fits", from the saved details; null for other files. */
export function officeSummary(a: Pick<Asset, 'mime' | 'meta'>): string | null {
  const checks = a.meta?.checks as Record<string, unknown> | undefined;
  if (!checks || typeof checks !== 'object') return null;
  const charts = Number(checks.charts ?? 0);
  const c = charts > 0 ? count(charts, 'chart') : null;
  if (isSpreadsheet(a.mime)) {
    const sheets = Array.isArray(a.meta?.sheets) ? (a.meta!.sheets as unknown[]).length : 0;
    const formulas = Number(checks.formulas ?? 0);
    const bad = Array.isArray(checks.formula_problems) ? checks.formula_problems.length : 0;
    const f = formulas === 0 ? null : bad === 0 ? `${count(formulas, 'formula')} checked` : `${count(bad, 'formula')} ${bad === 1 ? 'shows' : 'show'} an error`;
    return [count(sheets, 'sheet'), f, c].filter(Boolean).join(' · ');
  }
  if (isSlides(a.mime)) {
    const slides = Number(checks.slides ?? 0);
    const fit = Number(checks.slides_fit ?? slides);
    return [count(slides, 'slide'), c, fit === slides ? 'every slide fits' : `text may overflow on ${count(slides - fit, 'slide')}`].filter(Boolean).join(' · ');
  }
  return null;
}
