// Unusual-activity limits (docs/ARO_CONNECT.md, phase G). Every call of a connected tool is counted by its class; a
// burst over a class's limit puts that class on hold for the user until the hold ends or they resume it in Connected
// tools. The counting and the hold happen in one database call, under a per-user lock.

import type { Db } from '../db.ts';

import type { OpClass } from './classes.ts';

export type { OpClass };

export interface Hold {
  cls: OpClass;
  until: string;
  calls: number;
  minutes: number;
}

export interface ActivityStatus {
  holds: Hold[];
  limits: Record<OpClass, { calls: number; minutes: number; hold_minutes: number }>;
}

/** Refused because the limits couldn't be checked, for classes where that must stop the call. */
export class ActivityUnavailable extends Error {}

/** Refused because the class is on hold. The message is for the model and the user. */
export class ActivityHeld extends Error {
  constructor(readonly hold: Hold, readonly started: boolean) {
    super(holdMessage(hold, started));
  }
}

const WHAT: Record<OpClass, string> = {
  read: 'reading',
  write: 'changing',
  admin: 'settings and access',
  destructive: 'deleting',
  financial: 'paid',
};

/** "14:32 UTC" (or the date and time when it isn't today). */
function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
  return d.toISOString().slice(0, 10) === now.toISOString().slice(0, 10) ? time : `${d.toISOString().slice(0, 10)} ${time}`;
}

export function holdMessage(h: Hold, started: boolean): string {
  const what = WHAT[h.cls] ?? h.cls;
  const why = started
    ? `ARO was asked for ${h.calls} ${what} actions in ${h.minutes} minutes, which is unusual, so it paused ${what} actions`
    : `${what[0].toUpperCase()}${what.slice(1)} actions are paused after an unusual burst`;
  return `Not run: ${why} until ${when(h.until)}. The user can resume them in Connected tools.`;
}

export class ActivityGuard {
  constructor(private readonly db: Db, private readonly user: string) {}

  /**
   * Counts the call, or throws ActivityHeld. When the count itself fails, reads and ordinary changes still go through
   * (approvals stay in force); deleting, settings and paid actions don't.
   */
  async admit(connectionId: string | undefined, cls: OpClass): Promise<void> {
    let out: { ok: boolean; cls?: OpClass; until?: string; calls?: number; minutes?: number; new?: boolean } | null;
    try {
      out = await this.db.rpc('aro_connect_activity_admit', { p_user: this.user, p_connection: connectionId ?? null, p_cls: cls });
    } catch (err) {
      console.error('activity check failed:', err instanceof Error ? err.message : err);
      if (cls === 'read' || cls === 'write') return;
      throw new ActivityUnavailable("Not run: ARO couldn't check its activity limits just now. Try again in a moment.");
    }
    if (out?.ok === false && out.until) {
      throw new ActivityHeld({ cls, until: out.until, calls: out.calls ?? 0, minutes: out.minutes ?? 0 }, out.new === true);
    }
  }

  async status(): Promise<ActivityStatus> {
    const s = await this.db.rpc<ActivityStatus>('aro_connect_activity_status', { p_user: this.user });
    return { holds: s?.holds ?? [], limits: s?.limits ?? ({} as ActivityStatus['limits']) };
  }

  /** Lifts the hold on a class (or every class). Returns how many were lifted. */
  async resume(cls: OpClass | null): Promise<number> {
    return Number(await this.db.rpc<number>('aro_connect_activity_resume', { p_user: this.user, p_cls: cls }) ?? 0);
  }
}
