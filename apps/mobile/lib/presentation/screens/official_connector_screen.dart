import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/network/tool_servers_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/tool_server.dart';
import 'connected_tools_screen.dart';

String _message(Object e) => '$e'.replaceFirst(RegExp(r'^\w*(Exception|Error): '), '');

/// Connects (or changes) an official connector: RunPod with an API key, AWS with a role the user creates for ARO,
/// Gmail and Outlook by signing in (ARO's own app, or one the user registered themselves).
/// The operations and their classes come from ARO; the user can switch them off or make them stricter, never looser.
/// Anything that costs money shows its price on the approval card first (docs/ARO_CONNECT.md, phase F).
class OfficialConnectorScreen extends ConsumerStatefulWidget {
  final OfficialConnector connector;
  final ToolServer? existing;
  const OfficialConnectorScreen({super.key, required this.connector, this.existing});

  @override
  ConsumerState<OfficialConnectorScreen> createState() => _OfficialConnectorScreenState();
}

class _OfficialConnectorScreenState extends ConsumerState<OfficialConnectorScreen> {
  final _key = TextEditingController();
  final _roleArn = TextEditingController();
  final _region = TextEditingController(text: 'us-east-1');
  final _clientId = TextEditingController();
  final _clientSecret = TextEditingController();
  bool _ownApp = false;
  List<ToolOp> _ops = const [];
  AwsSetup? _aws;
  String? _awsError;
  String? _error;
  bool _loading = true;
  bool _busy = false;

