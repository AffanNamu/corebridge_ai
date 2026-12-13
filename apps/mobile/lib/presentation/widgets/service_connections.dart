import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/network/connect_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_connection.dart';

/// How to connect one service, in steps anyone can follow.
class ServiceGuide {
  final String provider;
  final String title;
  final String intro;
  final List<String> steps;
  final Uri page;
  final String pageLabel;
  final String fieldLabel;
  final String hint;
  final bool multiline;
  const ServiceGuide({
    required this.provider,
    required this.title,
    required this.intro,
    required this.steps,
    required this.page,
    required this.pageLabel,
    required this.fieldLabel,
    required this.hint,
    this.multiline = false,
  });
}

final serviceGuides = [
  ServiceGuide(
    provider: 'supabase',
    title: 'Supabase',
    intro: 'ARO can read your database and, after you approve the exact SQL, change it: tables, columns, row level security policies, '
        'functions. It can also change auth settings (never secrets). Every change is tried first in a transaction that is rolled back.',
    steps: const [
      'Open supabase.com → your avatar → Account → Access tokens.',
      'Generate a new token, name it ARO, and copy it (sbp_…).',
      'Paste it below. It covers the projects your account can open. Revoke it there at any time.',
    ],
    page: Uri.parse('https://supabase.com/dashboard/account/tokens'),
    pageLabel: 'Open Supabase access tokens',
    fieldLabel: 'Access token',
    hint: 'sbp_…',
  ),
  ServiceGuide(
    provider: 'firebase',
    title: 'Firebase',
    intro: 'ARO can read and publish your Firestore and Storage security rules. Firebase compiles them first, you see the changes '
        'next to what is live and approve, and the previous rules are kept so ARO can roll back.',
    steps: const [
      'Open the Firebase console → your project → Project settings (gear) → Service accounts.',
      'Press "Generate new private key" and download the file.',
      'Open the file, copy everything in it, and paste it below. One key is one project.',
      'For less access: in Google Cloud → IAM → Service accounts, make one with only the "Firebase Rules Admin" role and use its key instead.',
    ],
    page: Uri.parse('https://console.firebase.google.com/'),
    pageLabel: 'Open the Firebase console',
    fieldLabel: 'Service account key (the whole JSON file)',
    hint: '{ "type": "service_account", … }',
    multiline: true,
  ),
];

/// Supabase and Firebase on the Connections page: what is connected, and how to connect.
class ServiceConnectionsSection extends StatelessWidget {
  final List<AroConnection> connections;
  final ConnectClient client;
  final Future<void> Function() onChanged;

  const ServiceConnectionsSection({super.key, required this.connections, required this.client, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text('Your services', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w700, fontSize: 17)),
      const SizedBox(height: 4),
      Text('Let ARO apply database changes and security rules for you, not only write them into the code. Nothing is changed without your yes.',
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
      const SizedBox(height: 12),
      for (final guide in serviceGuides) ...[
        _ServiceCard(
          key: ValueKey('service-${guide.provider}'),
          guide: guide,
          connections: connections.where((c) => c.provider == guide.provider).toList(),
          client: client,
          onChanged: onChanged,
        ),
        const SizedBox(height: 16),
      ],
    ]);
  }
}

class _ServiceCard extends StatefulWidget {
  final ServiceGuide guide;
  final List<AroConnection> connections;
  final ConnectClient client;
  final Future<void> Function() onChanged;

  const _ServiceCard({super.key, required this.guide, required this.connections, required this.client, required this.onChanged});

  @override
  State<_ServiceCard> createState() => _ServiceCardState();
}

