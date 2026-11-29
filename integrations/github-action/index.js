// ARO AI GitHub Action: @aro in an issue or pull request → ARO works on it and replies there.
// Runs on the repository's own GitHub runner. No dependencies (Node's fetch).
'use strict';

const fs = require('node:fs');
const lib = require('./lib.js');

const input = (name, fallback = '') => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim() || fallback;
const setOutput = (name, value) => {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${String(value).replace(/\n/g, ' ')}\n`);
};

async function main() {
  const key = input('aro_api_key');
  const token = input('github_token');
  const trigger = input('trigger', '@aro');
  const url = input('aro_url', 'https://rwatbalhdtcsroqpbcjb.supabase.co/functions/v1/aro-agent');
  const maxRounds = Math.min(Math.max(Number(input('max_rounds', '4')) || 4, 1), 10);
  const api = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');

  const payload = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const event = lib.readEvent(process.env.GITHUB_EVENT_NAME, payload);
  const skip = lib.skipReason(event, trigger, input('allowed_associations', 'OWNER,MEMBER,COLLABORATOR'));
  if (skip) {
    console.log(`ARO skipped: ${skip}`);
    setOutput('status', 'skipped');
    return;
  }
  if (!key) throw new Error('Set the aro_api_key input (an ARO API key saved as a repository secret).');
  if (!/^aro_sk_/.test(key)) throw new Error('aro_api_key does not look like an ARO API key (it starts with aro_sk_).');

  const gh = async (method, path, body) => {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'aro-ai-action' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    return res.status === 204 ? null : res.json();
  };
  const repoPath = `/repos/${event.owner}/${event.repo}`;

  // 👀 on the comment that called ARO (best effort).
  if (event.commentId && event.reactTo) {
    await gh('POST', `${repoPath}/${event.reactTo}/${event.commentId}/reactions`, { content: 'eyes' }).catch(() => {});
  }

  const comments = await gh('GET', `${repoPath}/issues/${event.number}/comments?per_page=100`).catch(() => []);
  const sessionId = lib.findSession(comments);
  const request = lib.extractRequest(event.text, trigger);
  const message = lib.buildMessage(event, request, comments, Boolean(sessionId));

  const ci = { source: event.isPullRequest ? 'pull_request' : 'issue', number: event.number };
  if (event.isPullRequest) {
    const pr = await gh('GET', `${repoPath}/pulls/${event.number}`);
    // ARO can push to a pull request's branch only when the branch is in this repository.
    if (pr.head?.repo?.full_name === `${event.owner}/${event.repo}`) {
      ci.headBranch = pr.head.ref;
      ci.baseBranch = pr.base.ref;
    }
  }

  const reply = await gh('POST', `${repoPath}/issues/${event.number}/comments`, { body: '**ARO** · 🛠️ Working on it…' });
  const run = lib.newRun();
  let lastUpdate = Date.now();

  const callAgent = async (body) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ provider: 'aro', githubToken: token, repo: { owner: event.owner, name: event.repo }, ci, ...body }),
    });
    if (!res.ok || !res.body) {
      let msg = `${res.status}`;
      try { msg = (await res.json()).error ?? msg; } catch { /* not JSON */ }
      run.errors.push(res.status === 401 ? 'The ARO API key was not accepted. Make a new one in the ARO app (Settings → API keys).' : msg);
      run.status = 'error';
      return;
    }
    run.status = null;
    const parse = lib.sseParser((e) => {
      lib.absorb(run, e);
      if (e.type === 'status' && Date.now() - lastUpdate > 20000) {
        lastUpdate = Date.now();
        gh('PATCH', `${repoPath}/issues/comments/${reply.id}`, { body: `**ARO** · 🛠️ Working on it…\n\n_${e.text}_` }).catch(() => {});
      }
    });
    const decoder = new TextDecoder();
    for await (const chunk of res.body) parse(decoder.decode(chunk, { stream: true }));
    run.status ??= 'error';
  };

  try {
    await callAgent(sessionId ? { message, sessionId } : { message });
    // A long task stops when one request runs out of time: carry on with the saved state.
    for (let round = 1; run.status === 'paused' && round < maxRounds && run.state; round++) {
      console.log(`ARO paused; continuing (round ${round + 1} of ${maxRounds}).`);
      run.question = null;
      await callAgent({ continue: true, state: run.state });
    }
  } catch (err) {
    run.errors.push(err instanceof Error ? err.message : String(err));
    run.status = 'error';
  }

  await gh('PATCH', `${repoPath}/issues/comments/${reply.id}`, { body: lib.renderComment(run, trigger) });
  setOutput('status', run.status);
  setOutput('pull_request', run.pullRequest?.url ?? '');
  console.log(`ARO finished: ${run.status}${run.pullRequest ? ` (${run.pullRequest.url})` : ''}`);
  if (run.status === 'error') process.exitCode = 1;
}

main().catch((err) => {
  console.error(`::error::${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
});
