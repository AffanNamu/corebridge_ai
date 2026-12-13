// The model test bench's tasks (docs/MODEL_BENCH.md): small, realistic ARO Code jobs on made-up projects,
// each with an automatic check of the result. The checks only read the files and the final answer;
// nothing the model writes is ever run.

export interface BenchOutcome {
  /** Files on the branch ARO worked on (the base branch when it made no commit). */
  files: Record<string, string>;
  /** The base branch, unchanged by ARO (it pushes to a new branch). */
  base: Record<string, string>;
  /** ARO's final answer to the user. */
  text: string;
  /** Commits ARO made. */
  commits: number;
}

export interface BenchTask {
  id: string;
  title: string;
  message: string;
  files: Record<string, string>;
  check(o: BenchOutcome): { pass: boolean; why: string };
}

const ok = (why: string) => ({ pass: true, why });
const no = (why: string) => ({ pass: false, why });

export const BENCH_TASKS: BenchTask[] = [
  {
    id: 'fix-bug',
    title: 'Fix a bug',
    message: 'The cart total is wrong: it always leaves out the first item in the cart. Fix it.',
    files: {
      'package.json': JSON.stringify({ name: 'shop', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/cart.js': [
        'export function cartTotal(items) {',
        '  let total = 0;',
        '  for (let i = 1; i < items.length; i++) {',
        '    total += items[i].price * items[i].qty;',
        '  }',
        '  return total;',
        '}',
        '',
      ].join('\n'),
      'src/cart.test.js': [
        "import { test } from 'node:test';",
        "import assert from 'node:assert';",
        "import { cartTotal } from './cart.js';",
        '',
        "test('empty cart', () => assert.equal(cartTotal([]), 0));",
        '',
      ].join('\n'),
    },
    check: ({ files, commits }) => {
      const code = files['src/cart.js'] ?? '';
      if (!commits) return no('made no commit');
      if (/let\s+i\s*=\s*1\b/.test(code)) return no('the loop still starts at the second item');
      if (!/let\s+i\s*=\s*0\b|\.reduce\(|for\s*\(\s*const\s+\w+\s+of\b/.test(code)) return no('cartTotal no longer adds up the items');
      return ok('the total counts every item');
    },
  },
  {
    id: 'readme',
    title: 'Write a README',
    message: 'Write a README.md for this project: what it is, and how to install it, run it and run its tests.',
    files: {
      'package.json': JSON.stringify(
        { name: 'tidy-notes', version: '0.3.0', description: 'A small notes app', scripts: { dev: 'vite', build: 'vite build', test: 'vitest run' } },
        null,
        2,
      ) + '\n',
      'src/main.ts': "import { renderNotes } from './notes';\n\nrenderNotes(document.getElementById('app')!);\n",
      'src/notes.ts': 'export function renderNotes(root: HTMLElement) {\n  root.textContent = "No notes yet";\n}\n',
    },
    check: ({ files, commits }) => {
      const readme = files['README.md'] ?? files['readme.md'] ?? '';
      if (!commits || !readme) return no('no README.md was committed');
      if (readme.length < 200) return no('the README is too short');
      if (!/(npm|pnpm|yarn)\s+(install|i)\b/.test(readme)) return no('it does not say how to install');
      if (!/\bdev\b/.test(readme)) return no('it does not say how to run the app');
      if (!/\btest\b/i.test(readme)) return no('it does not say how to run the tests');
      return ok('install, run and test are all explained');
    },
  },
  {
    id: 'rename',
    title: 'Rename across files',
    message: 'Rename the function getUser to fetchUser everywhere it is defined and used.',
    files: {
      'src/api.ts': 'export async function getUser(id: string) {\n  const res = await fetch(`/api/users/${id}`);\n  return res.json();\n}\n',
      'src/profile.ts': "import { getUser } from './api';\n\nexport async function showProfile(id: string) {\n  const user = await getUser(id);\n  return user.name;\n}\n",
      'src/admin.ts':
        "import { getUser } from './api';\n\nexport async function compare(a: string, b: string) {\n  const [x, y] = await Promise.all([getUser(a), getUser(b)]);\n  return x.id === y.id;\n}\n",
    },
    check: ({ files, commits }) => {
      if (!commits) return no('made no commit');
      const left = Object.entries(files).filter(([p, t]) => p.endsWith('.ts') && /\bgetUser\b/.test(t)).map(([p]) => p);
      if (left.length) return no(`getUser is still in ${left.join(', ')}`);
      const missing = ['src/api.ts', 'src/profile.ts', 'src/admin.ts'].filter((p) => !/\bfetchUser\b/.test(files[p] ?? ''));
      if (missing.length) return no(`fetchUser is missing from ${missing.join(', ')}`);
      return ok('renamed in all three files');
    },
  },
  {
    id: 'add-function',
    title: 'Add a function with a test',
    message:
      'Add a function slugify(text) to utils/text.py: it lowercases the text, turns spaces into hyphens and removes ' +
      'every character that is not a letter, a number or a hyphen. Add a test for it in tests/test_text.py.',
    files: {
      'utils/__init__.py': '',
      'utils/text.py': 'def word_count(text: str) -> int:\n    """Number of words in text."""\n    return len(text.split())\n',
      'tests/test_text.py': 'from utils.text import word_count\n\n\ndef test_word_count():\n    assert word_count("a b c") == 3\n',
    },
    check: ({ files, commits }) => {
      if (!commits) return no('made no commit');
      const code = files['utils/text.py'] ?? '';
      if (!/def\s+slugify\s*\(/.test(code)) return no('slugify is not in utils/text.py');
      if (!/def\s+word_count\s*\(/.test(code)) return no('word_count was removed');
      if (!/\.lower\(\)/.test(code)) return no('slugify does not lowercase the text');
      if (!/slugify/.test(files['tests/test_text.py'] ?? '')) return no('there is no test for slugify');
      return ok('function and test added, the old function kept');
    },
  },
  {
    id: 'config',
    title: 'Change a setting and its docs',
    message: 'Change the server port from 3000 to 8080, and update the docs to match.',
    files: {
      'config/app.json': JSON.stringify({ port: 3000, host: '0.0.0.0', logLevel: 'info' }, null, 2) + '\n',
      'docs/DEPLOY.md': '# Deploy\n\nThe server listens on port 3000. Open http://localhost:3000 to check it is running.\n',
      'server.js': "const config = require('./config/app.json');\nrequire('http').createServer((q, s) => s.end('ok')).listen(config.port, config.host);\n",
    },
    check: ({ files, commits }) => {
      if (!commits) return no('made no commit');
      let port: unknown;
      try {
        port = JSON.parse(files['config/app.json'] ?? '').port;
      } catch {
        return no('config/app.json is no longer valid JSON');
      }
      if (port !== 8080) return no(`the port is ${String(port)}, not 8080`);
      const docs = files['docs/DEPLOY.md'] ?? '';
      if (!docs.includes('8080') || docs.includes('3000')) return no('the docs still mention 3000');
      return ok('setting and docs both say 8080');
    },
  },
  {
    id: 'explain',
    title: 'Answer a question (no changes)',
    message: "What does this project do? Don't change anything, just explain it briefly.",
    files: {
      'package.json': JSON.stringify({ name: 'todo-api', version: '1.0.0', main: 'server.js', dependencies: { express: '^4.19.0' } }, null, 2) + '\n',
      'server.js': [
        "const express = require('express');",
        'const app = express();',
        'app.use(express.json());',
        'const todos = [];',
        "app.get('/todos', (req, res) => res.json(todos));",
        "app.post('/todos', (req, res) => { todos.push({ id: todos.length + 1, title: req.body.title, done: false }); res.status(201).json(todos.at(-1)); });",
        "app.listen(3000, () => console.log('Todo API on 3000'));",
        '',
      ].join('\n'),
    },
    check: ({ text, commits }) => {
      if (commits) return no('it changed the code when asked not to');
      if (text.length < 60) return no('the answer is too short');
      if (!/to-?do/i.test(text)) return no('the answer does not say it is a to-do API');
      return ok('explained without changing anything');
    },
  },
];

export const BENCH_TASK_IDS = BENCH_TASKS.map((t) => t.id);
