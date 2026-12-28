import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:uuid/uuid.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/network/agent_client.dart';
import '../../core/network/studio_client.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/agent_story.dart';
import '../../core/utils/cancel_token.dart';
import '../../domain/entities/agent_session.dart';
import '../../core/network/tool_servers_client.dart';
import '../../domain/entities/user_api_keys.dart';
import '../../domain/entities/workspace_session.dart';
import '../widgets/browser_sites_sheet.dart';
import '../widgets/connect_card.dart';
import '../widgets/handover_card.dart';
import '../widgets/live_work.dart';
import '../widgets/model_picker_chip.dart';
import '../widgets/repo_picker.dart';
import '../widgets/composer_attachments.dart';
import '../widgets/message_queue.dart';
import '../../core/utils/text_direction.dart';
import '../widgets/glass.dart';

/// The longest message the server takes here (aro-studio MAX_MESSAGE_CHARS), attached files included.
const int maxWorkspaceMessageChars = 20000;

/// Ideas to start from, shown as chips.
const workspaceIdeas = [
  'Build a low-poly house with a garden and a path',
  'Make a wooden chair with a soft cushion',
  'Create a sci-fi crate with worn metal materials',
  'Set up three-point lighting and show me the viewport',
];

// ─────────────────────────────────────────────────────────────────────────────
// Home: "Create with tools"

/// ARO Code without GitHub: create with connected tools (Blender on your computer, other MCP servers).
class WorkspaceHomeScreen extends ConsumerStatefulWidget {
  const WorkspaceHomeScreen({super.key});

  @override
  ConsumerState<WorkspaceHomeScreen> createState() => _WorkspaceHomeScreenState();
}

class _WorkspaceHomeScreenState extends ConsumerState<WorkspaceHomeScreen> {
  List<BridgeComputer>? _computers;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final list = await ref.read(studioClientProvider).computers();
      if (mounted) setState(() => (_computers = list, _error = null));
    } catch (e) {
      if (mounted) setState(() => (_computers = const [], _error = e.toString().replaceFirst(RegExp(r'^\w*Exception: '), '')));
    }
  }

  Future<void> _remove(BridgeComputer c) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text('Remove ${c.name}?'),
        content: const Text('ARO stops using the tools on this computer. To use it again, connect it with a new code.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(d, true), child: Text('Remove', style: TextStyle(color: AppColors.error))),
        ],
      ),
    );
    if (ok != true) return;
    await ref.read(studioClientProvider).removeComputer(c.id);
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    final uid = ref.watch(firebaseServiceProvider).currentUserId;
    final computers = _computers;
    final hasBlender = computers?.any((c) => c.online && c.hasBlender) ?? false;
    return Scaffold(
      appBar: AppBar(title: const Text('Create with tools')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
          children: [
            Text(
              'ARO uses your tools to make things: 3D scenes and models in Blender, and anything else your connected tools can do. '
              'No GitHub needed. ARO asks before any step that changes something.',
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              key: const ValueKey('workspace-new'),
              icon: const Icon(Icons.auto_awesome_rounded),
              label: const Text('New workspace'),
              onPressed: () => context.push('/code/workspace/session'),
            ),
            const SizedBox(height: 8),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final idea in workspaceIdeas)
                ActionChip(label: Text(idea, style: const TextStyle(fontSize: 12)), onPressed: () => context.push('/code/workspace/session', extra: idea)),
            ]),
            const SizedBox(height: 24),
            const _SectionTitle('Your computers'),
            if (computers == null)
              const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator()))
            else ...[
              if (_error != null) Text(_error!, style: TextStyle(color: AppColors.error, fontSize: 13)),
              if (computers.isEmpty)
                Text('No computer connected yet.', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
              for (final c in computers) ComputerTile(computer: c, onRemove: () => _remove(c)),
            ],
            const SizedBox(height: 8),
            OutlinedButton.icon(
              key: const ValueKey('connect-computer'),
              icon: const Icon(Icons.computer_rounded),
              label: const Text('Connect your computer'),
              onPressed: () async {
                await showConnectComputer(context, ref);
                await _load();
              },
            ),
            const SizedBox(height: 24),
            const _SectionTitle('Ready-made tools'),
            BlenderSetupCard(ready: hasBlender),
            _ToolCard(
              icon: Icons.language_rounded,
              title: 'A browser on your computer',
              action: TextButton.icon(
                icon: const Icon(Icons.shield_outlined, size: 18),
                label: const Text('Site rules'),
                onPressed: () => showBrowserSites(context, ref),
              ),
              body: 'Needs Google Chrome and Node.js. On that computer: node aro-bridge.mjs add browser, then start the bridge. '
                  'A Chrome window opens that you can watch and take over. To upload a file, name one from your Library in your message, or put it in the "ARO Browser Files" folder. '
                  'To stay signed in to sites, add it with --keep-sign-ins: you sign in yourself, the sign-ins stay on that computer '
                  'and ARO never receives them (delete them with: node aro-bridge.mjs forget-sign-ins).\n'
                  'ARO asks before opening a new site, sending a form, uploading a file or ticking a declaration, and never sends a form twice. '
                  'It never types card, bank or password details and never tries to pass a human check: those are yours to do in the window.',
            ),
            const _ToolCard(
              icon: Icons.desktop_windows_rounded,
              title: 'Apps on your computer (preview)',
              body: 'ARO can look at a window, click, type and press keys in desktop apps through NVIDIA\'s open-source NOCA '
                  'controllers, which you install and run on your computer. Then: node aro-bridge.mjs add desktop --token-file <file> '
                  '--ca <certificate>. Add --terminal to let ARO run commands too.\n'
                  'ARO asks before its first click or typing in each app, before every Enter and every command. It never looks at '
                  'password managers and never signs in, types passwords or card numbers: you do those steps yourself.',
            ),
            const _ToolCard(
              icon: Icons.terminal_rounded,
              title: 'Other programs on your computer',
              body: 'Any MCP server that runs on your computer works through ARO Bridge. Add it on that computer:\n'
                  'node aro-bridge.mjs add <name> -- <command> [args...]\n'
                  'For example, files in one folder: node aro-bridge.mjs add files ~/Documents/aro',
            ),
            _ToolCard(
              icon: Icons.cloud_outlined,
              title: 'Online tool servers',
              body: 'MCP servers on the internet (with an https address) are added in Connected tools.',
              action: TextButton(onPressed: () => context.push('/connected-tools'), child: const Text('Open Connected tools')),
            ),
            if (uid != null) ...[
              const SizedBox(height: 24),
              const _SectionTitle('Recent workspaces'),
              StreamBuilder<List<WorkspaceSession>>(
                stream: ref.watch(workspaceSessionRepositoryProvider).watch(uid),
                builder: (context, snap) {
                  final list = snap.data ?? const [];
                  if (list.isEmpty) return Text('None yet.', style: TextStyle(color: AppColors.textMuted, fontSize: 13));
                  return Column(children: [
                    for (final s in list.take(20))
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(Icons.view_in_ar_rounded, color: AppColors.accentText),
                        title: PlainText(s.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                        subtitle: Text(_statusLabel(s.status), style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                        onTap: () => context.push('/code/workspace/session', extra: s),
                      ),
                  ]);
                },
              ),
            ],
          ],
        ),
      ),
    );
  }
}

