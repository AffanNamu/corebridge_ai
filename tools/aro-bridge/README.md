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
```

Tests: `node --test tools/aro-bridge/test/*.test.mjs`. After changing the program, run
`deno run --allow-read --allow-write scripts/build_bridge_script.ts` so the server hands out the new version.

## Apps on this computer (`add desktop`)

ARO can look at windows, click, type, press keys and (with `--terminal`) run commands through NVIDIA's NOCA controllers
(github.com/NVIDIA/NOCA, Apache-2.0). You install and start them on this computer. The bridge calls them over HTTPS
with their token, which stays in its file here. ARO asks before the first input in each app, before every Enter and
every command, and never touches password managers. Setup and rules: docs/DESKTOP.md.

## The browser (`add browser`)

Runs Playwright MCP (Apache-2.0), pinned to 0.0.86, with a fresh in-memory profile each start and the window shown,
so you can watch it and take over. It can upload only files in `~/ARO Browser Files`: this program refuses any other
path before the server sees the call, and the two tools that would run code in the page are never offered. ARO decides
on its server which page actions need your approval (`supabase/functions/_shared/browser/policy.ts`). Never typed by
ARO: card, bank and password details, one-time codes; never passed by ARO: human checks.

