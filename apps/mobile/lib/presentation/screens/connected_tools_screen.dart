import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/network/mcp_probe_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/mcp_server.dart';

/// "Connected tools": the user's own MCP servers (Notion, Linear, a database, their own API…), by URL.
/// ARO Code can use their tools; any tool that may change something asks first.
class ConnectedToolsScreen extends ConsumerStatefulWidget {
  /// For tests: the signed-in user's id (defaults to Firebase Auth).
  final String? uid;
  const ConnectedToolsScreen({super.key, this.uid});

  @override
  ConsumerState<ConnectedToolsScreen> createState() => _ConnectedToolsScreenState();
}

class _ConnectedToolsScreenState extends ConsumerState<ConnectedToolsScreen> {
  static const maxServers = 3;
  List<McpServer>? _servers;
  String? _error;

  String? get _uid => widget.uid ?? FirebaseAuth.instance.currentUser?.uid;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final uid = _uid;
    if (uid == null) return setState(() => _error = 'Sign in first.');
    try {
      final list = await ref.read(mcpServersRepositoryProvider).load(uid);
      if (mounted) setState(() => _servers = list);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _save(List<McpServer> next) async {
    setState(() => _servers = next);
    try {
      await ref.read(mcpServersRepositoryProvider).save(_uid!, next);
    } catch (e) {
      _snack("Couldn't save: $e");
      await _load();
    }
  }

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _edit([McpServer? existing]) async {
    final result = await showDialog<McpServer>(context: context, builder: (_) => _ServerDialog(existing: existing, probe: ref.read(mcpProbeClientProvider)));
    if (result == null || !mounted) return;
    final list = [...?_servers];
    final at = list.indexWhere((s) => s.id == result.id);
    if (at >= 0) {
      list[at] = result;
    } else {
      list.add(result);
    }
    await _save(list);
  }

  Future<void> _remove(McpServer s) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Remove ${s.name}?'),
        content: const Text('ARO stops using its tools. Its token is deleted from your account.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Remove')),
        ],
      ),
    );
    if (ok == true) await _save([...?_servers]..removeWhere((x) => x.id == s.id));
  }

  @override
  Widget build(BuildContext context) {
    final servers = _servers;
    return Scaffold(
      appBar: AppBar(title: const Text('Connected tools')),
      floatingActionButton: servers != null && servers.length < maxServers
          ? FloatingActionButton.extended(onPressed: () => _edit(), icon: const Icon(Icons.add_rounded), label: const Text('Connect a tool'))
          : null,
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
        children: [
          Text(
            'Connect your own tools to ARO Code with an MCP server address (for example Notion, Linear, Sentry, a database '
            'or your own API). ARO can then look things up there and, after asking you, make changes.',
            style: TextStyle(color: AppColors.textSecondary, height: 1.4),
          ),
          const SizedBox(height: 6),
          Text(
            'Only connect servers you trust. Servers that need an OAuth sign-in in the browser aren\'t supported yet; use a token.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: 12),
          Card(
            child: ListTile(
              key: const ValueKey('your-computer'),
              leading: Icon(Icons.computer_rounded, color: AppColors.accentText),
              title: const Text('Tools on your computer'),
              subtitle: Text('Blender and other programs, through ARO Bridge', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
              onTap: () => context.push('/code/workspace'),
            ),
          ),
          const SizedBox(height: 16),
          if (_error != null)
            Text(_error!, style: TextStyle(color: AppColors.warning))
          else if (servers == null)
            const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
          else if (servers.isEmpty)
            Padding(padding: const EdgeInsets.symmetric(vertical: 24), child: Center(child: Text('No tools connected yet.', style: TextStyle(color: AppColors.textMuted))))
          else
            for (final s in servers)
              Card(
                color: AppColors.surface,
                child: ListTile(
                  leading: Icon(Icons.extension_outlined, color: AppColors.accentText),
                  title: Text(s.name),
                  subtitle: Text('${Uri.tryParse(s.url)?.host ?? s.url}${s.token.isNotEmpty ? '  ·  token saved' : ''}'),
                  onTap: () => _edit(s),
                  trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                    Switch(value: s.enabled, onChanged: (v) => _save([for (final x in servers) x.id == s.id ? x.copyWith(enabled: v) : x])),
                    IconButton(tooltip: 'Remove', icon: const Icon(Icons.delete_outline_rounded), onPressed: () => _remove(s)),
                  ]),
                ),
              ),
          if (servers != null && servers.length >= maxServers)
            Padding(padding: const EdgeInsets.only(top: 8), child: Text('You can connect up to 3 tools.', style: TextStyle(color: AppColors.textMuted))),
        ],
      ),
    );
  }
}