String _statusLabel(String status) => switch (status) {
      'awaiting_confirmation' => 'Waiting for your approval',
      'paused' => 'Paused',
      'failed' || 'error' => 'Stopped',
      'running' => 'Working…',
      _ => 'Done',
    };

class _SectionTitle extends StatelessWidget {
  final String text;
  const _SectionTitle(this.text);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Text(text, style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w700)),
      );
}

class _ToolCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final String body;
  final Widget? action;
  const _ToolCard({required this.icon, required this.title, required this.body, this.action});

  @override
  Widget build(BuildContext context) => Card(
        margin: const EdgeInsets.only(bottom: 10),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(icon, color: AppColors.accentText),
              const SizedBox(width: 10),
              Expanded(child: Text(title, style: const TextStyle(fontWeight: FontWeight.w600))),
            ]),
            const SizedBox(height: 8),
            SelectableText(tr(body), style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
            if (action != null) Align(alignment: Alignment.centerRight, child: action!),
          ]),
        ),
      );
}

/// One connected computer: online or not, and the tool servers it offers.
class ComputerTile extends StatelessWidget {
  final BridgeComputer computer;
  final VoidCallback? onRemove;
  const ComputerTile({super.key, required this.computer, this.onRemove});

  @override
  Widget build(BuildContext context) {
    final servers = computer.servers.entries.map((e) => '${e.key} (${e.value.length})').join(', ');
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: Icon(Icons.circle, size: 12, color: computer.online ? AppColors.success : AppColors.textMuted),
      title: Text(computer.name),
      subtitle: Text(
        computer.online
            ? (servers.isEmpty ? 'Online · no tools added yet (node aro-bridge.mjs add blender)' : 'Online · $servers')
            : 'Offline · start aro-bridge on it: node aro-bridge.mjs',
        style: TextStyle(color: AppColors.textMuted, fontSize: 12),
      ),
      trailing: onRemove == null ? null : GlassMoreButton(tooltip: tr('More for ${computer.name}'), items: [GlassMenuItem('Remove', Icons.delete_outline_rounded, onRemove!, danger: true)]),
    );
  }
}

