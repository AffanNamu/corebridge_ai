# ARO AI design system

One neon-green identity in two themes, ARO Dark and ARO Light, shared by the app (Flutter) and the website (Next.js).
ARO Light is designed in its own right: white cards on a soft green-white page, deep greens for text and buttons, mint for
selected states. It is not an inverted dark theme.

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
| Live style guide (every component, both themes) | website `/design-system/` |

## Colour tokens

Use the semantic name, never a hex value, in screens and components.

| Token | Dark | Light | Used for |
| --- | --- | --- | --- |
| canvas | #050905 | #F5F9F5 | Page background |
| canvasAlt | #0B120C | #FFFFFF | Sidebars, app bars |
| surface | #101A12 | #FFFFFF | Cards |
| surfaceRaised | #142017 | #F1F6F2 | Inputs, menus, raised cards |
| surfaceSoft | #0F2615 | #EAF6EC | Selected rows, soft green panels |
| border | #263829 | #DCE8DE | Lines and outlines |
| accent | #39FF14 | #00A83B | Fills, tints, switches, progress |
| accentAlt | #00C853 | #008D32 | Second brand green |
| accentStrong | #39FF14 | #007A2B | Solid buttons |
| accentText | #39FF14 | #006B24 | Green text, icons, links, focus rings |
| onAccent | #021A05 | #FFFFFF | Text and icons on green |
| buttonFrom → buttonTo | #39FF14 → #00C853 | #008830 → #006B24 | Main button gradient |
| textPrimary | #F5FFF5 | #102414 | Headings and body |
| textSecondary | #A5B5A5 | #526456 | Supporting text |
| textMuted | #7D8F80 | #5B6D5F | Hints, dates, captions |
| success / warning / error | #2EE66B / #FFC233 / #FF5C5C | #007A33 / #9A5600 / #C62828 | Status only |

Brand greens (`AroBrand` in the app, `brand` in `tokens.json`): #39FF14, #00FF1A, #B6FF00, #00C853, #006B24, #004D1A, #B9F6CA, #E8F5E9.

Studio and category tints use five greens per theme (`categories` in the tokens), never purple, blue or orange.
Warning amber and error red appear only on status messages and badges.

### Rules

- **Small green text in the light theme is always `accentText` (#006B24).** The bright accent (#00A83B) on white is 3.15:1, so
  it is used only for fills, large shapes and non-text controls.
- Text on any green uses `onAccent`.
- Focus rings use `accentText`, so they show at 3:1 or more on every background in both themes.
- Status is never shown by colour alone: job states also differ by icon shape (tick, cross, ban, spinner).

## Contrast (WCAG 2.x, measured by `design/test_tokens.py`)

| Pair | Dark | Light | Needed |
| --- | --- | --- | --- |
| textPrimary on canvas / surface | 19.57 / 17.40 | 15.38 / 16.35 | 4.5 |
| textSecondary on canvas / surface | 9.31 / 8.28 | 5.96 / 6.33 | 4.5 |
| textMuted on canvas / surface | 5.83 / 5.19 | 5.20 / 5.53 | 4.5 |
| accentText on canvas / surface | 14.78 / 13.14 | 6.31 / 6.71 | 4.5 |
| onAccent on solid button | 13.44 | 5.50 | 4.5 |
| onAccent on button gradient (start / end) | 13.44 / 8.14 | 4.60 / 6.71 | 4.5 |
| accent on surface (controls) | 13.14 | 3.15 | 3 |
| success / warning / error on surface | 10.73 / 11.04 / 5.89 | 5.48 / 5.67 / 5.62 | 4.5 |

The light accent #00A83B on the page background is 2.96:1. That is why switches, progress bars and selected marks sit on
cards (3.15:1), and every focus ring and green icon uses `accentText`.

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
