# ARO AI design system

One emerald identity in two themes, ARO Dark and ARO Light, shared by the app (Flutter) and the website (Next.js).
ARO Dark is a near-black green page with large, smooth folds of green light and frosted glass on top. ARO Light is designed in its own
right: a soft green-white page with the same folds, white glass, deep greens for text and buttons. It is not an inverted dark theme.
Neon green is only in the logo.

## Where things live

| What | File |
| --- | --- |
| Every colour, radius and spacing value (the one source) | `design/tokens.json` |
| Checks: spec colours, contrast, app and web match the tokens | `design/test_tokens.py` |
| App palettes and component themes | `apps/mobile/lib/core/theme/app_theme.dart` |
| App theme choice, saving and live switch | `apps/mobile/lib/core/theme/theme_controller.dart` |
| Web palettes (CSS variables) and shared classes | `apps/web/src/app/globals.css` |
| Web colour names for Tailwind | `apps/web/tailwind.config.ts` |
| Web theme choice, saving, no-flash start | `apps/web/src/lib/theme.tsx` |
| Web icons (line icons in theme greens) | `apps/web/src/components/Icons.tsx` |
| The background pictures, and how they are made | `design/backdrop/make_backdrop.py` → `apps/mobile/assets/backdrop/`, `apps/web/public/backdrop/` |
| App background and page changes / glass / light tap | `core/theme/backdrop.dart` / `widgets/glass.dart` / `core/services/haptics.dart` |
| Live style guide (every component, both themes) | website `/design-system/` |

## Colour tokens

Use the semantic name, never a hex value, in screens and components.

| Token | Dark | Light | Used for |
| --- | --- | --- | --- |
| canvas | #03100B | #F4FAF6 | Page background |
| canvasAlt | #061811 | #FFFFFF | Sidebars, app bars |
| surface | #0A2219 | #FFFFFF | Cards |
| surfaceRaised | #0F2D22 | #EDF6F1 | Inputs, menus, raised cards |
| surfaceSoft | #0C3626 | #E0F3E8 | Selected rows, soft green panels |
| border | #1F4636 | #D0E4D9 | Lines and outlines |
| accent | #34DE94 | #0D9E62 | Fills, tints, switches, progress |
| accentAlt | #10A76A | #0A8451 | Second brand green |
| accentStrong | #34DE94 | #097A4B | Solid buttons |
| accentText | #55EAA8 | #07653D | Green text, icons, links, focus rings |
| onAccent | #02190F | #FFFFFF | Text and icons on green |
| buttonFrom → buttonTo | #4BEBA5 → #17B878 | #0A8250 → #07603B | Main button gradient |
| textPrimary | #F2FBF6 | #0C241A | Headings and body |
| textSecondary | #AFC8BB | #41594E | Supporting text |
| textMuted | #8FAC9D | #4C6459 | Hints, dates, captions |
| success / warning / error | #41E095 / #FFC95E / #FF8080 | #07703F / #8A4E00 / #B92525 | Status only |