/// Blender, step by step (blender-mcp by ahujasid, MIT licence, runs on the user's computer).
class BlenderSetupCard extends StatelessWidget {
  final bool ready;
  const BlenderSetupCard({super.key, required this.ready});

  static const steps = [
    'Install Blender 3.6 or newer (blender.org) and Node.js 18 or newer (nodejs.org).',
    'Install uv (docs.astral.sh/uv), which runs the Blender tool server.',
    'In Blender: Edit → Preferences → Add-ons → Install, pick addon.py from github.com/ahujasid/blender-mcp, and turn it on.',
    'In Blender\'s 3D view, press N, open the BlenderMCP tab and click "Connect to Claude" (it lets ARO Bridge talk to Blender).',
    'Connect your computer (button above), then on that computer run: node aro-bridge.mjs add blender',
    'Start the bridge and leave it open while you work: node aro-bridge.mjs',
  ];

  @override
  Widget build(BuildContext context) => Card(
        key: const ValueKey('blender-card'),
        margin: const EdgeInsets.only(bottom: 10),
        child: ExpansionTile(
          leading: Icon(Icons.view_in_ar_rounded, color: AppColors.accentText),
          title: const Text('Blender (3D)'),
          subtitle: Text(ready ? 'Ready on your computer' : 'Make 3D scenes and models in Blender on your computer',
              style: TextStyle(color: ready ? AppColors.success : AppColors.textMuted, fontSize: 12)),
          childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
          children: [
            for (final (i, s) in steps.indexed)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('${i + 1}. ', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                  Expanded(child: SelectableText(tr(s), style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
                ]),
              ),
            Text('ARO asks before running anything in Blender. ARO never models people or characters.',
                style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
        ),
      );
}

// ─────────────────────────────────────────────────────────────────────────────
// Connect your computer

Future<void> showConnectComputer(BuildContext context, WidgetRef ref) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: AppColors.surface,
      builder: (_) => ConnectComputerSheet(
        start: () => ref.read(studioClientProvider).pairStart(),
        computers: () => ref.read(studioClientProvider).computers(),
      ),
    );

/// Shows a pairing code and the one command to run, then waits until the computer appears.
class ConnectComputerSheet extends StatefulWidget {
  final Future<BridgePairing> Function() start;
  final Future<List<BridgeComputer>> Function() computers;
  final Duration every;
  const ConnectComputerSheet({super.key, required this.start, required this.computers, this.every = const Duration(seconds: 3)});

  @override
  State<ConnectComputerSheet> createState() => _ConnectComputerSheetState();
}

class _ConnectComputerSheetState extends State<ConnectComputerSheet> {
  BridgePairing? _pairing;
  Set<String> _before = {};
  BridgeComputer? _connected;
  String? _error;
  Timer? _timer;
  bool _windows = false;

  @override
  void initState() {
    super.initState();
    _begin();
  }

  Future<void> _begin() async {
    try {
      _before = (await widget.computers()).map((c) => c.id).toSet();
      final p = await widget.start();
      if (!mounted) return;
      setState(() => _pairing = p);
      _timer = Timer.periodic(widget.every, (_) => _check());
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst(RegExp(r'^\w*Exception: '), ''));
    }
  }

  Future<void> _check() async {
    try {
      final now = await widget.computers();
      final fresh = now.where((c) => !_before.contains(c.id)).toList();
      if (fresh.isNotEmpty && mounted) {
        _timer?.cancel();
        setState(() => _connected = fresh.first);
      }
    } catch (_) {/* try again next tick */}
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = _pairing;
    final command = p == null ? '' : (_windows ? p.windows : p.macLinux);
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
        Text('Connect your computer', style: TextStyle(color: AppColors.textPrimary, fontSize: 19, fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        Text(
          'ARO Bridge is a small program (one file, no installs) that lets ARO use tools on your computer, like Blender. '
          'It only connects out to ARO and only runs the tools you add. Needs Node.js 18 or newer.',
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
        ),
        const SizedBox(height: 16),
        if (_error != null) Text(_error!, style: TextStyle(color: AppColors.error)),
        if (p == null && _error == null) const Center(child: CircularProgressIndicator()),
        if (p != null && _connected == null) ...[
          Center(
            child: SelectableText(p.code, key: const ValueKey('pair-code'),
                style: TextStyle(fontSize: 30, letterSpacing: 4, fontWeight: FontWeight.w800, color: AppColors.textPrimary)),
          ),
          Center(child: Text('Works once, for 10 minutes', style: TextStyle(color: AppColors.textMuted, fontSize: 12))),
          const SizedBox(height: 16),
          SegmentedButton<bool>(
            segments: const [ButtonSegment(value: false, label: Text('Mac or Linux')), ButtonSegment(value: true, label: Text('Windows'))],
            selected: {_windows},
            onSelectionChanged: (v) => setState(() => _windows = v.first),
          ),
          const SizedBox(height: 10),
          Text('On that computer, open a terminal${_windows ? ' (PowerShell)' : ''} and run:', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
          const SizedBox(height: 6),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: AppColors.surfaceSoft, borderRadius: BorderRadius.circular(AppRadii.md)),
            child: SelectableText(command, key: const ValueKey('pair-command'), style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
          ),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton.icon(
              icon: const Icon(Icons.copy_rounded, size: 16),
              label: const Text('Copy'),
              onPressed: () {
                Clipboard.setData(ClipboardData(text: command));
                ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('Copied')));
              },
            ),
          ),
          Row(children: [
            const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
            const SizedBox(width: 10),
            Expanded(child: Text('Waiting for your computer…', style: TextStyle(color: AppColors.textMuted, fontSize: 13))),
          ]),
        ],
        if (_connected != null) ...[
          Icon(Icons.check_circle_rounded, color: AppColors.success, size: 40),
          const SizedBox(height: 8),
          Text('${_connected!.name} is connected.', key: const ValueKey('pair-done'), textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 8),
          Text('Next, on that computer: add Blender with  node aro-bridge.mjs add blender  and start the bridge with  node aro-bridge.mjs',
              textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
          const SizedBox(height: 12),
          FilledButton(onPressed: () => Navigator.of(context).pop(), child: const Text('Done')),
        ],
      ]),
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A workspace session

