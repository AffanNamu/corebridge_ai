import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/di/providers.dart';
import '../../core/network/connect_client.dart';
import '../../core/network/tool_servers_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/mcp_server.dart';
import '../../domain/entities/tool_server.dart';
import 'add_api_screen.dart';
import 'custom_api_screen.dart';
import 'official_connector_screen.dart';
import '../widgets/shell_menu_button.dart';
import '../widgets/glass.dart';

String _message(Object e) => '$e'.replaceFirst(RegExp(r'^\w*(Exception|Error): '), '');

/// Opens a sign-in page in the user's browser (tests replace it).
final openInBrowserProvider = Provider<Future<bool> Function(Uri)>((ref) => (uri) => launchUrl(uri, mode: LaunchMode.externalApplication));

enum CatalogConnect { cancelled, added, signingIn }

/// Connects a popular tool server: the sign-in (with "Read only") for one that signs in, or the add form for one that
/// needs no account. Used by the Popular tools cards and by Connect buttons in chats.
Future<CatalogConnect> connectCatalogEntry(BuildContext context, WidgetRef ref, CatalogEntry e) async {
  if (e.auth != 'oauth') {
    final added = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => AddToolServerScreen(preset: e)));
    return added == true ? CatalogConnect.added : CatalogConnect.cancelled;
  }
  final readOnly = await showDialog<bool>(context: context, builder: (_) => _SignInDialog(entry: e));
  if (readOnly == null || !context.mounted) return CatalogConnect.cancelled;
  final opened = await startToolSignIn(context, ref, () => ref.read(toolServersClientProvider).signIn(catalog: e.id, readOnly: readOnly));
  return opened ? CatalogConnect.signingIn : CatalogConnect.cancelled;
}

/// [connectCatalogEntry] by the entry's id (from a chat); opens Connected tools when ARO doesn't list it.
Future<CatalogConnect> connectCatalogById(BuildContext context, WidgetRef ref, String id) async {
  CatalogEntry? entry;
  try {
    entry = (await ref.read(toolServersClientProvider).catalog()).where((e) => e.id == id).firstOrNull;
  } catch (_) {}
  if (!context.mounted) return CatalogConnect.cancelled;
  if (entry == null) {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ConnectedToolsScreen()));
    return CatalogConnect.cancelled;
  }
  return connectCatalogEntry(context, ref, entry);
}

/// Starts a sign-in and opens it in the browser. True when the browser opened.
Future<bool> startToolSignIn(BuildContext context, WidgetRef ref, Future<({String url, String signInHost})> Function() start) async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    final out = await start();
    final opened = await ref.read(openInBrowserProvider)(Uri.parse(out.url));
    messenger.showSnackBar(SnackBar(
      content:
          Text(opened ? 'Finish signing in on ${out.signInHost} in your browser, then come back to ARO.' : "Couldn't open your browser. Try again."),
    ));
    return opened;
  } catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(_message(e))));
    return false;
  }
}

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

class _ConnectedToolsScreenState extends ConsumerState<ConnectedToolsScreen> with WidgetsBindingObserver {
  List<ToolServer>? _servers;
  List<CatalogEntry> _catalog = const [];
  List<OfficialConnector> _official = const [];
  SpendStatus? _spend;
  List<ActivityHold> _holds = const [];
  String? _error;
  String? _moveNote;
  bool _waitingForSignIn = false;

