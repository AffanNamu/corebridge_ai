# ARO AI — web

The web version of ARO AI (Next.js 14, exported as a static site: no server to pay for).
It has the same places as the app (Chat, Studios, Projects, Library, History) and uses the same backend:
Firebase sign-in and chats (Firestore), and the Supabase functions `ai-router`, `aro-assets` and `aro-jobs`.
The Video Studio editor in `public/video-editor/` is a copy of LYRICS Studio (`tool/sync_video_studio.sh`).

## Run and build

```bash
cp .env.example .env.local   # fill in the values (all public client settings, no secrets)
npm ci
npm run dev                  # http://localhost:3000
npx next build               # static site in out/
```

## Host it (free)

`out/` can be served by any static host: Firebase Hosting (same project as sign-in), Vercel, Netlify or Cloudflare Pages.
Add the site's domain to Firebase Authentication → Settings → Authorized domains, or sign-in is refused.

The settings in `.env.example` are read when the site is **built**, not when it runs. On Vercel, add each one under
Project → Settings → Environment Variables (for Production and Preview), then redeploy: a site built without them
shows "This site was built without its Firebase settings". The Firebase values are in the Firebase console →
Project settings → General → Your apps → the web app's config (they are public client settings, not secrets).