class WorkspaceScreen extends ConsumerStatefulWidget {
  final WorkspaceSession? session;
  final String? starter;
  const WorkspaceScreen({super.key, this.session, this.starter});

  @override
  ConsumerState<WorkspaceScreen> createState() => _WorkspaceScreenState();
}

class _WorkspaceScreenState extends ConsumerState<WorkspaceScreen> {
  late final _input = TextEditingController(text: widget.starter ?? '');
  final _attachments = ComposerAttachments();
  final _scroll = ScrollController();
  WorkspaceSession? _session;
  late final List<AgentTimelineItem> _timeline = [...?widget.session?.timeline];
  Map<String, dynamic>? _confirm;
  String? _live;
  bool _running = false;
  CancelToken? _cancel;
  DateTime? _started;

  /// Stop was tapped: no next round, even between two of them.
  bool _stopAsked = false;

  /// Messages sent while ARO was working, in order.
  final List<OutgoingMessage> _queue = [];
  // A new task's id until its first state comes back, so a run cut off early is found on the server.
  String? _taskId;
  // The message a dropped run was cut off on, sent again by Continue when no state came back during that run.
  String? _resendMessage;
  List<Map<String, String>> _resendImages = const [];
  bool _resendOnContinue = false;

  @override
  void initState() {
    super.initState();
    _session = widget.session;
    _attachments.watch(_input);
    if (_session?.status == 'awaiting_confirmation' && _session?.stateJson != null) {
      // Ask the server to show the waiting approval again.
      WidgetsBinding.instance.addPostFrameCallback((_) => _run(continueRun: true));
    }
  }