class _ServerDialog extends StatefulWidget {
  final McpServer? existing;
  final McpProbeClient probe;
  const _ServerDialog({this.existing, required this.probe});

  @override
  State<_ServerDialog> createState() => _ServerDialogState();
}

class _ServerDialogState extends State<_ServerDialog> {
  late final _name = TextEditingController(text: widget.existing?.name ?? '');
  late final _url = TextEditingController(text: widget.existing?.url ?? '');
  late final _header = TextEditingController(text: widget.existing?.headerName ?? 'Authorization');
  late final _token = TextEditingController(text: widget.existing?.token ?? '');
  bool _testing = false;
  String? _error;
  List<McpToolInfo>? _tools;

  McpServer get _draft => McpServer(
        id: widget.existing?.id ?? DateTime.now().microsecondsSinceEpoch.toRadixString(36),
        name: _name.text.trim(),
        url: _url.text.trim(),
        headerName: _header.text.trim().isEmpty ? 'Authorization' : _header.text.trim(),
        token: _token.text.trim(),
        enabled: widget.existing?.enabled ?? true,
      );

  Future<void> _test() async {
    final problem = McpServer.validate(_name.text, _url.text);
    if (problem != null) return setState(() => _error = problem);
    setState(() => (_testing = true, _error = null, _tools = null));
    try {
      final out = await widget.probe.probe(_draft);
      if (mounted) setState(() => _tools = out.tools);
    } catch (e) {
      if (mounted) setState(() => _error = '$e'.replaceFirst(RegExp(r'^\w*Exception: '), ''));
    } finally {
      if (mounted) setState(() => _testing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tools = _tools;
    return AlertDialog(
      title: Text(widget.existing == null ? 'Connect a tool' : 'Edit ${widget.existing!.name}'),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextField(controller: _name, decoration: const InputDecoration(labelText: 'Name', hintText: 'Notion')),
              TextField(controller: _url, keyboardType: TextInputType.url, decoration: const InputDecoration(labelText: 'MCP server address', hintText: 'https://…/mcp')),
              TextField(controller: _header, decoration: const InputDecoration(labelText: 'Auth header (optional)')),
              TextField(controller: _token, obscureText: true, decoration: const InputDecoration(labelText: 'Token (optional)', helperText: 'Saved only in your account.')),
              const SizedBox(height: 12),
              if (_error != null) Text(_error!, style: TextStyle(color: AppColors.warning)),
              if (tools != null) ...[
                Text('Connected: ${tools.length} tool${tools.length == 1 ? '' : 's'}', style: const TextStyle(fontWeight: FontWeight.w600)),
                for (final t in tools.take(16))
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text('• ${t.name}${t.readOnly ? '  (reads only)' : '  (asks before use)'}', style: TextStyle(fontSize: 13, color: AppColors.textSecondary)),
                  ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        TextButton(onPressed: _testing ? null : _test, child: Text(_testing ? 'Testing…' : 'Test')),
        FilledButton(
          onPressed: () {
            final problem = McpServer.validate(_name.text, _url.text);
            if (problem != null) return setState(() => _error = problem);
            Navigator.pop(context, _draft);
          },
          child: const Text('Save'),
        ),
      ],
    );
  }
}
