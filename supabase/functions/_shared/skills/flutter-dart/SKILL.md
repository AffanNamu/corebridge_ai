---
name: flutter-dart
description: Use when working on Flutter or Dart code: widgets, state, navigation, async, packages and Flutter tests.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Flutter and Dart
  triggers: flutter, dart, widget, widgets, pubspec, riverpod, bloc, cubit, setstate, buildcontext, build context, stateful, stateless, material, cupertino, go_router, freezed
  weight: 2
---
# Flutter and Dart

Read `pubspec.yaml` and `analysis_options.yaml` first, then two similar screens: copy their state management,
folder layout, theme tokens and navigation. Don't add a second state library.

## Widgets
- Small widgets, `const` constructors wherever possible. Extract a widget class instead of a `_buildX()` method when
  it has its own state or is reused.
- `build` is pure and fast: no network calls, no heavy work, no creating controllers.
- Long lists use `ListView.builder` / slivers with stable `Key`s.
- Colours, spacing and text styles come from the theme, never hard-coded, so light and dark both work.
- Layouts must fit small phones and large screens: no fixed widths that overflow, test with long text.

## State and lifecycle
- Create controllers, streams and subscriptions in `initState` (or the provider), dispose them in `dispose`.
- After an `await`, check `if (!mounted) return;` (or `context.mounted`) before using `context` or `setState`.
- Keep business logic out of widgets: repositories and services, tested on their own.

## Async and errors
- Never leave a `Future` unawaited by accident (`unawaited(...)` when it's on purpose).
- Show loading, empty and error states; catch errors from the network and show a retry.

## Dart
- Sound null safety: avoid `!`; handle the null. Prefer `final`, immutable models with `copyWith`.
- Parse JSON defensively (`as String?`, defaults) so a missing field doesn't crash the app.

## Packages
- Use `lookup_docs` for the API of the installed version. Check pub.dev score, null safety and platform support before adding one.

## Check
- `flutter analyze` clean and `flutter test` passing (`run_in_sandbox` when available). Add a widget test for new UI
  and a unit test for new logic.
