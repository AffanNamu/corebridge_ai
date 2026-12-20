# ARO AI: privacy policy

> **For the team.** The part between the `published` markers is what users read: on the web at `/legal/privacy` (no
> sign-in needed; this is the URL app stores ask for) and in the app under Settings. It is built into
> `supabase/functions/_shared/legal_texts.ts` by `deno run -A scripts/build_legal_texts.ts`, which also fills in
> `{{CONTACT}}` from `docs/legal/contact.json`. **Change the version date whenever the published text changes**, and keep
> it true: when a new provider, tracker or kind of data is added, this page changes first.
>
> Where each claim comes from:
> | Claim | Where |
> |---|---|
> | Sign-in by email and password (Firebase Auth) | `apps/mobile/lib/.../login`, `apps/web/src/app/login` |
> | Chats, messages, settings in Firestore | `firestore/firestore.rules` |
> | Library, projects, jobs, memory, credits, usage in Supabase | `supabase/migrations/` |
> | Training only with "Help improve ARO", only ARO 1.5 chats, personal details removed | `training/aro_training/export.py`, `clean.py` (`scrub`) |
> | Memory off by default | `aro_memory_settings`, Settings → Memory |
> | Answer cache: one-off questions, hashed, no user link, 6 hours | `_shared/cost.ts` `cacheable`, `aro_cost_settings.cache_ttl_seconds` |
> | Country, for the ARO 3D territory rule and terms records | `_shared/territory.ts`, `aro_terms_acceptances` |
> | Delete my account removes Supabase rows and files, Firestore data and the sign-in | `aro_account_delete`, `aro-account`, app/web Settings |
> | Providers | `_shared/llm/providers.ts`, `_shared/web.ts`, `file-process` (Cloudinary), `_shared/docs_lookup.ts` (Context7) |
> | No ads, no analytics or tracking SDKs | `apps/mobile/pubspec.yaml`, `apps/web/package.json` |

<!-- published:start -->
Version: 2026-12-20

This policy explains what personal data ARO AI collects, why, who we share it with, how long we keep it, and the choices
and rights you have. ARO AI (the app, the website and the ARO models) is provided by **Nassara CoreTech Ventures** (ARO
Group), which is responsible for your data ("we").

**In short:** we use your data to run ARO AI for you. We do not sell it, we do not show ads, and we do not track you
across other apps or websites. Your chats train ARO models only if you turn that on. You can delete your account and data
yourself, at any time, in Settings.

## 1. What we collect

**Account.** Your email address, your password (stored by Google Firebase in a form we cannot read), and your display
name if you add one.

**What you put in and what ARO makes.** Your chats and messages, files and photos you upload, your projects and Library
items (documents, images, music, videos, 3D models, code), and the settings you choose. If you connect GitHub or other
tools, the access token you give and the repositories and files ARO works on for you.

**Memory, if you turn it on.** Facts ARO remembers about you across chats. Memory is off unless you turn it on; you can
see and delete everything it holds in Settings → Memory.

**Feedback.** Your 👍/👎 ratings and the corrections you write.

**Usage.** Which model answered, how many tokens and credits a request used, how long it took, and whether it worked. We
use this for your limits and credits, to see costs and to fix problems. We do not record your messages in these logs.

**Country.** The country your request comes from (from the network, or the region your device reports). Some services
are not offered in some places (see the ARO 3D terms), and we keep it with your agreement to terms.

We do **not** use advertising or analytics trackers, and we do not ask for your location, contacts, microphone or camera
except when you choose to share a photo or file.

## 2. Why we use it

* **To provide ARO AI:** answer your messages, run your jobs, store your content and show it back to you. (Legal basis
  where one is needed: our agreement with you.)
* **To keep ARO AI safe and working:** prevent abuse, enforce limits and our terms, fix errors, and control costs.
  (Our legitimate interest in a safe, reliable service.)