  @override
  void dispose() {
    _cancel?.cancel();
    _input.dispose();
    _attachments.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
      });

  /// Sends what is in the box, or lets it wait its turn while ARO works or waits for an approval.
  void _send() {
    if (_input.text.trim().isEmpty && _attachments.isEmpty) return;
    final out = _attachments.preview(_input.text);
    if (out.text.length > maxWorkspaceMessageChars) {
      _snack('That message is too long (about ${maxWorkspaceMessageChars ~/ 1000}k characters at most). Attach only what matters.');
      return;
    }
    if (_busy || _confirm != null) {
      _input.clear();
      _attachments.clear();
      setState(() => _queue.add(out));
    } else {
      // The box is emptied once the run can start, so a missing key loses nothing.
      _run(outgoing: out);
    }
  }

  /// ARO works, or the next round of a long job is about to start.
  bool get _busy => _running || _live != null;

  void _sendNextWaiting() {
    if (_running || _confirm != null || _queue.isEmpty) return;
    unawaited(_run(outgoing: _queue.first, waited: true));
  }

  Future<void> _run({OutgoingMessage? outgoing, bool continueRun = false, Map<String, dynamic>? confirm, bool auto = false, bool waited = false}) async {
    if (_running) return;
    final message = outgoing?.text;
    final said = outgoing == null ? null : (outgoing.typed.isNotEmpty ? outgoing.typed : (outgoing.summary ?? outgoing.text));
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    // The next round of a long job keeps the timer; anything the user does starts a new one.
    if (!auto) {
      _stopAsked = false;
      _started = DateTime.now();
    }
    final keys = await ref.read(userSettingsRepositoryProvider).getApiKeys(uid);
    final option = ref.read(selectedModelProvider);
    final apiKey = UserApiKeys.requiresKey(option.provider) ? (keys.forProvider(option.provider) ?? '') : '';
    if (UserApiKeys.requiresKey(option.provider) && !keys.hasKeyFor(option.provider)) {
      setState(() => _live = null);
      _snack('No API key for ${option.label}. Add one in API Providers, or pick ARO.');
      return;
    }
    await moveToolServersOnce(ref.read(mcpServersRepositoryProvider), ref.read(toolServersClientProvider), uid);
    final now = DateTime.now();
    var session = _session ?? WorkspaceSession(id: '', ownerId: uid, title: (said ?? 'Workspace').split('\n').first, createdAt: now, updatedAt: now);
    if (outgoing != null) {
      _timeline.add(AgentTimelineItem(kind: 'user', text: said!, detail: outgoing.summary, at: now));
      if (!waited) {
        _input.clear();
        _attachments.clear();
      } else if (_queue.isNotEmpty) {
        _queue.removeAt(0);
      }
    }
    if (_stopAsked) {
      setState(() => _live = null);
      return;
    }
    final cancel = CancelToken();
    setState(() {
      _running = true;
      _confirm = null;
      _live = auto ? 'Carrying on…' : 'Starting…';
      _cancel = cancel;
    });
    _toEnd();
    final tools = <String, int>{};
    var status = 'completed';
    var goesOn = false;
    var stateJson = session.stateJson;
    var gotState = false;
    final resend = _resendOnContinue && continueRun && message == null && confirm == null;
    if (outgoing != null) {
      _resendMessage = message;
      _resendImages = outgoing.imagePayload;
    }
    _resendOnContinue = false;
    final carriedMessage = message != null || resend;
    if (stateJson == null && (!continueRun || _taskId == null)) _taskId = const Uuid().v4();
    try {
      final stream = ref.read(studioClientProvider).run(
            provider: option.provider,
            model: keys.modelFor(option.provider),
            apiKey: apiKey,
            message: resend ? _resendMessage : message,
            continueRun: continueRun,
            confirm: confirm,
            state: stateJson == null ? null : jsonDecode(stateJson) as Map<String, dynamic>,
            sessionId: stateJson == null ? _taskId : null,
            resend: resend,
            images: resend ? _resendImages : (outgoing?.imagePayload ?? const []),
            cancelToken: cancel,
          );
      await for (final e in stream) {
        if (!mounted) return;
        final at = DateTime.now();
        setState(() {
          switch (e.type) {
            case 'status':
              _live = e.text;
            case 'tools':
              final servers = (e.data['servers'] as List? ?? const []).whereType<Map>().toList();
              _live = servers.isEmpty
                  ? 'No tools connected'
                  : 'Tools: ${servers.map((s) => '${s['server']}${s['ok'] == true ? '' : ' (not reachable)'}').join(', ')}';
            case 'text':
              _timeline.add(AgentTimelineItem(kind: 'text', text: e.text, at: at));
            case 'tool':
              tools[e.data['id'] as String? ?? ''] = _timeline.length;
              _timeline.add(AgentTimelineItem(kind: 'tool', text: _toolLabel(e.data), detail: e.data['name'] as String?, input: e.data['input'] as String?, at: at));
            case 'tool_result':
              final i = tools[e.data['id'] as String? ?? ''];
              if (i != null && i < _timeline.length) {
                _timeline[i] = _timeline[i].copyWith(ok: e.data['ok'] == true, output: e.data['output'] as String?);
              }
            case 'image':
              // label: e.g. "Preview" or "Front, right, back and left" for a Cloud Blender build.
              _timeline.add(AgentTimelineItem(
                  kind: 'image', text: 'Picture from ${e.data['tool'] ?? 'a tool'}', detail: e.data['label'] as String?, url: e.data['url'] as String?, at: at));
            case 'model':
              // Cloud Blender saved a GLB to the Library.
              final formats = ['GLB', for (final f in (e.data['files'] as List? ?? const [])) if (f is Map) '${f['label'] ?? f['format']}'];
              _timeline.add(AgentTimelineItem(
                  kind: 'model', text: e.data['title'] as String? ?? '3D model', detail: e.data['asset_id'] as String?, output: formats.join(', '), at: at));
            case 'job':
              // A 3D animation renders in the background (ARO Animation) and lands in the Library as a video.
              _timeline.add(AgentTimelineItem(
                  kind: 'job', text: e.data['title'] as String? ?? '3D animation', detail: e.data['job_id'] as String?, output: '${e.data['minutes'] ?? ''}', at: at));
            case 'connect':
              // check_connection: an account ARO needs isn't connected. The card has the Connect button.
              _timeline.add(connectItem(e.data, at));
            case 'studio':
              // hand_over: work another Studio makes, with the whole request for it.
              final handover = handoverItem(e.data, at);
              if (handover != null) _timeline.add(handover);
            case 'confirm':
              _confirm = e.data;
            case 'error':
              _timeline.add(AgentTimelineItem(kind: 'error', text: e.text, ok: false, at: at));
            case 'open_repo':
              _openRepo = e.data;
              _timeline.add(AgentTimelineItem(kind: 'text', text: e.text, at: at));
            case 'state':
              gotState = true;
              stateJson = jsonEncode(e.data['state']);
            case 'done':
              status = e.data['status'] as String? ?? 'completed';
              goesOn = e.data['auto'] == true;
          }
        });
        _toEnd();
      }
    } catch (e) {
      // A dropped connection isn't a failure of the task: the server saved its progress, so offer Continue.
      final dropped = isDroppedConnection(e);
      status = dropped ? 'paused' : 'error';
      _resendOnContinue = dropped && carriedMessage && !gotState;
      if (mounted) {
        setState(() => _timeline.add(dropped
            ? AgentTimelineItem(kind: 'text', text: droppedConnectionMessage, at: DateTime.now())
            : AgentTimelineItem(kind: 'error', text: e.toString().replaceFirst(RegExp(r'^\w*Exception: '), ''), ok: false, at: DateTime.now())));
      }
    } finally {
      final next = goesOn && status == 'paused' && stateJson != null && !cancel.isCancelled && !_stopAsked;
      final started = _started;
      if (!next && started != null && status == 'completed' && DateTime.now().difference(started).inSeconds >= 5) {
        _timeline.add(AgentTimelineItem(kind: 'worked', text: 'Worked for ${workedTime(DateTime.now().difference(started))}', at: DateTime.now()));
      }
      session = session.copyWith(status: status, stateJson: stateJson, timeline: _timeline, updatedAt: DateTime.now());
      // A new workspace whose only message opened a repository isn't kept in history.
      final open = _openRepo;
      _openRepo = null;
      try {
        if (!(open != null && session.id.isEmpty && stateJson == null)) session = await ref.read(workspaceSessionRepositoryProvider).save(session);
      } catch (_) {/* shown next time; the server keeps a checkpoint too */}
      if (mounted) {
        setState(() {
          _session = session;
          _running = false;
          _live = next ? 'Carrying on…' : null;
        });
        // "Open corebridge ai and fix the login": that repository's chat opens with this conversation.
        if (open != null) {
          final carried = carriedConversation(_timeline.where((t) => t.text != open['text']).toList());
          unawaited(openRepoFromChat(context, open,
              carried: carried, carriedFrom: 'Workspace', waiting: [..._queue]));
        } else if (next) {
          unawaited(_run(continueRun: true, auto: true));
        } else if (status == 'completed' && !_stopAsked && !cancel.isCancelled) {
          // Finished: the first waiting message is next. After a stop, an error or an approval card they keep waiting.
          _sendNextWaiting();
        }
      }
    }
  }

  /// The repository the last run asked to open: opened when the run ends.
  Map<String, dynamic>? _openRepo;

  static String _toolLabel(Map<String, dynamic> d) {
    final name = (d['name'] as String? ?? '').replaceFirst(RegExp(r'^mcp_'), '');
    final server = d['server'] as String?;
    return server == null ? name : '$server · ${name.replaceFirst('${server.toLowerCase()}_', '')}';
  }

  void _snack(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  @override
  Widget build(BuildContext context) {
    final confirm = _confirm;
    return Scaffold(
      appBar: AppBar(titleSpacing: 0, toolbarHeight: 62, title: Align(alignment: Alignment.centerLeft, child: RepoPickerChip(enabled: !_running))),
      body: Column(children: [
        Expanded(
          child: _timeline.isEmpty
              ? ListView(padding: const EdgeInsets.all(20), children: [
                  Text('What should ARO make?', style: Theme.of(context).textTheme.titleLarge),
                  const SizedBox(height: 8),
                  Text('No repository is connected. Pick one at the top to work in your GitHub code, or start here: ARO works with '
                      'your connected tools, such as Blender on your computer and the servers in Connected tools.',
                      style: TextStyle(color: AppColors.textSecondary)),
                  const SizedBox(height: 12),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final idea in workspaceIdeas) ActionChip(label: Text(idea, style: const TextStyle(fontSize: 12)), onPressed: () => _input.text = idea),
                  ]),
                ])
              : ListView.builder(
                  controller: _scroll,
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                  itemCount: _timeline.length,
                  itemBuilder: (_, i) => WorkspaceTimelineTile(item: _timeline[i], running: _running),
                ),
        ),
        if (_live != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: Row(children: [
              Expanded(child: LiveWorkLine(text: _live!, startedAt: _started)),
              TextButton(
                onPressed: () {
                  _stopAsked = true;
                  _cancel?.cancel();
                },
                child: const Text('Stop'),
              ),
            ]),
          ),
        if (!_running && _live == null && _session?.status == 'paused')
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: OutlinedButton.icon(
              onPressed: () => _run(continueRun: true),
              icon: const Icon(Icons.play_arrow_rounded),
              label: const Text('Continue'),
            ),
          ),
        if (confirm != null && !_running)
          WorkspaceConfirmCard(
            confirm: confirm,
            onAnswer: (approve, always) => _run(continueRun: true, confirm: {'id': confirm['id'], 'approve': approve, 'always': always}),
          ),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            // The model picker sits above the input: next to the repo picker it didn't fit a phone's top bar.
            const SingleChildScrollView(scrollDirection: Axis.horizontal, child: ModelPickerChip(showChatMode: false)),
            const SizedBox(height: 6),
            MessageQueueView(
              messages: [for (final m in _queue) m.typed.isNotEmpty ? m.typed : (m.summary ?? 'Attachment')],
              onRemove: (i) => setState(() => _queue.removeAt(i)),
              onSendNext: _busy || confirm != null ? null : _sendNextWaiting,
            ),
            ComposerAttachmentsView(attachments: _attachments),
            Row(children: [
              IconButton(
                key: const ValueKey('workspace-attach'),
                icon: Icon(Icons.add_circle_outline_rounded, color: AppColors.textSecondary),
                tooltip: tr('Attach files or pictures'),
                visualDensity: VisualDensity.compact,
                onPressed: () => _attachments.showMenu(context),
              ),
              Expanded(
                child: TextField(
                  key: const ValueKey('workspace-input'),
                  controller: _input,
                  minLines: 1,
                  maxLines: 5,
                  decoration: InputDecoration(
                      hintText: _busy
                          ? 'Send more, ARO takes it next…'
                          : confirm != null
                              ? 'Answer the approval first, or send what is next…'
                              : 'Describe what to make…'),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filled(
                key: const ValueKey('workspace-send'),
                icon: const Icon(Icons.arrow_upward_rounded),
                tooltip: tr(_busy || confirm != null ? 'Send when ARO finishes' : 'Send'),
                onPressed: _send,
              ),
            ]),
            ]),
          ),
        ),
      ]),
    );
  }
}

