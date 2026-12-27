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
> | Providers | `_shared/llm/providers.ts`, `_shared/llm/catalog.ts`, `_shared/web.ts`, `file-process` (Cloudinary), `_shared/docs_lookup.ts` (Context7) |
> | Open models run by ARO on rented GPUs (RunPod); makers receive no requests | `training/serverless/aro-models.endpoint.json` (vLLM), `infra/` workers. vLLM's own usage stats (hardware and model type, no prompts) are on unless `VLLM_NO_USAGE_STATS=1` |
> | ARO's own OpenRouter calls ask for hosts that don't collect data | `_shared/aro.ts` `aroOpenRouter` (`provider.data_collection: "deny"`), `docs/AI_PROVIDERS.md` |
> | ARO may serve its own models through its own Felo, Relace and Amazon Bedrock accounts | `_shared/aro.ts` `aroCloud` (`ARO_FELO_API_KEY`, `ARO_RELACE_API_KEY`, `ARO_BEDROCK_API_KEY`), `docs/AI_PROVIDERS.md` section 2 |
> | Bedrock doesn't store prompts or train on them | AWS's Amazon Bedrock data protection documentation |
> | Relace doesn't store prompts or answers or train on them | Relace's Zero Data Retention Policy, effective 2026-09-21 (relace.ai/legal/zero-data-retention-policy) |
> | Felo passes requests to other hosts and makes no training or sharing promises | Felo's API terms and its `X-Felo-Channel` documentation (openapi.felo.ai) |
> | Your own API keys: encrypted, hint only, deleted on remove or account deletion | `_shared/provider_keys.ts`, `aro_provider_keys`, `aro_account_tables()` |
> | Pictures: read for a model that can't see; reports 30 days after last use, counts 180 days, pictures not stored | `_shared/vision/gateway.ts`, `aro_vision_analyses`, `aro_vision_events`, `docs/VISION_GATEWAY.md` |
> | ARO Live: the device turns speech into text; still pictures only; plain talk is not stored | `core/services/live_talk.dart`, `lib/live.ts`, action `live` in `aro-visual/handler.ts` (stores nothing unless it becomes a project) |
> | Live Practice: text only, no sound or camera picture; words deleted after the feedback if the user wants | `aro-practice/handler.ts`, `aro_practice_*` tables, `docs/LIVE_CONVERSATIONS.md` |
> | The chat uses the feedback of a past practice; projects can be the preparation | `_shared/practice/recall.ts`, `aro-practice/handler.ts` (`projectMaterial`) |
> | ARO Vision projects: photos, marks, readings and steps kept until deleted; place and time taken out of photos; live camera sends single pictures only | `aro-visual`, `aro_visual_*` tables, `withoutCameraData`, `presentation/screens/live_screen.dart`, `components/visual/LiveScreen.tsx`, `docs/VISUAL_INTELLIGENCE.md` |
> | No ads, no analytics or tracking SDKs | `apps/mobile/pubspec.yaml`, `apps/web/package.json` |

<!-- published:start -->
Version: 2026-12-22

This policy explains what personal data ARO AI collects, why, who we share it with, how long we keep it, and the choices
and rights you have. ARO AI (the app, the website and the ARO models) is provided by **Nassara CoreTech Ventures** (ARO
Group), which is responsible for your data ("we").

**In short:** we use your data to run ARO AI for you. We do not sell it, we do not show ads, and we do not track you
across other apps or websites. Your chats train ARO models only if you turn that on. You can delete your account and data
yourself, at any time, in Settings.

**At a glance: where your request goes**

