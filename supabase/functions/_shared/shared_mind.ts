// What ARO knows is the same in every Studio (docs/SHARED_INTELLIGENCE.md). The chat had these from the start; this gives
// them to ARO Code, the Workspace and ARO Vision too: what the user asked ARO to remember, and how to answer when a message
// is about another field. For one message only: the next one about something else gets an ordinary answer.
//
// Shared knowledge is not shared access: nothing here opens an account, a file, a chat or a project of another Studio.

import type { Db } from './db.ts';
import { aboutElectronics } from './electronics/ask.ts';
import { searchTerms } from './knowledge.ts';
import { memoryBlock } from './memory.ts';

const ENGINEER_RULE =
  'This message is about electronics or chips. Answer as an experienced engineer: values with units, the formula they come from, and what you assumed. Check part ratings ' +
  '(voltage, current, power) and say which matter. Call a number simulated or measured only when a tool in this conversation did that; otherwise it is calculated or typical. ' +
  'For mains voltage, large batteries and anything that keeps people safe, say what a qualified person has to check.';

/** Text for the system prompt, or ''. Never fails: without the database ARO answers as before. */
export async function sharedMind(db: Db | null | undefined, user: string, said: string): Promise<string> {
  if (!said.trim()) return '';
  const memory = db
    ? await db.rpc<{ enabled: boolean; memories: string[] }>('aro_memory_context', { p_user: user, p_terms: searchTerms(said), p_limit: 8 }).catch(() => null)
    : null;
  return [
    ...(memory?.enabled && memory.memories.length ? [memoryBlock(memory.memories)] : []),
    ...(aboutElectronics(said) ? [ENGINEER_RULE] : []),
  ].map((b) => `\n\n${b}`).join('');
}