class _ServiceCardState extends State<_ServiceCard> {
  final _secret = TextEditingController();
  bool _open = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _secret.dispose();
    super.dispose();
  }

  Future<void> _connect() async {
    final value = _secret.text.trim();
    if (value.isEmpty) return setState(() => _error = 'Paste the ${widget.guide.provider == 'firebase' ? 'key file' : 'token'}.');
    setState(() => (_busy = true, _error = null));
    try {
      final made = await widget.client.connect(widget.guide.provider, value);
      if (!mounted) return;
      _secret.clear();
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text('Connected ${widget.guide.title} (${made.connection.login}). Ask ARO in a code chat, e.g. "add a todos table with RLS".')));
      setState(() => _open = false);
      await widget.onChanged();
    } on ConnectException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _test(AroConnection c) async {
    try {
      final ok = await widget.client.test(c.id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content:
              Text(ok ? '${widget.guide.title} still accepts the key.' : '${widget.guide.title} refused the key. Disconnect, then connect again.')));
      if (!ok) await widget.onChanged();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    }
  }

  Future<void> _disconnect(AroConnection c) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: Text('Disconnect ${widget.guide.title} (${c.login})?'),
        content: Text('ARO deletes the saved key and can no longer read or change it. '
            '${widget.guide.provider == 'firebase' ? 'You can also delete the key in Google Cloud → IAM → Service accounts.' : 'You can also revoke the token in Supabase.'}'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(dialogContext, true), child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await widget.client.disconnect(c.id);
      await widget.onChanged();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't disconnect: $e")));
    }
  }

  @override
  Widget build(BuildContext context) {
    final g = widget.guide;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(g.title, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 16)),
      const SizedBox(height: 6),
      for (final c in widget.connections)
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Row(children: [
            Icon(c.needsReauth ? Icons.error_outline_rounded : Icons.check_circle_rounded,
                color: c.needsReauth ? AppColors.error : AppColors.success, size: 18),
            const SizedBox(width: 8),
            Expanded(
              child: Text(c.needsReauth ? '${g.title} refused the key for ${c.login}' : 'Connected · ${c.login}',
                  style: TextStyle(color: AppColors.textPrimary)),
            ),
            TextButton(onPressed: () => _test(c), child: const Text('Check')),
            TextButton(onPressed: () => _disconnect(c), child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
          ]),
        ),
      if (!_open)
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton.icon(
            key: ValueKey('${g.provider}-add'),
            onPressed: () => setState(() => _open = true),
            icon: const Icon(Icons.add_link_rounded, size: 18),
            label: Text(
                widget.connections.isEmpty ? 'Connect ${g.title}' : 'Connect another ${g.title} ${g.provider == 'firebase' ? 'project' : 'account'}'),
          ),
        )
      else ...[
        Text(g.intro, style: TextStyle(color: AppColors.textSecondary)),
        const SizedBox(height: 12),
        for (final (index, step) in g.steps.indexed)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              CircleAvatar(
                radius: 11,
                backgroundColor: AppColors.accent.withValues(alpha: 0.2),
                child: Text('${index + 1}', style: TextStyle(color: AppColors.accentText, fontSize: 12)),
              ),
              const SizedBox(width: 10),
              Expanded(child: Text(step, style: TextStyle(color: AppColors.textSecondary))),
            ]),
          ),
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton.icon(
            onPressed: () => launchUrl(g.page, mode: LaunchMode.externalApplication),
            icon: const Icon(Icons.open_in_new_rounded, size: 18),
            label: Text(g.pageLabel),
          ),
        ),
        const SizedBox(height: 12),
        TextField(
          key: ValueKey('${g.provider}-secret'),
          controller: _secret,
          obscureText: !g.multiline,
          minLines: g.multiline ? 4 : 1,
          maxLines: g.multiline ? 8 : 1,
          autocorrect: false,
          enableSuggestions: false,
          style: TextStyle(color: AppColors.textPrimary, fontFamily: g.multiline ? 'monospace' : null, fontSize: g.multiline ? 12 : null),
          decoration: InputDecoration(labelText: g.fieldLabel, hintText: g.hint),
        ),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: AppColors.error))),
        const SizedBox(height: 12),
        Row(children: [
          FilledButton(
            key: ValueKey('${g.provider}-connect'),
            onPressed: _busy ? null : _connect,
            child: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : Text('Connect ${g.title}'),
          ),
          const SizedBox(width: 12),
          TextButton(onPressed: _busy ? null : () => setState(() => (_open = false, _error = null)), child: const Text('Cancel')),
        ]),
        const SizedBox(height: 8),
        Text('ARO checks the key with ${g.title}, then keeps it encrypted on its server; it never comes back to this device.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
      ],
    ]);
  }
}
