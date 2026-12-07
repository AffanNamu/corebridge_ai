# ARO Bridge

Lets ARO Code use tools on your computer: Blender (through blender-mcp) and any other MCP server that runs over stdio.
One file, Node.js 18 or newer, no installs. See `docs/ARO_CODE_WORKSPACE.md`.

```
node aro-bridge.mjs pair <CODE>                         # code from the ARO app: Code Studio → Create with tools
node aro-bridge.mjs add blender                         # or: add <name> -- <command> [args...]
node aro-bridge.mjs [--confirm] [--verbose]             # run; leave it open while ARO works
node aro-bridge.mjs list | remove <name> | unpair
```

Tests: `node --test tools/aro-bridge/test/*.test.mjs`. After changing the program, run
`deno run --allow-read --allow-write scripts/build_bridge_script.ts` so the server hands out the new version.
