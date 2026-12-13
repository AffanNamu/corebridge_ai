# One-tap Connect GitHub and @aro without a workflow file

ARO connects to GitHub through its own **GitHub App**. Someone using ARO taps **Connect GitHub**. GitHub opens, they
pick the repositories ARO may use and tap **Install & Authorize**, and they come back connected. Nothing is copied
or pasted, and nothing is added to their repositories. `@aro` in an issue or pull request works on every repository
they gave ARO.

The old ways still work: a pasted fine-grained token ("Use a token instead"), and the self-hosted `@aro` workflow
(`integrations/github-action`). When a repository still has the workflow file, the app stays quiet there, so nobody
gets two replies.

## What you do once (the person who runs ARO's server)

GitHub Apps belong to a GitHub account, so ARO's app has to be created on yours. It takes about two minutes.

1. **Create the app.** Open the ARO web app at `/github-app` (for example `https://your-aro-site/github-app`). Pick a
   name (names are unique on GitHub: if "ARO AI" is taken, use another), and fill in the organization only if an
   organization should own the app. Press **Create the GitHub App on GitHub**, then **Create GitHub App** on GitHub.
   - Without the web app, create it by hand: GitHub → Settings → Developer settings → GitHub Apps → New GitHub App,
     with the values listed under "The app's settings" below.
2. **Save its settings.** GitHub comes back to ARO's server, which shows six lines. In the Supabase dashboard, open
   your project, then Edge Functions → Secrets, and add each line as a secret:
   `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_WEBHOOK_SECRET`,
   `GITHUB_APP_PRIVATE_KEY`. That page is shown only once, and the private key can't be fetched again. If you lose
   it, make a new private key on the app's GitHub page and save that instead. The key can be the PEM file's text, the
   same text in base64 on one line, or the text with `\n` for line breaks.
3. **Check.** In ARO, open Settings → Connections. The GitHub card now shows one **Connect GitHub** button instead of
   the token steps.

Optional secrets:

- `ARO_WEB_URL`: the homepage shown on the app's GitHub page.
- `ARO_PUBLIC_FUNCTIONS_URL`: only when your functions are served from an address other than
  `<SUPABASE_URL>/functions/v1`.

### The app's settings (for creating it by hand)

| Setting | Value |
| --- | --- |
| Callback URL | `<functions>/aro-connect/github/callback` |
| Request user authorization (OAuth) during installation | on |
| Expire user authorization tokens | on |
| Setup URL | leave empty |
| Webhook URL | `<functions>/aro-github` (active), with a long random webhook secret |
| Repository permissions | Contents, Pull requests, Issues, Administration and Workflows: read and write. Checks, Commit statuses, Actions and Metadata: read |
| Events | Issue comment, Issues, Pull request review, Pull request review comment |
| Where can it be installed | Any account |

`<functions>` is `https://<project-ref>.supabase.co/functions/v1`.

## What happens when someone connects

1. The app asks ARO's server for a sign-in address (`aro-connect`, action `github_start`). It holds a one-time code
   that expires after 15 minutes and is stored only as a hash. It ties the answer to this ARO account.
2. GitHub asks them to choose repositories and to allow ARO, then sends the browser to
   `/aro-connect/github/callback`. ARO's server takes the one-time code (it can't be used twice), exchanges GitHub's
   code for the user's key, and saves it encrypted, like every connection. It never goes back to the device.
3. If ARO isn't installed on any of their accounts yet, the callback sends them on to GitHub's install page first.
4. The key lasts 8 hours and renews itself. Renewing uses a lock in the database, so two requests never renew at once
   (GitHub accepts each renewal code only once). If GitHub refuses the renewal (the person removed ARO on GitHub),
   the connection shows **Connect GitHub again**.
5. Background builds on ARO's servers keep only the connection's id. They open the connection, with a fresh key,
   each time they work.

To give ARO more repositories, or fewer, the connected card has **Choose repositories**. It opens GitHub's page for
the app. To remove ARO completely: Disconnect in ARO, and GitHub → Settings → Applications → ARO → Uninstall.

## @aro in issues and pull requests (`aro-github`)

GitHub sends the app's events to the `aro-github` function, signed with the webhook secret. Unsigned or wrongly
signed requests are refused, and each delivery is handled once, even when GitHub sends it again.

- **Who ARO works for:** the person who wrote the comment. They must be an owner, member or collaborator of the
  repository, and have connected the same GitHub account in ARO. Their plan and limits apply. Anyone else gets a
  short reply saying how to connect. Comments by bots, ARO's own replies among them, are ignored.
- **What ARO can reach:** a key from GitHub for that installation, limited to that one repository and valid for an
  hour. The rules for background work apply (the same ones as the workflow): changes go to ARO's own branch or the
  pull request's branch, and nothing touches the person's services (databases, rules).
- **Replies:** 👀 on the comment, one reply comment that ARO edits as it works, and at the end a summary with the
  commits and the pull request. A later `@aro …` on the same thread carries on the same session.
- **Long tasks:** a round lasts up to about 100 seconds. When ARO needs more time, the function hands the task on to
  a new round of itself (up to 4 rounds). The hand-on is signed with the webhook secret over a different prefix, so a
  GitHub delivery can't pass as one. It is accepted once and expires after 10 minutes. After 4 rounds the reply
  says `@aro continue`.

## Connect cards in the chat

When the person asks ARO for something that needs an account (creating a repository, pushing, their Supabase or
Firebase), ARO calls `check_connection` first. If the account isn't connected, or its key stopped working, the chat
shows a **Connect** card. For GitHub that is the one-tap button. For GitLab, Supabase and Firebase it opens their
form. When the person comes back, the card shows the connected account. ARO never asks for keys in the chat.

## Files

- `supabase/functions/_shared/integrations/github_app.ts`: app settings, manifest, sign-in, key renewal, the app's
  own key (JWT), installation keys, webhook signatures.
- `supabase/functions/aro-connect/handler.ts`: `github_start`, the callback, the manifest and the app-created page.
- `supabase/functions/aro-github/`: the webhook (`handler.ts`) and reading `@aro` events and writing replies
  (`lib.ts`).
- `supabase/functions/_shared/integrations/connect_check.ts`: `check_connection` and the Connect card event.
- `supabase/migrations/20261224000000_aro_github_app.sql` (one-time codes, renewal lock, owner lookup) and
  `20261225000000_aro_github_webhook.sql` (deliveries handled once).
- App: `code_screen.dart` (Connect GitHub), `widgets/connect_card.dart`, `background_tasks_screen.dart`. Web:
  `RepoPicker.tsx`, `ConnectCard.tsx`, `app/github-app/page.tsx`.
- Tests: `tests/github_app_test.ts`, `tests/github_webhook_test.ts`, `apps/mobile/test/connect_card_test.dart`.
