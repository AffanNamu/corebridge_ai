# One assistant for every subject

ARO is one general assistant with specialised skills. Working on a chip never makes it unable to talk about dinner.

## How it works

| Part | Where |
|---|---|
| The newest message decides the subject; earlier work waits and is picked up again; no "that is off topic" | `_shared/one_assistant.ts`, in the prompt of the chat, ARO Code and the Workspace |
| Which capability answers: general, translation, coding, reasoning, vision | `routeAroModel` in `_shared/aro.ts` |
| Knowledge for one subject is added for that message only | `ai-router/handler.ts` (electronics, visual projects, connected tools, memory) |
| A picture for a model that can't see is read for it first | Vision Gateway ([VISION_GATEWAY.md](VISION_GATEWAY.md)) |
| Exact sums and dates come from code, not from the model | `computeForChat` |
| Work that needs tools becomes a plan with a cost, made by an engine | `_shared/orchestrator.ts`, `aro-jobs` |

A side question in the middle of a code job is answered, and the job's plan stays as it is. It doesn't trigger "your plan still has
open steps", because a new message marks the plan as waiting until the work goes on.

With "answer only from my documents" the rule is left out: there the user asked for the limit.

## Acceptance tests (specification, section 12)

| No. | Test | Shown by |
|---|---|---|
| 1 | General food question | `general_intelligence_test.ts` |
| 2 | Food photo uses vision | `general_intelligence_test.ts`, `visual_test.ts` ("food in ARO Vision is food") |
| 3 | Electronics question gets electronics knowledge | `general_intelligence_test.ts`, `electronics_test.ts` |
| 4 | RTL request uses the coding capability | `general_intelligence_test.ts` |
| 5 | Simulation runs a real simulator, or the limit is explained | `electronics_test.ts` (engine on and off), `test_electronics.py` |
| 6 | Text-only model with a picture | `vision_gateway_test.ts` (2 to 7) |
| 7 | From chip to cooking | `general_intelligence_test.ts` |
| 8 | Back to the chip with its figures | `general_intelligence_test.ts` |
| 9 | Hard engineering question goes to the reasoning capability | `general_intelligence_test.ts` |
| 10 | A tool that isn't there is said honestly | `general_intelligence_test.ts`, `electronics_test.ts` |
| 11 | Ordinary question during special work gets no irrelevant limits | `general_intelligence_test.ts` (rule present, no nagging) |

These tests check what ARO's code decides and what the model is given. How naturally the live model then answers is seen only in
live use, and has not been measured yet for the new rule.

What every Studio shares, and how work goes from one to another: [SHARED_INTELLIGENCE.md](SHARED_INTELLIGENCE.md).
How jobs run side by side and prove their work with pictures: [SEVERAL_JOBS.md](SEVERAL_JOBS.md).