  String? get _uid => widget.uid ?? ref.read(firebaseServiceProvider).currentUserId;
  ToolServersClient get _client => ref.read(toolServersClientProvider);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load(move: true);
    _client.catalog().then((c) {
      if (mounted) setState(() => _catalog = c);
    }).catchError((_) {});
    _client.official().then((o) {
      if (mounted) setState(() => _official = o);
    }).catchError((_) {});
  }

  Future<void> _loadSpend() async {
    try {
      final s = await _client.spend();
      if (mounted) setState(() => _spend = s);
    } catch (_) {}
    try {
      final h = await _client.activity();
      if (mounted) setState(() => _holds = h);
    } catch (_) {}
  }

  Future<void> _resume(ActivityHold h) async {
    try {
      final left = await _client.resumeActivity(h.cls);
      if (mounted) setState(() => _holds = left);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_message(e))));
    }
  }

  /// The daily limit for calls that cost money: a number in US dollars, or none.
  Future<void> _editSpendLimit() async {
    final current = _spend?.cap;
    final picked = await showDialog<({double? cap})>(context: context, builder: (_) => _SpendLimitDialog(current: current));
    if (picked == null || !mounted) return;
    try {
      final s = await _client.setSpendLimit(picked.cap);
      if (mounted) setState(() => _spend = s);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_message(e))));
    }
  }

  Future<void> _addOfficial(OfficialConnector c) async {
    final out = await Navigator.of(context).push<CatalogConnect>(MaterialPageRoute(builder: (_) => OfficialConnectorScreen(connector: c)));
    if ((out == CatalogConnect.added || out == CatalogConnect.signingIn) && mounted) await _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// Back from the browser after signing in: the new server is listed.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _waitingForSignIn) {
      _waitingForSignIn = false;
      _load();
    }
  }

  Future<void> _connectFromCatalog(CatalogEntry e) async {
    final out = await connectCatalogEntry(context, ref, e);
    if (!mounted) return;
    if (out == CatalogConnect.added) await _load();
    if (out == CatalogConnect.signingIn) setState(() => _waitingForSignIn = true);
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
    await _loadSpend();
  }

  Future<void> _add() async {
    final added = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const AddToolServerScreen()));
    if (added == true && mounted) await _load();
    // A server that needed a sign-in is saved when the browser comes back.
    if (added == true && mounted) setState(() => _waitingForSignIn = true);
  }

  Future<void> _addApi({bool custom = false}) async {
    final out =
        await Navigator.of(context).push<CatalogConnect>(MaterialPageRoute(builder: (_) => custom ? const CustomApiScreen() : const AddApiScreen()));
    if (out == null || out == CatalogConnect.cancelled || !mounted) return;
    await _load();
    if (out == CatalogConnect.signingIn && mounted) setState(() => _waitingForSignIn = true);
  }

  Future<void> _open(ToolServer s) async {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => ToolServerScreen(server: s)));
    if (mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final servers = _servers;
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), title: const Text('Connected tools')),
      floatingActionButton: servers != null && servers.length < ToolServersClient.maxServers
          ? FloatingActionButton.extended(onPressed: _add, icon: const Icon(Icons.add_rounded), label: const Text('Connect a tool'))
          : null,
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
          children: [
            Text(
              'Connect your own tools to ARO with an MCP server address (for example Notion, Linear, Sentry or a database), '
              'or a web API from its OpenAPI description or GraphQL endpoint. You choose which of its tools ARO may use. '
              'ARO asks you before anything that changes, deletes or costs something.',
              style: TextStyle(color: AppColors.textSecondary, height: 1.4),
            ),
            const SizedBox(height: 6),
            Text(
              'Only connect servers you trust. Addresses, keys and sign-ins are kept encrypted on ARO\'s server, not on this '
              'device. When a server asks you to sign in, you do it on the service\'s own page; ARO never sees your password.',
              style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4),
            ),
            for (final h in _holds)
              Card(
                key: ValueKey('activity-hold-${h.cls}'),
                color: AppColors.surface,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Row(children: [
                      Icon(Icons.pause_circle_outline_rounded, color: AppColors.warning),
                      const SizedBox(width: 8),
                      Expanded(child: Text('${h.what} actions paused until ${h.untilText}', style: Theme.of(context).textTheme.titleSmall)),
                    ]),
                    const SizedBox(height: 6),
                    Text(
                      'ARO was asked for ${h.calls} ${h.what.toLowerCase()} actions in ${h.minutes} minutes, which is unusual, so it paused them. '
                      "If that was you, resume them. If not, check what's connected below.",
                      style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
                    ),
                    Align(
                      alignment: Alignment.centerRight,
                      child: TextButton(key: ValueKey('activity-resume-${h.cls}'), onPressed: () => _resume(h), child: const Text('Resume')),
                    ),
                  ]),
                ),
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
            if (servers != null && servers.length < ToolServersClient.maxServers)
              Card(
                child: ListTile(
                  key: const ValueKey('connect-api'),
                  leading: Icon(Icons.api_rounded, color: AppColors.accentText),
                  title: const Text('Connect a web API'),
                  subtitle: Text('From its OpenAPI description or GraphQL endpoint', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                  trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                  onTap: _addApi,
                ),
              ),
            if (servers != null && servers.length < ToolServersClient.maxServers)
              Card(
                child: ListTile(
                  key: const ValueKey('connect-custom'),
                  leading: Icon(Icons.dns_rounded, color: AppColors.accentText),
                  title: const Text('Custom API or self-hosted tool'),
                  subtitle: Text('Write the calls yourself, or start from Home Assistant, Gitea, Grafana and others',
                      style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                  trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                  onTap: () => _addApi(custom: true),
                ),
              ),
            if (servers != null && servers.length < ToolServersClient.maxServers)
              for (final c in _official)
                if (!servers.any((s) => s.apiOfficial == c.id))
                  Card(
                    child: ListTile(
                      key: ValueKey('official-${c.id}'),
                      leading: Icon(
                          c.bySignIn
                              ? Icons.mail_outline_rounded
                              : c.byRole
                                  ? Icons.cloud_rounded
                                  : Icons.memory_rounded,
                          color: AppColors.accentText),
                      title: Text('Connect ${c.title}'),
                      subtitle: Text(
                          c.bySignIn
                              ? 'Official connector, sign in with ${c.signInHost.isEmpty ? c.title : c.signInHost} · sends only emails you approve'
                              : c.byRole
                                  ? 'Official connector, through a role you create in AWS'
                                  : 'Official connector, with your API key'
                                      '${c.pricedOps > 0 ? ' · shows prices before anything that costs money' : ''}',
                          style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                      trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                      onTap: () => _addOfficial(c),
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
                    leading: Icon(
                        s.isCustom
                            ? (s.viaBridge ? Icons.computer_rounded : Icons.dns_rounded)
                            : s.isApi
                                ? Icons.api_rounded
                                : Icons.extension_outlined,
                        color: AppColors.accentText),
                    title: Text(s.name),
                    subtitle: Text(
                      [
                        s.host,
                        if (s.isApi)
                          '${s.isCustom ? (s.viaBridge ? 'through ARO Bridge' : 'custom API') : s.apiWay == 'graphql' ? 'GraphQL' : 'API'}'
                              '${s.apiOps != null ? ', ${s.apiOps} ${s.isCustom ? 'call' : 'operation'}${s.apiOps == 1 ? '' : 's'}' : ''}',
                        if (s.signedIn) 'signed in' else if (s.auth == 'header') 'key saved',
                        if (s.needsSignIn) 'sign in again' else if (s.lastError != null) 'needs attention',
                      ].join('  ·  '),
                      style: TextStyle(color: s.needsSignIn || s.lastError != null ? AppColors.warning : AppColors.textMuted, fontSize: 12),
                    ),
                    trailing: Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
                    onTap: () => _open(s),
                  ),
                ),
            const SizedBox(height: 8),
            Card(
              child: ListTile(
                key: const ValueKey('spend-limit'),
                leading: Icon(Icons.savings_rounded, color: AppColors.accentText),
                title: const Text('Daily spending limit'),
                subtitle: Text(
                    _spend == null
                        ? 'For calls that cost money, like starting a GPU pod'
                        : _spend!.cap == null
                            ? 'No limit set · ${SpendStatus.usd(_spend!.spentToday)} spent through ARO today'
                            : '${SpendStatus.usd(_spend!.spentToday)} of ${SpendStatus.usd(_spend!.cap!)} spent through ARO today',
                    style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                trailing: Icon(Icons.edit_rounded, color: AppColors.textMuted, size: 18),
                onTap: _editSpendLimit,
              ),
            ),
            if (_waitingForSignIn)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Row(children: [
                  Expanded(
                      child: Text('Finish signing in in your browser. ARO can use it once you come back.',
                          style: TextStyle(color: AppColors.textSecondary))),
                  TextButton(onPressed: () => _load(), child: const Text('Refresh')),
                ]),
              ),
            if (servers != null && servers.length < ToolServersClient.maxServers && _catalog.isNotEmpty) ...[
              const SizedBox(height: 20),
              Text('Popular tools', style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 4),
              Text('Addresses ARO has checked. You still choose which tools ARO may use.',
                  style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
              const SizedBox(height: 8),
              for (final e in _catalog.where((e) => !servers.any((s) => s.host == e.host)))
                Card(
                  key: ValueKey('catalog-${e.id}'),
                  color: AppColors.surface,
                  child: ListTile(
                    title: Text(e.label),
                    subtitle: Text(
                      e.onHold
                          ? "On hold: ARO's daily check found that it changed where it sends sign-ins. ARO is looking into it."
                          : [
                              e.what,
                              if (e.auth == 'oauth') 'Sign in with your account' else 'No account needed',
                              if (e.check == 'unreachable') "Didn't answer ARO's last check",
                            ].join('  ·  '),
                      style: TextStyle(color: e.onHold ? AppColors.warning : AppColors.textMuted, fontSize: 12),
                    ),
                    trailing: e.onHold
                        ? Icon(Icons.pause_circle_outline_rounded, color: AppColors.warning)
                        : Icon(e.auth == 'oauth' ? Icons.login_rounded : Icons.add_rounded, color: AppColors.accentText),
                    onTap: e.onHold ? null : () => _connectFromCatalog(e),
                  ),
                ),
            ],
            if (servers != null && servers.length >= ToolServersClient.maxServers)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('You can connect up to ${ToolServersClient.maxServers} tool servers and APIs.',
                    style: TextStyle(color: AppColors.textMuted)),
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
            if (op.call case final call?)
              Padding(
                padding: const EdgeInsets.only(right: 8, bottom: 2),
                child: Text(call, style: TextStyle(color: AppColors.textSecondary, fontSize: 12, fontFamily: 'monospace')),
              ),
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

/// Before signing in to a catalogue server: what it is, and (where offered) read-only access.
class _SignInDialog extends StatefulWidget {
  final CatalogEntry entry;
  const _SignInDialog({required this.entry});

  @override
  State<_SignInDialog> createState() => _SignInDialogState();
}

class _SignInDialogState extends State<_SignInDialog> {
  bool _readOnly = true;

  @override
  Widget build(BuildContext context) {
    final e = widget.entry;
    return AlertDialog(
      title: Text('Connect ${e.label}'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(e.what),
        const SizedBox(height: 8),
        Text(
          'You sign in on ${e.label}\'s own page in your browser and choose what to allow. ARO never sees your password. '
          'Afterwards you choose which of its tools ARO may use.',
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
        ),
        if (e.note != null)
          Padding(padding: const EdgeInsets.only(top: 8), child: Text(e.note!, style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
        if (e.hasReadOnly)
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Read only'),
            subtitle: const Text('Ask only for access to read. Turn off to let ARO make changes (it still asks you first).'),
            value: _readOnly,
            onChanged: (v) => setState(() => _readOnly = v),
          ),
      ]),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(context, e.hasReadOnly && _readOnly), child: const Text('Sign in')),
      ],
    );
  }
}

/// Connect a new tool server: check it, choose its tools, save.
class AddToolServerScreen extends ConsumerStatefulWidget {
  /// A catalogue entry to fill in.
  final CatalogEntry? preset;
  const AddToolServerScreen({super.key, this.preset});

  @override
  ConsumerState<AddToolServerScreen> createState() => _AddToolServerScreenState();
}

class _AddToolServerScreenState extends ConsumerState<AddToolServerScreen> {
  late final _name = TextEditingController(text: widget.preset?.name ?? '');
  late final _url = TextEditingController(text: widget.preset?.url ?? '');
  bool _needsSignIn = false;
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
    setState(() => (_busy = true, _error = null, _tools = null, _needsSignIn = false));
    try {
      final out = await ref.read(toolServersClientProvider).probe(_draft);
      if (mounted) setState(() => (_tools = out.tools, _checkedFor = _fingerprint));
    } on ConnectException catch (e) {
      if (mounted) setState(() => (_error = e.message, _needsSignIn = e.code == 'sign_in'));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _signIn() async {
    setState(() => _busy = true);
    final opened = await startToolSignIn(context, ref, () => ref.read(toolServersClientProvider).signIn(server: _draft));
    if (!mounted) return;
    setState(() => _busy = false);
    if (opened) Navigator.of(context).pop(true);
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
      appBar: AppBar(leading: shellMenuButton(context), title: const Text('Connect a tool')),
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
          if (_needsSignIn)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(
                  'You sign in on the service\'s own page in your browser; ARO never sees your password. No key is needed.',
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
                ),
                const SizedBox(height: 8),
                FilledButton.icon(
                  icon: const Icon(Icons.login_rounded),
                  label: const Text('Sign in'),
                  onPressed: _busy ? null : _signIn,
                ),
              ]),
            ),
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
      if (mounted) setState(() => (_server = out.server.withApiFrom(_server), _tools = out.tools, _serverError = out.error, _dirty = false));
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

  /// APIs: pick other operations from the description.
  Future<void> _changeOps() async {
    OfficialConnector? official;
    if (_server.isOfficial) {
      try {
        official = (await _client.official()).where((c) => c.id == _server.apiOfficial).firstOrNull;
      } catch (e) {
        if (mounted) setState(() => _error = _message(e));
        return;
      }
      if (official == null || !mounted) return;
    }
    final out = await Navigator.of(context).push<CatalogConnect>(MaterialPageRoute(
        builder: (_) => official != null
            ? OfficialConnectorScreen(connector: official, existing: _server)
            : _server.isCustom
                ? CustomApiScreen(existing: _server)
                : AddApiScreen(existing: _server)));
    if (out != null && out != CatalogConnect.cancelled && mounted) await _refresh();
  }

  Future<void> _remove() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Remove ${_server.name}?'),
        content: Text(_server.signedIn
            ? 'ARO stops using its tools, signs out of it, and deletes its sign-in from ARO\'s server.'
            : 'ARO stops using its tools, and its address and key are deleted from ARO\'s server.'),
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
      appBar: AppBar(leading: shellMenuButton(context), title: Text(_server.name), actions: [
        GlassMoreButton(enabled: !_busy, items: [
          GlassMenuItem('Check again', Icons.refresh_rounded, _refresh),
          GlassMenuItem('Remove', Icons.delete_outline_rounded, _remove, danger: true),
        ]),
        const SizedBox(width: 12),
      ]),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          Text(
              [
                _server.host,
                if (_server.isApi) _server.apiLabel,
                if (_server.signedIn) 'signed in' else if (_server.auth == 'header') 'key saved',
              ].join('  ·  '),
              style: TextStyle(color: AppColors.textMuted)),
          if (_server.needsSignIn || (_server.signedIn && (_serverError ?? '').contains('sign')))
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Card(
                color: AppColors.surface,
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('ARO can\'t use ${_server.name} until you sign in again. Your choices for its tools are kept.',
                        style: TextStyle(color: AppColors.textSecondary)),
                    const SizedBox(height: 8),
                    FilledButton.icon(
                      icon: const Icon(Icons.login_rounded),
                      label: const Text('Sign in again'),
                      onPressed: _busy
                          ? null
                          : () => startToolSignIn(context, ref, () => _server.isApi ? _client.apiSignIn(_server.id) : _client.signIn(id: _server.id)),
                    ),
                  ]),
                ),
              ),
            ),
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
            if (_server.isApi)
              Align(
                alignment: Alignment.centerLeft,
                child: OutlinedButton.icon(
                  key: const ValueKey('change-ops'),
                  icon: const Icon(Icons.checklist_rounded),
                  label: Text(_server.isCustom ? 'Edit calls' : 'Change operations'),
                  onPressed: _busy ? null : _changeOps,
                ),
              ),
            if (tools.isEmpty)
              Text(_server.isApi ? 'No operations picked.' : 'This server has no tools.', style: TextStyle(color: AppColors.textMuted)),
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

