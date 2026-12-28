import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'core/l10n/speech_choice.dart';
import 'core/theme/app_theme.dart';
import 'core/theme/theme_controller.dart';
import 'data/local/local_cache.dart';
import 'presentation/router/app_router.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  await Firebase.initializeApp();

  await Supabase.initialize(
    url: const String.fromEnvironment('SUPABASE_URL'),
    anonKey: const String.fromEnvironment('SUPABASE_ANON_KEY'),
  );

  await LocalCache.init();

  runApp(const ProviderScope(child: AroApp()));
}

class AroApp extends ConsumerWidget {
  const AroApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final router = ref.watch(routerProvider);
    final choice = ref.watch(themeControllerProvider);
    final app = ref.watch(speechChoiceProvider.select((c) => c.app));

    return MaterialApp.router(
      title: 'ARO AI',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(),
      darkTheme: AppTheme.dark(),
      themeMode: choice.mode,
      // Switch at once: a cross-fade would mix the two palettes for a moment.
      themeAnimationDuration: Duration.zero,
      builder: (context, child) => AroThemeScope(language: app == 'en' ? '' : app, child: child ?? const SizedBox.shrink()),
      routerConfig: router,
    );
  }
}
