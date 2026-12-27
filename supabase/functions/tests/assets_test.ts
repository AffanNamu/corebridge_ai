// Phase 2: projects and assets (aro-assets + the aro_project_* / aro_asset_* database functions).

import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { handleRequest, mimeAllowed, safeFileName } from '../aro-assets/handler.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { SupabaseStorage } from '../_shared/storage.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };

class FakeStorage implements StorageApi {
  removed: string[] = [];
  signedUploadUrl(bucket: string, path: string) { return Promise.resolve(`https://s.example/upload/${bucket}/${path}?token=t`); }
  signedDownloadUrl(bucket: string, path: string) { return Promise.resolve(`https://s.example/get/${bucket}/${path}?token=t`); }
  remove(_bucket: string, paths: string[]) { this.removed.push(...paths); return Promise.resolve(); }
  upload() { return Promise.resolve(); }
  download() { return Promise.resolve({ body: new Uint8Array(), contentType: 'application/octet-stream' }); }
  list() { return Promise.resolve([]); }
}

function call(db: TestDb, uid: string, body: Record<string, unknown>, storage: StorageApi | null = new FakeStorage()) {
  const req = new Request('http://localhost/aro-assets', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
  });
  return handleRequest(req, { verify: () => Promise.resolve({ uid }), db, storage, env: () => undefined })
    .then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

Deno.test({ name: 'projects: create, rename, list with counts, delete keeps assets', ...pg, fn: async () => {
  const db = await testDb();
  const created = await call(db, 'u1', { action: 'project_save', name: '  Album  ', description: 'My first album' });
  assertEquals(created.status, 200);
  assertEquals(created.project.name, 'Album');
  const pid = created.project.id;
  assertEquals((await call(db, 'u1', { action: 'project_save', name: '' })).status, 400);
  const renamed = await call(db, 'u1', { action: 'project_save', id: pid, name: 'Sunrise album' });
  assertEquals(renamed.project.name, 'Sunrise album');
  await call(db, 'u1', { action: 'asset_save', project_id: pid, kind: 'text', title: 'Lyrics', source: 'studio', version: { text: 'Rise up' } });
  const list = await call(db, 'u1', { action: 'project_list' });
  assertEquals(list.projects.length, 1);
  assertEquals(list.projects[0].asset_count, 1);
  // Another user can't see, rename or delete it.
  assertEquals((await call(db, 'u2', { action: 'project_list' })).projects.length, 0);
  assertEquals((await call(db, 'u2', { action: 'project_save', id: pid, name: 'mine' })).status, 404);
  assertEquals((await call(db, 'u2', { action: 'project_delete', id: pid })).deleted, false);
  // Deleting keeps the asset, outside any project.
  assertEquals((await call(db, 'u1', { action: 'project_delete', id: pid })).deleted, true);
  const assets = await call(db, 'u1', { action: 'asset_list' });
  assertEquals(assets.assets.length, 1);
  assertEquals(assets.assets[0].project_id, null);
} });

Deno.test({ name: 'projects: importing from Firestore twice creates them once', ...pg, fn: async () => {
  const db = await testDb();
  const items = [{ legacy_id: 'fs1', name: 'Delivery app', description: 'Jalingo' }, { legacy_id: 'fs2', name: '' }, { name: 'no id' }];
  const first = await call(db, 'u1', { action: 'project_import', projects: items });
  assertEquals(first.projects.length, 2);
  assertEquals(first.projects[1].name, 'Untitled project');
  const second = await call(db, 'u1', { action: 'project_import', projects: items });
  assertEquals(second.projects.map((p: any) => p.id), first.projects.map((p: any) => p.id));
  assertEquals((await call(db, 'u1', { action: 'project_list' })).projects.length, 2);
  assertEquals(first.projects[0].legacy_id, 'fs1');
} });

