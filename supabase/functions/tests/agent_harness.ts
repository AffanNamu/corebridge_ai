// Shared test helpers for the coding agent: a fake GitHub API and a scripted model.

import { readSseData } from '../_shared/http.ts';

// ------------------------------------------------------------ fake GitHub

import { fakeGitHubFetch, type FakeRepo } from '../_shared/fake_github.ts';
export { type FakeRepo, fakeRepo, served, tarGz } from '../_shared/fake_github.ts';

/** The fake GitHub; every other request goes to the scripted model. */
export function githubFetch(repo: FakeRepo, onModel: (body: any) => any) {
  return fakeGitHubFetch(repo, (async (_input: string, init: RequestInit = {}) =>
    Response.json(onModel(init.body ? JSON.parse(String(init.body)) : undefined))) as typeof fetch);
}

/** A plan the scripted model sends before its first change. */
export const PLAN = { name: 'set_plan', args: { goal: 'Do the task', steps: [{ title: 'Make the change', status: 'in_progress' }, { title: 'Commit', status: 'pending' }] } };

export type ScriptedReview = { verdict: 'approve' | 'revise'; issues: { severity: 'blocker' | 'minor'; file?: string; problem: string }[] } | 'fail';

function reply(content: string | null, calls: { name: string; args: unknown }[], turn: number) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content,
        tool_calls: calls.map((c, i) => ({
          id: `call_${turn}_${i}`,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args) },
        })),
      },
    }],
  };
}

/**
 * Fake OpenAI-compatible model that plays back a script of tool calls.
 * Reviewer requests (offered only submit_review) are answered from `reviews`
 * instead (default: approve with no issues) and recorded in `reviewsSeen`.
 */
export function scriptedModel(script: { text?: string; calls?: { name: string; args: unknown }[] }[], reviews: ScriptedReview[] = []) {
  let turn = 0;
  const seen: any[] = [];
  const reviewsSeen: any[] = [];
  const handler = (body: any) => {
    if (body?.tools?.length === 1 && body.tools[0].function?.name === 'submit_review') {
      reviewsSeen.push(body);
      const review = reviews.shift() ?? { verdict: 'approve', issues: [] };
      return review === 'fail' ? reply('I cannot review this.', [], 0) : reply(null, [{ name: 'submit_review', args: review }], 0);
    }
    seen.push(body);
    const step = script[turn++] ?? { text: 'done' };
    return reply(step.text ?? null, step.calls ?? [], turn);
  };
  return { handler, seen, reviewsSeen };
}

export function request(body: unknown): Request {
  return new Request('http://localhost/aro-agent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer firebase' },
    body: JSON.stringify(body),
  });
}

export async function events(response: Response): Promise<any[]> {
  const out: any[] = [];
  for await (const payload of readSseData(response.body!)) {
    if (payload !== '[DONE]') out.push(JSON.parse(payload));
  }
  return out;
}

export const verify = () => Promise.resolve({ uid: 'u1' });
export const base = {
  provider: 'openai',
  model: 'gpt-test',
  apiKey: 'sk-test',
  githubToken: 'github_pat_test',
  repo: { owner: 'acme', name: 'app' },
};

