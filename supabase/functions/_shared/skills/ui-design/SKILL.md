---
name: ui-design
description: Use when making or restyling something people look at: a website, landing page, dashboard, screen, form or component.
license: Apache-2.0 and MIT (method from anthropics/skills frontend-design and Leonxlnx/taste-skill, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Interface design
  triggers: design, redesign, restyle, landing page, homepage, home page, website, web page, portfolio, dashboard, ui, ux, user interface, layout, look and feel, theme, beautiful, modern, professional look, looks ugly, looks bad, looks generic, looks old, hero section, typography, dark mode, screen design
  weight: 2
---
# Interface design

The user's words win. If the project has a design (theme, tokens, components), use it and change only what was asked.

## Decide before you code
Write four lines in the plan, made for this subject, not for "a website":
- Colour: 4 to 6 named hex values: ground, text, quiet text, one accent, and what the accent is for.
- Type: one or two families and a size scale. Body text at least 16px, lines under 80 characters.
- Layout: what is seen first, and the one thing a visitor should do.
- One memorable idea from the subject's own world (its material, object, place or data). Everything else stays quiet.

Ask of each line: would I write this for any other page? If yes, change it.

## Don't make the usual generated page
Unless the user asks for it, avoid: purple or blue gradients, glow and glass; cream page with serif and clay accent; black page
with one neon colour; rows of identical rounded cards; small capital labels over every heading; 01/02/03 on things that aren't
a sequence; one coloured word in a headline; emoji as icons; an arrow on every link; everything fading in on scroll.

## Words
- Real content from the user or the repository. Never invent customers, numbers, reviews, prices or features: ask, or mark it as a sample.
- A button says what happens ("Book a table", not "Submit") and the result uses the same word ("Table booked").
- Errors say what went wrong and what to do. An empty screen says how to start.

## Floor for every screen
- Phone first at 390px, then wide. No sideways scroll; long names and other languages still fit.
- Text contrast 4.5:1 (large text 3:1). Touch targets 44px. Visible keyboard focus. Labels on inputs.
- Loading, empty and error states. Light and dark when the project has both. Respect reduced motion.

## Check
Open it with `check_in_browser`. Fix every PROBLEM, and every DESIGN and WEAK line about what you made, then check once more.
Then take one decoration away.