Deno.test({ name: 'assets: versions, unchanged content, rename/move, get with links', ...pg, fn: async () => {
  const db = await testDb();
  const song = await call(db, 'u1', { action: 'asset_save', kind: 'text', title: 'Lyrics', source: 'studio', version: { text: 'v1 words' } });
  assertEquals(song.version, 1);
  const id = song.asset.id;
  const v2 = await call(db, 'u1', { action: 'asset_save', asset_id: id, version: { text: 'v2 words' } });
  assertEquals(v2.version, 2);
  const same = await call(db, 'u1', { action: 'asset_save', asset_id: id, version: { text: 'v2 words' } });
  assertEquals(same.unchanged, true);
  assertEquals(same.asset.current_version, 2);
  const derived = await call(db, 'u1', {
    action: 'asset_save', kind: 'document', title: 'Song notes', source: 'chat', version: { text: 'notes' },
    links: [{ to_asset: id, relation: 'derived_from' }, { to_asset: crypto.randomUUID() }],
  });
  const got = await call(db, 'u1', { action: 'asset_get', id: derived.asset.id });
  assertEquals(got.asset.links.length, 1);
  assertEquals(got.asset.links[0].to_version, 2);
  assertEquals(got.asset.links[0].title, 'Lyrics');
  const full = await call(db, 'u1', { action: 'asset_get', id });
  assertEquals(full.asset.text, 'v2 words');
  assertEquals(full.asset.versions.map((v: any) => v.version), [2, 1]);
  const project = (await call(db, 'u1', { action: 'project_save', name: 'P' })).project;
  const moved = await call(db, 'u1', { action: 'asset_update', id, title: 'Sunrise lyrics', project_id: project.id });
  assertEquals(moved.asset.title, 'Sunrise lyrics');
  assertEquals(moved.asset.project_id, project.id);
  assertEquals((await call(db, 'u1', { action: 'asset_list', project_id: project.id })).assets.length, 1);
  assertEquals((await call(db, 'u1', { action: 'asset_list', kind: 'document' })).assets.length, 1);
  assertEquals((await call(db, 'u1', { action: 'asset_list', query: 'sunrise' })).assets.length, 1);
  assertEquals((await call(db, 'u1', { action: 'asset_list', query: '%' })).assets.length, 0);
  // Other users: not found, can't add versions, can't move into a project they don't own.
  assertEquals((await call(db, 'u2', { action: 'asset_get', id })).status, 404);
  assertEquals((await call(db, 'u2', { action: 'asset_save', asset_id: id, version: { text: 'hijack' } })).status, 404);
  const theirs = await call(db, 'u2', { action: 'asset_save', kind: 'text', title: 'x', source: 'chat', version: { text: 'y' }, project_id: project.id });
  assertEquals(theirs.status, 404);
} });

Deno.test({ name: 'assets: mirroring by source_ref is idempotent and versioned', ...pg, fn: async () => {
  const db = await testDb();
  const art = (content: string) => ({ kind: 'code', title: 'main.dart', source: 'artifact', source_ref: 'fsArt1', version: { text: content, mime: 'text/x-dart' } });
  const out = await call(db, 'u1', { action: 'asset_import', assets: [art('void main() {}'), art('void main() {}'), { kind: 'text', version: { text: 'no ref' } }] });
  assertEquals(out.saved, 2);
  assertEquals(out.failed.length, 1);
  const again = await call(db, 'u1', { action: 'asset_save', ...art('void main() { print(1); }') });
  assertEquals(again.version, 2);
  const list = await call(db, 'u1', { action: 'asset_list' });
  assertEquals(list.assets.length, 1);
  assertEquals(list.assets[0].mime, 'text/x-dart');
  // The same source_ref for another user is a separate asset.
  assertEquals((await call(db, 'u2', { action: 'asset_save', ...art('x') })).version, 1);
} });

