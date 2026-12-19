import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Text to put in the chat box without sending it (e.g. a template from the Prompt Library, whose [blanks] the user
/// fills in first). The chat composer takes it once and clears it.
final composerPrefillProvider = StateProvider<String?>((ref) => null);
