// Supabase Edge Function: export-artifact
// Accepts artifact title/content/format directly from the authenticated
// client (the client already has the content in the editor — no need to
// re-fetch from Firestore here), converts it to the requested file format,
// uploads the result to Supabase Storage under a per-user temp path, and
// returns a short-lived signed download URL.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { strToU8, zipSync } from 'npm:fflate@0.8.2';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { BlobWriter, BlobReader, ZipWriter } from 'https://esm.sh/@zip.js/zip.js@2.7.44';
import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { markdownFile, type Picture } from '../_shared/markdown_report.ts';
import { inspectPicture } from '../_shared/vision/image_info.ts';
import { designPackage } from '../_shared/electronics/package.ts';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type ExportFormat = 'md' | 'pdf' | 'docx' | 'zip';

interface ExportRequestBody {
  artifactId: string;
  title: string;
  content: string;
  format: ExportFormat;
}

const supabaseAdmin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function buildMarkdown(content: string): Promise<Uint8Array> {
  return new TextEncoder().encode(content);
}

/** Where the result sheet of an electronics report is (aro_asset_posters gives only the caller's own). */
async function sheetPath(uid: string, assetId: string): Promise<string | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) return undefined;
  const { data } = await supabaseAdmin.rpc('aro_asset_posters', { p_user: uid, p_ids: [assetId] });
  const path = (data as Record<string, string> | null)?.[assetId];
  return path && /\/electronics\/[0-9a-f-]{36}\/plot\.(?:png|jpg)$/.test(path) ? path : undefined;
}

/** The circuit diagram next to the result sheet, for the program xschem. */
async function drawingOf(uid: string, assetId: string): Promise<Uint8Array | undefined> {
  const path = await sheetPath(uid, assetId);
  if (!path) return undefined;
  const { data } = await supabaseAdmin.storage.from('aro-assets').download(path.replace(/plot\.(?:png|jpg)$/, 'circuit.sch'));
  return data ? new Uint8Array(await data.arrayBuffer()) : undefined;
}

async function sheetOf(uid: string, assetId: string): Promise<Picture | undefined> {
  const path = await sheetPath(uid, assetId);
  if (!path) return undefined;
  const file = await supabaseAdmin.storage.from('aro-assets').download(path);
  if (!file.data) return undefined;
  const bytes = new Uint8Array(await file.data.arrayBuffer());
  const info = inspectPicture(bytes);
  return typeof info === 'string' ? undefined : { bytes, width: info.width, height: info.height, alt: 'Result sheet' };
}

/** Why a text can't be made into this file, in words for the user. */
class ExportProblem extends Error {}

async function buildReport(uid: string, artifactId: string, title: string, content: string, format: 'pdf' | 'docx'): Promise<Uint8Array> {
  const sheet = await sheetOf(uid, artifactId).catch((e) => (console.warn('export-artifact: no sheet', e), undefined));
  const file = await markdownFile(title, content, format, sheet);
  if ('problem' in file) throw new ExportProblem(file.problem);
  return file.bytes;
}

async function buildZip(uid: string, artifactId: string, title: string, content: string): Promise<Uint8Array> {
  // A tested circuit or chip design comes as an engineering package: code, tests, rules, and the commands that test it again.
  const files = designPackage(content);
  if (files) {
    const [sheet, drawing] = await Promise.all([sheetOf(uid, artifactId).catch(() => undefined), files['circuit.cir'] ? drawingOf(uid, artifactId).catch(() => undefined) : undefined]);
    return zipSync({ ...Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])), ...(sheet ? { 'result-sheet.png': sheet.bytes } : {}), ...(drawing ? { 'circuit.sch': drawing } : {}) });
  }
  // A circuit board: the KiCad project and the factory files, as the tools wrote them (docs/BOARDS.md).
  const sheet = await sheetPath(uid, artifactId).catch(() => undefined);
  if (sheet) {
    const board = await supabaseAdmin.storage.from('aro-assets').download(sheet.replace(/plot\.(?:png|jpg)$/, 'board.zip'));
    if (board.data) return new Uint8Array(await board.data.arrayBuffer());
  }
  const zipWriter = new ZipWriter(new BlobWriter('application/zip'));
  await zipWriter.add(`${title}.md`, new BlobReader(new Blob([content])));
  const zipBlob = await zipWriter.close();
  return new Uint8Array(await zipBlob.arrayBuffer());
}

function contentTypeFor(format: ExportFormat): string {
  switch (format) {
    case 'md':
      return 'text/markdown';
    case 'pdf':
      return 'application/pdf';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'zip':
      return 'application/zip';
  }
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    });
  }

  const user = await verifyFirebaseToken(req);
  if (!user) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    });
  }

  let body: ExportRequestBody;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    });
  }

  const { artifactId, title, content, format } = body;

  if (!artifactId || !title || content === undefined || !format) {
    return new Response(JSON.stringify({ error: 'Missing artifactId, title, content, or format' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    });
  }

  let fileBytes: Uint8Array;
  try {
    switch (format) {
      case 'md':
        fileBytes = await buildMarkdown(content);
        break;
      case 'pdf':
        fileBytes = await buildReport(user.uid, String(artifactId), String(title), String(content), 'pdf');
        break;
      case 'docx':
        fileBytes = await buildReport(user.uid, String(artifactId), String(title), String(content), 'docx');
        break;
      case 'zip':
        fileBytes = await buildZip(user.uid, String(artifactId), String(title), String(content));
        break;
      default:
        return new Response(JSON.stringify({ error: `Unsupported format: ${format}` }), {
          status: 400,
          headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
        });
    }
  } catch (err) {
    if (err instanceof ExportProblem) {
      return new Response(JSON.stringify({ error: err.message }), { status: 422, headers: { ...CORS_HEADERS, 'content-type': 'application/json' } });
    }
    const message = err instanceof Error ? err.message : 'Unknown export error';
    return new Response(JSON.stringify({ error: `Export generation failed: ${message}` }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    });
  }

  const safeTitle = title.replace(/[^a-zA-Z0-9-_]/g, '_');
  const storagePath = `${user.uid}/exports/${artifactId}-${Date.now()}-${safeTitle}.${format}`;

  const { error: uploadError } = await supabaseAdmin.storage
    .from('files')
    .upload(storagePath, fileBytes, {
      contentType: contentTypeFor(format),
      upsert: true,
    });

  if (uploadError) {
    return new Response(JSON.stringify({ error: `Storage upload failed: ${uploadError.message}` }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    });
  }

  const { data: signedUrlData, error: signedUrlError } = await supabaseAdmin.storage
    .from('files')
    .createSignedUrl(storagePath, 3600);

  if (signedUrlError || !signedUrlData) {
    return new Response(JSON.stringify({ error: 'Failed to create signed URL' }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ url: signedUrlData.signedUrl }), {
    status: 200,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
});