Deno.test({ name: 'files: signed upload into the user folder, file asset, download link, delete removes the file', ...pg, fn: async () => {
  const db = await testDb();
  const storage = new FakeStorage();
  const up = await call(db, 'u1', { action: 'upload_url', filename: '../My Song (final).mp3', mime: 'audio/mpeg', bytes: 1234 }, storage);
  assertEquals(up.bucket, 'aro-assets');
  assertMatch(up.path, /^u1\/[0-9a-f-]{36}\/My_Song_final_\.mp3$/);
  assertEquals((await call(db, 'u1', { action: 'upload_url', filename: 'a.exe', mime: 'application/x-msdownload', bytes: 10 }, storage)).status, 400);
  assertEquals((await call(db, 'u1', { action: 'upload_url', filename: 'big.mp4', mime: 'video/mp4', bytes: 60 * 1024 * 1024 }, storage)).status, 413);
  const saved = await call(db, 'u1', {
    action: 'asset_save', kind: 'audio', title: 'My Song', source: 'upload',
    version: { storage_path: up.path, mime: 'audio/mpeg', bytes: 1234, meta: { duration_s: 192 } },
  }, storage);
  assertEquals(saved.status, 200);
  assert(saved.asset.has_file);
  // Someone else's path is refused.
  const stolen = await call(db, 'u2', { action: 'asset_save', kind: 'audio', title: 'x', source: 'upload', version: { storage_path: up.path, mime: 'audio/mpeg' } }, storage);
  assertEquals(stolen.status, 400);
  const link = await call(db, 'u1', { action: 'asset_url', id: saved.asset.id }, storage);
  assertEquals(link.url, `https://s.example/get/aro-assets/${up.path}?token=t`);
  assertEquals((await call(db, 'u2', { action: 'asset_url', id: saved.asset.id }, storage)).status, 404);
  // A poster's print file: only what a job of this user made, never a path that somebody put into an upload.
  assertEquals((await call(db, 'u1', { action: 'asset_url', id: saved.asset.id, as: 'pdf' }, storage)).status, 404);
  const poster = (pdf_path: string, source = 'job', at = 'j') => db.rpc<any>('aro_asset_save', { p_user: 'u1', p: { kind: 'image', title: 'P', source, version: { storage_bucket: 'aro-assets', storage_path: `u1/images/${at}/poster.png`, mime: 'image/png', bytes: 1, meta: { pdf_path } } } }).then((r) => r.asset.id as string);
  const pdf = async (id: string, uid = 'u1') => { const r = await call(db, uid, { action: 'asset_url', id, as: 'pdf' }, storage); return r.url ?? r.status; };
  assertEquals(await pdf(await poster('u1/images/j/poster.pdf')), 'https://s.example/get/aro-assets/u1/images/j/poster.pdf?token=t');
  assertEquals([await pdf(await poster('u2/images/j/poster.pdf')), await pdf(await poster('u1/images/../../u2/poster.pdf')), await pdf(await poster('u1/images/j/poster.pdf', 'upload')), await pdf(await poster('u1/images/j/poster.pdf'), 'u2')], [404, 404, 404, 404]);
  // Deleted with everything that belongs to it.
  const one = await poster('u1/images/k/poster.pdf', 'job', 'k'), kept = storage.removed.splice(0);
  assertEquals(kept, []);
  await call(db, 'u1', { action: 'asset_delete', id: one }, storage);
  assertEquals(storage.removed.splice(0).sort(), ['u1/images/k/image.png', 'u1/images/k/poster.pdf', 'u1/images/k/poster.png']);
  // A very large picture: the small copy for screens, else the file itself; deleted together.
  const large = (thumbnail_path: string) => db.rpc<any>('aro_asset_save', { p_user: 'u1', p: { kind: 'image', title: 'L', source: 'job', version: { storage_bucket: 'aro-assets', storage_path: 'u1/images/m/image.png', mime: 'image/png', bytes: 1, meta: { thumbnail_path } } } }).then((r) => r.asset.id as string);
  const small = async (id: string, uid = 'u1') => { const r = await call(db, uid, { action: 'asset_url', id, as: 'small' }, storage); return r.url ?? r.status; };
  const file = (path: string) => `https://s.example/get/aro-assets/${path}?token=t`;
  const big = await large('u1/images/m/preview.jpg');
  assertEquals([await small(big), await small(big, 'u2'), await small(saved.asset.id)], [file('u1/images/m/preview.jpg'), 404, file(up.path)]);
  const wrong = await large('u2/images/m/preview.jpg');
  assertEquals(await small(wrong), file('u1/images/m/image.png'));
  await db.rpc('aro_asset_delete', { p_user: 'u1', p_id: wrong });
  await call(db, 'u1', { action: 'asset_delete', id: big }, storage);
  assertEquals(storage.removed.splice(0).sort(), ['u1/images/m/image.png', 'u1/images/m/preview.jpg']);
  // An upload from the Files screen is referenced in place and never deleted from here.
  const fromFiles = await call(db, 'u1', {
    action: 'asset_save', kind: 'document', title: 'Brief', source: 'upload', source_ref: 'file1',
    version: { storage_bucket: 'files', storage_path: 'u1/abc-brief.pdf', mime: 'application/pdf', bytes: 99 },
  }, storage);
  assertEquals((await call(db, 'u2', { action: 'asset_delete', source: 'upload', source_ref: 'file1' }, storage)).deleted, false);
  assertEquals((await call(db, 'u1', { action: 'asset_delete', source: 'upload', source_ref: 'file1' }, storage)).deleted, true);
  assertEquals((await call(db, 'u1', { action: 'asset_get', id: fromFiles.asset.id }, storage)).status, 404);
  assertEquals(storage.removed, []);
  assertEquals((await call(db, 'u1', { action: 'asset_delete', id: saved.asset.id }, storage)).deleted, true);
  assertEquals(storage.removed, [up.path]);
  assertEquals((await call(db, 'u1', { action: 'asset_delete', id: saved.asset.id }, storage)).status, 404);
} });

