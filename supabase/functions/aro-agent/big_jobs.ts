// Big jobs: "write the whole app for my website", "convert this Next.js site to Flutter, don't stop until you need me".
// What makes one finish: the right rules in the prompt, a run that carries on by itself when it reaches a limit
// (the app starts the next round when `done` says auto: true), and a run that doesn't end while plan steps are open.

import { asksToProceed, FOLLOW_THROUGH_PREFIX } from '../_shared/progress_notes.ts';
import type { Plan } from './plan.ts';

const WHOLE = String.raw`(?:whole|entire|complete|full|all of (?:the|my|this)|every (?:page|screen|feature)|from scratch|end[- ]to[- ]end)`;
const THING = String.raw`(?:apps?|application|websites?|web ?site|site|project|platform|system|store|shop|dashboard|code|codebase|screens?|pages?|frontend|front-end|backend)`;
const TARGET = String.raw`an? (?:\w+ )?app|mobile|android|ios|iphone|flutter|react|next\.?js|vue|svelte|angular|kotlin|swift(?:ui)?|python|django|laravel|typescript|desktop|(?:an? )?website|web app`;
const BIG: RegExp[] = [
  new RegExp(String.raw`\b(?:write|build|create|make|develop|code|generate|finish|do)\b.{0,60}\b${WHOLE}\b.{0,40}\b${THING}\b`, 'i'),
  new RegExp(String.raw`\b${WHOLE}\b.{0,30}\b${THING}\b.{0,60}\b(?:for|from|of|based on|like)\b.{0,40}\b(?:website|site|app|project|design)\b`, 'i'),
  // Ports: "convert this website to an app", "turn my Next.js site into Flutter", "rewrite it in React Native".
  new RegExp(String.raw`\b(?:convert|turn|port|migrate|transform|re-?write|rebuild|change|make)\b.{0,50}\b(?:website|web ?site|site|web ?app|app|application|project|codebase|repo|repository|frontend|(?:it|this|that)(?= (?:in ?to|to|in)\b))\b.{0,40}\b(?:in ?to|to|in|as)\b.{0,30}\b(?:${TARGET})\b`, 'i'),
  new RegExp(String.raw`\b(?:build|write|make|create|develop)\s+(?:me\s+|us\s+)?(?:an?|one|new)\s+(?:\w+\s+){0,3}(?:app|application|website|web ?site)\b.{0,30}\b(?:for|from|based on|out of|like)\s+(?:this|my|the|that|our|it)\b`, 'i'),
];

/** The user asked for a whole app or website, or a port of one. */
export function isBigJob(userTexts: string[]): boolean {
  return userTexts.some((t) => BIG.some((r) => r.test(t.replace(/\s+/g, ' '))));
}

const GO_ON_SHORT = /^\s*(?:yes|yeah|ok|okay|go|continue|proceed|carry on|keep|do it|start|finish|next)\b/i;

/** Whether the job stays a big one after a new message: it asks for one, or only says to go on with the plan. */
export function staysBig(before: boolean, message: string, extra: string[] = []): boolean {
  return isBigJob([message, ...extra]) || (before && message.trim().split(/\s+/).length <= 25 && GO_ON_SHORT.test(message));
}

export const BIG_JOB_RULES = [
  'WHOLE-APP JOB: the user asked for a complete app or website (or a conversion of one). This replaces "make the smallest change" in rule 2:',
  '- Do it all. Never refuse because it is large, never deliver a sample or "the basic structure", and never tell the user to write the rest. ' +
  'You work in rounds: when one round is out of time, the next continues by itself from your plan, so size is never a reason to cut the work short.',
  '- First take stock of the source: list every page or route, layout and navigation, shared component, API call, form, data model, sign-in, ' +
  'text, image, colour and font. The source may be in this repository, in another repository of the user (other_repo reads it), or a live ' +
  'website (read_webpage). Keep the list in the plan or in PLAN.md, and use the real texts, colours and API addresses you found, not invented ones.',
  '- Plan in phases (project setup, theme and navigation, data and API layer, then the screens in small groups, then sign-in, tests, README). ' +
  'One plan step per group of screens, and mark a step done only when its files are completely written.',
  '- Write every file completely: working navigation, loading, empty and error states, form checks, real API calls. No "TODO", no "rest of the ' +
  'code here", no button that does nothing. Such lines are found and sent back to you.',
  '- When several files don\'t depend on each other (screens, components), write them at the same time with work_in_parallel.',
  '- Commit after each phase, so finished work is safe, then go straight on to the next phase.',
  '- Don\'t ask about things you can choose sensibly (package, folder names, small design details): choose, say so in one sentence, go on. ' +
  'Ask only when the user must do something themselves (an account, a key, a payment, a file you don\'t have). Do everything that doesn\'t ' +
  'depend on it first; for a missing key, read it from configuration and list it for the user at the end.',
].join('\n');

