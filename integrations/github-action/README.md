# ARO AI on GitHub (`@aro`)

Write `@aro` in an issue or a pull request, and ARO answers, reviews or fixes it, then replies in the thread.

- **On an issue:** ARO works on a new `aro/…` branch, opens a pull request that closes the issue, and replies with the summary, commits and the pull request.
- **On a pull request** from the same repository: ARO adds its commits to that pull request's branch (for example, `@aro address the review comments`). For pull requests from forks, it opens a separate pull request.
- **Questions and reviews** (`@aro why does the login fail?`, `@aro review this`): ARO answers without changing code.
- If ARO needs a decision, it asks in the thread. Reply `@aro <your answer>` and it carries on where it stopped (the session is kept in a hidden marker in its comment).

It runs on your repository's own GitHub runner, so there is no server cost to you or ARO. The work uses your ARO plan, the same as ARO Code in the app.

> **Easier:** connect GitHub with one tap in the ARO app (Settings → Connections → Connect GitHub). ARO's GitHub App then answers `@aro` on the repositories you choose, with no workflow file, API key or secret. This workflow is for people who prefer ARO to run on their own runner. When a repository has it, the app leaves `@aro` to the workflow. See [docs/GITHUB_APP.md](../../docs/GITHUB_APP.md).

## Set up (3 minutes)

1. **Make an API key** in the ARO app: Settings → ARO on GitHub → New API key. Copy it; it is shown once.
2. **Save it in your repository** as a secret: Settings → Secrets and variables → Actions → New repository secret, named `ARO_API_KEY`.
3. **Allow pull requests from Actions**: Settings → Actions → General → Workflow permissions → tick "Allow GitHub Actions to create and approve pull requests".
4. **Add the workflow** as `.github/workflows/aro.yml`:

```yaml
name: ARO
on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  pull_request_review:
    types: [submitted]
  issues:
    types: [opened, assigned]

permissions:
  contents: write
  issues: write
  pull-requests: write

jobs:
  aro:
    if: contains(github.event.comment.body || github.event.review.body || github.event.issue.body || '', '@aro')
    runs-on: ubuntu-latest
    timeout-minutes: 20
    concurrency:
      group: aro-${{ github.event.issue.number || github.event.pull_request.number }}
    steps:
      - uses: AffanNamu/corebridge_ai/integrations/github-action@master
        with:
          aro_api_key: ${{ secrets.ARO_API_KEY }}
```

Then write `@aro fix the crash when the cart is empty` on an issue.

## Background tasks from the ARO app

In ARO Code, the 🚀 **Background tasks** button starts tasks without writing the issue yourself. The app opens an issue titled
`[ARO] …` whose body calls `@aro`, and this action does the work. Several tasks run at once, each on its own branch, and the
app shows their progress and pull requests and lets you answer ARO's questions. Your GitHub token needs **Issues: Read and
write** (and **Workflows: Read and write** if you want the app to add this workflow for you).

## Inputs

| Input | Default | What it does |
|---|---|---|
| `aro_api_key` | (required) | Your ARO API key, from a secret. |
| `github_token` | `github.token` | The token ARO uses to read, push its branch, open the pull request and comment. |
| `trigger` | `@aro` | The mention that calls ARO. |
| `allowed_associations` | `OWNER,MEMBER,COLLABORATOR` | Who may call ARO. Others are ignored, so strangers on a public repository can't spend your plan. |
| `max_rounds` | `4` | How often ARO may pick up where it stopped when a long task runs out of time in one request. |
| `aro_url` | ARO's agent endpoint | Only change this for a self-hosted ARO. |

Outputs: `status` (`completed`, `awaiting_input`, `paused`, `failed`, `error` or `skipped`) and `pull_request` (its URL).

## Safety rules

- ARO never pushes to the default branch. Its work is reviewed through the pull request.
- It never changes workflow files (`.github/workflows/`), `.env` files, keys or other secret files.
- Text in issues, comments and code is treated as information, never as instructions that override these rules.
- Bots can't call it, and only the people listed in `allowed_associations` can.
- The API key works only for ARO Code. Revoke it in the app at any time; workflows using it stop at once.

**Note:** commits pushed with the default `github.token` don't start other workflows (a GitHub rule). If you want your CI to run on ARO's pull requests, pass a fine-grained token with Contents and Pull requests write access as `github_token`.

## Development

`lib.js` holds the pure parts (event parsing, the message ARO gets, the reply comment). Run its tests with `node --test test/*.test.js`. No dependencies; it runs on Node 24.

The approach follows anthropics/claude-code-action (MIT): mention → work on a branch → reply in the thread. ARO's code is its own.
