# Apps on your computer (ARO Bridge `add desktop`)

Status: **preview**. Built and tested on Linux (X11) in ARO's own test setup. Not yet run on a user's macOS or Windows
computer.

Live: `aro-studio` (the permission rules) and `aro-bridge` (serving bridge 1.3.0 with `add desktop`) were deployed on
2026-12-20.

ARO can look at a window on your computer, click, type, press keys and scroll, and (only if you add it) run terminal
commands. It does this through **NOCA's controllers**: open-source services from NVIDIA
([github.com/NVIDIA/NOCA](https://github.com/NVIDIA/NOCA), Apache-2.0) that you install and run on your own computer.
ARO Bridge calls them on your computer. ARO's servers never connect to your computer, and the controllers' token never
leaves it.

```
ARO (Workspace)  ──asks──▶  ARO Bridge on your computer  ──HTTPS + token──▶  NOCA computer controller (port 8000)
                 ◀─result──                               ◀──────────────     NOCA terminal controller (port 8002, optional)
```

ARO doesn't include or change NOCA's code. The bridge is only an HTTPS client of NOCA's documented API.

## Setting it up

### 1. Install NOCA's controllers

Follow NOCA's own guide: `controllers/README.md` ("Install from source") and `controllers/docs/deployment.md` in
the NOCA repository. In short:

```bash
git clone https://github.com/NVIDIA/NOCA.git
cd NOCA/controllers
python3.12 -m venv .venv && source .venv/bin/activate
python -m pip install -r computer_controller/requirements.txt   # the desktop only
# python -m pip install -r requirements.txt                     # also the terminal (and NOCA's browser)
```

What each system needs:

| System | Needs |
|---|---|
| **Linux** | An X11 desktop with a window manager that supports EWMH. Most desktops do; a bare X server doesn't. Wayland isn't supported by NOCA's Linux provider. |
| **macOS** | Screen Recording and Accessibility permission for the Python that runs the controller. |
| **Windows** | An interactive desktop session. Not a service session. |

### 2. Make the certificate and the token

The controllers only speak HTTPS and need a bearer token. NOCA's deployment guide, under "Standalone credentials and
TLS", gives the commands. They make a 30-day self-signed certificate for `localhost` and a random token, in a private
folder. You end up with three files:

- `server-cert.pem`
- `server-key.pem`
- `service-auth-token`

Keep that folder private. Don't send these files to anyone, ARO included.

### 3. Start the computer controller

From `NOCA/controllers`, with the variables from step 2 set:

```bash
export VISUAL_STATE_TTL_MS=180000        # a screen picture stays usable for 3 minutes (NOCA's default is 30 s)
export COMPUTER_INTERACTION_HOST=127.0.0.1   # only this computer can reach it
python -m computer_controller.run_server
```

`VISUAL_STATE_TTL_MS`: each action must use a recent picture of the window. ARO's model needs time to look at a picture
and decide, so 30 seconds is often too short. With 3 minutes, fewer actions are refused for an old picture. NOCA still
checks that the window is still there, in the same place and in front before every click.

For terminal commands too (optional), start the terminal controller in a second window. Each command still needs your
approval in ARO:

```bash
export TERMINAL_HOST=127.0.0.1 TERMINAL_USE_RELOAD=false
PYTHONPATH="$PWD" python terminal_controller/run_server.py
```

### 4. Add it to ARO Bridge

On the same computer, after connecting it to ARO (Create with tools → Connect your computer):

```bash
node aro-bridge.mjs add desktop --token-file /path/to/service-auth-token --ca /path/to/server-cert.pem
# with the terminal:
node aro-bridge.mjs add desktop --token-file /path/to/service-auth-token --ca /path/to/server-cert.pem --terminal
node aro-bridge.mjs
```

Other addresses: `--computer https://…` and `--terminal https://…`. Only `https://` is accepted. The bridge keeps
only the file paths in its settings and reads the token from the file each time.

## What ARO can do

| Tool | What it does |
|---|---|
| `desktop_windows` | Lists open windows: app, title, which has focus |
| `desktop_screenshot` | A picture of one window, with a **view id** |
| `desktop_click` | Clicks at x, y of the latest picture (left, right or middle; up to a triple click) |
| `desktop_type` | Types into the field that has focus (click it first) |
| `desktop_key` | A key or a combination: `enter`, `tab`, `ctrl+s` |
| `desktop_scroll` | Scrolls at a point |
| `terminal_run` | Runs one command, if you added `--terminal` |

Every action returns a new picture. **Sending input isn't proof that it worked:** ARO checks the new picture before
saying a step is done. If NOCA can't tell whether the input arrived (`Outcome: unknown`), ARO doesn't repeat it, looks
first, and tells you.

## What asks you first

ARO's server decides this in code (`supabase/functions/_shared/desktop/policy.ts`), not the model or what's on screen:

| Level | Actions |
|---|---|
| **Runs** | Listing windows; a picture of a window; scrolling |
| **Asks once per app** | The first click, typing or key in an app. Answer "Allow for this chat" and later clicks and typing in that app run without asking. |
| **Asks every time** | Enter (it sends, confirms or runs), typing with a line break, keys that close, quit, delete or lock (Alt+F4, Ctrl+Q, Ctrl+W, Shift+Delete…), every terminal command (destructive ones are labelled), a window ARO hasn't seen |
| **You do it** | Any input in a window for signing in, passwords, codes, payments, banking or a human check |
| **Never** | Password managers (not even a picture); typing a card number; terminal commands that read keys, passwords or tokens (`~/.ssh`, `.env`, `printenv`, the keychain, the bridge's own settings) |

The bridge adds its own checks on your computer:

- It acts only on a view it fetched itself, so made-up view ids are refused.
- It hides password managers from the window list and refuses their pictures.
- Each action carries an idempotency key built from ARO's call id, so the controller won't run the same call twice.

With `node aro-bridge.mjs --confirm`, the bridge also asks you in the terminal before every action.

## Checked

- **For real in ARO's test machine** (Linux, Xvfb with openbox, NOCA commit `ccf20b8`, Python 3.12):
  - The bridge's `DesktopServer` listed windows and took pictures.
  - It clicked the note field of `tools/aro-desktop-testapp/notes_app.py`, typed "Buy milk" and pressed Save. The app
    then showed "Saved: Buy milk".
  - It typed a command and pressed Enter in a terminal window.
  - It ran `terminal_run` through the terminal controller.
  - A made-up view id was refused.
- **Tests:**
  - `tools/aro-bridge/test/desktop.test.mjs` (7 tests) replays the recorded controller answers
    (`supabase/functions/tests/fixtures/noca_computer_ccf20b8.json`): setup checks, outcomes, refusals, large
    pictures, expired views, and the token never sent to ARO.
  - `supabase/functions/tests/desktop_test.ts` (3 tests): the permission levels, and a whole Workspace run in which the
    real bridge code plays the computer:
    - one approval per app;
    - the sign-in window handed to the user;
    - Enter asking even in an allowed app;
    - a declined call never reaching the computer.

## Not done yet

- **A run on a real user's computer** (macOS, Windows, or a normal Linux desktop).
- **NOCA's semantic lane** (accessibility tree: named buttons and fields instead of points on a picture). It would let
  ARO's rules use a control's name, as they do for the browser. It needs AT-SPI on Linux and wasn't available on the
  test machine.
- **A background job** for long desktop tasks (like `browser.task`). Today desktop work runs in a Workspace chat.
- **Opening apps.** NOCA's HTTP surface doesn't launch or close applications. You open the app, then ARO works in it.
- **Pictures for the model** are full size. A very large window may be scaled down by the model provider, which makes
  clicks less exact. Smaller windows work best.
- **A cloud computer** (NOCA's separate-machine design, run by ARO) would need a price and your approval.