Deno.test({ name: 'validation: bad bodies get a clear 4xx, never a 500', ...pg, fn: async () => {
  const db = await testDb();
  const bad = [
    { action: 'asset_save', kind: 'hologram', title: 'x', version: { text: 'y' } },
    { action: 'asset_save', kind: 'text', title: 'x' },
    { action: 'asset_save', kind: 'text', title: 'x', version: { text: 'y'.repeat(200_001) } },
    { action: 'asset_save', kind: 'text', title: 'x', source: 'hacker', version: { text: 'y' } },
    { action: 'asset_get', id: 'not-a-uuid' },
    { action: 'asset_list', kind: 'nope' },
    { action: 'nope' },
  ];
  for (const body of bad) {
    const out = await call(db, 'u1', body);
    assert(out.status >= 400 && out.status < 500, `${JSON.stringify(body).slice(0, 80)} → ${out.status}`);
    assert(typeof out.error === 'string');
  }
  assertEquals((await call(db, 'u1', { action: 'upload_url', filename: 'a.png', mime: 'image/png', bytes: 5 }, null)).status, 400);
  const noDb = await handleRequest(new Request('http://x', { method: 'POST', body: '{}' }), { verify: () => Promise.resolve({ uid: 'u' }), db: null });
  assertEquals(noDb.status, 503);
  const unauth = await handleRequest(new Request('http://x', { method: 'POST', body: '{}' }), { verify: () => Promise.resolve(null), db });
  assertEquals(unauth.status, 401);
} });

Deno.test('file names and types', () => {
  assertEquals(safeFileName('../../etc/passwd'), 'passwd');
  assertEquals(safeFileName('.hidden'), 'hidden');
  assertEquals(safeFileName(''), 'file');
  assert(mimeAllowed('model/gltf-binary'));
  assert(mimeAllowed('application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
  assert(!mimeAllowed('application/x-sh'));
});

Deno.test('storage client builds Supabase signed URLs', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('/upload/sign/')) return Promise.resolve(Response.json({ url: '/object/upload/sign/aro-assets/u1/a%20b.png?token=up' }));
    if (url.includes('/object/sign/')) return Promise.resolve(Response.json({ signedURL: '/object/sign/aro-assets/u1/a.png?token=dl' }));
    return Promise.resolve(new Response('[]'));
  }) as typeof fetch;
  const s = new SupabaseStorage('https://p.supabase.co/', 'key', fetchImpl);
  assertEquals(await s.signedUploadUrl('aro-assets', 'u1/a b.png'), 'https://p.supabase.co/storage/v1/object/upload/sign/aro-assets/u1/a%20b.png?token=up');
  assertEquals(calls[0].url, 'https://p.supabase.co/storage/v1/object/upload/sign/aro-assets/u1/a%20b.png');
  assertEquals(await s.signedDownloadUrl('aro-assets', 'u1/a.png', 60), 'https://p.supabase.co/storage/v1/object/sign/aro-assets/u1/a.png?token=dl');
  assertEquals(JSON.parse(String(calls[1].init.body)), { expiresIn: 60 });
  await s.remove('aro-assets', ['u1/a.png']);
  assertEquals(calls[2].init.method, 'DELETE');
  await s.remove('aro-assets', []);
  assertEquals(calls.length, 3);
});

