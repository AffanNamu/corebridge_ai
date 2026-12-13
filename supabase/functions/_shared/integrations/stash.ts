// A short-lived private copy of a repository download, for hosts whose download links need the key (GitLab): the
// archive is stored in the user's private folder, the sandbox gets a signed link valid for a few minutes, and the
// copy is removed when the run ends. The key itself never leaves the server.

import type { StorageApi } from '../storage.ts';
import type { SnapshotStash } from './source/gitlab.ts';

const BUCKET = 'aro-assets';
const LINK_SECONDS = 600;

export function storageStash(storage: StorageApi | null | undefined, uid: string): SnapshotStash | undefined {
  if (!storage) return undefined;
  return async (bytes, _name) => {
    const path = `${uid}/snapshots/${crypto.randomUUID()}.tar.gz`;
    await storage.upload(BUCKET, path, bytes, 'application/gzip');
    const url = await storage.signedDownloadUrl(BUCKET, path, LINK_SECONDS);
    return { url, remove: () => storage.remove(BUCKET, [path]) };
  };
}
