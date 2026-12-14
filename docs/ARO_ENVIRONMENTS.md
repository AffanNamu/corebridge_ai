# ARO Environments: finding, installing and checking the tools a task needs

Goal: ARO isn't limited to what happens to be installed where it runs. For each task it looks at the environment,
works out what's missing, gets it from a trusted source, sets it up, checks that it works, uses it, and reports what
it did. This document is the audit of what exists and the plan. **Phases E1 and E2 are built and live (December 2026,
see "E1: what was built" and "E2: what was built" in section 3); E3 to E6 are not.**

## 1. What we already have (audit, December 2026)

| What | Where | What it does today | Reuse |
|---|---|---|---|
| Serverless sandbox | `infra/sandbox/handler.py` on RunPod Serverless (CPU) | One job per container, worker restarted after every job, unprivileged `sandbox` user, no secrets, 300 s limit (540 s for renders) | The default place to install and run. Gains inspection, a tool manifest and install records |
| Hard-coded installs | `_install()` in the handler | Node 22, Go 1.23, Flutter 3.50.1, Playwright Chromium, ffmpeg (Debian), HyperFrames, Blender 4.2.23. Flutter and Blender are checked against pinned SHA-256; **Go and Node downloads aren't checked in the handler** | Becomes the first entries of the managed catalogue, all with checksums |
| Pre-built image | `infra/sandbox/image/Dockerfile`, built and self-tested by GitHub Actions, run by digest | Node, Chromium, ffmpeg, Blender, fonts, voice models already inside, each checksum-checked | Where popular catalogue tools are baked in, so most tasks install nothing |
| Toolchain detection | `toolchainsFor()` in `_shared/sandbox.ts` | A regex on the command: npm/node → Node; `go test` → Go | Replaced by detection from the project's files and the inspection result |
| Persistent workspace | `infra/workspace/server.py` | One machine, a Linux user per session, keeps checkouts and installs; **built and tested but not running** (≈ $43–86 a month always on); shared kernel and open network | The "dedicated worker" for long tasks and caches, once the cost is approved |
| Background jobs | `aro-jobs` (`code.project`, renders, 3D) | Durable jobs, leases, waits for the user's answer, sealed job secrets | Long installs and builds run as jobs; approvals use `aro_job_wait` |
| GPU services | RunPod endpoints for ARO 1.5, 3D, voice; `gpu_status.ts` | Fixed workloads on GPUs, with "no GPU or no money" handling | The pattern for a GPU sandbox (billable, so approval and spend limits) |
| The user's computer | ARO Bridge (`tools/aro-bridge`, `_shared/bridge.ts`) | Pairing, queued calls, local MCP servers (Blender) and local HTTP services; **no shell or file access** | The way to reach local software, once a "folder" capability is added with approvals |
| Connecting services | ARO Connect (`docs/ARO_CONNECT.md`) | MCP servers, OpenAPI/GraphQL APIs, custom connectors, catalogue, sign-in, risk classes, approvals, pinned egress, activity pauses, spend limits, audit | Already answers "a service needs an SDK, API or MCP server". Environments reuse its classes, approvals, spend guard and audit |
| Finding docs | `lookup_docs` (Context7), `web_search`, `read_webpage` | Current docs and examples | Used to discover install instructions, which are then checked (never run as-is) |
| Checks | `verify.ts`, tests-before-commit (`state.verified`), `check_in_browser` | Run tests, builds and real-browser checks | The verification step after installing |
| Audit and spend | `aro_audit_add`, `aro_spend_reserve` | Who did what; daily money limits | Install records and GPU time use them |

### Gaps found

1. **ARO can't see its environment.** The agent is told in a tool description what the sandbox has; there's no way
   to ask "what OS, CPU, memory, disk, GPU and tool versions are here?"
2. **The tool list is fixed in code.** Adding a tool means editing the handler; the agent can't ask for a tool by
   name and version.
