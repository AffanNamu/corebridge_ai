# What 25 open-source agent projects can teach ARO AI

A study of 25 popular repositories around Claude Code and AI coding agents: what each does, its licence (read from
the repository itself, November 2026), what ARO AI may legally take from it, and how it can make ARO better.

## 1. Licences in plain words

| Licence | Commercial use | What ARO may do |
|---|---|---|
| **MIT**, **Apache-2.0** (permissive) | Yes | Use, change and ship the code or text inside ARO, including in a paid product. Keep the copyright and licence notice (`THIRD_PARTY_NOTICES`). Apache also asks to note changes. |
| **GPL-3.0** (copyleft) | Yes | Run it unchanged as a separate program (for example on our server). If ARO *distributes* software that includes or links it, that software must be released under the GPL too, so it doesn't belong inside the app. |
| **AGPL-3.0** (strong copyleft) | Yes | Like the GPL, but also triggered when people use a modified version over the network. Don't put it inside ARO's app or servers. Learn from the ideas only. |
| **CC BY-NC-ND** (non-commercial, no derivatives) | **No** | Read it and follow its links; don't copy, adapt or republish it in ARO, and don't train on it. |
| **Proprietary** ("All rights reserved") | No | Use the product under its own terms; never copy its code. |

**Rules for "transforming" restricted projects.** Ideas, methods and workflows are not covered by copyright; the exact code and text are. ARO may rebuild a *method* from scratch in its own code ("clean room"): read how it works, close it, then write our own design and implementation without copying files, prompts or text. ARO may not take non-commercial, AGPL or proprietary code or text, change it and ship it. The same applies to training the ARO model: only permissive (MIT/Apache) material goes through the Data Engine's licence gate (`training/data`), with attribution recorded.

## 2. The 25 repositories

| # | Repository | What it is | Licence | Can ARO use the code? |
|---|---|---|---|---|
| 1 | anthropics/claude-code | Anthropic's coding agent (CLI) | Proprietary | No (product only) |
| 2 | anthropics/skills | Agent Skills: folders with a `SKILL.md` (name, when to use, procedure), loaded only when relevant | Apache-2.0 (per README; document skills included) | Yes, with notice |
| 3 | anthropics/claude-plugins-official | Plugin format: skills + commands + agents + hooks + MCP in one package | Apache-2.0 | Yes, with notice |
| 4 | anthropics/claude-code-action | Claude on GitHub PRs and issues (mention → answer, review or fix) | MIT | Yes |
| 5 | anthropics/claude-cookbooks | Recipes: RAG, contextual embeddings, tool use, agent patterns, evals | MIT | Yes |
| 6 | obra/superpowers | A development method as skills: brainstorm → spec → plan → test-first → verify → review | MIT | Yes |
| 7 | SuperClaude-Org/SuperClaude_Framework | 30 commands, 20 agents, 7 behaviour modes | MIT | Yes |
| 8 | github/spec-kit | Spec-driven development: constitution → specify → plan → tasks → implement → converge; also bug-fix and idea-evaluation flows | MIT | Yes |
| 9 | davila7/claude-code-templates | Catalogue of 1,980+ agents, skills, hooks, commands | MIT (each item may differ) | Yes, check each item |
| 10 | hesreallyhim/awesome-claude-code | A list of resources | **CC BY-NC-ND 4.0** | **No** (read and follow links only) |
| 11 | wshobson/agents | 199 agents, 185 skills, 103 commands, one format for many tools | MIT | Yes |
| 12 | VoltAgent/awesome-claude-code-subagents | 161+ specialist sub-agents | MIT | Yes |
| 13 | ruvnet/ruflo | Agent "swarms": many agents with shared memory, hooks and a control panel | MIT | Yes |
| 14 | smtg-ai/claude-squad | Several coding agents at once, each in its own git workspace | **AGPL-3.0** | Ideas only |
| 15 | thedotmack/claude-mem | A second agent takes notes; the next session starts with a short index of what matters | Apache-2.0 | Yes |
| 16 | microsoft/playwright-mcp | Browser control for agents through the accessibility tree (no screenshots needed) | Apache-2.0 | Yes |
| 17 | upstash/context7 | Up-to-date library documentation for coding agents (REST API + MCP) | MIT (client; the hosted API has its own terms) | Client yes; the service needs a key |
| 18 | oraios/serena | IDE-level code tools for agents (find symbol, references, rename) via language servers | **GPL-3.0** (its SolidLSP part is MIT) | Run as a separate program; SolidLSP part yes |
| 19 | modelcontextprotocol/servers | Reference MCP servers: fetch, filesystem, git, memory, sequential thinking, time | Apache-2.0 / MIT | Yes |
| 20 | nizos/tdd-guard | Blocks code changes that skip a failing test first | MIT | Yes |
| 21 | ccusage/ccusage | Token and cost reports from usage logs | MIT | Yes |
| 22 | musistudio/claude-code-router | Model gateway: routing rules, fallbacks, key pools, logs, cost | MIT | Yes |
| 23 | winfunc/opcode | Desktop GUI for Claude Code | **AGPL-3.0** | Ideas only |
| 24 | siteboon/claudecodeui | Desktop and mobile UI for coding agents | **AGPL-3.0** | Ideas only |
| 25 | sirmalloc/ccstatusline | Status line: model, tokens, cost | MIT | Yes |