Deno.test({ name: 'files: deleting a 3D model also removes its thumbnail, views, report and cleaned photo', ...pg, fn: async () => {
  const db = await testDb();
  const storage = new FakeStorage();
  const dir = 'u1/3d/0b8f3c6e-1111-4222-8333-944455556666';
  const saved = await call(db, 'u1', {
    action: 'asset_save', kind: 'model3d', title: 'Keke', source: 'job',
    version: { storage_path: `${dir}/model.glb`, mime: 'model/gltf-binary', bytes: 10 },
  }, storage);
  assertEquals(saved.status, 200);
  assertEquals((await call(db, 'u1', { action: 'asset_delete', id: saved.asset.id }, storage)).deleted, true);
  assertEquals(storage.removed.sort(), [
    `${dir}/model-obj.zip`, `${dir}/model.fbx`, `${dir}/model.glb`, `${dir}/model.stl`, `${dir}/photo_clean.png`, `${dir}/report.json`,
    `${dir}/thumbnail.png`, `${dir}/views.png`,
  ]);
} });

// ── 3D models in game and print formats (model_files, model_convert; _shared/model_files.ts) ───────────────────────

function convertCall(db: TestDb, uid: string, body: Record<string, unknown>, sandbox: { slow?: () => boolean; fail?: boolean; jobs: any[] }, opts: { on?: boolean; storage?: FakeStorage } = {}) {
  let clock = 1_800_000_000_000;
  const req = new Request('http://localhost/aro-assets', { method: 'POST', body: JSON.stringify(body) });
  return handleRequest(req, {
    verify: () => Promise.resolve({ uid }), db, storage: opts.storage ?? new FakeStorage(),
    env: (n) => ({ SANDBOX_URL: 'https://sandbox.example/v2/x', SANDBOX_API_KEY: 'k', ...(opts.on === false ? {} : { ARO_CLOUD_BLENDER: 'on' }) } as Record<string, string>)[n],
    now: () => clock, sleep: (ms) => { clock += ms; return Promise.resolve(); },
    fetchImpl: (async (u: string, init: RequestInit = {}) => {
      if (String(u).endsWith('/run')) {
        sandbox.jobs.push(JSON.parse(String(init.body)).input);
        return Response.json({ id: `conv-${String(sandbox.jobs.length).padStart(8, '0')}` });
      }
      if (sandbox.slow?.()) return Response.json({ status: 'IN_PROGRESS', output: { stage: 'converting' } });
      const asked: string[] = sandbox.jobs.at(-1)?.formats ?? [];
      return Response.json({
        status: 'COMPLETED',
        output: sandbox.fail
          ? { exit_code: 5, output: 'The model could not be opened.\n...', duration_ms: 100 }
          : { exit_code: 0, output: 'ok', duration_ms: 2_000, blender: { objects: 1, vertices: 8, faces: 6, bytes: 0, poster: false, version: '4.2.23', files: Object.fromEntries(asked.map((f) => [f, 4_000])) } },
      });
    }) as typeof fetch,
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

async function saveModel(db: TestDb, uid: string, dir = 'job-abc') {
  const out = await call(db, uid, {
    action: 'asset_save', kind: 'model3d', title: 'Clay pot', source: 'job',
    version: { storage_bucket: 'aro-assets', storage_path: `${uid}/3d/${dir}/model.glb`, mime: 'model/gltf-binary', bytes: 9_000, meta: { thumbnail_path: `${uid}/3d/${dir}/thumbnail.png` } },
  });
  return out.asset.id as string;
}

Deno.test({ name: '3D formats: convert a Library model to FBX and STL; the files are listed with download links', ...pg, fn: async () => {
  const db = await testDb();
  const id = await saveModel(db, 'u1');
  const sandbox = { jobs: [] as any[] };
  assertEquals((await call(db, 'u1', { action: 'model_files', id })).files, []);

  const done = await convertCall(db, 'u1', { action: 'model_convert', id, formats: ['FBX', '.stl', 'max'] }, sandbox);
  assertEquals(done.status, 'done');
  assertEquals(sandbox.jobs[0].mode, 'blender');
  assertEquals(sandbox.jobs[0].code, '');
  assertMatch(sandbox.jobs[0].source_url, /\/get\/aro-assets\/u1\/3d\/job-abc\/model\.glb/);
  assertEquals(sandbox.jobs[0].formats, ['fbx', 'stl']);
  assertMatch(sandbox.jobs[0].format_upload_urls.fbx, /u1\/3d\/job-abc\/model\.fbx/);
  assertEquals(done.files.map((f: any) => [f.format, f.label, f.bytes]), [['fbx', 'FBX', 4000], ['stl', 'STL', 4000]]);
  assertStringIncludesAll(done.files[0].use, 'Unity');

  // Later: OBJ is added next to them; the list is the same from model_files.
  await convertCall(db, 'u1', { action: 'model_convert', id, formats: ['obj'] }, sandbox);
  const listed = await call(db, 'u1', { action: 'model_files', id });
  assertEquals(listed.files.map((f: any) => f.format), ['fbx', 'obj', 'stl']);
  assertMatch(listed.files[1].url, /model-obj\.zip/);
  assertEquals(listed.converting, false);

  // Deleting the model removes every format with it.
  const storage = new FakeStorage();
  await call(db, 'u1', { action: 'asset_delete', id }, storage);
  for (const f of ['model.glb', 'model.fbx', 'model-obj.zip', 'model.stl', 'thumbnail.png']) assert(storage.removed.includes(`u1/3d/job-abc/${f}`), f);
} });

Deno.test({ name: '3D formats: a slow conversion is checked later; failures, other users and switched-off are refused', ...pg, fn: async () => {
  const db = await testDb();
  const id = await saveModel(db, 'u1');
  let slow = true;
  const sandbox = { jobs: [] as any[], slow: () => slow };
  const first = await convertCall(db, 'u1', { action: 'model_convert', id, formats: ['fbx'] }, sandbox);
  assertEquals(first.status, 'converting');
  assertEquals((await call(db, 'u1', { action: 'model_files', id })).converting, true);
  // Asking again (even for another format) checks the same job; nothing new starts.
  assertEquals((await convertCall(db, 'u1', { action: 'model_convert', id, formats: ['stl'] }, sandbox)).status, 'converting');
  slow = false;
  const done = await convertCall(db, 'u1', { action: 'model_convert', id }, sandbox);
  assertEquals([done.status, done.files.map((f: any) => f.format)], ['done', ['fbx']]);
  assertEquals(sandbox.jobs.length, 1);

  const failed = await convertCall(db, 'u1', { action: 'model_convert', id, formats: ['obj'] }, { jobs: [], fail: true });
  assertEquals(failed.status, 'failed');
  assertMatch(failed.error, /could not be opened/);
  assertEquals((await call(db, 'u1', { action: 'model_files', id })).converting, false);

  assertEquals((await convertCall(db, 'u2', { action: 'model_convert', id, formats: ['fbx'] }, { jobs: [] })).status, 404);
  assertEquals((await convertCall(db, 'u1', { action: 'model_convert', id, formats: ['fbx'] }, { jobs: [] }, { on: false })).status, 503);
  assertEquals((await convertCall(db, 'u1', { action: 'model_convert', id, formats: ['blend'] }, { jobs: [] })).status, 400);
  // A model that isn't in the user's 3D folder can't be converted.
  const odd = (await call(db, 'u1', { action: 'asset_save', kind: 'model3d', title: 'Upload', source: 'upload', version: { storage_bucket: 'aro-assets', storage_path: 'u1/x/model.glb', mime: 'model/gltf-binary', bytes: 10 } })).asset.id;
  assertMatch((await convertCall(db, 'u1', { action: 'model_convert', id: odd, formats: ['fbx'] }, { jobs: [] })).error, /can't be converted/);
} });

function assertStringIncludesAll(text: string, ...parts: string[]) {
  for (const p of parts) assert(text.includes(p), `"${text}" lacks "${p}"`);
}