| When you use | Your request goes to | Who can see it |
|---|---|---|
| ARO's own models (ARO 1.5, ARO Code, ARO Research, ARO Translate, and ARO's image, 3D, voice and video tools) | ARO's servers, which run open models on computers we rent | ARO, and the companies that run those computers for us (section 3). If they are unavailable, a backup model from section 4 may answer |
| ARO's own models, when we serve them through OpenRouter | OpenRouter, and a host it chooses that does not collect your data | ARO, OpenRouter and that host (section 3) |
| ARO's own models, when we serve them through Amazon Bedrock | Amazon Web Services (Amazon Bedrock) | ARO and AWS, which does not store your request or train on it (section 3) |
| ARO's own models, when we serve them through Relace | Relace | ARO and Relace, which does not store your request or train on it (section 3) |
| ARO's own models, when we serve them through Felo | Felo, and a host Felo chooses to run the model | ARO, Felo and that host (section 3) |
| Claude, ChatGPT, Gemini or Qwen | That company | ARO and that company |
| A provider you connect with your own API key | That provider | ARO and that provider, under your own agreement with it |
| A picture, with a model that can't see pictures (one you attach, or one of ARO's own work: the page ARO Code is making, a 3D model in the Workspace, test frames of a 3D film) | Another model on your own key for that provider if it has one that can see, otherwise ARO Vision (a model that RunPod runs for us). It gets the picture and your message with it, and your model gets its written description | The company that runs the model that looks at it, and ARO |
| A photo or live camera picture in ARO Vision | ARO Vision (a model that RunPod runs for us) looks at it; ARO's own models write the answer | ARO and RunPod |
| Talking with ARO Live | Your phone or browser turns your speech into text, and ARO's own models answer. If the video is on, a still picture goes with your words, to a model that can see | ARO, the companies that run its models (section 3), and the maker of your phone's or browser's speech service |
| Practising a conversation in Live Practice | Your phone or browser turns your speech into text, and ARO's own models answer as the character. The words, your preparation and your set-up go there; sound and your camera picture do not | ARO, the companies that run its models (section 3), and the maker of your phone's or browser's speech service |
| Web search | A search provider: only the search words | ARO and that search provider |

## 1. What we collect

**Account.** Your email address, your password (stored by Google Firebase in a form we cannot read), and your display
name if you add one.

**What you put in and what ARO makes.** Your chats and messages, files and photos you upload, your projects and Library
items (documents, images, music, videos, 3D models, code), and the settings you choose. If you connect GitHub or other
tools, the access token you give and the repositories and files ARO works on for you.

**Your own API keys, if you add them.** If you connect a provider with your own key (for example OpenRouter, Amazon
Bedrock, Felo, Relace or Groq), we keep the key encrypted on our servers. It is used only for your own requests to that provider,
it is never shown back to you or anyone else in full (only a short hint of it), and it is deleted when you remove it or
delete your account. That provider bills you directly.

**Descriptions of your pictures.** When a model that can't see pictures needs one, another model looks at it (see the
table above) and we keep its written description, which can include words shown in the picture, so that your next question
needs no second look. The gateway that does this does not store the picture itself, and only your account can use the
description.

**ARO Vision projects.** When you work on a real thing with ARO Vision, we keep your photos, the marks on them, the
readings, steps and findings, and your messages about them, so that you can go on another day. We take the place, the time
and the camera details out of JPEG photos before they are stored or looked at. The live camera is ARO Live
with the video on, described below. You can see, correct, download and delete all of it in the project. Please don't
photograph people, patient names, passwords or confidential papers, and ask first at work.

**ARO Live.** When you talk with ARO, your phone's or browser's own speech service (for example from Google, Apple or
Microsoft) turns your voice into text. Depending on your settings it may send the sound to its maker, under that company's
own privacy policy. ARO gets the text, never the sound. With the video on, ARO gets single still pictures, not the video:
one when the camera goes on, one with each thing you say, and one when the picture clearly changes. Nothing is recorded.
Talk and pictures are not kept, unless the talk becomes work on a real thing: then it goes on in an ARO Vision project, the
screen shows it, and you can delete it there. Pictures that ARO takes by itself are never kept.

**Live Practice.** When you practise a conversation, we keep your set-up, what ARO took from the preparation you gave it,
the words that were said and the feedback, so that you can read them and practise again. If you turn off *Keep the words of
the conversation*, the words are deleted as soon as the feedback is written. Your phone's or browser's speech service works
as described for ARO Live. ARO never gets the sound, nothing is recorded, and your camera picture, if you turn it on, stays
on your device. We judge what you said, never your accent, face, feelings or personality. The person on the screen is made by
AI and does not exist. When you write in a normal chat about a conversation you practised, ARO uses the feedback of that
practice for its answer. If you choose one of your projects as the preparation, ARO reads its description and texts. Delete a
practice, and ARO no longer knows it.

**Memory, if you turn it on.** Facts ARO remembers about you across chats. Memory is off unless you turn it on; you can
see and delete everything it holds in Settings → Memory.

**Feedback.** Your 👍/👎 ratings and the corrections you write.

**Usage.** Which model answered, how many tokens and credits a request used, how long it took, and whether it worked. We
use this for your limits and credits, to see costs and to fix problems. We do not record your messages in these logs.

