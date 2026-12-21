import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

/// What the user asked for in the chat, for the box of the Studio that opens next (docs/STUDIO_HINTS.md).
/// The Studio takes it once; nothing starts until the user does.
final studioPrefillProvider = StateProvider<String?>((ref) => null);

/// The waiting text, taken once. Call it from a Studio's initState.
String takeStudioPrefill(WidgetRef ref) {
  final text = ref.read(studioPrefillProvider) ?? '';
  final notifier = ref.read(studioPrefillProvider.notifier);
  if (text.isNotEmpty) scheduleMicrotask(() => notifier.state = null);
  return text;
}
