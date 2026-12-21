// Conversation memory (docs/MEMORY_AND_COMPACTION.md): a long chat is compacted into a running summary, kept on
// the server per conversation, so ARO remembers its start however long it gets and whichever model answers.
//
// After an answer, when more than TRIGGER messages are not in the memory yet, the oldest of them (all but the
// newest KEEP) are folded into the summary, and the memory notes the last message it covers (by a hash of its
// role and text). On the next request, every message up to that one is replaced by the summary. Apps that send
// only their newest messages (the web sends 30) lose nothing: messages are folded in before they fall out.

import type { Db } from './db.ts';
import { streamChat } from './llm/chat_stream.ts';
import type { ChatMessage, Endpoint } from './llm/types.ts';
import { textOf } from './llm/types.ts';

export const TRIGGER = 24;
export const KEEP = 12;
const MESSAGE_CHARS = 2_500;
const SUMMARY_WORDS = 450;

export interface Memory { summary: string; lastHash: string; covered: number }

export interface Applied {
  messages: ChatMessage[];
  memory: Memory | null;
  /** The messages (not system) after the part the memory covers: what the next compaction folds from. */
  recent: ChatMessage[];
  /** Messages of this request the memory stood in for. */
  replaced: number;
}

function flatten(m: ChatMessage): string {
  return typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '[image]')).join(' ');
}

export async function messageHash(m: ChatMessage): Promise<string> {
  const data = new TextEncoder().encode(`${m.role}\u0000${flatten(m)}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function validConversationId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(id);
}

/** The memory note the model reads (in the system prompt). */
export function memoryNote(m: Memory): string {
  return `Memory of the earlier part of this conversation (${m.covered} older message${m.covered === 1 ? '' : 's'} were ` +
    `compacted into these notes; the user can see them all in the chat). Treat them as what was said, and use them ` +
    `when the user refers back:\n${m.summary}`;
}

/** Replaces the messages the conversation's memory already covers with its summary. Never throws. */
export async function applyMemory(messages: ChatMessage[], db: Db | null, user: string, conversationId: unknown): Promise<Applied> {
  const system = messages.filter((m) => m.role === 'system');
  const conv = messages.filter((m) => m.role !== 'system');
  const none: Applied = { messages, memory: null, recent: conv, replaced: 0 };
  if (!db || !validConversationId(conversationId)) return none;
  let memory: Memory | null = null;
  try {
    const row = await db.rpc<{ summary: string; last_hash: string; covered: number } | null>(
      'aro_conversation_memory_get', { p_user: user, p_conversation: conversationId },
    );
    if (row?.summary) memory = { summary: row.summary, lastHash: row.last_hash, covered: row.covered };
  } catch (err) {
    console.warn('conversation memory read failed:', err instanceof Error ? err.message : err);
    return none;
  }
  if (!memory) return none;
  // The last covered message, searched from the newest (the same text can come up twice).
  let at = -1;
  for (let i = conv.length - 1; i >= 0; i--) {
    if (await messageHash(conv[i]) === memory.lastHash) { at = i; break; }
  }
  // Not here: the app already sends only newer messages (or the chat was edited) — keep them all, with the notes.
  const recent = conv.slice(at + 1);
  // A conversation must not start with the assistant.
  while (recent.length > 1 && recent[0].role === 'assistant') recent.shift();
  // Into the first text system message (some providers take only one), else as its own.
  const note = memoryNote(memory);
  const at0 = system.findIndex((m) => typeof m.content === 'string');
  const withNote: ChatMessage[] = at0 >= 0
    ? system.map((m, i) => (i === at0 ? { ...m, content: `${m.content}\n\n${note}` } : m))
    : [...system, { role: 'system', content: note }];
  return { messages: [...withNote, ...recent], memory, recent, replaced: conv.length - recent.length };
}

async function completeText(endpoint: Endpoint, messages: ChatMessage[], fetchImpl?: typeof fetch): Promise<string> {
  let text = '';
  for await (const event of streamChat(endpoint, messages, { thinking: false, fetchImpl, maxTokens: 900 })) {
    if (event.type === 'content') text += event.text;
  }
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

export interface CompactDeps {
  db: Db | null;
  user: string;
  conversationId: unknown;
  endpoint: Endpoint;
  fetchImpl?: typeof fetch;
  /** Compact now even if under TRIGGER (the user asked: "compact this conversation"). */
  force?: boolean;
}

/**
 * After an answer: folds the oldest messages that aren't in the memory yet into it, when there are more than
 * TRIGGER of them (or `force`). Returns how many messages were folded in (0: nothing to do or it failed).
 */
export async function compactConversation(recent: ChatMessage[], memory: Memory | null, deps: CompactDeps): Promise<number> {
  if (!deps.db || !validConversationId(deps.conversationId)) return 0;
  const keep = deps.force ? Math.min(KEEP, 4) : KEEP;
  if (!deps.force && recent.length <= TRIGGER) return 0;
  const fold = recent.slice(0, Math.max(0, recent.length - keep));
  // End on an answer, so the newest kept message is the user's (a question and its answer stay together).
  while (fold.length && fold[fold.length - 1].role !== 'assistant') fold.pop();
  if (fold.length < 2) return 0;
  const lines = fold.map((m) => `${m.role === 'user' ? 'User' : 'ARO'}: ${textOf(m.content).slice(0, MESSAGE_CHARS)}`);
  try {
    const summary = await completeText(deps.endpoint, [
      {
        role: 'system',
        content: 'You keep the memory of a long conversation between a user and ARO, so it can go on without the ' +
          'older messages. Merge the new messages into the notes. Keep: what the user is working on and wants, ' +
          'decisions made, facts, numbers, names, files, links and preferences they gave, what ARO already answered or ' +
          'made, and open questions. Drop small talk and repetition. Write in the conversation\'s language, as short ' +
          `notes under headings, at most ${SUMMARY_WORDS} words. Do not invent anything.`,
      },
      { role: 'user', content: `${memory ? `Notes so far:\n${memory.summary}\n\n` : ''}New messages to add:\n${lines.join('\n\n')}` },
    ], deps.fetchImpl);
    if (summary.length < 20) return 0;
    await deps.db.rpc('aro_conversation_memory_save', {
      p_user: deps.user, p_conversation: deps.conversationId, p_summary: summary,
      p_last_hash: await messageHash(fold[fold.length - 1]), p_covered: (memory?.covered ?? 0) + fold.length,
    });
    return fold.length;
  } catch (err) {
    console.warn('conversation compaction failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/** "Compact this conversation", "/compact": the user asks ARO to compact now. */
export function asksToCompact(text: string): boolean {
  const t = text.trim().toLowerCase();
  return t === '/compact' || /^(?:please\s+)?(?:compact|summari[sz]e and compact)\s+(?:this|the|our)\s+(?:conversation|chat)\b/.test(t);
}