  OfficialConnector get _c => widget.connector;
  ToolServersClient get _client => ref.read(toolServersClientProvider);
  bool get _editing => widget.existing != null;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _key.dispose();
    _roleArn.dispose();
    _region.dispose();
    _clientId.dispose();
    _clientSecret.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final imp = _editing ? await _client.importStoredApi(widget.existing!.id) : await _client.importApi({'kind': 'official', 'provider': _c.id});
      if (mounted) setState(() => _ops = imp.ops);
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    }
    if (_c.byRole) {
      try {
        final aws = await _client.awsSetup();
        if (mounted) setState(() => _aws = aws);
      } catch (e) {
        if (mounted) setState(() => _awsError = _message(e));
      }
    }
    if (mounted) setState(() => _loading = false);
  }

  Future<void> _connect() async {
    final key = _key.text.trim();
    final ownApp = _c.bySignIn && (_ownApp || !_c.aroApp);
    if (ownApp && _clientId.text.trim().isEmpty && !_editing) return setState(() => _error = "Enter your app's client ID.");
    if (!_c.byRole && !_c.bySignIn && !_editing && key.isEmpty) return setState(() => _error = 'Paste your ${_c.title} API key.');
    if (_c.byRole && _roleArn.text.trim().isEmpty && !_editing) return setState(() => _error = "Paste the role's ARN.");
    if (!_ops.any((o) => o.enabled)) return setState(() => _error = 'Switch on at least one operation.');
    setState(() => (_busy = true, _error = null));
    try {
      final out = await _client.addApi(
        id: widget.existing?.id,
        name: _editing ? null : _c.title,
        source: {'kind': 'official', 'provider': _c.id},
        auth: _c.bySignIn
            ? (_editing && !ownApp
                ? null
                : {
                    'type': 'oauth2',
                    if (ownApp) 'client_id': _clientId.text.trim(),
                    if (ownApp && _clientSecret.text.trim().isNotEmpty) 'client_secret': _clientSecret.text.trim(),
                  })
            : !_c.byRole && key.isNotEmpty
                ? {'type': 'bearer', 'value': key}
                : null,
        aws: _c.byRole && _roleArn.text.trim().isNotEmpty ? {'role_arn': _roleArn.text.trim(), 'region': _region.text.trim()} : null,
        ops: _ops,
      );
      if (!mounted) return;
      _key.clear();
      _clientSecret.clear();
      final messenger = ScaffoldMessenger.of(context);
      final navigator = Navigator.of(context);
      if (out.signInUrl case final url?) {
        final opened = await ref.read(openInBrowserProvider)(Uri.parse(url));
        messenger.showSnackBar(SnackBar(
          content: Text(opened
              ? 'Finish signing in on ${out.signInHost} in your browser, then come back to ARO.'
              : "Couldn't open your browser: open ${_c.title} in Connected tools and tap Sign in."),
        ));
        navigator.pop(opened ? CatalogConnect.signingIn : CatalogConnect.added);
        return;
      }
      messenger.showSnackBar(SnackBar(content: Text('${_editing ? 'Saved' : 'Connected'} ${out.server.name}.')));
      navigator.pop(CatalogConnect.added);
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _copy(String label, String text) async {
    await Clipboard.setData(ClipboardData(text: text));
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Copied the $label.')));
  }

  Widget _policy(String label, String text, String keyName) => Card(
        color: AppColors.surface,
        child: ExpansionTile(
          key: ValueKey(keyName),
          title: Text(label, style: const TextStyle(fontSize: 14)),
          trailing: IconButton(tooltip: tr('Copy'), icon: const Icon(Icons.copy_rounded, size: 18), onPressed: () => _copy(label.toLowerCase(), text)),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
              child: SelectableText(text, style: TextStyle(fontFamily: 'monospace', fontSize: 12, color: AppColors.textSecondary)),
            ),
          ],
        ),
      );

  List<Widget> _awsPart() {
    final aws = _aws;
    if (aws == null) {
      return [
        Text(_awsError ?? "ARO isn't set up for AWS yet.", style: TextStyle(color: AppColors.warning)),
      ];
    }
    final muted = TextStyle(color: AppColors.textSecondary, height: 1.4);
    return [
      Text(
          'ARO reaches your AWS account through a role you create for it. You decide what the role may do, and you can '
          'delete it any time. ARO never sees your own AWS keys.',
          style: muted),
      const SizedBox(height: 12),
      for (final (i, step) in aws.steps.indexed)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            CircleAvatar(
              radius: 11,
              backgroundColor: AppColors.accent.withValues(alpha: 0.2),
              child: Text('${i + 1}', style: TextStyle(color: AppColors.accentText, fontSize: 12)),
            ),
            const SizedBox(width: 10),
            Expanded(child: Text(step, style: muted)),
          ]),
        ),
      Card(
        color: AppColors.surface,
        child: ListTile(
          key: const ValueKey('aws-external-id'),
          title: const Text('Your External ID'),
          subtitle: SelectableText(aws.externalId, style: const TextStyle(fontFamily: 'monospace')),
          trailing:
              IconButton(tooltip: tr('Copy'), icon: const Icon(Icons.copy_rounded, size: 18), onPressed: () => _copy('External ID', aws.externalId)),
        ),
      ),
      _policy('Trust policy', aws.trustPolicy, 'aws-trust'),
      _policy('Read-only policy (start here)', aws.readPolicy, 'aws-read'),
      _policy('Start/stop policy (optional)', aws.writePolicy, 'aws-write'),
      const SizedBox(height: 12),
      TextField(
        key: const ValueKey('aws-role-arn'),
        controller: _roleArn,
        style: TextStyle(color: AppColors.textPrimary),
        decoration: InputDecoration(
          labelText: _editing ? 'Role ARN (leave empty to keep it)' : 'Role ARN',
          hintText: 'arn:aws:iam::123456789012:role/aro-ai',
        ),
      ),
      const SizedBox(height: 8),
      TextField(
        key: const ValueKey('aws-region'),
        controller: _region,
        style: TextStyle(color: AppColors.textPrimary),
        decoration: const InputDecoration(labelText: 'Region', hintText: 'us-east-1'),
      ),
      const SizedBox(height: 6),
      Text('ARO tries the role once before saving it.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
    ];
  }

  List<Widget> _signInPart() {
    final muted = TextStyle(color: AppColors.textSecondary, height: 1.4);
    final ownApp = _ownApp || !_c.aroApp;
    return [
      if (_c.keyHelp.isNotEmpty) Text(_c.keyHelp, style: muted),
      const SizedBox(height: 8),
      if (!_c.aroApp)
        Text(
            "ARO's own ${_c.title} sign-in isn't set up yet. You can connect with an app you register yourself with "
            '${_c.signInHost.isEmpty ? _c.title : _c.signInHost}: enter its client ID and secret below.',
            style: TextStyle(color: AppColors.warning, height: 1.4))
      else
        SwitchListTile(
          key: const ValueKey('official-own-app'),
          contentPadding: EdgeInsets.zero,
          value: _ownApp,
          onChanged: (v) => setState(() => _ownApp = v),
          title: const Text('Use my own app'),
          subtitle: Text('For organisations that register their own app', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ),
      if (ownApp) ...[
        const SizedBox(height: 8),
        TextField(
          key: const ValueKey('official-client-id'),
          controller: _clientId,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: InputDecoration(labelText: _editing ? 'Client ID (leave empty to keep it)' : 'Client ID'),
        ),
        const SizedBox(height: 8),
        TextField(
          key: const ValueKey('official-client-secret'),
          controller: _clientSecret,
          obscureText: true,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: const InputDecoration(labelText: 'Client secret'),
        ),
      ],
      const SizedBox(height: 6),
      Text('You sign in on ${_c.signInHost.isEmpty ? _c.title : _c.signInHost} in your browser. ARO keeps the sign-in encrypted on its server.',
          style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final blocked = _c.byRole && _aws == null;
    return Scaffold(
      appBar: AppBar(title: Text(_editing ? widget.existing!.name : 'Connect ${_c.title}')),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 32), children: [
              Text(_c.description, style: TextStyle(color: AppColors.textSecondary, height: 1.4)),
              const SizedBox(height: 8),
              Text(
                _c.bySignIn
                    ? 'In chats ARO only reads your address and saves drafts. An application task sends an email only after you '
                        'read it and tap Send, and never sends the same email twice.'
                    : 'ARO shows the price on the approval card before anything that costs money, never retries a paid call by itself, '
                        'and keeps to the daily limit you set in Connected tools.',
                style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4),
              ),
              const SizedBox(height: 16),
              if (_c.byRole)
                ..._awsPart()
              else if (_c.bySignIn)
                ..._signInPart()
              else ...[
                if (_c.keyHelp.isNotEmpty) Text(_c.keyHelp, style: TextStyle(color: AppColors.textSecondary, height: 1.4)),
                const SizedBox(height: 8),
                TextField(
                  key: const ValueKey('official-key'),
                  controller: _key,
                  obscureText: true,
                  style: TextStyle(color: AppColors.textPrimary),
                  decoration: InputDecoration(labelText: _editing ? 'New API key (leave empty to keep it)' : '${_c.title} API key'),
                ),
                const SizedBox(height: 6),
                Text('The key is kept encrypted on ARO\'s server; it never comes back to this device.',
                    style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ],
              const SizedBox(height: 20),
              Text('Operations', style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 4),
              Text('You can switch any of them off, or ask ARO to be more careful with one. ARO always asks before changes and costs.',
                  style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              const SizedBox(height: 8),
              for (var i = 0; i < _ops.length; i++) ToolOpTile(op: _ops[i], onChanged: (next) => setState(() => _ops = [..._ops]..[i] = next)),
              if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: TextStyle(color: AppColors.error))),
              const SizedBox(height: 16),
              FilledButton(
                key: const ValueKey('official-connect'),
                onPressed: _busy || blocked ? null : _connect,
                child: _busy
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                    : Text(_editing ? 'Save' : _c.bySignIn ? 'Sign in with ${_c.title}' : 'Connect ${_c.title}'),
              ),
            ]),
    );
  }
}
