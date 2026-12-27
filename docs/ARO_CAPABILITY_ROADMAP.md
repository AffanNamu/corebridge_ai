# ARO AI: capability roadmap

ARO AI's goal is to **finish the work**, not explain it. There are three levels:

| Level | User: "Create a 3D car." |
|---|---|
| 1. Explains | ARO describes how to make one. |
| 2. Generates | ARO produces a model file. |
| 3. Completes | ARO builds the model, refines it in Blender, adds materials and lights, renders it, checks the result, and delivers the editable project and the final output. |

**Level 3 is the product standard.** The Studios are specialised production environments. The chat is the user's
single way into all of them.

## The rule that never bends

ARO always says which of these states a piece of work is in, and never presents one as another:

| State | Meaning |
|---|---|
| **Done** | It ran and the result was checked (a commit exists, a file was rendered and inspected, a test passed). |
| **Running** | It's in progress. Progress is saved and continues if the user leaves. |
| **Waiting for you** | A decision or an approval is needed before ARO continues. |
| **Failed** | It didn't work. ARO says why and what it tried. |
| **Not possible yet** | ARO can't do this today. It says so plainly instead of faking it. |

This rule is already built into the system:
- Agent runs end as `completed`, `awaiting_confirmation`, `awaiting_input`, `paused` or `error`.
- Jobs have states and events (`aro_jobs`).
- Every tool result carries `ok: true|false`.
- Renders are checked frame by frame, and 3D models get a quality score.

New features must keep it.

## Every Studio has the same duties

Understand → plan → execute → inspect → improve → organise (projects and Library) → export → resume → report.

## Where ARO stands today

Statuses: **Works** = real, in production. **Partly** = real but limited, or built and switched off. **Not yet** = not built.

### Software engineering (ARO Code)

| User asks | Status | What exists, what's missing |
|---|---|---|
| Build something from scratch | **Partly** | Creates the repository on the user's GitHub. Writes README.md and PLAN.md first, then builds phase by phase on a branch and opens a pull request. **Build in the background** keeps going on ARO's servers with the app closed. Limit: output quality depends on the model (see "The model ceiling"). |
| Continue my project, fix a bug, add a feature, refactor | **Works** | Explores (grep, files, history), plans (approval for large or risky plans), edits, runs tests and builds in a sandbox, opens the app in a browser for screenshots (websites and Flutter apps only: a Unity, Godot, Unreal or native mobile project gets a plain reason why not), gets a code review before every commit, pushes a branch, opens a pull request. Diagnoses bugs before fixing them. |
| Review my repository | **Works** | Review checklist with severity and confidence. Secret scan before every commit. |
| Update docs, explain my project, write tests | **Works** | Same tools. Spec mode writes a spec and gets approval before building. |
| Improve performance | **Partly** | Can run benchmarks and profilers in the sandbox. No dedicated profiling tools. |
| Prepare a release | **Partly** | Runs tests and builds in the sandbox (Node, Go, Flutter). Doesn't produce signed APK/AAB or store uploads. |
| Compare two repositories | **Not yet** | A session works in one repository. |
| Long assignments in the background | **Works** | **Build in the background** (docs/ARO_CODE_BACKGROUND.md): ARO works through its plan on its servers, round after round, with the app closed. It stops and waits when it needs an answer or an approval, retries after errors, and ends with a report of what was done and what wasn't. The user's GitHub token is kept encrypted for that build only and deleted when it ends. Every step is saved and resumable, repeated requests start one build, GitHub writes are limited to its own `aro/…` branch, and an activity log records what it did (docs/RELIABILITY_AND_SECURITY.md). **@aro on a GitHub issue** runs on the repository's own runner. Missing: push notifications (the app shows the state when opened). |
| Sensitive actions | **Works** | Asks before pushing to the main branch, deleting files, large commits and opening pull requests. ARO has **no** tool to delete repositories, change visibility or merge, so it can't do those even by mistake. |

### Creative production

| Area | Status | What exists, what's missing |
|---|---|---|
| Video from a description | **Works** | ARO Video: motion-design MP4s with voice-over, captions, music and sound, other shapes (16:9, 9:16, 1:1), and a frame check. |
| Video editing | **Partly** | Video Studio editor in the app and web (trim, arrange, export). No AI edits of uploaded footage yet (background removal, upscaling, grading). |
| Generated film footage (people, places, camera moves) | **Not yet** | Needs a video model (planned: Wan, Phase 5). |
| 3D from a photo | **Partly** | `3d.from_image`: photo check and clean-up, model, textures, quality score, four-view sheet. Exports GLB, FBX, OBJ, STL. In preview. |
| 3D from text, sculpting, retopology, UVs, rigging characters | **Not yet** | Vehicle auto-rig only (inside the showcase film). |
| Blender animation, physics, vehicle showcase films | **Partly** | `video.blender` and `video.showcase`: EEVEE renders, cloth, soft body, rigid body and wind. Built and tested, **switched off** until a live test is paid for. |
| Operate the user's own Blender | **Works** | Connect your computer (aro-bridge). ARO runs scripts in the user's Blender, saves the .blend, renders and checks the result. |
| Unreal, Unity, Maya, DaVinci Resolve | **Not yet** | Can be added through the same bridge or MCP servers. |
| Images (generate, edit, inpaint, upscale) | **Built, waiting for its GPU endpoint** | ARO Image 1.0 (FLUX.2 [klein] 4B, Apache-2.0): text to image and photo edits (up to 4 photos), checked, watermarked and labelled; chat and Image Studio. Inpainting with a mask and upscaling are not built. See [ARO_IMAGE.md](ARO_IMAGE.md). |
| Voice | **Works** | ARO Voice (Kokoro): read aloud, voice-overs in videos, watermarked. |
| Songs, vocals, mixing | **Not yet** | The Music Studio's Release Kit writes lyrics, release copy and a video plan. No music model yet, and licensing must be checked first. |
| Speech to text | **Partly** | Voice typing on the device. No transcription of uploaded files. |