export const NON_STOP_RULES =
  'NON-STOP: the user told you to go on without stopping. Don\'t ask for a go-ahead and don\'t stop between steps. Make sensible choices ' +
  'yourself and mention them. Ask only for something nobody but the user can do or decide (an account, a key, money, deleting their data). ' +
  'The plan needs no approval; pull requests, merges, deletions and sensitive files still ask by themselves.';

export type PauseReason = 'steps' | 'time' | 'tokens' | 'loop';

/** Rounds that may follow each other without a word from the user (about an hour of work). */
export const MAX_AUTO_ROUNDS = 40;

/** Whether the app should start the next round by itself after this pause. */
export function carriesOn(p: { reason: PauseReason; rounds: number; progressed: boolean; ci: boolean; goOn: boolean; bigJob: boolean }): boolean {
  if (p.ci || !p.progressed || p.rounds >= MAX_AUTO_ROUNDS) return false;
  if (p.reason === 'steps' || p.reason === 'time') return true;
  // The token allowance protects the user's money: past it only for work they asked to have finished without stopping.
  return p.reason === 'tokens' && (p.goOn || p.bigJob);
}

const NEEDS_USER =
  /\b(?:i need (?:you|your)|i(?:'m| am) (?:blocked|waiting)|waiting for you|please (?:provide|send|share|give me|upload|connect|tell me)|you (?:must|have to) (?:provide|send|add|create|connect))\b/i;

/** Replies in a row, and per request, that are sent back because plan steps are still open. */
const MAX_IN_A_ROW = 2;
const MAX_PER_REQUEST = 6;

/** Keeps a run from ending while its plan is unfinished. */
export class PlanFinish {
  private row = 0;
  private total = 0;

  /** Call once per model reply. Returns the note to send back, or null when the run may end. */
  check(plan: Plan | undefined, text: string, toolCalls: number, wants: { goOn: boolean; bigJob: boolean }): string | null {
    if (toolCalls > 0) {
      this.row = 0;
      return null;
    }
    const open = (plan?.steps ?? []).filter((s) => s.status === 'pending' || s.status === 'in_progress');
    const pending = open.filter((s) => s.status === 'pending').length;
    if (!pending) return null;
    // A small task whose last step ("open a pull request") was left unmarked is not worth another round.
    if (!wants.goOn && !wants.bigJob && plan!.complexity !== 'large' && pending < 2) return null;
    if (this.row >= MAX_IN_A_ROW || this.total >= MAX_PER_REQUEST) return null;
    const t = text.trim();
    const tail = t.slice(-400);
    if ((t.endsWith('?') && !asksToProceed(t)) || NEEDS_USER.test(tail)) return null;
    this.row++;
    this.total++;
    return `${FOLLOW_THROUGH_PREFIX} your plan still has ${open.length} open step${open.length === 1 ? '' : 's'}, so the work is not finished.]\n` +
      `${open.slice(0, 8).map((s) => `- ${s.title}`).join('\n')}\n` +
      'Go on with the next one now, with tool calls. If some are in fact done, mark them with set_plan first. If you can\'t go on ' +
      'without the user, say exactly what you need them to do.';
  }
}

/** ask_user in a non-stop run: sent back once, so only questions that truly need the user interrupt them. */
export const ASK_BACK_NOTE =
  'Not asked: the user told you to go on without stopping. Choose the option you recommend yourself, say which one in a sentence, and ' +
  'continue. Only if nobody but the user can do or decide this (an account, a key, money, deleting their data), call ask_user again.';