* **To improve ARO models, only if you agree:** with **Help improve ARO** on (Settings → Data & Privacy), your ARO 1.5
  chats and feedback may be used to train future ARO models. Names, emails, phone numbers and similar details are removed
  first. Chats with Claude, ChatGPT, Gemini or Qwen are never used for this, nor are your Library files. You can turn it
  off at any time. (Your consent.)
* **To follow the law** and answer lawful requests from authorities. (Legal obligation.)

We do not make decisions with legal or similarly significant effects about you by automated means alone.

## 3. Who we share it with

We share your data only with the service providers that run ARO AI for us, and only what each one needs:

| Provider | What it does for ARO AI |
|---|---|
| Google Firebase | Sign-in, and storing your chats and settings |
| Supabase | Our database, file storage and servers (Library, projects, jobs, memory, credits) |
| RunPod | The GPUs that run ARO's own models, ARO 3D and video rendering |
| Anthropic, OpenAI, Google (Gemini), Alibaba Cloud (Qwen) | Answer your request when you choose one of their models, or when ARO needs a backup model |
| OpenRouter | Runs some of ARO's own models for us, and answers your request when you connect your own OpenRouter key |
| Amazon Web Services (Amazon Bedrock), Hugging Face, Together AI, Fireworks AI, Groq, Cerebras, DeepSeek, Mistral AI, xAI, Moonshot AI | Answer your request only when you connect your own key for that provider and choose one of its models |
| Tavily, Serper, Brave Search, DuckDuckGo | Web search, when you ask ARO to search the web (only the search words are sent) |
| Cloudinary | Storing and resizing images you attach |
| GitHub, and other tools you connect | Only when you connect them, to do what you ask there |
| Context7 | Looking up programming documentation for the coding agent (only the library name and question) |

Each provider processes your data under its own terms for business customers and may keep requests for a limited time,
for example to prevent abuse. We also disclose data when the law requires it, to protect people's safety, or as part of a
merger or sale of our business (in which case this policy still applies to your data).

**We never sell your personal data or share it for advertising.**

## 4. Where your data is processed

Our providers run servers in several countries, including the United States and the European Union, so your data may be
processed outside the country where you live. When the law requires it, we rely on safeguards such as the providers'
standard contractual clauses.

## 5. How long we keep it

* **Your account, chats, Library and settings:** until you delete them or delete your account.
* **After you delete your account:** your data is removed from our live systems straight away, and from backups within
  30 days.
* **Usage records:** while your account exists. Totals without your identity (for example daily costs) are kept longer.
* **Short-lived copies:** answers to one-off short questions may be kept for up to 6 hours to answer the same question
  faster; they are stored under a one-way code of the question, not under your name.
* **Training:** if you allowed training and then turn it off or delete your account, your chats are not used in any new
  training. An ARO model already trained cannot have single examples removed from it.

## 6. Your choices and rights

In Settings you can turn **Help improve ARO** and **Memory** on or off, delete single chats or all of them, delete Library
items, disconnect GitHub and other tools, and **delete your account** with all its data.

Depending on where you live (for example under the GDPR in Europe, the UK GDPR, the Nigeria Data Protection Act, the
California Consumer Privacy Act and similar laws), you also have the right to ask for a copy of your data, to correct it,
to delete it, to move it to another service, to object to or limit how we use it, and to withdraw consent at any time.
To use these rights, contact us (section 10); we answer within 30 days and will not treat you differently for asking. You
can also complain to the data protection authority where you live.

## 7. Security

Your data is encrypted in transit and stored with providers that encrypt it at rest. Each account can reach only its own
data; your Library files are shared only through short-lived private links. No system is perfectly secure; if a breach affects your
data, we will tell you and the authorities as the law requires.

## 8. Children

ARO AI is not for children under 13 (or the higher age your country sets for using online services without a parent's
consent). We do not knowingly collect children's data; if you think a child has given us data, contact us and we will
delete it.

## 9. Changes to this policy

When we change this policy, we update the date at the top and tell you in the app before the change affects you. If a
change needs your consent, we ask for it.

## 10. Contact

{{CONTACT}}

<!-- published:end -->