### Knowledge, documents and operations

| Area | Status | What exists, what's missing |
|---|---|---|
| Research | **Works** | `research.report`: web search, reads sources, writes cited reports and checks key claims. Deep research searches twice, keeps notes with their exact source words and checks every citation ([DEEP_RESEARCH.md](DEEP_RESEARCH.md)). Exact maths and dates through `calculate` and `date_math`. |
| Documents | **Partly** | `text.document` writes documents and saves them to the Library. No Word, Excel or PowerPoint export yet. |
| Data analysis | **Partly** | `run_python` in the sandbox. No spreadsheet upload flow. |
| Personal assistant (maps, calendar, email, reminders) | **Not yet** | Possible through the user's own MCP servers (Connected tools). No built-in connectors. |
| Business operations (POS, inventory, CRM) | **Not yet** | Same route: MCP connectors, with the user's authorisation. |
| Engineering (circuits, CAD, PCB, simulation) | **Not yet** | ARO Code can write embedded software. Nothing domain-specific. |
| Operating a computer by screen (click, type) | **Not yet** | Today ARO operates apps through scripts and APIs (the bridge and MCP servers), which is more reliable. Screen control comes later, only where no API exists. |

## The model ceiling

ARO 1.5 is a 4-billion-parameter model. It handles small, well-defined coding tasks. It **can't** reliably build
something like a full school management system in Flutter, Supabase and Next.js. The tools above are ready for that
work; the model is the limit.

To deliver Level 3 software today, ARO Code needs a strong hosted model:
- Use the model test (`docs/MODEL_BENCH.md`) to pick one.
- Set it with the `ARO_AGENT_BASE_URL`, `ARO_AGENT_MODEL` and `ARO_AGENT_API_KEY` Supabase secrets.

ARO 1.5 keeps improving through training. Until it catches up, the hosted model does the heavy builds.

## Build order

Each step ships on its own and is tested. Anything that costs money is approved first.

1. ~~**Background project runs for ARO Code.**~~ Built: docs/ARO_CODE_BACKGROUND.md. The user's token is stored
   encrypted per build. Still to do: push notifications when a build needs a decision or finishes.
2. **Strong hosted model for ARO Code** (a user step: run the model test, then set three secrets).
3. **Developer platforms beyond GitHub** (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, proposed): one integration
   layer for code hosts (GitLab, Bitbucket and Azure DevOps first) and deploy platforms (Render, Vercel and Railway
   first), with server-side connections, capability checks, approvals, and deploy-and-fix. GitHub stays fully supported.
4. **Finished-project report.** Background builds already end with one (repository, branch, pull request, plan with
   ticks, commits, ARO's summary, problems). Still to do: test results in the report, and the same report for chat runs.
5. **Turn on Blender video and showcase** after one paid live test, and cloud Blender for users without a computer.
6. **Image Studio** (FLUX.2 [klein] 4B, scale-to-zero): generate and edit are built (ARO Image 1.0); masked inpainting and upscaling come later.
7. **Office files:** Word, Excel and PowerPoint export for documents and research.
8. **Compare two repositories** and multi-repository projects.
9. **Connectors** (calendar, email, maps, POS) through MCP, each with explicit user authorisation.
10. **Generated film footage, music, and 3D from text,** as models with commercial-use licences become affordable.
11. **Screen-level computer use,** for apps with no scripting API.

## Proposed next (not built)

Two proposals cover the next layer. Each starts with an audit of what exists and ends with decisions for you:

- [ARO_DISCUSS.md](ARO_DISCUSS.md): **ARO Discuss (built; quality evaluation not run yet).** The user brings their own text, and ARO discusses, challenges,
  debates, analyses, develops, interprets or verifies it. The user's words stay theirs: suggestions are accepted one by
  one, and the original is kept. It is built inside the existing chat.
- [ARO_SKILLS_PLATFORM.md](ARO_SKILLS_PLATFORM.md): **ARO Skills Platform.** It covers:
  - one skills registry and tool executor for Chat, Code, Studios and jobs;
  - any model (ARO, hosted, the user's own API on the server, custom OpenAI-compatible endpoints);
  - parallel workers on the existing jobs runtime;
  - token and infrastructure metering;
  - the **Action Engine and Live Browser** (real browser sessions with take-over and hand-back, approvals and
    verified submissions).

  It replaces items 7, 9 and 11 above with a staged plan.
