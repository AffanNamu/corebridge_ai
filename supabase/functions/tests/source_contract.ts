// The contract every source provider adapter must meet (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, Phase 0).
// Each adapter runs it against its own fake host: same steps, same expectations, so the agent behaves the same on
// every platform. GitHub runs it in integrations_test.ts; GitLab, Bitbucket and Azure DevOps will run it too.

import { assert, assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { ProviderError } from '../_shared/integrations/errors.ts';
import type { SourceProvider } from '../_shared/integrations/source/provider.ts';

export interface ContractHost {
  /** A repository with the given files on its default branch "main". */
  repo(files: Record<string, string>): SourceProvider;
  /** A repository with no commits. */
  empty(): SourceProvider;
  /** A repository the credential can read but not push to. */
  readOnly(files: Record<string, string>): SourceProvider;
  /** A repository that doesn't exist (or the credential can't see). */
  missing(): SourceProvider;
  /** The credential, which must never appear in a link the provider hands out. */
  credential: string;
}

const pg = { sanitizeResources: false, sanitizeOps: false };

export function sourceContract(name: string, host: ContractHost): void {
  const files = { 'README.md': '# App\n', 'src/main.ts': 'export const answer = 42;\n' };

  Deno.test(`${name} contract: reads a repository`, pg, async () => {
    const source = host.repo(files);
    const info = await source.getRepo();
    assertEquals(info.defaultBranch, 'main');
    assertEquals(info.archived, false);
    assert(await source.branchHead('main'));
    assertEquals(await source.branchHead('no-such-branch'), null);
    assertEquals(await source.isEmpty('main'), false);
    const { entries } = await source.listTree('main');
    assertEquals(entries.map((e) => e.path).sort(), ['README.md', 'src/main.ts']);
    assertEquals(await source.readFile('src/main.ts', 'main'), files['src/main.ts']);
    assertEquals(await source.readFile('nope.txt', 'main'), null);
    assertStringIncludes(source.webUrl, source.fullName);
  });

  Deno.test(`${name} contract: branch, commit, history and a change request`, pg, async () => {
    const source = host.repo(files);
    const base = (await source.branchHead('main'))!;
    await source.createBranch('aro/contract', base);
    assertEquals(await source.branchHead('aro/contract'), base);
    const commit = await source.commit('aro/contract', 'Add a page', { 'index.html': '<h1>Hi</h1>', 'README.md': null });
    assert(commit.sha);
    assertEquals(await source.branchHead('aro/contract') !== base, true, 'the branch moved');
    assertEquals(await source.readFile('index.html', 'aro/contract'), '<h1>Hi</h1>');
    assertEquals(await source.readFile('README.md', 'aro/contract'), null, 'the delete is in the commit');
    assertEquals(await source.readFile('README.md', 'main'), files['README.md'], 'main is untouched');
    const history = await source.history('aro/contract');
    assertEquals(history[0].message, 'Add a page');
    const detail = await source.getCommit(history[0].sha);
    assertEquals(detail.files.map((f) => f.filename).sort(), ['README.md', 'index.html']);
    const cr = await source.openChangeRequest('aro/contract', 'main', 'A page', 'Adds a page');
    assert(cr.number > 0);
    assertStringIncludes(cr.url, 'http');
    assertEquals(await source.ciRuns(commit.sha), []);
  });

  // Precise edits (docs/ARO_CODE_PATCHES.md, 2.1): files are read at a fixed commit, and a commit is made only on top of
  // the head ARO checked, so nobody's push is overwritten.
  Deno.test(`${name} contract: reads at a commit id, and refuses a commit when the branch moved`, pg, async () => {
    const source = host.repo({ ...files, 'bom.txt': '\uFEFFhello\r\n' });
    const first = (await source.branchHead('main'))!;
    await source.commit('main', 'Theirs', { 'src/main.ts': 'export const answer = 43;\n' });
    const second = (await source.branchHead('main'))!;
    assert(second !== first);
    assertEquals(await source.readFile('src/main.ts', first), files['src/main.ts'], 'the old version, by commit id');
    assertEquals(await source.readFile('src/main.ts', second), 'export const answer = 43;\n');
    assertEquals(await source.readFile('bom.txt', 'main'), '\uFEFFhello\r\n', 'byte-order mark and CRLF kept');
    const err = await assertRejects(() => source.commit('main', 'Ours', { 'src/main.ts': 'mine\n' }, {}, { expectedHead: first }));
    assert(err instanceof ProviderError || err instanceof Error);
    assertStringIncludes((err as Error).message, 'moved');
    assertEquals(await source.readFile('src/main.ts', 'main'), 'export const answer = 43;\n', 'their change is still there');
    const ok = await source.commit('main', 'Ours', { 'src/main.ts': 'mine\n' }, {}, { expectedHead: second });
    assert(ok.sha);
    assertEquals(await source.readFile('src/main.ts', 'main'), 'mine\n');
  });

  Deno.test(`${name} contract: the snapshot link never carries the credential`, pg, async () => {
    const link = await host.repo(files).snapshotUrl('main');
    assert(link.startsWith('https://'));
    assert(!link.includes(host.credential));
  });

  Deno.test(`${name} contract: an empty repository gets a first file`, pg, async () => {
    const source = host.empty();
    assertEquals(await source.isEmpty('main'), true);
    await source.initialize('main', 'README.md', '# New\n', 'Initial commit');
    assertEquals(await source.isEmpty('main'), false);
    assertEquals(await source.readFile('README.md', 'main'), '# New\n');
  });

  Deno.test(`${name} contract: capabilities never promise what the credential can't do`, pg, async () => {
    const writable = await host.repo(files).capabilities();
    assertEquals(writable['repo.read']?.status, 'yes');
    assertEquals(writable['commit.push']?.status, 'yes');
    const readOnly = await host.readOnly(files).capabilities();
    assertEquals(readOnly['commit.push']?.status, 'no');
    assert(readOnly['commit.push']?.fix, 'a "no" says how to fix it');
    assert(readOnly['change_request.open']?.status !== 'yes', 'no change request without push');
    for (const [, entry] of Object.entries(writable)) assert(['yes', 'no', 'unknown'].includes(entry!.status));
  });

  Deno.test(`${name} contract: errors are ProviderErrors with a kind`, pg, async () => {
    const err = await assertRejects(() => host.missing().getRepo(), ProviderError);
    assertEquals(err.kind, 'not_found');
    assertEquals(err.transient, false);
  });
}