**Country.** The country your request comes from (from the network, or the region your device reports). Some services
are not offered in some places (see the ARO 3D terms), and we keep it with your agreement to terms.

We do **not** use advertising or analytics trackers, and we do not ask for your location, contacts, microphone or camera
except when you choose to speak a message, share a photo or file, talk with ARO Live or in Live Practice, or turn on the
camera.

## 2. Why we use it

* **To provide ARO AI:** answer your messages, run your jobs, store your content and show it back to you. (Legal basis
  where one is needed: our agreement with you.)
* **To keep ARO AI safe and working:** prevent abuse, enforce limits and our terms, fix errors, and control costs.
  (Our legitimate interest in a safe, reliable service.)
* **To improve ARO models, only if you agree:** with **Help improve ARO** on (Settings → Data & Privacy), your ARO 1.5
  chats and feedback may be used to train future ARO models. Names, emails, phone numbers and similar details are removed
  first. Chats with Claude, ChatGPT, Gemini or Qwen, chats with any model you use with your own API key, and your Library
  files are never used for this. You can turn it off at any time. (Your consent.)
* **To follow the law** and answer lawful requests from authorities. (Legal obligation.)

We do not make decisions with legal or similarly significant effects about you by automated means alone.

## 3. ARO and open models

ARO is built on **open models**: AI models whose makers publish the model itself (its "weights") so that anyone can run
it. Most of ARO's own models, and the engines behind ARO's image, 3D, voice and video tools, are open models that we have
chosen, often trained further, and run ourselves. Open models are also offered by many of the providers you can connect
with your own key. This is what that means for your data:

* **When ARO runs an open model itself**, your request is processed on ARO's servers and on cloud computers (GPUs) that we
  rent from RunPod. An open model is a file we run, not a service: **the people and companies who made the model do not
  receive your messages, files or results.** RunPod runs those computers for us under its terms for business customers. The
  software we use to run models may report technical statistics (such as the type of computer and model) to its makers,
  never your messages.
* **When ARO serves its own models through OpenRouter**, your request goes to OpenRouter and to a company that hosts the
  model for OpenRouter. We ask OpenRouter to use only hosts that **do not collect your data**. Some of them may keep a
  request for a short time to prevent abuse, and requests may be checked for illegal content such as child sexual abuse
  material where the law requires it. Your answer is still shown as ARO's, and your plan's limits still apply.
* **When ARO serves its own models through Amazon Bedrock**, your request goes to Amazon Web Services under its terms for
  business customers. AWS says Amazon Bedrock **does not store your requests or answers and does not use them to train
  models**, and the model makers do not receive them.
* **When ARO serves its own models through Relace**, your request goes to Relace (Squack, Inc.) and any hosting company it uses.
  Relace says it **does not store your requests or answers and does not use them to train models**, and that it uses only hosts
  set up the same way. It keeps counts and times of requests for billing and security.
* **When ARO serves its own models through Felo**, your request goes to Felo, which passes it to a company that runs the
  model (for example Amazon Bedrock, Together AI or Alibaba Cloud). Felo's terms make **no promise about training or
  sharing**, so that company's own terms decide what is kept. We use Felo only as one of several ways to answer and never
  send it more than the request needs. As with every way ARO answers, your answer is shown as ARO's and your plan's limits
  apply.
* **When you connect a provider with your own API key** and choose one of its models (open or not), your request goes to
  that provider under **your own agreement with it**. Its terms and privacy policy decide what it keeps and whether it
  trains on your requests; some free plans do. Please read them before you connect it. We send it only what that request
  needs.
* **Training is the same for every model:** your chats help train ARO models only if **Help improve ARO** is on, only
  your ARO 1.5 chats, and with personal details removed first (section 2). We never send your data to the makers
  of an open model to train their models.
* **Publishing models:** open models can be shared with everyone. If we publish an ARO model's weights for anyone to
  download, we will not train that model on your chats unless we have first said so in this policy and you have agreed.
* **Open models can be wrong.** Like any AI, they can make mistakes or produce unexpected content; check important answers
  (see the terms of service).

## 4. Who we share it with

We share your data only with the service providers that run ARO AI for us, and only what each one needs:

