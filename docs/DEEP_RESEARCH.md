# Deep research

The "Deep research report" card in Research Studio, and chat messages such as "do deep research on…", "research … in depth" or
"write a comprehensive report", run `research.report` with `mode: 'deep'`. A plain "write a report about…" stays the quick kind:
one round of searches.

## Steps

| Step | What happens | Who does it |
|---|---|---|
| plan | Up to 4 searches (the question itself first) and an outline | ARO's model |
| search | The searches run; at most 8 new pages are kept, no more than 3 from one website; 5 are read, 4,000 characters each | code |
| learn | Notes: one fact, the exact words of the source, the source number; then the open questions and up to 3 new searches | ARO's model, checked by code |
| search, learn | Once more, for the open questions only. Pages already read are not read again | both |
| write | The report is written from the checked notes, not from whole pages | ARO's model |
| review | Every citation is checked, then the key claims are checked against new searches (ARO Verified) | code, then the model |

## What the code checks

- **A note needs its proof.** The quoted words must stand in the page they name (spacing, punctuation and capitals don't matter). If
  not, the note is dropped. If the note has a number that the page does not have, the page's own words are kept instead.
- **A citation needs its source.** `[7]` must be one of the sources, and a link must lead to a page ARO read or one the user gave.
  Anything else is taken out, and the report says how many. This runs for every kind of research report, not only deep ones.
- **What was not found is said.** Questions still open after the second round are listed under "What is still not known".

These checks show that a source says something. They do not show that the source is right.

## Limits

They are fixed in `_shared/deep_research.ts` (`DEEP`): 2 rounds, 16 web pages, 40 notes, at most 7 searches before the final claim
check. One job asks the model at most 4 times, plus twice for the claim check (more only when a step is tried again). If the notes come back empty, the report is written
from the pages themselves; if the second round finds nothing new, it is written from the first.

ARO reads web pages and text here, not PDFs.

## Where the method comes from

Notes with their source, new questions from what was learned, a fixed limit and a citation check without a model follow
GPT Researcher (assafelovic/gpt-researcher, Apache-2.0). The code is ARO's own. Tests: `supabase/functions/tests/deep_research_test.ts`.
