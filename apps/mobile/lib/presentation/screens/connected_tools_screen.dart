import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/di/providers.dart';
import '../../core/network/tool_servers_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/mcp_server.dart';
import '../../domain/entities/tool_server.dart';

String _message(Object e) => '$e'.replaceFirst(RegExp(r'^\w*(Exception|Error): '), '');

/// "Connected tools": the user's own MCP servers (Notion, Linear, a database, their own API…). Their addresses and
/// keys are kept encrypted on ARO's server. The user decides which tools ARO may use and how careful it must be with
/// each one (docs/ARO_CONNECT.md).
class ConnectedToolsScreen extends ConsumerStatefulWidget {
  /// For tests: the signed-in user's id (defaults to Firebase Auth).
  final String? uid;
  const ConnectedToolsScreen({super.key, this.uid});

  @override
  ConsumerState<ConnectedToolsScreen> createState() => _ConnectedToolsScreenState();
}

class _ConnectedToolsScreenState extends ConsumerState<ConnectedToolsScreen> {
  List<ToolServer>? _servers;
  String? _error;
  String? _moveNote;

  String? get _uid => widget.uid ?? FirebaseAuth.instance.currentUser?.uid;
  ToolServersClient get _client => ref.read(toolServersClientProvider);

  @override
  void initState() {
    super.initState();
    _load(move: true);
  }

  Future<void> _load({bool move = false}) async {
    final uid = _uid;
    if (uid == null) return setState(() => _error = 'Sign in first.');
    if (move) {
      try {
        final out = await moveToolServersToAro(ref.read(mcpServersRepositoryProvider), _client, uid);
        if (out.failed.isNotEmpty) {
          _moveNote = "Some tool servers saved by an older version of the app couldn't be moved to your ARO account yet, "
              'so ARO can\'t use them: ${out.failed.join('; ')}. ARO tries again next time you open this page.';
        } else if (out.moved > 0) {
          _moveNote = 'Moved ${out.moved} tool server${out.moved == 1 ? '' : 's'} to your ARO account. '
              'Their keys are no longer kept on this device. Check which tools ARO may use below.';
        }
      } catch (_) {
        // Nothing to move, or Firestore unreachable: tried again next time.
      }
    }
    try {
      final list = await _client.list();
      if (mounted) setState(() => (_servers = list, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    }
  }

  Future<void> _add() async {
    final added = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const AddToolServerScreen()));
    if (added == true && mounted) await _load();
  }

  Future<void> _open(ToolServer s) async {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ToolServerScreen(server: s)));
    if (mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final servers = _servers;
    return Scaffold(
      appBar: AppBar(title: const Text('Connected tools')),
      floatingActionButton: servers != null && servers.length < ToolServersClient.maxServers
          ? FloatingActionButton.extended(onPressed: _add, icon: const Icon(Icons.add_rounded), label: const Text('Connect a tool'))
          : null,
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
          children: [
            Text(
              'Connect your own tools to ARO with an MCP server address (for example Notion, Linear, Sentry, a database '
              'or your own API). You choose which of its tools ARO may use. ARO asks you before anything that changes, '
              'deletes or costs something.',
              style: TextStyle(color: AppColors.textSecondary, height: 1.4),
            ),
            const SizedBox(height: 6),
            Text(
              'Only connect servers you trust. Addresses and keys are kept encrypted on ARO\'s server, not on this device. '
              'Servers that need a browser sign-in (OAuth) aren\'t supported yet; use a key.',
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
            if (_moveNote != null)
              Padding(padding: const EdgeInsets.only(top: 12), child: Text(_moveNote!, style: TextStyle(color: AppColors.textSecondary))),
            const SizedBox(height: 16),
            if (_error != null)
              Text(_error!, style: TextStyle(color: AppColors.warning))
            else if (servers == null)
              const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
            else if (servers.isEmpty)
              Padding(
                  padding: const EdgeInsets.symmetric(vertical: 24),
                  child: Center(child: Text('No tools connected yet.', style: TextStyle(color: AppColors.textMuted))))
            else
              for (final s in servers)
                Card(
                  color: AppColors.surface,
                  child: ListTile(
                    leading: Icon(Icons.extension_outlined, color: AppColors.accentText),
                    title: Text(s.name),
                    subtitle: Text(
                      [s.host, if (s.auth == 'header') 'key saved', if (s.lastError != null) 'needs attention'].join('  ·  '),
                      style: TextStyle(color: s.lastError != null ? AppColors.warning : AppColors.textMuted, fontSize: 12),
                    ),
                    trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                    onTap: () => _open(s),
                  ),
                ),
            if (servers != null && servers.length >= ToolServersClient.maxServers)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('You can connect up to ${ToolServersClient.maxServers} tool servers.', style: TextStyle(color: AppColors.textMuted)),
              ),
          ],
        ),
      ),
    );
  }
}

