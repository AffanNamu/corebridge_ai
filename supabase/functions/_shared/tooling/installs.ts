// Records what a sandbox job installed (migration 20270102000000_aro_env_installs.sql): a row per tool, and an audit
// entry (env.install) for every download or failure.

import type { InstallRecord } from './catalog.ts';

interface RpcDb {
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>;
}

export function installSaver(db: RpcDb, user: string, session: () => string | undefined) {
  return async (records: InstallRecord[], jobId: string): Promise<void> => {
    if (!records.length) return;
    await db.rpc('aro_env_install_add', {
      p_user: user, p_session: session() ?? null, p_job: jobId, p_records: records.slice(0, 12),
    });
  };
}
