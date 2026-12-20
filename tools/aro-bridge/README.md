# ARO Bridge

Lets ARO Code use tools on your computer: Blender (through blender-mcp) and any other MCP server that runs over stdio.
It also lets a custom connector reach a service on your network (`add-http`, docs/ARO_CONNECT.md phase E): the
service's address and key stay in ~/.aro-bridge/config.json, and ARO only sends the method, path and body of each call.
One file, Node.js 18 or newer, no installs. See `docs/ARO_CODE_WORKSPACE.md`.

```
node aro-bridge.mjs pair <CODE>                         # code from the ARO app: Code Studio → Create with tools
node aro-bridge.mjs add blender                         # or: add <name> -- <command> [args...]
node aro-bridge.mjs add browser                         # a Chrome window ARO can use (needs Google Chrome)
node aro-bridge.mjs add desktop --token-file <file> --ca <cert.pem> [--terminal]   # apps on this computer (NOCA controllers)
node aro-bridge.mjs add-http <name> <address> [--key-header H] [--key-prefix "Bearer "] [--key-env VAR]
                                                        # a service on your network, for a custom connector
node aro-bridge.mjs [--confirm] [--verbose]             # run; leave it open while ARO works
node aro-bridge.mjs list | remove <name> | unpair
node aro-bridge.mjs cloud                               # ARO's cloud browser worker only (infra/cloud_browser)
```

Tests: `node --test tools/aro-bridge/test/*.test.mjs`. After changing the program, run
`deno run --allow-read --allow-write scripts/build_bridge_script.ts` so the server hands out the new version.

## Apps on this computer (`add desktop`)

ARO can look at windows, click, type, press keys and (with `--terminal`) run commands through NVIDIA's NOCA controllers
(github.com/NVIDIA/NOCA, Apache-2.0). You install and start them on this computer. The bridge calls them over HTTPS
with their token, which stays in its file here. ARO asks before the first input in each app, before every Enter and
every command, and never touches password managers. Setup and rules: docs/DESKTOP.md.

## The browser (`add browser`)

Runs Playwright MCP (Apache-2.0), pinned to 0.0.86, with a fresh in-memory profile each start (unless `--keep-sign-ins`, below) and the window shown,
so you can watch it and take over. It can upload only files in `~/ARO Browser Files`: this program refuses any other
path before the server sees the call, and the two tools that would run code in the page are never offered. ARO decides
on its server which page actions need your approval (`supabase/functions/_shared/browser/policy.ts`). Never typed by
ARO: card, bank and password details, one-time codes; never passed by ARO: human checks.

**Files from your ARO Library.** When a task uploads a file from your Library, ARO makes a 10-minute download link
and this program saves the file in `~/ARO Browser Files/.aro-library/` (the `aro_fetch_file` tool, after you approved
the upload). It downloads only from ARO's own server (the address you paired with), at most 25 MB, and never follows a
redirect. The upload then uses that copy.

**Kept sign-ins (`add browser --keep-sign-ins`).** Instead of a fresh profile, the browser uses its own profile in
`~/.aro-bridge/browser-profile` (not your everyday Chrome profile; the folder is readable only by you). Sites you sign
in to in that window stay signed in between starts. You sign in yourself: ARO still never types passwords. The cookies
stay on this computer: ARO's server only sees what the pages show. `node aro-bridge.mjs forget-sign-ins` deletes the
whole profile (sign-ins, cookies and history); it refuses while the browser is open. To sign out of one site only,
sign out of it in the window. Site rules set in the ARO app (allow, ask, read only, block) apply here too.


## ARO's cloud browser (`cloud`)

Not for your computer: this is what a worker of the ARO Cloud Browser runs (`infra/cloud_browser`). It needs
`ARO_BRIDGE_URL` and a one-session token in `ARO_CLOUD_TOKEN` (ARO makes it for one browser task; it is never saved).
It runs one headless Chromium with the same rules as `add browser`, and switches itself off after
`ARO_CLOUD_IDLE_SECONDS` with no work (default 180), at `ARO_CLOUD_MAX_MINUTES` (default 30), or as soon as ARO ends
the session (the token then gets 401). For a local run, `ARO_CLOUD_CHROME` can point at a Chromium binary.