/// A tool with the user's choices: on or off, and how careful ARO must be with it.
class ToolOpTile extends StatelessWidget {
  final ToolOp op;
  final ValueChanged<ToolOp> onChanged;
  const ToolOpTile({super.key, required this.op, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    final muted = TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35);
    Widget badge(String text, Color color) => Container(
          margin: const EdgeInsets.only(left: 6),
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
          decoration: BoxDecoration(border: Border.all(color: color), borderRadius: BorderRadius.circular(6)),
          child: Text(text, style: TextStyle(color: color, fontSize: 11)),
        );
    return Card(
      key: ValueKey('op-${op.op}'),
      color: AppColors.surface,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Expanded(
                child: Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Text(op.op, style: const TextStyle(fontWeight: FontWeight.w600)),
                  if (op.state == 'new') badge('New', AppColors.accentText),
                  if (op.state == 'changed') badge('Changed', AppColors.warning),
                ]),
              ),
              Switch(value: op.enabled, onChanged: (v) => onChanged(op.copyWith(enabled: v))),
            ]),
            if (op.description.isNotEmpty)
              Padding(
                  padding: const EdgeInsets.only(right: 8), child: Text(op.description, maxLines: 4, overflow: TextOverflow.ellipsis, style: muted)),
            if (op.state == 'changed')
              Padding(
                padding: const EdgeInsets.only(top: 4, right: 8),
                child: Text('The server changed this tool since you approved it. ARO won\'t use it until you save again.',
                    style: TextStyle(color: AppColors.warning, fontSize: 12)),
              ),
            if (op.flag != null)
              Padding(
                padding: const EdgeInsets.only(top: 4, right: 8),
                child: Text('Careful: ${op.flag}. It is off unless you switch it on.', style: TextStyle(color: AppColors.warning, fontSize: 12)),
              ),
            const SizedBox(height: 4),
            Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 8, children: [
              DropdownButton<String>(
                key: ValueKey('cls-${op.op}'),
                value: op.cls,
                isDense: true,
                underline: const SizedBox.shrink(),
                items: [for (final c in opClasses) DropdownMenuItem(value: c, child: Text(opClassLabel(c)))],
                onChanged: op.enabled ? (c) => c == null ? null : onChanged(op.copyWith(cls: c)) : null,
              ),
              Text(op.enabled ? opClassRule(op.cls) : 'Not used', style: muted),
            ]),
            if (op.cls != op.aroCls)
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: Text(
                  op.cls == 'read' && op.suggestRead
                      ? 'The server says it only reads, so it runs without asking.'
                      : 'ARO rated it "${opClassLabel(op.aroCls)}"${op.reason.isNotEmpty ? ' (${op.reason})' : ''}.',
                  style: muted,
                ),
              )
            else if (op.reason.isNotEmpty)
              Padding(padding: const EdgeInsets.only(right: 8), child: Text(op.reason, style: muted)),
          ],
        ),
      ),
    );
  }
}

/// Connect a new tool server: check it, choose its tools, save.
class AddToolServerScreen extends ConsumerStatefulWidget {
  const AddToolServerScreen({super.key});

  @override
  ConsumerState<AddToolServerScreen> createState() => _AddToolServerScreenState();
}

class _AddToolServerScreenState extends ConsumerState<AddToolServerScreen> {
  final _name = TextEditingController();
  final _url = TextEditingController();
  final _header = TextEditingController(text: 'Authorization');
  final _token = TextEditingController();
  bool _busy = false;
  String? _error;
  List<ToolOp>? _tools;
  String? _checkedFor;

  McpServer get _draft => McpServer(
        id: '',
        name: _name.text.trim(),
        url: _url.text.trim(),
        headerName: _header.text.trim().isEmpty ? 'Authorization' : _header.text.trim(),
        token: _token.text.trim(),
      );

  String get _fingerprint => '${_name.text.trim()}|${_url.text.trim()}|${_header.text.trim()}|${_token.text.trim()}';

  @override
  void dispose() {
    for (final c in [_name, _url, _header, _token]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _check() async {
    final problem = McpServer.validate(_name.text, _url.text);
    if (problem != null) return setState(() => _error = problem);
    setState(() => (_busy = true, _error = null, _tools = null));
    try {
      final out = await ref.read(toolServersClientProvider).probe(_draft);
      if (mounted) setState(() => (_tools = out.tools, _checkedFor = _fingerprint));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _connect() async {
    final tools = _tools;
    if (tools == null || _checkedFor != _fingerprint) return _check();
    setState(() => (_busy = true, _error = null));
    try {
      final out = await ref.read(toolServersClientProvider).add(_draft, tools: tools);
      if (!mounted) return;
      if (out.stale > 0) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text('Saved. ${out.stale} tool${out.stale == 1 ? '' : 's'} changed on the server meanwhile and wait for your review.'),
        ));
      }
      Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => (_error = _message(e), _busy = false));
    }
  }