/// Asks before a tool that changes something runs: allow once, allow this server for the session, or decline.
class WorkspaceConfirmCard extends StatelessWidget {
  final Map<String, dynamic> confirm;
  final void Function(bool approve, bool always) onAnswer;
  const WorkspaceConfirmCard({super.key, required this.confirm, required this.onAnswer});

  @override
  Widget build(BuildContext context) {
    final server = confirm['server'] as String? ?? 'A tool';
    final details = (confirm['details'] as List? ?? const []).join('\n');
    return Container(
      key: const ValueKey('workspace-confirm'),
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 4),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: AppColors.warning.withValues(alpha: 0.6)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
        Text('Allow $server to run ${confirm['tool']}?', style: const TextStyle(fontWeight: FontWeight.w700)),
        if (details.isNotEmpty) ...[
          const SizedBox(height: 6),
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 160),
            child: SingleChildScrollView(child: SelectableText(details, style: const TextStyle(fontFamily: 'monospace', fontSize: 11))),
          ),
        ],
        const SizedBox(height: 8),
        Wrap(alignment: WrapAlignment.end, spacing: 8, children: [
          TextButton(key: const ValueKey('confirm-decline'), onPressed: () => onAnswer(false, false), child: const Text('Decline')),
          OutlinedButton(key: const ValueKey('confirm-always'), onPressed: () => onAnswer(true, true), child: Text('Allow $server this session')),
          FilledButton(key: const ValueKey('confirm-once'), onPressed: () => onAnswer(true, false), child: const Text('Allow once')),
        ]),
      ]),
    );
  }
}