Brand greens: `AroBrand` in the app, `brand` in `tokens.json`. `logoGreen` (#39FF14) belongs to the logo and is not used in screens.

Studio and category tints use five greens per theme (`categories` in the tokens), never purple, blue or orange.
Warning amber and error red appear only on status messages and badges.

### Rules

- **Small green text in the light theme is always `accentText` (#07653D).** The accent (#0D9E62) on white is 3.45:1, so
  it is used only for fills, large shapes and non-text controls.
- Text on any green uses `onAccent`.
- Focus rings use `accentText`, so they show at 3:1 or more on every background in both themes.
- Status is never shown by colour alone: job states also differ by icon shape (tick, cross, ban, spinner).

## Contrast (WCAG 2.x, measured by `design/test_tokens.py`)

| Pair | Dark | Light | Needed |
| --- | --- | --- | --- |
| textPrimary on canvas / surface | 18.38 / 15.85 | 15.47 / 16.37 | 4.5 |
| textSecondary on canvas / surface | 10.90 / 9.40 | 7.18 / 7.60 | 4.5 |
| textMuted on canvas / surface | 7.90 / 6.81 | 6.06 / 6.41 | 4.5 |
| accentText on canvas / surface | 12.67 / 10.93 | 6.76 / 7.15 | 4.5 |
| onAccent on solid button | 10.47 | 5.39 | 4.5 |
| onAccent on button gradient (start / end) | 11.95 / 7.11 | 4.86 / 7.65 | 4.5 |
| accent on surface (controls) | 9.57 | 3.45 | 3 |
| success / warning / error on surface | 9.81 / 10.96 / 6.89 | 6.18 / 6.62 / 6.26 | 4.5 |

A test also measures text against the background pictures themselves, at their brightest and darkest places, so text that stands
directly on the page stays readable where the light folds are.

## Glass

Glass is for what floats over the page: the message box, the bar of main places, the menu, cards. Long text (answers, code, documents)
stays on calm surfaces.

- **Real blur** (`GlassPane` in the app, `.glass` on the web) only where something moves behind it: the message box, the bar, the menu.
  Cards (`GlassCard`, `.card`) are see-through without blur, because many blurred layers make scrolling slow.
- One thin edge, one soft shadow, one light sheen at the top. No glow, no neon, no particles, no moving background.
- Devices that ask for less transparency get solid surfaces on the web.

## Where things are

- **Main places:** Chat, Studios, Projects, Library, in a glass bar at the bottom on phones. The bar makes room in a conversation, while the
  user types and on pages opened from another page. Everything else stays in the menu; wide windows show the menu at the side.
- **Home:** a greeting, four ways to begin (picture, video, code, research) and the message box. Nothing was removed: every Studio is one tap away.
- **Page changes:** a short fade and rise (about a quarter of a second). iPhones keep their own slide, so swiping back works.
- **Light tap:** sending a message and changing the main place give one light tap on phones. Settings → Touch feedback switches it off.
  Websites cannot do this on iPhones, so the website has none.

## Theme choice

Settings → Appearance offers **System default**, **Dark** and **Light** on both the app and the website.

- System default follows the device and changes with it.
- A change applies at once, with no restart and no lost state. In the app, `AroThemeScope` swaps the palette and rebuilds
  every widget. On the web, the page's `data-theme` attribute changes and the CSS variables follow.
- The choice is saved on the device (app: Hive; web: `localStorage` key `aro-theme`) and on the account
  (Firestore `users/{uid}.themeMode`). After sign-in, the account's choice wins, so it follows the person to other devices.
- The website reads the choice in a small script in `<head>` before the page draws, so it never flashes the wrong theme.

## Motion and accessibility

- With reduced motion on (device setting or `prefers-reduced-motion`), glows and spinners stop moving and transitions are cut.
- Every interactive element shows a visible focus ring (`:focus-visible` on the web; the theme's focus colours in the app).
- Layouts are checked at phone (390 px), tablet (820 px) and desktop (1280–1440 px) widths with no sideways scrolling.

## Building a new screen

1. Use theme components first: `FilledButton`, `GradientButton`, `GlassCard`, `StatusBadge`, inputs from the theme (app);
   `.btn-primary`, `.btn-ghost`, `.card`, `.input`, `.chip` (web).
2. For a custom colour, use `AppColors.<token>` in the app or a Tailwind class such as `bg-surface`, `text-accent-text`
   or `border-border` on the web. Never write a hex value or a Tailwind palette colour (`violet-500`, `blue-400`).
3. Do not mark app colour lookups `const`: `AppColors` getters change with the theme.
4. Check both themes on `/design-system/` (web) or with the screenshot tool below (app).

To change a colour, edit `design/tokens.json`, then the matching values in `app_theme.dart` and `globals.css`;
`python3 -m pytest design/test_tokens.py` fails until all three agree and the contrast rules still hold.

## The ARO AI icon

The approved icon (a neon-green ribbon A crossed by an orbital ring, on a dark rounded tile with green waves) is used
exactly as supplied and is never redrawn or recoloured. The master is 1254 × 1254 px.

| Where | File |
| --- | --- |
| Master, and the logo in app screens | `apps/mobile/assets/brand/aro_icon.png` |
| Android launcher icon | `apps/mobile/assets/icon/icon.png` (same file) and `icon_foreground.png` (the same icon placed in Android's adaptive-icon safe area, on black) |
| Website logo / favicon / Apple touch icon | `apps/web/public/brand/aro-icon.png` (512 px), `aro-icon-48.png`, `aro-icon-180.png`: the master scaled down, nothing else changed |

To change the icon, replace all of these from the new master (see `apps/mobile/assets/icon/README.txt`). If a file is
missing, the app and website show a plain dark tile in its place, never a drawn stand-in.

## Screenshots

App, both themes, phone/tablet/desktop (no Firebase or network needed):

```
cd apps/mobile
ARO_SHOTS=/some/folder flutter test tool/theme_screenshots_test.dart
```

Website: build (`npm run build` in `apps/web`), serve `apps/web/out`, and open `/design-system/` and `/login/`, switching the
theme with the picker at the top of the style guide.