  @override
  Widget build(BuildContext context) {
    final tools = _tools;
    final checked = tools != null && _checkedFor == _fingerprint;
    return Scaffold(
      appBar: AppBar(title: const Text('Connect a tool')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          TextField(controller: _name, decoration: const InputDecoration(labelText: 'Name', hintText: 'Notion'), onChanged: (_) => setState(() {})),
          TextField(
            controller: _url,
            keyboardType: TextInputType.url,
            decoration: const InputDecoration(labelText: 'MCP server address', hintText: 'https://…/mcp'),
            onChanged: (_) => setState(() {}),
          ),
          TextField(controller: _header, decoration: const InputDecoration(labelText: 'Key header (optional)'), onChanged: (_) => setState(() {})),
          TextField(
            controller: _token,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'Key (optional)', helperText: 'Kept encrypted on ARO\'s server, never on this device.'),
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: 16),
          if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(_error!, style: TextStyle(color: AppColors.warning))),
          Row(children: [
            OutlinedButton(onPressed: _busy ? null : _check, child: Text(_busy && !checked ? 'Checking…' : 'Check')),
            const SizedBox(width: 12),
            FilledButton(onPressed: _busy || !checked ? null : _connect, child: const Text('Connect')),
          ]),
          if (tools != null) ...[
            const SizedBox(height: 16),
            Text('Found ${tools.length} tool${tools.length == 1 ? '' : 's'}', style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            Text(
              'ARO suggested a setting for each tool from its name and what it does. Switch off any you don\'t want ARO to use.',
              style: TextStyle(color: AppColors.textMuted, fontSize: 13),
            ),
            const SizedBox(height: 8),
            for (var i = 0; i < tools.length; i++) ToolOpTile(op: tools[i], onChanged: (next) => setState(() => _tools = [...tools]..[i] = next)),
          ],
        ],
      ),
    );
  }
}

/// One connected server: its tools, what ARO may do with each, check again, remove.
class ToolServerScreen extends ConsumerStatefulWidget {
  final ToolServer server;
  const ToolServerScreen({super.key, required this.server});

  @override
  ConsumerState<ToolServerScreen> createState() => _ToolServerScreenState();
}

class _ToolServerScreenState extends ConsumerState<ToolServerScreen> {
  late ToolServer _server = widget.server;
  List<ToolOp>? _tools;
  String? _error;
  String? _serverError;
  bool _busy = false;
  bool _dirty = false;

  ToolServersClient get _client => ref.read(toolServersClientProvider);

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    setState(() => (_busy = true, _error = null));
    try {
      final out = await _client.tools(_server.id);
      if (mounted) setState(() => (_server = out.server, _tools = out.tools, _serverError = out.error, _dirty = false));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    final tools = _tools;
    if (tools == null) return;
    setState(() => (_busy = true, _error = null));
    try {
      final out = await _client.review(_server.id, tools);
      if (!mounted) return;
      setState(() => (_tools = out.tools, _dirty = false));
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(out.stale > 0
            ? 'Saved. ${out.stale} tool${out.stale == 1 ? '' : 's'} changed on the server meanwhile; check ${out.stale == 1 ? 'it' : 'them'} again.'
            : 'Saved.'),
      ));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _remove() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Remove ${_server.name}?'),
        content: const Text('ARO stops using its tools, and its address and key are deleted from ARO\'s server.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Remove')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await _client.remove(_server.id);
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final tools = _tools;
    final waiting = tools?.where((t) => t.needsReview).length ?? 0;
    return Scaffold(
      appBar: AppBar(title: Text(_server.name), actions: [
        IconButton(tooltip: 'Check again', icon: const Icon(Icons.refresh_rounded), onPressed: _busy ? null : _refresh),
        IconButton(tooltip: 'Remove', icon: const Icon(Icons.delete_outline_rounded), onPressed: _busy ? null : _remove),
      ]),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          Text([_server.host, if (_server.auth == 'header') 'key saved'].join('  ·  '), style: TextStyle(color: AppColors.textMuted)),
          if (_serverError ?? _server.lastError case final err?)
            Padding(padding: const EdgeInsets.only(top: 8), child: Text('Last check: $err', style: TextStyle(color: AppColors.warning))),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: AppColors.warning))),
          if (waiting > 0)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                  '$waiting tool${waiting == 1 ? '' : 's'} wait${waiting == 1 ? 's' : ''} for your review. ARO won\'t use ${waiting == 1 ? 'it' : 'them'} until you save.',
                  style: TextStyle(color: AppColors.textSecondary)),
            ),
          const SizedBox(height: 12),
          if (tools == null && _error == null)
            const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
          else if (tools != null) ...[
            if (tools.isEmpty) Text('This server has no tools.', style: TextStyle(color: AppColors.textMuted)),
            for (var i = 0; i < tools.length; i++)
              ToolOpTile(op: tools[i], onChanged: (next) => setState(() => (_tools = [...tools]..[i] = next, _dirty = true))),
            const SizedBox(height: 12),
            FilledButton(onPressed: _busy || tools.isEmpty || !(_dirty || waiting > 0) ? null : _save, child: const Text('Save')),
          ],
        ],
      ),
    );
  }
}
