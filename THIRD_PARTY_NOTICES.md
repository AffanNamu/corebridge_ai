# Third-party notices

ARO AI includes material adapted from the projects below, under their licences.

## obra/superpowers (MIT)

ARO Code skills `systematic-debugging`, `test-driven-development`, `verification-before-completion`, `planning-a-change`
and `responding-to-review` (`supabase/functions/_shared/skills/`) are adapted from Superpowers skills
(https://github.com/obra/superpowers): rewritten and shortened for ARO's tools.

```
MIT License

Copyright (c) 2025 Jesse Vincent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## github/spec-kit (MIT)

ARO Code's `spec-driven-development` skill and the Research Studio's "Should I build this?" report follow methods from
Spec Kit (https://github.com/github/spec-kit, Copyright GitHub, Inc., MIT License): spec → plan → tasks → implement →
converge, and idea evaluation with a go / check / stop decision. The text is ARO's own.

## anthropics/claude-cookbooks (MIT)

The Knowledge Base's context line for each passage (`supabase/functions/_shared/knowledge.ts`, `chunkDocument`) follows the idea
of the cookbook's "contextual embeddings" recipe (https://github.com/anthropics/claude-cookbooks, MIT). The code is ARO's own.

## anthropics/claude-code-action (MIT)

The `@aro` GitHub Action (`integrations/github-action/`) follows its workflow (a mention in an issue or pull request →
work on a branch → reply in the thread), https://github.com/anthropics/claude-code-action. No code was copied.

## wshobson/agents and VoltAgent/awesome-claude-code-subagents (MIT)

ARO Code's specialist experts (`supabase/functions/_shared/experts.ts`) follow their idea of task-specific expert roles
(https://github.com/wshobson/agents, https://github.com/VoltAgent/awesome-claude-code-subagents). ARO's guidance and
checklists are written for ARO; no prompts were copied.

## SuperClaude-Org/SuperClaude_Framework (MIT)

Chat modes (Brainstorm, Teach me, Short answers; `supabase/functions/_shared/chat_modes.ts`) follow its idea of behaviour
modes (https://github.com/SuperClaude-Org/SuperClaude_Framework). The instructions are written for ARO; no text was copied.

## microsoft/playwright and playwright-mcp (Apache-2.0)

Browser checks (`check_in_browser`) install Playwright for Python and its headless Chromium in the code sandbox at run
time (https://github.com/microsoft/playwright-python, Apache-2.0); nothing of it is bundled in ARO. The idea of an
agent checking pages in a real browser comes from https://github.com/microsoft/playwright-mcp.

## Agent Skills format (Anthropic, Apache-2.0)

The `SKILL.md` layout (front matter with `name`, `description`, `license`, `metadata`; Markdown body) follows the open
Agent Skills specification (https://agentskills.io/specification, https://github.com/anthropics/skills).

## LYRICS Studio (AffanNamu/lyrics)

The Video Studio editor (`apps/mobile/assets/video_studio/`, `apps/web/public/video-editor/`) is a copy of LYRICS Studio;
its fonts (SIL OFL), vocal model (Apache-2.0, derived from YAMNet) and mediabunny (MPL-2.0) keep their own licence files there.
