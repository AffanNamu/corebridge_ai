import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/app_preferences_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../core/services/haptics.dart';
import '../../core/theme/theme_controller.dart';
import '../widgets/account_sheets.dart';
import '../widgets/speech_choice_sheet.dart';
import '../widgets/terms_sheet.dart';

class SettingsScreen extends ConsumerStatefulWidget {
  const SettingsScreen({super.key});

  @override
  ConsumerState<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends ConsumerState<SettingsScreen> {
  String? _displayName;
  bool _isLoadingProfile = true;

  /// Opt-in: may this user's ARO 1.5 chats and feedback train ARO?
  bool _trainingConsent = false;

  @override
  void initState() {
    super.initState();
    _loadProfile();
  }

  Future<void> _loadProfile() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      final doc = await ref.read(firestoreProvider).collection('users').doc(uid).get();
      if (mounted) {
        setState(() {
          _displayName = doc.data()?['displayName'] as String?;
          _trainingConsent = (doc.data()?['trainingConsent'] as bool?) ?? false;
          _isLoadingProfile = false;
        });
      }
    } catch (e) {
      // Offline or not allowed: show the settings anyway rather than a spinner that never ends.
      debugPrint('Settings: profile load failed: $e');
      if (mounted) setState(() => _isLoadingProfile = false);
    }
  }

  Future<void> _setTrainingConsent(bool allowed) async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    setState(() => _trainingConsent = allowed);
    try {
      await ref.read(userSettingsRepositoryProvider).setTrainingConsent(uid, allowed);
    } catch (_) {
      if (!mounted) return;
      setState(() => _trainingConsent = !allowed);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't save. Check your connection.")));
    }
  }

  Future<void> _editProfile() async {
    final controller = TextEditingController(text: _displayName ?? '');
    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Edit profile'),
        content: TextField(
          controller: controller,
          autofocus: true,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: const InputDecoration(hintText: 'Display name'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(dialogContext, controller.text.trim()), child: const Text('Save')),
        ],
      ),
    );

    if (result != null) {
      final uid = ref.read(firebaseServiceProvider).currentUserId;
      if (uid == null) return;
      try {
        await ref.read(firestoreProvider).collection('users').doc(uid).set(
          {'displayName': result, 'updatedAt': DateTime.now().millisecondsSinceEpoch},
          SetOptions(merge: true),
        );
        if (mounted) setState(() => _displayName = result);
      } catch (_) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't save your name. Check your connection and try again.")));
        }
      }
    }
  }

  Future<void> _clearHistory() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Clear conversation history?'),
        content: const Text('This permanently deletes all your conversations. This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text('Delete all', style: TextStyle(color: AppColors.error)),
          ),
        ],
      ),
    );

    if (confirmed != true) return;

    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;

    final conversations = await ref.read(conversationRepositoryProvider).watchConversations(uid).first;
    for (final conversation in conversations) {
      await ref.read(conversationRepositoryProvider).deleteConversation(conversation.id);
    }

    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Deleted ${conversations.length} conversation(s).')),
      );
    }
  }

  Future<void> _pickResponseStyle() async {
    final result = await _showOptionSheet(['Concise', 'Balanced', 'Detailed'], ref.read(responseStyleProvider));
    if (result != null) ref.read(responseStyleProvider.notifier).state = result;
  }

  Future<void> _pickContextLength() async {
    final result = await _showOptionSheet(['Short', 'Medium', 'Long'], ref.read(contextLengthProvider));
    if (result != null) ref.read(contextLengthProvider.notifier).state = result;
  }

  Future<String?> _showOptionSheet(List<String> options, String current) {
    return showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: options.map((o) => ListTile(
            title: Text(o),
            trailing: o == current ? Icon(Icons.check_rounded, color: AppColors.accentText) : null,
            onTap: () => Navigator.pop(sheetContext, o),
          )).toList(),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final email = ref.watch(firebaseServiceProvider).auth.currentUser?.email ?? '';
    final selectedModel = ref.watch(selectedModelProvider);
    final responseStyle = ref.watch(responseStyleProvider);
    final contextLength = ref.watch(contextLengthProvider);
    final codeMode = ref.watch(codeModeProvider);
    final emailNotif = ref.watch(emailNotificationsProvider);
    final inAppNotif = ref.watch(inAppNotificationsProvider);
    final tipsNotif = ref.watch(tipsNotificationsProvider);

    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          _sectionCard(
            title: 'Profile',
            subtitle: 'Manage your personal information.',
            trailing: TextButton.icon(
              onPressed: _editProfile,
              icon: const Icon(Icons.edit_outlined, size: 16),
              label: const Text('Edit Profile'),
            ),
            children: [
              Row(
                children: [
                  Container(
                    width: 48,
                    height: 48,
                    decoration: BoxDecoration(gradient: AppColors.brandGradient, shape: BoxShape.circle),
                    alignment: Alignment.center,
                    child: Text(
                      (_displayName?.isNotEmpty == true ? _displayName![0] : (email.isNotEmpty ? email[0] : '?')).toUpperCase(),
                      style: TextStyle(color: AppColors.onAccent, fontWeight: FontWeight.w700, fontSize: 18),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _isLoadingProfile ? '…' : (_displayName?.isNotEmpty == true ? _displayName! : email.split('@').first),
                          style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 15),
                        ),
                        PlainText(email, style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
                      ],
                    ),
                  ),
                ],
              ),
            ],
          ),
          _sectionCard(
            title: 'Appearance',
            subtitle: 'Customize the look and feel of ARO AI.',
            children: [
              Text('Theme', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 14)),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: SegmentedButton<AroThemeChoice>(
                  key: const ValueKey('themeChoice'),
                  showSelectedIcon: false,
                  segments: [
                    for (final c in AroThemeChoice.values)
                      ButtonSegment(value: c, icon: Icon(c.icon, size: 18), label: Text(c == AroThemeChoice.system ? 'System' : c.label)),
                  ],
                  selected: {ref.watch(themeControllerProvider)},
                  onSelectionChanged: (s) {
                    Haptics.tap();
                    ref.read(themeControllerProvider.notifier).choose(s.first);
                  },
                ),
              ),
              const SizedBox(height: 6),
              Text('System default follows your device. Your choice is saved and follows your account to your other devices.',
                  style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
              const SizedBox(height: 6),
              Material(
                type: MaterialType.transparency,
                child: SwitchListTile(
                  key: const ValueKey('haptics'),
                  contentPadding: EdgeInsets.zero,
                  title: Text('Touch feedback', style: TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w600)),
                  subtitle: Text('A light tap when you move, send or choose.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                  value: ref.watch(hapticsProvider),
                  onChanged: (on) => ref.read(hapticsProvider.notifier).choose(on),
                ),
              ),
            ],
          ),
          _sectionCard(
            title: 'Language and voice',
            subtitle: 'How ARO talks to you, in the chat and in ARO Live.',
            children: const [SpeechChoicePanel()],
          ),
          _sectionCard(
            title: 'AI Preferences',
            subtitle: 'Control how the AI behaves and responds.',
            children: [
              _row(
                icon: Icons.smart_toy_outlined,
                label: 'Default Model',
                subtitle: 'Choose the default AI model.',
                trailing: _chevronValue(selectedModel.label),
                onTap: null, 
              ),
              _row(
                icon: Icons.mood_outlined,
                label: 'Response Style',
                subtitle: 'Set the tone and style of AI responses.',
                trailing: _chevronValue(responseStyle),
                onTap: _pickResponseStyle,
              ),
              _row(
                icon: Icons.short_text_rounded,
                label: 'Context Length',
                subtitle: 'Maximum context length for conversations.',
                trailing: _chevronValue(contextLength),
                onTap: _pickContextLength,
              ),
              _row(
                icon: Icons.badge_outlined,
                label: 'Your profile & applications',
                subtitle: 'Details ARO may use for job, funding and other applications (it asks first), and what it applied for.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => context.push('/profile'),
              ),
              _row(
                icon: Icons.hub_outlined,
                label: 'ARO on GitHub',
                subtitle: 'Mention @aro in an issue or pull request and ARO does the work. Make API keys here.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => context.push('/aro-github'),
              ),
              _row(
                icon: Icons.extension_outlined,
                label: 'Connected tools',
                subtitle: 'Let ARO Code use your own tools (MCP servers) such as Notion, Linear or a database.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => context.push('/connected-tools'),
              ),
              _row(
                icon: Icons.code_rounded,
                label: 'Code Mode',
                subtitle: 'Optimize responses for code and technical tasks.',
                trailing: Switch(
                  value: codeMode,
                  onChanged: (v) => ref.read(codeModeProvider.notifier).state = v,
                ),
              ),
            ],
          ),
          _sectionCard(
            title: 'Data & Privacy',
            subtitle: 'Manage your data and privacy settings.',
            children: [
              _row(
                icon: Icons.storage_outlined,
                label: 'Data Control',
                subtitle: 'See where your chats, files and saved work are kept.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: _showDataControl,
              ),
              _row(
                icon: Icons.psychology_alt_outlined,
                label: 'Memory',
                subtitle: 'Off unless you turn it on. Choose what ARO remembers about you across chats; see and delete everything.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => context.push('/memory'),
              ),
              _row(
                icon: Icons.volunteer_activism_outlined,
                label: 'Help improve ARO',
                subtitle: 'Allow your ARO 1.5 chats and 👍/👎 feedback to train future ARO models. Personal details are removed first. Chats with Claude, ChatGPT, Gemini or Qwen are never used.',
                trailing: Switch(
                  value: _trainingConsent,
                  activeThumbColor: AppColors.accentText,
                  onChanged: _isLoadingProfile ? null : _setTrainingConsent,
                ),
              ),
              _row(
                icon: Icons.description_outlined,
                label: 'Terms of service',
                subtitle: 'The rules for using ARO AI.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => showTermsSheet(context, ref, 'aro-ai-terms', readOnly: true),
              ),
              _row(
                key: const ValueKey('settings-privacy'),
                icon: Icons.privacy_tip_outlined,
                label: 'Privacy policy',
                subtitle: 'What ARO AI collects, who it shares it with, and your rights.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => showTermsSheet(context, ref, 'aro-privacy', readOnly: true),
              ),
              _row(
                icon: Icons.mail_outline_rounded,
                label: 'Contact us',
                subtitle: 'Questions about your data, your account, plans, or a problem.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => showContactSheet(context, ref),
              ),
              _row(
                icon: Icons.gavel_rounded,
                label: 'ARO 3D terms of use',
                subtitle: 'The terms for 3D models, including what the open models they are built on allow.',
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                onTap: () => showTermsSheet(context, ref, 'aro-3d', readOnly: true),
              ),
              _row(
                icon: Icons.delete_outline_rounded,
                label: 'Clear Conversation History',
                subtitle: 'Permanently delete all your conversations.',
                labelColor: AppColors.error,
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.error),
                onTap: _clearHistory,
              ),
              _row(
                key: const ValueKey('settings-delete-account'),
                icon: Icons.person_remove_outlined,
                label: 'Delete my account',
                subtitle: 'Permanently delete your account and all its data.',
                labelColor: AppColors.error,
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.error),
                onTap: () => confirmAndDeleteAccount(context, ref),
              ),
            ],
          ),
          _sectionCard(
            title: 'Notifications',
            subtitle: 'Manage how you receive notifications.',
            children: [
              _row(
                icon: Icons.mail_outline_rounded,
                label: 'Email Notifications',
                subtitle: 'Receive updates via email.',
                trailing: Switch(value: emailNotif, onChanged: (v) => ref.read(emailNotificationsProvider.notifier).state = v),
              ),
              _row(
                icon: Icons.notifications_none_rounded,
                label: 'In-App Notifications',
                subtitle: 'Receive notifications within the app.',
                trailing: Switch(value: inAppNotif, onChanged: (v) => ref.read(inAppNotificationsProvider.notifier).state = v),
              ),
              _row(
                icon: Icons.card_giftcard_rounded,
                label: 'Tips & Updates',
                subtitle: 'Get tips, product updates, and news.',
                trailing: Switch(value: tipsNotif, onChanged: (v) => ref.read(tipsNotificationsProvider.notifier).state = v),
              ),
            ],
          ),
          _sectionCard(
            title: 'Account',
            subtitle: 'Manage your account settings.',
            children: [
              _row(
                icon: Icons.logout_rounded,
                label: 'Sign Out',
                subtitle: 'Sign out from your account on this device.',
                labelColor: AppColors.error,
                trailing: Icon(Icons.chevron_right_rounded, color: AppColors.error),
                onTap: () => ref.read(firebaseServiceProvider).signOut(),
              ),
            ],
          ),
        ],
      ),
    );
  }

  /// Where each kind of the user's data lives, one tap away (each place can view and delete its own items).
  void _showDataControl() {
    const places = [
      (Icons.history_rounded, 'Chats and code tasks', 'History: rename, archive or delete', '/history'),
      (Icons.folder_outlined, 'Uploaded files', 'Files: download or delete', '/files'),
      (Icons.bookmarks_outlined, 'Saved artifacts', 'Artifacts: open, edit or delete', '/artifacts'),
      (Icons.photo_library_outlined, 'Studio results', 'Library: images, videos, songs, 3D models', '/library'),
      (Icons.psychology_alt_outlined, 'Memory', 'What ARO remembers about you', '/memory'),
    ];
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (sheetContext) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 20, 20, 8),
            child: Text('Your data', style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w700)),
          ),
          for (final p in places)
            ListTile(
              leading: Icon(p.$1, color: AppColors.accentText),
              title: Text(p.$2, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
              subtitle: Text(p.$3, style: TextStyle(color: AppColors.textMuted)),
              trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
              onTap: () {
                Navigator.pop(sheetContext);
                context.go(p.$4);
              },
            ),
          const SizedBox(height: 8),
        ]),
      ),
    );
  }

  Widget _sectionCard({required String title, required String subtitle, Widget? trailing, required List<Widget> children}) {
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w700, fontSize: 16)),
                    Text(subtitle, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                  ],
                ),
              ),
              if (trailing != null) trailing,
            ],
          ),
          const SizedBox(height: 14),
          ...children,
        ],
      ),
    );
  }

  Widget _row({
    Key? key,
    required IconData icon,
    required String label,
    String? subtitle,
    Color? labelColor,
    required Widget trailing,
    VoidCallback? onTap,
  }) {
    return InkWell(
      key: key,
      onTap: onTap,
      borderRadius: BorderRadius.circular(AppRadii.sm),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            Icon(icon, size: 20, color: labelColor ?? AppColors.textSecondary),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label, style: TextStyle(color: labelColor ?? AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 14)),
                  if (subtitle != null) Text(subtitle, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                ],
              ),
            ),
            trailing,
          ],
        ),
      ),
    );
  }

  Widget _chevronValue(String value) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(value, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
      ],
    );
  }


}
