# ARO Cloud Browser worker

A RunPod serverless worker for browser tasks when the user's own computer isn't connected
(docs/ARO_SKILLS_PLATFORM.md, stage 7 part 3). The endpoint keeps no worker waiting: ARO asks for one worker per
task (`supabase/functions/_shared/cloud_computer.ts`) and it switches itself off when idle, at its time limit, or when
ARO ends the session.

- `handler.py`: checks the job input (`url`, a one-session `token`, `idle_seconds`, `max_minutes`), runs
  `aro-bridge cloud` with a minimal environment, and returns how it stopped. The token never appears in the log it
  returns.
- `selftest.mjs`: opens a local page, reads it, fills a field and takes the page picture, with no network.
- `Dockerfile`: build from the repository root. CI: `.github/workflows/cloud-browser-image.yml`.

```
docker build -f infra/cloud_browser/Dockerfile -t aro-cloud-browser .
docker run --rm --network none aro-cloud-browser node /opt/aro-cloud/selftest.mjs
python -m unittest discover -s infra/cloud_browser/tests
```
