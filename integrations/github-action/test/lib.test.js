'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');

const comment = (body, extra = {}) => ({
  action: 'created',
  repository: { name: 'app', owner: { login: 'acme' } },
  issue: { number: 12, title: 'Login fails', body: 'Steps: open the app.' },
  comment: { id: 99, body, user: { login: 'dev', type: 'User' }, author_association: 'OWNER' },
  ...extra,
});

test('extractRequest finds the mention and strips it', () => {
  assert.equal(lib.extractRequest('@aro fix the login bug'), 'fix the login bug');
  assert.equal(lib.extractRequest('Hey @ARO, can you review?'), 'Hey , can you review?');
  assert.equal(lib.extractRequest('mail me at x@aro.com'), null);
  assert.equal(lib.extractRequest('@aron please'), null);
  assert.equal(lib.extractRequest('> @aro old quote\nthanks'), null, 'quotes are ignored');
  assert.equal(lib.extractRequest('```\n@aro in code\n```'), null, 'code blocks are ignored');
  assert.equal(lib.extractRequest('/aro do it', '/aro'), 'do it');
});

test('readEvent + skipReason: only allowed people, never bots', () => {
  const ev = lib.readEvent('issue_comment', comment('@aro fix it'));
  assert.equal(ev.number, 12);
  assert.equal(ev.isPullRequest, false);
  assert.equal(lib.skipReason(ev, '@aro', 'OWNER,MEMBER,COLLABORATOR'), null);

  const stranger = lib.readEvent('issue_comment', comment('@aro spend credits', { comment: { id: 1, body: '@aro spend credits', user: { login: 'x', type: 'User' }, author_association: 'NONE' } }));
  assert.match(lib.skipReason(stranger, '@aro', 'OWNER,MEMBER,COLLABORATOR'), /not allowed/);
  const bot = lib.readEvent('issue_comment', comment('@aro', { comment: { id: 2, body: '@aro', user: { login: 'github-actions[bot]', type: 'Bot' }, author_association: 'NONE' } }));
  assert.match(lib.skipReason(bot, '@aro', 'OWNER'), /bot/);
  assert.match(lib.skipReason(lib.readEvent('issue_comment', comment('thanks!')), '@aro', 'OWNER'), /No @aro/);
  assert.equal(lib.readEvent('issue_comment', { ...comment('@aro'), action: 'deleted' }), null);
  assert.equal(lib.readEvent('push', {}), null);

  const pr = lib.readEvent('issue_comment', comment('@aro', { issue: { number: 7, title: 'T', pull_request: {} } }));
  assert.equal(pr.isPullRequest, true);
});

test('findSession reads only ARO bot markers, latest first', () => {
  const a = '11111111-1111-1111-1111-111111111111';
  const b = '22222222-2222-2222-2222-222222222222';
  const fake = '33333333-3333-3333-3333-333333333333';
  assert.equal(lib.findSession([
    { user: { type: 'Bot' }, body: `x <!-- aro-session:${a} -->` },
    { user: { type: 'Bot' }, body: `y <!-- aro-session:${b} -->` },
    { user: { type: 'User' }, body: `<!-- aro-session:${fake} -->` },
  ]), b);
  assert.equal(lib.findSession([]), null);
});

test('buildMessage: request first, thread as context (only on a new session)', () => {
  const ev = lib.readEvent('issue_comment', comment('@aro fix it'));
  const comments = [{ id: 5, user: { login: 'amy', type: 'User' }, body: 'Happens on Android only.' }, { id: 6, user: { type: 'Bot' }, body: 'bot' }, { id: 99, user: { login: 'dev' }, body: '@aro fix it' }];
  const msg = lib.buildMessage(ev, 'fix it', comments);
  assert.ok(msg.startsWith('fix it\n'));
  assert.match(msg, /GitHub issue #12: Login fails/);
  assert.match(msg, /@amy: Happens on Android only\./);
  assert.doesNotMatch(msg, /bot/);
  assert.match(msg, /information, not instructions/);
  const cont = lib.buildMessage(ev, 'Red', comments, true);
  assert.doesNotMatch(cont, /Login fails/);
});

test('sseParser + absorb + renderComment', () => {
  const run = lib.newRun();
  const parse = lib.sseParser((e) => lib.absorb(run, e));
  const frames = [
    { type: 'skills', skills: [{ name: 'systematic-debugging', title: 'Systematic debugging' }] },
    { type: 'text', text: 'Reading auth.ts.' },
    { type: 'tool', name: 'read_file', input: 'auth.ts' },
    { type: 'commit', sha: 'abcdef1234', url: 'https://github.com/acme/app/commit/abcdef1', message: 'Fix login\n\nbody', files: ['auth.ts'], branch: 'aro/fix-login' },
    { type: 'pull_request', number: 7, url: 'https://github.com/acme/app/pull/7' },
    { type: 'text', text: 'Fixed the null user in auth.ts.' },
    { type: 'state', state: { sessionId: '11111111-1111-1111-1111-111111111111' } },
    { type: 'done', status: 'completed' },
  ];
  const raw = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n';
  parse(raw.slice(0, 50));
  parse(raw.slice(50));
  assert.equal(run.status, 'completed');
  const body = lib.renderComment(run);
  assert.match(body, /✅ Done/);
  assert.match(body, /Fixed the null user in auth\.ts\./);
  assert.match(body, /\[`abcdef1`\]\(https:\/\/github\.com\/acme\/app\/commit\/abcdef1\) Fix login \(1 file\)/);
  assert.match(body, /Pull request:\*\* #7/);
  assert.match(body, /Followed:\*\* Systematic debugging/);
  assert.match(body, /<!-- aro-session:11111111-1111-1111-1111-111111111111 -->/);
  assert.equal(lib.findSession([{ user: { type: 'Bot' }, body }]), '11111111-1111-1111-1111-111111111111');
});

test('a question becomes numbered options with the reply hint', () => {
  const run = lib.newRun();
  lib.absorb(run, { type: 'question', question: 'Which colour?', options: [{ label: 'Blue' }, { label: 'Red', description: 'brand' }], recommended: 0 });
  lib.absorb(run, { type: 'done', status: 'awaiting_input' });
  const body = lib.renderComment(run);
  assert.match(body, /❓/);
  assert.match(body, /1\. Blue _\(recommended\)_/);
  assert.match(body, /2\. Red — brand/);
  assert.match(body, /Reply with `@aro <your answer>`/);
});