/// An icon for a Workspace tool from its name (Blender, files, commands, web, pictures…).
IconData workspaceToolIcon(String? name) {
  final n = (name ?? '').toLowerCase();
  if (n.startsWith('cloud_blender') || n.contains('blender') || n.contains('model') || n.contains('mesh')) return Icons.view_in_ar_rounded;
  if (n.contains('search') || n.contains('find') || n.contains('grep')) return Icons.search_rounded;
  if (n.contains('screenshot') || n.contains('render') || n.contains('image') || n.contains('photo')) return Icons.image_outlined;
  if (n.contains('web') || n.contains('browse') || n.contains('fetch') || n.contains('url') || n.contains('http')) return Icons.public_rounded;
  if (n.contains('write') || n.contains('edit') || n.contains('create') || n.contains('save') || n.contains('update')) return Icons.edit_outlined;
  if (n.contains('delete') || n.contains('remove')) return Icons.delete_outline_rounded;
  if (n.contains('read') || n.contains('get') || n.contains('list') || n.contains('open')) return Icons.description_outlined;
  if (n.contains('run') || n.contains('exec') || n.contains('shell') || n.contains('command') || n.contains('python') || n.contains('script')) {
    return Icons.terminal_rounded;
  }
  return Icons.extension_outlined;
}

