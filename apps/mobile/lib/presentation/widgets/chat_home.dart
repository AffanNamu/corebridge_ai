import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';

/// The new-chat screen: just a greeting. Everything starts from the message box: the user asks for a picture, a song,
/// a 3D model, a video or code, ARO makes it, shows it in the chat with a download button and keeps it in its Studio.
class ChatHomeView extends StatelessWidget {
  final String name;

  const ChatHomeView({super.key, required this.name});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(24, 8, 24, 16),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Hi $name', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 6),
              Text('What would you like to create today?',
                  textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodyLarge?.copyWith(color: AppColors.textSecondary)),
            ],
          ),
        ),
      ),
    );
  }
}

/// ChatHomeView wired to the signed-in user.
class ChatHome extends ConsumerWidget {
  const ChatHome({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(firebaseServiceProvider).auth.currentUser;
    final email = user?.email ?? '';
    final display = (user?.displayName ?? '').trim();
    final name = display.isNotEmpty ? display.split(' ').first : (email.contains('@') ? email.split('@').first : 'there');
    return ChatHomeView(name: name);
  }
}
