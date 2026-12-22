// A practice conversation as text the user can keep: the feedback and what was said.

import type { Scenario } from './scenarios.ts';
import type { Session } from './session.ts';

const RATING = { good: 'Good', fair: 'Fair', weak: 'Needs work', unanswered: 'Not answered' } as const;

export function sessionText(s: Session, scenario: Scenario, partner: string): string {
  const f = s.feedback;
  const items = (title: string, list: string[]) => (list.length ? [`## ${title}`, ...list.map((i) => `- ${i}`), ''] : []);
  return [
    `# ${s.title}`, '',
    `${scenario.name}, ${s.created_at.slice(0, 10)}, ${Math.max(1, Math.round(s.seconds / 60))} min, ${s.answers} answers. ${partner} is an AI-generated character, not a real person.`, '',
    ...(f?.summary ? ['## Summary', f.summary, ''] : []),
    ...(f?.answers.length ? ['## Answers', ...f.answers.flatMap((a) => [`**${a.question || 'Start'}**`, `${RATING[a.rating]}.${a.quote ? ` "${a.quote}"` : ''}${a.why ? ` ${a.why}` : ''}`, ...(a.better ? [`Better: ${a.better}`] : []), '']), ''] : []),
    ...items('In general', (f?.scores ?? []).map((x) => `${x.name}: ${x.level}. ${x.why}`)),
    ...items('Improve', f?.improve ?? []), ...items('Prepare', f?.study ?? []), ...(f?.next ? ['## Next time', f.next, ''] : []),
    ...(s.turns.length ? ['## What was said', ...s.turns.filter((t) => t.text).flatMap((t) => [`**${t.role === 'user' ? 'You' : partner}:** ${t.text}`, ''])] : []),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