/// Sets the daily limit for calls that cost money (US dollars), or removes it.
class _SpendLimitDialog extends StatefulWidget {
  final double? current;
  const _SpendLimitDialog({this.current});

  @override
  State<_SpendLimitDialog> createState() => _SpendLimitDialogState();
}

class _SpendLimitDialogState extends State<_SpendLimitDialog> {
  late final _field = TextEditingController(text: widget.current == null ? '' : widget.current!.toStringAsFixed(2));
  String? _error;

  @override
  void dispose() {
    _field.dispose();
    super.dispose();
  }

  void _save() {
    final v = double.tryParse(_field.text.trim().replaceAll(',', '.'));
    if (v == null || v < 0 || v > 100000) return setState(() => _error = 'Enter an amount in US dollars, like 10.');
    Navigator.pop(context, (cap: v));
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Daily spending limit'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('ARO won\'t run a call that costs money (a GPU pod, a job) if it would take today\'s total past this. '
              'With a limit set, ARO also won\'t run a paid call it can\'t price. Days are counted in UTC.'),
          const SizedBox(height: 12),
          TextField(
            key: const ValueKey('spend-limit-field'),
            controller: _field,
            autofocus: true,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            onSubmitted: (_) => _save(),
            decoration: InputDecoration(labelText: 'US dollars per day', prefixText: '\$ ', errorText: _error),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          if (widget.current != null) TextButton(onPressed: () => Navigator.pop(context, (cap: null)), child: const Text('Remove limit')),
          FilledButton(onPressed: _save, child: const Text('Save')),
        ],
      );
}