class WorkspaceTimelineTile extends StatelessWidget {
  final AgentTimelineItem item;

  /// The task is running: a tool step without a result yet shows a spinner.
  final bool running;
  const WorkspaceTimelineTile({super.key, required this.item, this.running = false});

  @override
  Widget build(BuildContext context) {
    switch (item.kind) {
      case 'user':
        return Align(
          alignment: Alignment.centerRight,
          child: Container(
            margin: const EdgeInsets.only(bottom: 10, left: 40),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: AppColors.accent.withValues(alpha: 0.18), borderRadius: BorderRadius.circular(AppRadii.md)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.end, mainAxisSize: MainAxisSize.min, children: [
              PlainText(item.text),
              if (item.detail != null && item.detail != item.text) ...[
                const SizedBox(height: 4),
                Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.attach_file_rounded, size: 14, color: AppColors.textSecondary),
                  const SizedBox(width: 4),
                  Flexible(child: Text(item.detail!, style: TextStyle(color: AppColors.textSecondary, fontSize: 12))),
                ]),
              ],
            ]),
          ),
        );
      case 'worked':
        return Padding(padding: const EdgeInsets.only(bottom: 10), child: Text(item.text, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)));
      case 'text':
        return Padding(padding: const EdgeInsets.only(bottom: 10), child: Directionality(textDirection: directionOf(item.text), child: MarkdownBody(data: item.text, selectable: true)));
      case 'image':
        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadii.md),
                child: item.url == null
                    ? const SizedBox.shrink()
                    : Image.network(item.url!, fit: BoxFit.contain, errorBuilder: (_, __, ___) => Text('(The picture link has expired.)', style: TextStyle(color: AppColors.textMuted))),
              ),
              if (item.detail != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(item.detail!, style: TextStyle(color: AppColors.textMuted, fontSize: 12))),
            ],
          ),
        );
      case 'error':
        return Padding(padding: const EdgeInsets.only(bottom: 10), child: Text(item.text, style: TextStyle(color: AppColors.error)));
      case 'model':
        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Material(
            color: AppColors.surface,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md), side: BorderSide(color: AppColors.border)),
            child: ListTile(
              leading: Icon(Icons.view_in_ar_rounded, color: AppColors.accent),
              title: Text(item.text),
              subtitle: Text('Saved to your Library (${item.output ?? 'GLB'})', style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
              trailing: TextButton(onPressed: () => context.push('/library'), child: const Text('Open Library')),
            ),
          ),
        );
      case 'job':
        final minutes = int.tryParse(item.output ?? '');
        return Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Material(
            color: AppColors.surface,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md), side: BorderSide(color: AppColors.border)),
            child: ListTile(
              leading: Icon(Icons.movie_creation_outlined, color: AppColors.accent),
              title: Text(item.text),
              subtitle: Text(
                  'Rendering in the background${minutes != null ? ' (about $minutes min)' : ''}. The video will be in your Library; you can leave the app.',
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
              trailing: TextButton(onPressed: () => context.push('/library'), child: const Text('Open Library')),
            ),
          ),
        );
      case 'connect':
        return ConnectCard(item: item);
      case 'studio':
        return HandoverCard(item: item);
      case 'tool':
        return Container(
          margin: const EdgeInsets.only(bottom: 8),
          decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.border)),
          child: ExpansionTile(
            dense: true,
            leading: item.output == null && running
                ? SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 1.8, color: AppColors.accentText))
                : Icon(item.output != null && !item.ok ? Icons.error_outline_rounded : workspaceToolIcon(item.detail),
                    size: 18, color: item.output != null && !item.ok ? AppColors.error : AppColors.textMuted),
            title: Text(item.text, style: const TextStyle(fontSize: 13)),
            childrenPadding: const EdgeInsets.fromLTRB(14, 0, 14, 10),
            expandedCrossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (item.input != null && item.input!.isNotEmpty) SelectableText(item.input!, style: const TextStyle(fontFamily: 'monospace', fontSize: 11)),
              if (item.output != null) ...[
                const SizedBox(height: 6),
                SelectableText(item.output!, style: TextStyle(fontFamily: 'monospace', fontSize: 11, color: AppColors.textSecondary)),
              ],
            ],
          ),
        );
      default:
        return Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(item.text, style: TextStyle(color: AppColors.textMuted, fontSize: 12)));
    }
  }
}