3. **Two downloads aren't verified** (Node and Go when not in the image).
4. **Installs aren't recorded.** The result says "Installed: node 22" and nothing is kept.
5. **Nothing is kept between jobs.** Every serverless job starts clean, so `npm ci`, `pip install` and `flutter pub
   get` download everything again. The workspace that would keep them isn't running.
6. **Dependencies aren't checked before they're installed.** `pip install x` or `npm install y` runs as written: no
   lockfile-first rule, no check for look-alike package names, install scripts run by default.
7. **The network is open** in the sandbox (needed for installs), with no allowlist and no log of where it went.
8. **No GPU sandbox for code.** AI projects can't be tested with CUDA; GPUs only run ARO's own fixed services.
9. **No way to run on the user's computer** beyond MCP servers and HTTP services the user added.

## 2. Design

### 2.1 Inspection

A new sandbox mode `inspect` (and the same command on the workspace and, later, the user's computer) returns:

- OS, distribution and version, CPU architecture and cores, memory, free disk, GPU model, driver and CUDA version
  (from `nvidia-smi` when present);
- versions of the tools ARO knows how to probe (the catalogue's `verify` commands: `python3 --version`,
  `node --version`, `flutter --version`, `docker --version`, …);
- what the repository needs, read from its own files: `pubspec.yaml`, `package.json` and lockfiles, `requirements*.txt`,
  `pyproject.toml`, `Cargo.toml`, `go.mod`, `CMakeLists.txt`, `Dockerfile`, `docker-compose.yml`, `.tool-versions`,
  `.nvmrc`, `.python-version`, `rust-toolchain.toml`.

The agent gets this as an `inspect_environment` tool and the planner uses it to list "needs" before work starts.

### 2.2 The managed catalogue

`_shared/tooling/catalog.ts` lists tools ARO can provision reliably. Each entry is data, not code:

- id, licence, homepage, and the versions offered;
- for each version and architecture: the download URL on the vendor's own host, its SHA-256 (and, where the vendor
  signs releases, the signature and the key's fingerprint), size;
- how to install: unpack a tarball into `/opt/aro-tools/<id>/<version>`, a Debian package (apt verifies Debian's
  signatures), or a pinned pip/npm package into the tool's own folder;
- what to set: PATH entries and variables such as `JAVA_HOME`, `ANDROID_SDK_ROOT`, `FLUTTER_ROOT`;
- how to check it: a command and the expected output (for example `flutter --version` contains `3.50.1`);
- what it needs: root for the install step, a GPU, a minimum disk;
- where it can run: serverless sandbox, workspace, GPU sandbox, user's computer.

The handler stops hard-coding tools: it receives the catalogue entries a job needs, downloads, checks the hash, and
refuses on any mismatch. The current tools move in first with no change in behaviour, and Node and Go get checksums.
Popular entries are baked into the image, so most jobs install nothing.

First catalogue (each one tested before it's listed): Node (LTS), Python (the image's, plus `uv`), Go, Rust (rustup's
signed toolchains), Java (Temurin), Flutter and Dart, Android command-line tools (licence accepted by the user), CMake,
PostgreSQL and Redis (Debian packages, run as the sandbox user on a local port), Blender, ffmpeg, Docker-compatible
builds (see 2.6), PyTorch CPU and CUDA builds (2.4).

### 2.3 Discovering a tool that isn't in the catalogue

When a task needs something the catalogue doesn't have, ARO proposes an install recipe; it never runs instructions
from a web page.

1. ARO finds the tool's official home and docs (`lookup_docs`, `web_search`, the package registry's own metadata).
2. It writes a recipe in the catalogue's format. Allowed sources, in order of preference:
   - an exact package and version from a trusted registry: PyPI, npm, crates.io, pub.dev, the Go module proxy, Maven
     Central, RubyGems, Debian;
   - a release file on the vendor's own host or the project's official GitHub organisation, with a checksum published
     by the same vendor (a `SHA256SUMS` file, or the release's own digest) and a signature where one exists.

   `curl … | sh` style install scripts, unknown mirrors, URL shorteners and files without a checksum are refused.
3. ARO checks the recipe on the server before anything runs: the host is allowed, the version is pinned, the checksum
   is present and the download matches it, the licence is known, the size is within limits, and registry metadata
   doesn't look wrong (section 2.5).
4. The user sees the recipe (name, version, source, checksum, size, licence, why it's needed) and approves it, unless
   it's from a trusted registry at low risk and the user turned on "install packages without asking".
5. It's installed and verified like a catalogue tool, and recorded. An admin can promote a recipe that worked well
   into the catalogue after review.

### 2.4 Dependency resolution

Each ecosystem resolves with its own tools, first without installing:

| Ecosystem | Check first | Then install |
|---|---|---|
| npm, pnpm, yarn | the lockfile; `npm install --package-lock-only` for new packages | `npm ci --ignore-scripts` (scripts only with approval) |
| Python | `uv pip compile` (or `pip install --dry-run --report`) | into a virtual environment; `--require-hashes` when the lock has hashes |
| Dart, Flutter | `dart pub get --dry-run` | `flutter pub get` |
| Rust | `cargo generate-lockfile` / `cargo tree` | `cargo fetch`, `cargo build --locked` |
| Go | `go mod download -json` | `go build` with the module proxy and checksum database (on by default) |
| System packages | `apt-get install --simulate` | Debian packages only, from the catalogue or approved |

Conflicts are reported with the versions involved before anything is installed, and ARO proposes a resolution
(a compatible version, or a change to the project's constraints, made as a normal patch the user can see).

**AI projects:** the inspection decides. With a GPU, ARO reads the driver's CUDA version and picks the PyTorch build
for it from PyTorch's own index (`download.pytorch.org/whl/cu1xx`); without one, the CPU build. Transformers and other
libraries then resolve against that torch version. Model weights are downloads too: from the Hugging Face Hub with a
pinned revision, size shown first, gated models only with the user's own token through ARO Connect.

### 2.5 Supply-chain safety

- Lockfiles win: ARO installs what the project locked, and adds new packages as a visible change to the manifest.
- Look-alike names: a new package whose name is one or two edits away from a popular one, or very new (published in
  the last 30 days), or with very few downloads, needs approval with that reason shown.
- Install scripts off by default for npm, and wheels preferred over source builds for Python; turning either on is
  an approval.
- Dependency confusion: ARO keeps the project's registry settings (`.npmrc` scopes, `pip.conf` index) and never adds
  an extra public index alongside a private one.
- Checksums always; signatures where the vendor publishes them.
- Everything installed is recorded with its source and hash (2.8).

### 2.6 Isolation, privileges and network

- Commands run as the unprivileged `sandbox` user (as today). Only the installer step runs as root, and only for
  catalogue entries or approved recipes, never for a command the model wrote.
- Tools go to `/opt/aro-tools`, dependencies stay inside the project (`node_modules`, `.venv`, `.dart_tool`) or the
  user's caches. Nothing a task installs survives the job unless it's in the cache rules (2.7).
- Docker inside the sandbox isn't available (it would need privileges). Container builds use rootless builders
  (BuildKit rootless or `kaniko`), tested before listed; Compose services such as PostgreSQL and Redis run as
  catalogue tools instead.
- Network: during installs, traffic goes through a small forward proxy in the job that allows only the registries and
  hosts in the job's recipes and logs every request; after installs, commands get the network only if the task needs
  it. On RunPod's serverless containers the proxy is an agreement the tools follow, not a wall (a program could ignore
  it). A hard block needs a sandbox runtime with network policy (gVisor, Firecracker-based providers); that's a later
  decision (section 4).
- Secrets: the sandbox never gets the user's keys. Projects that need a key at run time get it only through ARO
  Connect's sealed store, for that run, with approval.
- Limits per job: time (300 s, longer as a background job), disk (a quota per job), download size, number of installs
  per session; GPU time through the spend guard.

### 2.7 Keeping environments between sessions

- Catalogue tools: baked into the image, or cached once per tool version (they're verified, so sharing between users
  is safe).
- Project dependencies: a cache per user and project, keyed by the lockfile's hash (`node_modules`, `.venv`, pub
  cache, Cargo registry), stored as a compressed archive in Supabase Storage, restored at the start of a job when the
  key matches. Never shared between users (a poisoned cache can't spread).
- The persistent workspace, when it runs, keeps them on disk instead.
- Cleanup: caches older than 14 days or over a per-user size cap are deleted, oldest first. Cleanup only ever touches
  ARO's own cache folders and archives, never the repository or the user's files. The user can clear their caches in
  ARO Code's settings.

### 2.8 Reporting and audit

A new table `aro_env_installs` (per user, session or job): tool, version, source URL, SHA-256, signature checked or not,
why it was needed, where it was installed, result, time and size. Each install also writes `env.install` to the audit
log. The agent's report lists what was installed and why; the app shows an "Environment" step in the work timeline.

### 2.9 Choosing where to run

| The task needs | Where | Approval |
|---|---|---|
| Ordinary development (most tasks) | Serverless CPU sandbox | No |
| Long builds, many commands, warm caches | Persistent workspace (when running) or a background job | No |
| CUDA, model training or inference, GPU rendering | GPU sandbox (RunPod, billed per second) | Yes, with the price, through the spend guard |
| Software or files only on the user's computer | The user's computer through ARO Bridge | Yes, per folder, and per command unless read-only |
| A cloud dev environment the user already has (Codespaces and similar) | Through its API, as an ARO Connect connection | Yes |

The planner picks from the inspection and the project's needs and says why; the user can change it.

## 3. Phases

### Phase E1: inspection and the managed catalogue

- `inspect` mode and the `inspect_environment` tool; project needs read from the repository's files.
- The catalogue as data; the handler installs from it with checksums (Node and Go included); current tools move in
  with no change in behaviour; `provision {tool, version}` for the agent.
- `aro_env_installs` and audit entries; the report and the app's Environment step.
- Tests: inspection output on the real image; each catalogue entry installs, verifies, and fails on a wrong checksum.

#### E1: what was built

| Part | Where |
|---|---|
| Catalogue (data): Node 22.11.0 (default) / 20.20.2 / 24.23.0, Go 1.23.3 (default) / 1.27.4, Flutter 3.50.1, Blender 4.2.23, uv 0.13.10, CMake 4.4.5, Temurin Java 21.0.13.1. Each version: vendor URL, the vendor's published SHA-256, size, how to unpack, PATH and variables, a check command | `supabase/functions/_shared/tooling/catalog.json`, `catalog.ts` |
| Project needs from the repository's own files: `.nvmrc`, `.node-version`, `package.json` engines/volta, lockfiles, `.python-version`, `pyproject.toml`, `runtime.txt`, `uv.lock`, `go.mod` (go/toolchain), `pubspec.yaml`, `Cargo.toml`, `rust-toolchain`, `CMakeLists.txt`, `pom.xml`, Gradle toolchains, `.java-version`, `.sdkmanrc`, `.tool-versions`, Dockerfile/compose (root and two folders down, at most 24 files read) | `_shared/tooling/needs.ts` |
| Sandbox: `provision` (at most 4 entries a job) checks https, the vendor host allowlist, the size, the SHA-256 (a mismatch installs nothing), unpacks under `/opt/aro-tools/<id>/<version>` without owners, runs the check as the unprivileged user and puts the tool first on PATH. The built-in Node/Go/Flutter/Blender installs go through the same code, so Node and Go downloads are now checksum-checked (gap 3). Mode `inspect` returns OS, kernel, arch, the container's CPU and memory limits, free disk, GPU and 17 tool versions | `infra/sandbox/handler.py`, `tests/test_tooling.py` |
| ARO Code: `inspect_environment` (project needs plus an inspect job) and `provision_tool {tool, version, reason}` (catalogue only, one short install-and-check job; later sandbox jobs of the session get it). The session stores only id and version; the download, checksum and check always come from the catalogue, so a tampered session can't point at another file | `aro-agent/tools.ts`, `state.ts` |
| Records: every install or failure in `aro_env_installs` (tool, version, status, checked, source, SHA-256, job, session) and an `env.install` audit entry; removed with the account | migration `20270102000000_aro_env_installs.sql` |
| Environment step in the ARO Code timeline (sandbox, needs, installs with "checksum checked") | app `widgets/environment_card.dart`, web `components/EnvironmentStep.tsx` |

Live results on the sandbox endpoint (CPU jobs, under a cent each):

- One inspect job installed and checked Node 20.20.2, Java 21.0.13.1 (`openjdk version "21.0.13.1"`), Go 1.27.4 and
  CMake 4.4.5 in 16.9 s; inspection then listed all four.
- A Python job installed uv 0.13.10 from PyPI and used it; in the same job Node 24.23.0 with a wrong checksum was
  refused ("did not match its SHA-256 … nothing was installed") and the script fell back to the image's Node 22.
- That first inspect reported the host (256 CPUs, about 1 TB of memory) instead of the 4-vCPU worker; fixed to read
  the cgroup limits (endpoint version 12). Checked live: 4 CPUs, 15,258 MB.

Limits, said plainly:

- Every serverless job starts clean, so provisioned tools download again each job (a few seconds each; Java and
  Flutter are the largest). Caches are E4.
- Checksums only: no vendor signatures are checked yet (records say `signature: false`). A download may follow the
  vendor's redirect (GitHub releases do); the checksum is what decides.
- Linux x86_64 only. Only Node 22 is in the image; Go, Flutter and Blender are installed on demand (now checksum-checked).
- The persistent workspace (not running) ignores `provision`.
- Tools not in the catalogue (Rust, Docker, Java 17, Node 18 …) are reported as not available; ARO doesn't install them
  another way.
- While RunPod rolls out a new endpoint version, a job can still land on an old worker for a minute or two.

### Phase E2: dependency resolution and supply-chain checks

- Resolve-before-install per ecosystem (2.4), lockfile-first, scripts off, look-alike and new-package checks, the
  approval card.
- PyTorch and CUDA choice from the inspection.
- Tests per ecosystem with fake registries: conflicts reported, look-alikes stopped, lockfiles respected.

#### E2: what was built

Every `run_in_sandbox` command (and a browser check's own `setup` / `serve`) is read before it runs. Each install in it
(npm, yarn, pnpm, bun, npx and dlx; pip, `python -m pip`, uv, uvx, poetry, pipenv, pipx; cargo; go; dart and flutter
pub) is compared with the project's manifests, and every package the project doesn't declare yet is looked up in its
own registry.

| What the command does | What happens |
|---|---|
| Installs what the project locked or declares (`npm ci`, `pip install -r requirements.txt`, `flutter pub get`, `go mod download`, `cargo build --locked`, a package already in `package.json` …) | Runs, no lookup |
| Adds a well-known package (a reviewed list of about 680 of the most used names in `_shared/tooling/popular.ts`) | Runs |
| Adds any other new package with no warning signs | Asks (card says what it is, its downloads and first release), unless the user turned on **Install packages without asking** |
| A name one or two letters from a popular package; first published in the last 30 days; few downloads (npm and PyPI under 1,000 a week, crates.io under 3,000 in 90 days, pub.dev under 300 in 30 days); deprecated or yanked; not from the registry (git, URL, file); a registry the project configured privately; another `--registry` / `--index-url`; `--extra-index-url` (dependency confusion); `GONOSUMDB`, `GOINSECURE`, `--trusted-host`; `allow_scripts` | Always asks, with every reason on the card; the setting never skips these |
| A package that doesn't exist (a made-up name; "Did you mean requests?") | Refused (Go asks instead: a Go path can name a package inside a module) |
| `curl … \| sh`, `bash <(curl …)`, `wget … \| python`; `apt-get install`, `yum`, `apk`, `brew` … | Refused, with what to do instead (provision_tool, the project's package manager) |
| PyTorch from PyPI with pip in the CPU sandbox (`pip install torch`, or a requirements file listing torch) | Refused with the command to use: `pip install torch --index-url https://download.pytorch.org/whl/cpu` (uv gets `UV_TORCH_BACKEND=cpu` and is fine) |

- **Approval card**: the same one as commits and connected tools ("Install packages in the sandbox", the reasons, the
  command). In GitHub mode, where nobody can approve live, anything that would ask is refused with the reasons; the
  project's own dependencies and well-known packages still install. Background builds wait for approval like other
  approvals.
- **Registries looked up**: registry.npmjs.org and api.npmjs.org, pypi.org and pypistats.org, crates.io, pub.dev,
  proxy.golang.org. Five-second timeouts, at most 10 new packages a command; a registry that doesn't answer makes the
  package ask, never run.
- **Dependencies' install scripts off** in every repository and browser job (`package_policy`): small `npm`, `pnpm`
  and `yarn` wrappers first on PATH add `--ignore-scripts` to install commands only, so `npm test`, `npm run` and their
  pre/post scripts behave as before. After a plain `npm ci` / `npm install` the project's own `preinstall`, `install`,
  `postinstall` and `prepare` still run (a `prisma generate` or a build there keeps working); only the dependencies'
  scripts are skipped. Checked with the real npm: a dependency's `postinstall` ran without the wrapper and not with it,
  the project's own `postinstall` ran with it, and `pretest` still ran. Yarn 2+ gets `YARN_ENABLE_SCRIPTS=false`; pip
  gets `PIP_PREFER_BINARY=1` (wheels first). When an npm install fails, the result tells the model it can ask again
  with `allow_scripts: true`, which asks the user; once they agree, the rest of that task (including the tests ARO runs
  before each commit) keeps scripts on, and a new task starts with them off again.
- **PyTorch and CUDA**: `torchIndexUrl` picks PyTorch's own index from the inspection: the CPU build without a GPU,
  otherwise the newest CUDA build (cu130, cu128, cu126, cu124, cu121, cu118) the driver's CUDA version supports. Today's
  sandbox has no GPU, so it is always the CPU build; the CUDA choice is for the GPU sandbox (E5).
- **Setting**: "Install packages without asking", off by default (decision 5), in the ARO Code start screen in the app
  and on the web, saved on the account (`users/{uid}.autoPackages`, shared by both) and sent with each run.

| Part | Where |
|---|---|
| Reading commands, project declarations, registry lookups, look-alikes, the verdict, PyTorch index | `supabase/functions/_shared/tooling/deps.ts`, `popular.ts` |
| The check before the approval question, the card, GitHub-mode refusal, `allow_scripts`, the failure hint | `aro-agent/tools.ts` (`reviewPackages`, `needsConfirmation`, `ciDecision`), `aro-agent/handler.ts` |
| `package_policy` and the wrappers | `infra/sandbox/handler.py`, `tests/test_package_policy.py` |
| Tests with a fake registry (every ecosystem; look-alikes stopped; lockfiles respected; refusals; the card; GitHub mode; the setting) | `supabase/functions/tests/package_check_test.ts` |
| Setting | app `repo_agent_screen.dart`, `user_settings_repository*.dart`; web `CodeChat.tsx`, `lib/code.ts` |

Live results (14 December 2026):

- The sandbox endpoint runs the new handler (version 13, handler at a14c4a0). Six functions were redeployed: aro-agent, ai-router, aro-jobs, aro-studio, aro-github and aro-voice. The usual live checks pass: 401 without sign-in, 503 on aro-github, 200 on the OAuth client.
- The test project had a local dependency with a `postinstall` and a root `postinstall`, and the job ran `npm install` on the real worker:
  - **Scripts off:** `npm` resolved to the wrapper (`/tmp/aro-shims-…/npm`) and the setup said "install scripts off". The dependency's script did not run. The project's own script ran.
  - **Scripts allowed:** `npm` was the normal one (`/opt/node/bin/npm`) and the setup said "install scripts allowed". Both scripts ran.
  - Each job took under a second of work on the CPU endpoint.
- Registry checks, run with the same code against the real registries (from the build machine, not from the deployed function):
  - `left-pad` and `is-odd` ask first;
  - a made-up npm name and `requets` (a look-alike of `requests`) are refused;
  - `react` and `pytest` go ahead.

Limits, said plainly:

- **No resolution dry run yet.** The check looks at names, registries and the project's files before the command runs;
  it doesn't run `npm install --package-lock-only` or `pip install --dry-run` first, so version conflicts are still
  found by the install itself (its error comes back to the model as before). Transitive dependencies aren't looked up
  one by one: only the names the command adds.
- Commands are read, not run: a script that installs from inside (`node setup.js`, a Makefile target, `python -c
  "subprocess…"`) isn't seen. The wrappers still keep install scripts off for npm/pnpm/yarn there, but a program called
  by its full path (`/opt/node/bin/npm`) skips them. The sandbox stays the wall.
- `run_python` code isn't read for installs (it can't be parsed reliably); it runs in the same sandbox.
- Download counts come from public statistics (api.npmjs.org, pypistats.org, crates.io, pub.dev); Go has none, so Go
  modules are checked for existence, age and look-alike names only.
- The well-known list is written by hand and reviewed; it is a starting point, not a guarantee about every version of
  those packages.
- The persistent workspace (not running) gets the check but not the install-script wrappers.

### Phase E3: discovery beyond the catalogue

- Recipes, the server-side checks, approval, install, promotion to the catalogue.
- Tests: refusal of install scripts, unknown hosts, missing or wrong checksums; a full approved recipe.

### Phase E4: caches and cleanup

- Project dependency caches in Storage keyed by lockfile hash; restore and save around jobs; size and age limits;
  the user's "clear caches".
- Tests: a cache hit skips the download; a different lockfile misses; another user's cache is never used.

### Phase E5: more places to run

- Environment selection in the planner.
- GPU sandbox (the same handler on a GPU endpoint), billed through the spend guard with approval.
- The user's computer: an ARO Bridge "folder" capability (the user picks a folder; reads are free, commands are
  approved one by one unless the user allows a list), with `git status` rules from `docs/ARO_CODE_PATCHES.md`.
- The persistent workspace switched on, if you approve its cost.

### Phase E6: network policy

- The install proxy with allowlist and logs in every job.
- A decision on a sandbox runtime with enforced network policy, after comparing providers.

## 4. Decisions for you

1. **Order.** Recommended: patches P1 first (no new cost, fixes a real overwrite risk), then E1 and E2.
2. **Persistent workspace** (≈ $43 a month for 2 vCPU / 4 GB, always on). Recommended: not yet; caches in Storage (E4)
   cover most of the benefit at almost no cost.
3. **GPU sandbox.** Recommended: only when a user asks for a GPU task, each run approved with its price.
4. **The user's computer.** Recommended: off by default; the user turns it on per folder, and commands that change
   anything are approved one by one.
5. **"Install packages without asking"** for low-risk registry packages. Recommended: off by default, a setting the
   user can turn on.
6. **Stronger isolation** (a sandbox runtime with enforced network policy). Recommended: compare providers during E6;
   until then the proxy plus RunPod's container isolation, and no secrets in the sandbox.