| Provider | What it does for ARO AI |
|---|---|
| Google Firebase | Sign-in, and storing your chats and settings |
| Supabase | Our database, file storage and servers (Library, projects, jobs, memory, credits) |
| RunPod | The GPUs that run ARO's own models, ARO 3D and video rendering, and the hosted model that looks at pictures for ARO Vision |
| Anthropic, OpenAI, Google (Gemini), Alibaba Cloud (Qwen) | Answer your request when you choose one of their models, or when ARO needs a backup model |
| OpenRouter, and the hosts it chooses | Run some of ARO's own models for us (only hosts that don't collect your data), and answer your request when you connect your own OpenRouter key |
| Amazon Web Services (Amazon Bedrock) | Runs some of ARO's own models for us (it does not store or train on requests), and answers your request when you connect your own Bedrock key |
| Relace | Runs some of ARO's own models for us (it does not store or train on requests), and answers your request when you connect your own Relace key |
| Felo, and the hosts it chooses | Runs some of ARO's own models for us, and answers your request when you connect your own Felo key |
| Requesty, Vercel (AI Gateway), Hugging Face, Together AI, Fireworks AI, DeepInfra, Novita AI, Nebius, Hyperbolic, Groq, Cerebras, DeepSeek, Mistral AI, xAI, Moonshot AI, Z.ai | Answer your request only when you connect your own key for that provider and choose one of its models |
| Tavily, Serper, Brave Search, DuckDuckGo | Web search, when you ask ARO to search the web (only the search words are sent) |
| Cloudinary | Storing and resizing images you attach |
| GitHub, and other tools you connect | Only when you connect them, to do what you ask there |
| Context7 | Looking up programming documentation for the coding agent (only the library name and question) |

Each provider processes your data under its own terms for business customers and may keep requests for a limited time,
for example to prevent abuse. We also disclose data when the law requires it, to protect people's safety, or as part of a
merger or sale of our business (in which case this policy still applies to your data).

**We never sell your personal data or share it for advertising.**

## 5. Where your data is processed

Our providers run servers in several countries, including the United States and the European Union, so your data may be
processed outside the country where you live. When the law requires it, we rely on safeguards such as the providers'
standard contractual clauses. Some providers you can connect with your own key are based in other countries, including
China (for example DeepSeek), and process your requests there under their own policies.

## 6. How long we keep it

* **Your account, chats, Library and settings:** until you delete them or delete your account.
* **After you delete your account:** your data is removed from our live systems straight away, and from backups within
  30 days.
* **Your own API keys:** until you remove them or delete your account.
* **Usage records:** while your account exists. Totals without your identity (for example daily costs) are kept longer.
* **Short-lived copies:** answers to one-off short questions may be kept for up to 6 hours to answer the same question
  faster; they are stored under a one-way code of the question, not under your name.
* **ARO Vision projects:** until you delete the photo, the entry or the project, or your account. Descriptions of a
  project's photos go with it.
* **Live Practice:** until you delete the conversation or your account. The words go earlier if you chose not to keep them.
* **Descriptions of your pictures:** 30 days after they were last used, or until you delete your account. Counts of how
  pictures were handled (never what they show) are kept for 180 days.
* **Training:** if you allowed training and then turn it off or delete your account, your chats are not used in any new
  training. An ARO model already trained cannot have single examples removed from it.

## 7. Your choices and rights

In Settings you can turn **Help improve ARO** and **Memory** on or off, delete single chats or all of them, delete Library
items, remove your own API keys, disconnect GitHub and other tools, and **delete your account** with all its data.

Depending on where you live (for example under the GDPR in Europe, the UK GDPR, the Nigeria Data Protection Act, the
California Consumer Privacy Act and similar laws), you also have the right to ask for a copy of your data, to correct it,
to delete it, to move it to another service, to object to or limit how we use it, and to withdraw consent at any time.
To use these rights, contact us (section 11); we answer within 30 days and will not treat you differently for asking. You
can also complain to the data protection authority where you live.

## 8. Security

Your data is encrypted in transit and stored with providers that encrypt it at rest. Each account can reach only its own
data; your Library files are shared only through short-lived private links. No system is perfectly secure; if a breach affects your
data, we will tell you and the authorities as the law requires.

## 9. Children

ARO AI is only for adults: you must be 18 or older (or older if your country sets a higher age of adulthood) to use it,
and you confirm your age when you accept the terms. We do not knowingly collect data from anyone under 18. If we learn that
an account belongs to someone under 18, we close it and delete its data; if you think this has happened, contact us.

## 10. Changes to this policy

When we change this policy, we update the date at the top and tell you in the app before the change affects you. If a
change needs your consent, we ask for it.

## 11. Contact

{{CONTACT}}

<!-- published:end -->