Only #10 is non-commercial. #14, #23 and #24 are AGPL and #18 is GPL: commercial use is allowed, but their code would force ARO to publish its own source, so ARO takes only their ideas. #1 is proprietary.

## 3. What each brings to ARO

### A. ARO Code (the coding agent): the biggest gains

1. **Skills for the agent** (#2, #3, #6, #11, #12).
   - Procedures written as short `SKILL.md` files, which the agent loads only when the task matches: "debugging", "writing tests", "database migration", "Flutter widget".
   - ARO's agent already plans, runs tests and asks questions. Skills would give it proven *methods*: Superpowers' systematic debugging, verification before saying "done", and test-driven development.
   - They suit ARO 1.5 especially well: a small model gains the most from a clear procedure.
   - MIT and Apache allow porting them with attribution.
2. **Spec mode for big features** (#8). For large requests, ARO Code first writes a spec (what and why), then a plan, then tasks, then implements and checks the result against the spec. Spec Kit's **idea evaluation** flow also fits the Research Studio as a "Should I build this?" report with a go / check / stop verdict.
3. **Test-first gate** (#20, #6). An optional switch that makes the agent show a failing test before it may change the code.
4. **Fresh documentation** (#17). A `lookup_docs` tool calling Context7's API (`/api/v2/libs/search`, `/api/v2/context`). This means fewer invented APIs, the biggest weakness of small models. It needs a free API key, saved as a Supabase secret.
5. **Specialist experts** (#11, #12, #7). Hundreds of MIT-licensed expert prompts (security reviewer, Flutter, SQL, performance). ARO Code can switch "expert" by task, for example a security pass before opening a pull request.
6. **Code navigation by meaning** (#18, ideas; SolidLSP is MIT). "Find where this function is used" through a language server in the sandbox, not only text search.
7. **Check web apps in a real browser** (#16). After changing a web project, the agent opens it in the sandbox and reads the page, which catches broken pages before the pull request.
8. **ARO on GitHub** (#4). Mention `@aro` in an issue or pull request, and ARO answers, reviews or fixes it, running on the user's own GitHub runner (no cost to ARO). The action calls the existing `aro-agent`.
9. **Several tasks at once** (#14 and #13, ideas). Run tasks in parallel, each on its own `aro/…` branch. ARO already uses separate branches.

### B. Chat, knowledge and memory

10. **Better document search** (#5, "contextual embeddings"). Before indexing, each passage gets a one-sentence summary of where it sits in its document. Retrieval mistakes drop noticeably, and the Knowledge Base already has vectors and keyword search to combine it with.
11. **Agent patterns** (#5). "Evaluator-optimizer" (write → check → improve) for the Release Kit and reports, and "orchestrator-workers" for multi-step plans: ARO's job system already runs these shapes.
12. **Memory across coding sessions** (#15). After each ARO Code task, a short note of what was learned about the repository; the next task starts with that index. ARO already stores *episodes* (lessons); this adds a repository summary.
13. **MCP: connect any tool** (#19, #16, #17). MCP is the standard way agents use outside tools.
    - *As a client*, ARO could connect a user's MCP servers (Notion, Figma, databases) to chat and ARO Code.
    - *As a server*, ARO could let other agents read the user's Library and start ARO jobs.

### C. Running the platform

14. **Gateway features** (#22). Per-scenario routing (long context → a long-context model; background jobs → the cheapest model), API key pools and a request log. `ai-router` already has routing, fallback and cost logging; this adds scenarios and key rotation.
15. **Usage you can see** (#21, #25). A user-facing page and in-app meter: what each chat, job and task cost in credits, today and this month.

### D. Product and business

16. **A marketplace of Skills and Kits** (#3, #9, #11). Kits (Release Kit, Game Asset Kit, App Kit) packaged in one format, so creators can publish their own and earn a share. Chat apps don't offer this.
17. **Modes in chat** (#7). "Brainstorm", "Teach me", "Short answers": behaviour modes as one tap in the composer.

### E. Training ARO's own model

- Permissive skill and prompt text (#2, #6, #11, #12) can become **training material for ARO Code**. ARO's agent solves practice tasks while following those procedures; the good runs (tests pass, reviewer agrees) become fine-tuning data for a better ARO Code adapter.
- Licences and attribution are recorded in the Data Engine manifest.
- Nothing from #1, #10, #14, #18, #23 or #24 enters training data.

## 4. Recommended order (free first)

| Step | What | Cost |
|---|---|---|
| 1 | ✅ **Skills for ARO Code (done, deployed).** Eight `SKILL.md` files in `supabase/functions/_shared/skills/`: systematic debugging, test first, verify before saying done (always on), planning a change, responding to review (adapted from Superpowers, MIT, credited in `THIRD_PARTY_NOTICES.md`), plus ARO's own security check, safe refactoring and library docs. The two best matches go into the agent's instructions; the rest are listed and opened with `read_skill`. The app shows "Following: …". Add a skill by writing `<name>/SKILL.md` and running `deno run -A supabase/functions/_shared/skills/build.ts`. | Free |
| 2 | ✅ **Spec mode and "Should I build this?" (done, deployed).** ARO Code's **Spec first** switch (app) turns on `specMode`: the `spec-driven-development` skill writes `docs/specs/<name>.md` (goal, stories, R1… requirements, out of scope, A1… acceptance checks, open questions), asks for approval, plans from the requirements and finishes with a met / not met table. The Research Studio (app and web) and chat ("Should I build…", "Is there a market for…") run `research.report` in `mode: "idea"`: competitors are always searched, and the report starts with **Verdict: GO / CHECK FIRST / STOP** and ends with cheap experiments. It's saved as "Idea check: …" with the verdict in its meta. The method comes from Spec Kit (MIT, credited). | Free |
| 3 | ✅ **Contextual retrieval (done, deployed).** Every passage gets a context line ("Title › Section › Subsection (part n of m)"): headings come from Markdown, numbering (2.1 …) or, in documents without Markdown, ALL-CAPS and Title Case lines. Keyword search covers the line (migration `20261204000000_aro_kb_context`), new passages are embedded with it, and answers cite the section ("Kaduna farm guide › Fertiliser (part 3)"). No model calls: free. Writing the line with a model, as the cookbook does, can come later if documents need it. | Free |
| 4 | ✅ **ARO on GitHub (done, deployed).** Write `@aro …` in an issue or pull request; the action in `integrations/github-action/` (Node 24, no dependencies) calls `aro-agent` with an **ARO API key** (`aro_sk_…`, made in the app under Settings → ARO on GitHub, stored only as a SHA-256 hash; migration `20261205000000_aro_api_keys`, function `aro-keys`). The agent's **GitHub mode** (`ci`) needs no one to approve live: it always works on a branch (on a same-repo pull request, that pull request's branch), opens the pull request itself with "Closes #N", refuses workflow and secret files, and never pushes to the default branch. Only the owner, members and collaborators can call it. Questions are asked in the thread and answered with `@aro <answer>` (the session id is a hidden marker in ARO's comment); long tasks continue automatically for up to 4 rounds. Setup is in `integrations/github-action/README.md`. | Free (runs on the user's runner) |
| 5 | ✅ **Docs lookup (built and deployed; switches on when the key is added).** ARO Code's `lookup_docs` tool (`_shared/docs_lookup.ts`) asks Context7's REST API (`/api/v2/libs/search`, then `/api/v2/context`) for current docs and examples about one question, at the version the repo uses. Only the library name and the question are sent, never code. The tool is offered only when the Supabase secret `CONTEXT7_API_KEY` (`ctx7sk…`, free at context7.com/dashboard) is set. Its limits: 5 lookups per run, answers cached for an hour, about 6,000 characters per answer, and on quota or errors it falls back to `web_search`. The `library-docs` skill uses it first. Free plan: 1,000 calls a month (each lookup is 1–2 calls). | Free key needed (owner adds it) |
| 6 | ✅ **MCP client (done, deployed).** In the app, Settings → **Connected tools** connects up to 3 MCP servers by `https://` address, with an optional token (stored on the user's own record, like the GitHub token, and sent with each ARO Code request; ARO's servers don't keep it). **Test** checks the server through `aro-mcp` and lists its tools. `_shared/mcp.ts` implements the Streamable HTTP transport: `initialize`, `notifications/initialized`, `tools/list` (paged) and `tools/call`; JSON or SSE answers; `Mcp-Session-Id`. Safety: public https addresses only, no redirects, 2 MB answer cap, at most 24 tools, results marked as information and not instructions. A tool that doesn't declare `readOnlyHint` asks the user before every call; GitHub mode refuses those. Tested against the public DeepWiki server. Not yet: OAuth sign-in servers, the older SSE transport, chat (chat has no tool loop yet). | Free |
| 7 | ✅ **Specialist experts (done, deployed).** `_shared/experts.ts` has 8 experts: Flutter & Dart, React / Next.js, Database & SQL, Backend & API, Python, CI & deployment, Performance, and a Security reviewer. They're picked from the files ARO reads or changes (most recent first) and the words of the request, so the expert changes as the work moves. The best two add short guidance to the agent's instructions each turn, and the app shows "Expert: …". Before every commit, the reviewer also checks the diff against the matching experts' checklists; the Security reviewer is added whenever sensitive files (sign-in, tokens, payments, uploads, SQL, migrations) or words are involved. The app shows "Checked as: …". Written for ARO; the idea of expert roles comes from wshobson/agents and VoltAgent subagents (MIT, credited). No extra model calls. | Free |
| 8 | ✅ **Usage page and chat modes (done, deployed).** **Usage & Stats** (app drawer; website: Usage) shows meters for today's requests against each daily limit in the plan; today and this month (requests, credits, tokens, and chat / ARO Code / background jobs); a 30-day chart; usage by model; finished jobs; and the credit balance and history. It comes from `aro_user_usage` (migration `20261206000000_aro_usage_report`, ai-router action `usage`), with UTC days like the plan limits, and never shows ARO's own costs. **Chat modes** (the composer's **Mode** chip; a select on the website): Brainstorm, Teach me, Short answers (`body.mode`). Short answers also caps the answer at 350 tokens, which saves cost. The idea of behaviour modes comes from SuperClaude (MIT); ARO's wording is its own. | Free |
| 9a | ✅ **Parallel background tasks (done).** In ARO Code, the 🚀 **Background tasks** button opens a page where you type a task and tap **Run in background**. The app opens a GitHub issue (`[ARO] …`, body `@aro …`) with your token; the repository's own runner (the Step 4 action) does the work on its own `aro/…` branch and replies there. Up to 5 tasks run at once, they keep going with the app closed, and each shows its state (Waiting for GitHub, Working, Done with its pull request, Needs your answer, Paused, Stopped, or Not started after 5 minutes). Questions are answered in the app, which posts `@aro <answer>`. The page offers to add the workflow file and points to the API-key steps. It's free on public repositories; private ones use the account's GitHub Actions minutes. The idea of parallel agents on separate branches comes from claude-squad (AGPL, ideas only); no code was used. | Free |
| 9b | ✅ **Browser checks (done, deployed, tested live).** ARO Code's `check_in_browser` tool sends the branch plus staged changes to the sandbox (`infra/sandbox/handler.py`, mode `browser`). The sandbox installs and builds the site (worked out from package.json: Next.js, Vite, a start script or static files; the model can override), serves it on 127.0.0.1 and opens up to 5 pages in headless Chromium (Playwright 1.49, installed per job) at desktop width, then at a 390 px phone width. It reports the HTTP status, JavaScript errors, console errors, error responses, failed requests, broken images, sideways overflow on phones, inputs without labels and images without alt text, plus headings and visible text, with exit code 1 when a problem is found. The React / Next.js expert tells ARO to use it before committing UI changes. **Screenshots:** every page is also photographed at desktop and phone size (JPEG). `aro-agent` stores the photos privately in the `aro-assets` bucket under `<user>/screenshots/` (`_shared/screenshots.ts`; the newest 40 per user are kept) and sends the app 7-day signed links in a `screenshots` event. The task timeline shows them as thumbnails; tap one to open a full-screen viewer with swipe and zoom. The images never reach the model, which gets only a note that the user saw them. **Flutter apps:** a Flutter project (at the root, in a subfolder such as `apps/mobile`, or named with `app_dir`) is built for the web in the sandbox. Flutter 3.50.1 is downloaded and checked against its SHA-256; a project without a web folder gets one added only in the sandbox copy. The build is served as a single-page app, Flutter's accessibility tree is switched on so the text on screen can be read, and buttons can be tapped by label. **Steps** (`tap`, `type`/`into`, `press`, `go`, `back`, `wait`, `screenshot`) run on a phone-size screen, so ARO can tap through the app and photograph any screen; each step is reported ok or FAILED with what the screen shows. A Flutter check takes a few minutes, up to 9 (about $0.01–0.03); a website check is unchanged. The live test on the RunPod sandbox caught a 404 image, a JavaScript error and phone overflow in 22 s (about $0.002 per check plus the cold start). The idea comes from microsoft/playwright-mcp (Apache-2.0); ARO's code is its own. | Small per-use sandbox cost |
| 9c | Marketplace, training from agent runs | Later; training needs GPU |

Attribution for anything ported goes in `THIRD_PARTY_NOTICES.md` (name, licence, copyright line, link).

## 5. Seven projects for 3D, video and maps (December 2026)

Read from source; none of their code was run here, so their own claims (accuracy, speed) are theirs, not ours.

| Repository | What it is | Licence | For ARO |
|---|---|---|---|
| EL4CTEO/blender-skills | 28 Blender skills and 45 tools for agents: light, camera framing, materials, terrain, checks of an export | MIT | **First.** Better scripts for ARO's Blender films, and checks before a result is shown. It is written for Blender 5.2/5.3 and ARO's sandbox has 4.2 LTS, so each piece must be adapted and tested, or Blender updated. **Partly done** (December 2026): rules for light and framing for the script writer, and a look at four test frames before the long render, see `docs/ARO_ANIMATION.md`. No code of theirs was used |
| dgreenheck/ez-tree | Makes trees from numbers: oak, ash, aspen, pine, bushes; wind; fewer triangles far away | MIT; bark pictures CC0 (ambientCG), leaf pictures under the project's licence | **First.** Trees for city, villa and landscape scenes. It needs three.js, so ARO has its own version of the method in Python for Blender. **Done** (December 2026): `aro_tree`, `aro_trees`, `aro_grass`, see `docs/ARO_ANIMATION.md` |
| ntsc-rs/ntsc-rs | The look of old television and VHS tapes | Core MIT, ISC or Apache-2.0; its **program and command line are GPL-3.0** | **First.** A "1990s" look for videos. **Done** (December 2026): written again in Python after the method of the core library, see `docs/VIDEO_PIPELINE.md`, "The look of an old tape". The GPL program was not used |
| VAST-AI-Research/UniRig | Puts a skeleton and skin weights into a 3D model | MIT (code and weights) | **Later, needs a GPU.** ARO's 3D animals, toys and robots could move. Its makers now recommend their newer SkinTokens (MIT, at least 14 GB of graphics memory). Not for people: ARO's 3D tools never model them |
| TiElixir/blender-anything | A phone video of a room becomes a measured Blender scene; every size is marked measured, estimated or guessed | MIT | **Later.** Fits ARO Vision. An agent must mark points in 20 to 40 pictures and correct itself, an hour or more for a detailed room, which is hard for ARO 1.5 today. The measured / estimated / guessed labels are worth taking now |
| CesiumGS/cesium | A 3D globe with maps in the browser | Apache-2.0; the terrain, pictures and 3D cities of Cesium ion are a separate service, partly paid | **Only if ARO gets a maps feature.** It is large, and good map data needs its own licence |
| KlingAIResearch/LivePortrait | Makes a portrait picture move | MIT, but its face finder (InsightFace) is **not for commercial use** | **Already used**, with MediaPipe in place of InsightFace, for the seven AI-made people of Live Practice. Never for a real person's picture |

Order: blender-skills and ez-tree (the Blender films), ntsc-rs (the old-tape look), then UniRig or SkinTokens after a GPU test with its own approval.

## 6. "Deep ARO AI": six projects for deep research, agents and design (December 2026)

Read from source; none of their code was run here, so their own claims (scores, speed) are theirs, not ours.

| Repository | What it is | Licence | For ARO |
|---|---|---|---|
| assafelovic/gpt-researcher | A research agent: plans questions, reads whole pages, writes a report with sources | Apache-2.0 | **First.** Its deep mode asks new questions from what it has just learned and searches again (3 searches wide, 2 rounds deep by default), keeps each finding with its source, and stops at a cost limit. A small check without AI then finds links in the report that were never read. In its own test with 10 tasks it had 35.2 citations per report that hold up, against 18.6 for a plain agent |
| anthropics/skills, `frontend-design` | Instructions for pages with their own character: a plan of colours, type and layout first, compared with the brief, then the code | Apache-2.0 (this skill's own licence file) | **First.** ARO Code has 17 skills and none about design. The list of "signs of a generated page" is the most useful part |
| Leonxlnx/taste-skill | Rules and tools for websites, dashboards and their words; it photographs the page and looks for faults (text too wide, missing fonts, errors) | MIT | **First, with the one above.** ARO already photographs pages (`check_in_browser`); the same kind of checks fit there. The writing rules (say what the button does, never invent claims) are short enough for ARO 1.5 |
| nextlevelbuilder/ui-ux-pro-max-skill | A searchable design library: 194 kinds of product with colours and patterns, 74 font pairs, 141 rules for good screens, notes for 23 toolkits, Flutter included | MIT | **Second, only parts.** The colour table (with text colours), the rules for good screens and the Flutter notes. Choosing a style by kind of product makes pages look alike, which is the opposite of the two projects above |
| anthropics/skills, `canvas-design` | Instructions for posters and art as PNG or PDF: describe the idea of the picture first, then draw it, then refine without adding more | Apache-2.0; its fonts have the Open Font Licence | **Second.** For posters, covers and flyers that ARO draws with code, where the letters must be right. Its habit of nearly no text does not suit a flyer with a date and a price |
| langchain-ai/langgraph | A framework for long work by agents: saves every step, continues after a failure, waits for a person | MIT | **Learn from it, don't install it.** ARO has its own engine for this (saved steps, approvals, retries, continuing). Two ideas are missing: going back to an earlier saved step to try another way, and telling the agent how many steps are left |
| crewAIInc/crewAI | A framework for teams of agents with roles, and fixed workflows | MIT | **Learn from it, don't install it.** ARO has helper tasks and plans. Worth taking: memory that is ranked by meaning (0.5), age (0.3) and importance (0.2), and joins near-duplicates. It sends anonymous usage data by default, and its "hallucination" check is only a placeholder in the open version |

What ARO did when this was written, for comparison: `research.report` makes up to 4 searches **once**, keeps up to 8 web pages, reads 4 of them (3,000 characters each), writes, then checks up to 6 claims against the web. It does not search again for what is still missing, and it does not check that every number like [7] in the text belongs to a source.

Why not install the two frameworks: they are Python, and ARO's server functions are TypeScript with their own saved steps, limits, costs and approvals. A second engine beside the first would mean two places to fix every fault.

### Order

1. **Design skill for ARO Code** (`ui-design`), written for ARO from `frontend-design` and `taste-skill` with credit, plus page checks after the screenshot: text wider than the screen, weak contrast, missing pictures, errors.
   **Done** (December 2026): `_shared/skills/ui-design`, used by itself when someone asks for a page, a screen or a better
   look, and DESIGN lines in `check_in_browser`: weak contrast with the two colours and the number, text under 12 px,
   buttons too small for a finger, cut words, very long lines, fonts that did not load, and the signs of a template. They
   are measured in the page and need the newest sandbox image. ARO also **looks** at the screenshots itself, with the
   chosen model or ARO Vision, and gets back what is broken or weak ([VISION_GATEWAY.md](VISION_GATEWAY.md)). That works now.
2. **Deep research**: a second round of searches from the open questions, findings kept with their source, a check of every citation, a "what is still not known" section, and a fixed limit on searches and cost.
   **Done** (December 2026): `mode: 'deep'` of `research.report`, described in [DEEP_RESEARCH.md](DEEP_RESEARCH.md).
3. **Posters and covers** drawn with code, after `canvas-design`.
   **Done** (December 2026): engine `poster.make`, described in [POSTERS.md](POSTERS.md). Unlike the original skill it keeps
   the facts of a flyer (date, place, price) large and checks them against what the user wrote.
4. **Memory** ranked by meaning, age and importance; and **going back** to an earlier step in ARO Code.

Steps 1 and 2 need no GPU to build and test. How good the results are with ARO 1.5 itself can only be measured when its GPU account answers again.
