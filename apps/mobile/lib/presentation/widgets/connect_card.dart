import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/di/providers.dart';
import '../../core/network/connect_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/agent_session.dart';
import '../screens/connected_tools_screen.dart';

/// The chat item for a "connect" event: ARO checked an account (check_connection) and it isn't connected.
AgentTimelineItem connectItem(Map<String, dynamic> data, DateTime at) => AgentTimelineItem(
      kind: 'connect',
      text: data['label'] as String? ?? data['provider'] as String? ?? 'an account',
      detail: data['provider'] as String?,
      input: jsonEncode({
        'provider': data['provider'],
        'label': data['label'],
        'status': data['status'],
        'reason': data['reason'],
        'oneTap': data['oneTap'] == true,
        if (data['catalog'] != null) 'catalog': data['catalog'],
        if (data['host'] != null) 'host': data['host'],
        if (data['auth'] != null) 'auth': data['auth'],
      }),
      at: at,
    );

/// ARO needs an account that isn't connected: one button to connect it. GitHub with ARO's GitHub App opens GitHub
/// straight away (pick repositories, Install & Authorize, come back); other platforms open their form in Connections.
/// When the user comes back to the app, the card checks again and shows the account once it is connected.
class ConnectCard extends ConsumerStatefulWidget {
  final AgentTimelineItem item;
  const ConnectCard({super.key, required this.item});

  @override
  ConsumerState<ConnectCard> createState() => _ConnectCardState();
}

class _ConnectCardState extends ConsumerState<ConnectCard> with WidgetsBindingObserver {
  bool _busy = false;
  bool _waiting = false;
  String? _connectedAs;
  String? _error;

  Map<String, dynamic> get _data {
    try {
      return Map<String, dynamic>.from(jsonDecode(widget.item.input ?? '{}') as Map);
    } catch (_) {
      return const {};
    }
  }

  String get _provider => widget.item.detail ?? '';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _check();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _waiting) _check();
  }

  /// Is the account connected now (maybe from another device, or since this card was shown)?
  Future<void> _check() async {
    try {
      final all = await ref.read(connectClientProvider).list();
      final host = _data['host'] as String?;
      final ok = all.where((c) => c.provider == _provider && !c.needsReauth && (_provider != 'mcp' || c.host == host)).toList();
      if (ok.isNotEmpty && mounted) setState(() => (_connectedAs = ok.first.login, _waiting = false));
    } catch (_) {
      // Offline or signed out: the button stays.
    }
  }

  Future<void> _connect() async {
    // A popular tool server: its sign-in (or the add form) right here.
    if (_provider == 'mcp') {
      final out = await connectCatalogById(context, ref, _data['catalog'] as String? ?? '');
      if (out == CatalogConnect.signingIn) _waiting = true;
      if (out == CatalogConnect.added && mounted) _check();
      return;
    }
    if (_provider == 'github' && _data['oneTap'] == true) {
      setState(() => (_busy = true, _error = null));
      try {
        final url = await ref.read(connectClientProvider).githubStart();
        if (!await launchUrl(url, mode: LaunchMode.externalApplication)) throw const ConnectException(0, "Couldn't open the browser.");
        _waiting = true;
      } catch (e) {
        if (mounted) setState(() => _error = '$e');
      } finally {
        if (mounted) setState(() => _busy = false);
      }
      return;
    }
    // GitLab, Bitbucket, Supabase, Firebase (and GitHub without the app): the form in Connections.
    _waiting = true;
    await context.push('/code/connect');
    if (mounted) _check();
  }

  @override
  Widget build(BuildContext context) {
    final label = widget.item.text;
    final reason = _data['reason'] as String?;
    final again = _data['status'] == 'needs_reauth';
    final oneTap = _provider == 'github' && _data['oneTap'] == true;
    final connected = _connectedAs != null;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: connected ? AppColors.success : AppColors.accent.withValues(alpha: 0.5)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Icon(connected ? Icons.check_circle_rounded : Icons.link_rounded, size: 20, color: connected ? AppColors.success : AppColors.accentText),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              connected
                  ? (_provider == 'mcp' ? '$label connected as "$_connectedAs"' : '$label connected as @$_connectedAs')
                  : (again ? (_provider == 'mcp' ? 'Sign in to $label again' : 'Connect $label again') : 'Connect $label'),
              style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600),
            ),
          ),
        ]),
        const SizedBox(height: 6),
        Text(
          connected
              ? (_provider == 'github' || _provider == 'gitlab' || _provider == 'bitbucket'
                  ? 'Pick a repository in "Work in" at the top, or tell ARO to go on.'
                  : 'Tell ARO to go on.')
              : [
                  if (reason != null && reason.isNotEmpty) 'ARO needs your $label account $reason.',
                  oneTap
                      ? 'GitHub opens in your browser: choose the repositories ARO may use and tap Install & Authorize, then come back. '
                          'Nothing to copy or paste.'
                      : _provider == 'mcp'
                          ? (_data['auth'] == 'oauth'
                              ? 'Sign in to $label in your browser and choose which of its tools ARO may use. ARO asks before anything that changes things.'
                              : 'No account needed. Choose which of its tools ARO may use.')
                          : again
                              ? '$label stopped accepting ARO\'s key. Connect it again.'
                              : 'Opens Connections, where you connect $label.',
                ].join(' '),
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
        ),
        if (_error != null)
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(_error!, style: TextStyle(color: AppColors.error, fontSize: 13))),
        if (!connected) ...[
          const SizedBox(height: 10),
          FilledButton.icon(
            onPressed: _busy ? null : _connect,
            icon: _busy
                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.open_in_new_rounded, size: 18),
            label: Text('Connect $label'),
          ),
        ],
      ]),
    );
  }
}
