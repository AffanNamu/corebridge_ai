import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/network/account_client.dart';
import '../../core/theme/app_theme.dart';
import 'terms_sheet.dart';

String _clean(Object e) => e.toString().replaceFirst(RegExp(r'^\w*(Exception|Error): '), '');

/// "Contact us": a message to the ARO team (privacy requests, account, billing, bugs). Answers go to the account email.
Future<void> showContactSheet(BuildContext context, WidgetRef ref) async {
  final sent = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.surface,
    builder: (sheetContext) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(sheetContext).viewInsets.bottom),
      child: ContactForm(
        email: FirebaseAuth.instance.currentUser?.email ?? '',
        onSend: (topic, message, email) => ref.read(accountClientProvider).contact(topic: topic, message: message, email: email),
        onDone: () => Navigator.of(sheetContext).pop(true),
      ),
    ),
  );
  if (sent == true && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Sent. We reply by email, usually within a few days.')));
  }
}

/// The contact form itself (no network), so it can be tested.
class ContactForm extends StatefulWidget {
  final String email;
  final Future<void> Function(String topic, String message, String email) onSend;
  final VoidCallback onDone;
  const ContactForm({super.key, required this.email, required this.onSend, required this.onDone});

  @override
  State<ContactForm> createState() => _ContactFormState();
}

class _ContactFormState extends State<ContactForm> {
  String _topic = 'privacy';
  late final _email = TextEditingController(text: widget.email);
  final _message = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _message.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    if (_message.text.trim().length < 5) {
      setState(() => _error = 'Please write a little more.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onSend(_topic, _message.text.trim(), _email.text.trim());
      widget.onDone();
    } catch (e) {
      if (mounted) setState(() => _error = _clean(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text('Contact us', style: TextStyle(color: AppColors.textPrimary, fontSize: 19, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text('Questions about your data, your account, plans, or something that is not working.',
              style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
          const SizedBox(height: 16),
          DropdownButtonFormField<String>(
            key: const ValueKey('contact-topic'),
            initialValue: _topic,
            decoration: const InputDecoration(labelText: 'About'),
            items: [for (final t in AccountClient.topics.entries) DropdownMenuItem(value: t.key, child: Text(t.value))],
            onChanged: _busy ? null : (v) => setState(() => _topic = v ?? 'other'),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const ValueKey('contact-message'),
            controller: _message,
            minLines: 4,
            maxLines: 8,
            maxLength: 5000,
            decoration: const InputDecoration(labelText: 'Your message', alignLabelWithHint: true),
          ),
          TextField(
            key: const ValueKey('contact-email'),
            controller: _email,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(labelText: 'Reply to (email)'),
          ),
          if (_error != null) ...[
            const SizedBox(height: 10),
            Text(_error!, style: TextStyle(color: AppColors.error, fontSize: 13)),
          ],
          const SizedBox(height: 16),
          FilledButton(
            key: const ValueKey('contact-send'),
            onPressed: _busy ? null : _send,
            child: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Send'),
          ),
        ],
      ),
    );
  }
}

/// "Delete my account": explains what goes, asks for DELETE to be typed, then deletes everything and signs out.
Future<void> confirmAndDeleteAccount(BuildContext context, WidgetRef ref) async {
  final confirmed = await showDialog<bool>(context: context, builder: (_) => const DeleteAccountDialog());
  if (confirmed != true || !context.mounted) return;
  final messenger = ScaffoldMessenger.of(context);
  showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => const AlertDialog(content: Row(children: [CircularProgressIndicator(), SizedBox(width: 16), Expanded(child: Text('Deleting your account…'))])),
  );
  String? problem;
  try {
    await deleteAccount(server: ref.read(accountClientProvider), fs: ref.read(firestoreProvider), auth: FirebaseAuth.instance);
  } on FirebaseAuthException catch (e) {
    problem = e.code == 'requires-recent-login'
        ? 'Your data has been deleted. To delete the sign-in itself, Firebase needs you to have signed in recently: '
            'sign in again, then choose Delete my account once more.'
        : _clean(e.message ?? e.code);
  } catch (e) {
    problem = "Couldn't finish deleting your account: ${_clean(e)}. Nothing is left half-done that a second try won't finish; please try again.";
  }
  if (context.mounted) Navigator.of(context, rootNavigator: true).pop();
  if (problem != null) {
    if (context.mounted) {
      await showDialog<void>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('Almost done'),
          content: Text(problem!),
          actions: [TextButton(onPressed: () => Navigator.of(dialogContext).pop(), child: const Text('OK'))],
        ),
      );
    }
    if (problem.startsWith('Your data has been deleted')) await FirebaseAuth.instance.signOut();
    return;
  }
  messenger.showSnackBar(const SnackBar(content: Text('Your account and all its data have been deleted.')));
}

class DeleteAccountDialog extends StatefulWidget {
  const DeleteAccountDialog({super.key});

  @override
  State<DeleteAccountDialog> createState() => _DeleteAccountDialogState();
}

class _DeleteAccountDialogState extends State<DeleteAccountDialog> {
  final _typed = TextEditingController();

  @override
  void dispose() {
    _typed.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ok = _typed.text.trim() == 'DELETE';
    return AlertDialog(
      title: const Text('Delete your account?'),
      content: SingleChildScrollView(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          const Text(
            'This permanently deletes your account and everything in it: chats, projects, Library files, 3D models, videos, '
            'memory, API keys, credits and plans. It cannot be undone, and unused credits are lost.',
          ),
          const SizedBox(height: 12),
          const Text('Type DELETE to confirm.'),
          const SizedBox(height: 8),
          TextField(
            key: const ValueKey('delete-confirm'),
            controller: _typed,
            autocorrect: false,
            textCapitalization: TextCapitalization.characters,
            onChanged: (_) => setState(() {}),
          ),
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
        TextButton(
          key: const ValueKey('delete-account-confirm'),
          onPressed: ok ? () => Navigator.of(context).pop(true) : null,
          child: Text('Delete my account', style: TextStyle(color: ok ? AppColors.error : AppColors.textMuted)),
        ),
      ],
    );
  }
}

/// Asks a signed-in user, once per version, to agree to the ARO AI terms of service (docs/legal/ARO_AI_TERMS.md).
/// Declining signs them out. When the terms can't be loaded (offline, old server), the app carries on and asks next time.
class TermsGate extends ConsumerStatefulWidget {
  final Widget child;
  const TermsGate({super.key, required this.child});

  @override
  ConsumerState<TermsGate> createState() => _TermsGateState();
}

class _TermsGateState extends ConsumerState<TermsGate> {
  static String? _checkedFor;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
  }

  Future<void> _check() async {
    final uid = FirebaseAuth.instance.currentUser?.uid;
    if (uid == null || _checkedFor == uid) return;
    _checkedFor = uid;
    try {
      final doc = await ref.read(jobsClientProvider).getTerms('aro-ai-terms');
      if (doc.accepted != false || !mounted) return;
    } catch (_) {
      _checkedFor = null;
      return;
    }
    final agreed = await showTermsSheet(context, ref, 'aro-ai-terms', required: true, declineLabel: 'Sign out');
    if (!agreed) {
      _checkedFor = null;
      await FirebaseAuth.instance.signOut();
    }
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
