// The live line under the chat: what ARO is doing this second, in plain words ("Reading lib/main.dart"), next to the
// app's timer. The app only shows the text, so older versions get it too.

import type { ToolCall } from '../_shared/llm/tool_chat.ts';
import type { Plan } from './plan.ts';

const text = (v: unknown, max = 70) => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const quoted = (v: unknown) => (text(v, 50) ? ` for "${text(v, 50)}"` : '');

export function activity(call: ToolCall): string | null {
  const a = call.args;
  switch (call.name) {
    case 'read_file': return `Reading ${text(a.path) || 'a file'}`;
    case 'list_files': return text(a.path) ? `Looking through ${text(a.path)}` : 'Looking through the project';
    case 'grep': return `Searching the code${quoted(a.pattern)}`;
    case 'search_code': return `Searching the code${quoted(a.query)}`;
    case 'find_files': return `Looking for files${quoted(a.pattern ?? a.query ?? a.name)}`;
    case 'other_repo': return `Reading ${text(a.repo)}${text(a.path) ? `: ${text(a.path)}` : ''}`;
    case 'write_file': return `Writing ${text(a.path) || 'a file'}`;
    case 'edit_file': return `Editing ${text(a.path) || 'a file'}`;
    case 'apply_patch': return 'Making the changes';
    case 'delete_file': return `Removing ${text(a.path)}`;
    case 'show_changes': return 'Checking my changes';
    case 'git_history': return 'Looking at the recent commits';
    case 'run_in_sandbox': return `Running ${text(a.command) || text((a.commands as string[] | undefined)?.[0]) || 'a command'}`;
    case 'run_python': return 'Running a script';
    case 'sandbox_result': return 'Waiting for the result';
    case 'check_in_browser': return 'Opening the app in a browser';
    case 'set_plan': return 'Updating the plan';
    case 'commit_and_push': return 'Committing and pushing';
    case 'create_pull_request': return 'Opening the pull request';
    case 'get_ci_status': return 'Checking the CI results';
    case 'web_search': return `Searching the web${quoted(a.query)}`;
    case 'read_webpage': return `Reading ${text(a.url)}`;
    case 'lookup_docs': return `Reading the ${text(a.library, 30)} docs`.replace('  ', ' ');
    case 'look_up_part': return a.part ? `Looking up ${text(a.part, 40)}` : `Looking for a part${quoted(a.search)}`;
    default: return null;
  }
}

/** While the model works out its next step: the plan step it is on, so a long thought still says what it is about. */
export function thinking(step: number, plan?: Plan, stale = false): string {
  if (step === 0) return 'Thinking…';
  const now = stale ? undefined : plan?.steps.find((s) => s.status === 'in_progress') ?? plan?.steps.find((s) => s.status === 'pending');
  return now ? `Thinking about the next step: ${text(now.title, 80)}` : 'Thinking about the next step…';
}
