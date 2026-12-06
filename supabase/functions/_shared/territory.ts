// Where an engine may be offered. ARO 3D 1.0 runs TripoSG, whose parts carry Tencent community licences that
// do not apply in the European Union, the United Kingdom or South Korea, so the 3D engine is not offered there
// (docs/ARO_3D.md, "Licence duties").
//
// The country comes from the request: a CDN country header when one is set in front of the functions, else the
// country the app reports (device region). Unknown countries are allowed: the app also asks, and the terms say so.

/** ISO 3166-1 alpha-2 codes: the 27 EU member states, the United Kingdom (GB, and UK as some headers send it) and South Korea. */
export const TENCENT_EXCLUDED = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  'GB', 'UK',
  'KR',
]);

/** Engines that are not offered in TENCENT_EXCLUDED countries. */
export const GEO_LIMITED_ENGINES = new Set(['3d.from_image']);

export const GEO_BLOCK_MESSAGE =
  'ARO 3D is not available in the European Union, the United Kingdom or South Korea: the open models it is built on are not licensed there.';

const CODE = /^[A-Z]{2}$/;

/** The request's country (upper-case ISO code), from a CDN header or the app's own report; undefined when unknown. */
export function requestCountry(req: Request, reported?: unknown): string | undefined {
  for (const h of ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-country-code']) {
    const v = req.headers.get(h)?.trim().toUpperCase();
    if (v && CODE.test(v) && v !== 'XX' && v !== 'T1') return v;
  }
  const r = typeof reported === 'string' ? reported.trim().toUpperCase() : '';
  return CODE.test(r) ? r : undefined;
}

/** Null when the engine may run for this country, else the message to show. */
export function territoryProblem(engine: string, country: string | undefined): string | null {
  if (!GEO_LIMITED_ENGINES.has(engine) || !country) return null;
  return TENCENT_EXCLUDED.has(country) ? GEO_BLOCK_MESSAGE : null;
}
