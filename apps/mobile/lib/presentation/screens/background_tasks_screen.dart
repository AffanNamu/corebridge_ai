import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../data/remote/github/github_api.dart';
import '../../domain/entities/aro_background_task.dart';
import '../../domain/entities/github_repo.dart';
import 'aro_github_screen.dart' show aroWorkflowYaml;

/// Background tasks: ARO Code tasks that run on the repository's own GitHub runner (the @aro action),
/// several at once, each on its own branch, while the app is closed. Each task is a GitHub issue.
class BackgroundTasksScreen extends ConsumerStatefulWidget {
  final GitHubRepo repo;

  /// For tests: the GitHub token and login (default: the user's saved GitHub connection).
  final String? token;
  final String? login;

  const BackgroundTasksScreen({super.key, required this.repo, this.token, this.login});

  @override
  ConsumerState<BackgroundTasksScreen> createState() => _BackgroundTasksScreenState();
}

class _BackgroundTasksScreenState extends ConsumerState<BackgroundTasksScreen> {
  static const workflowPath = '.github/workflows/aro.yml';
  static const maxActive = 5;

  String? _token;
  String? _login;
  bool? _hasWorkflow;
  List<AroBackgroundTask>? _tasks;
  String? _error;
  bool _sending = false;
  Timer? _poll;
  final _task = TextEditingController();

  GitHubApi get _gh => ref.read(gitHubApiProvider);
  String get _owner => widget.repo.owner;
  String get _name => widget.repo.name;

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void dispose() {
    _poll?.cancel();
    _task.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    try {
      var token = widget.token;
      var login = widget.login;
      if (token == null) {
        final uid = ref.read(firebaseServiceProvider).currentUserId;
        final keys = uid == null ? null : await ref.read(userSettingsRepositoryProvider).getApiKeys(uid);
        token = keys?.github;
        login = keys?.githubLogin;
      }
      if (token == null || token.isEmpty) return setState(() => _error = 'Connect GitHub first: Code → Connect GitHub.');
      login ??= await _gh.viewerLogin(token);
      _token = token;
      _login = login;
      final has = await _gh.fileExists(token, _owner, _name, workflowPath);
      if (!mounted) return;
      setState(() => _hasWorkflow = has);
      await _refresh();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _refresh() async {
    if (_token == null) return;
    try {
      final issues = (await _gh.listIssues(_token!, _owner, _name, creator: _login!))
          .where((i) => (i['title'] as String? ?? '').startsWith(AroBackgroundTask.titlePrefix))
          .take(15)
          .toList();
      final tasks = await Future.wait(issues.map((i) async {
        final comments = await _gh.issueComments(_token!, _owner, _name, i['number'] as int).catchError((_) => <Map<String, dynamic>>[]);
        return AroBackgroundTask.fromIssue(i, comments);
      }));
      if (!mounted) return;
      setState(() => (_tasks = tasks.whereType<AroBackgroundTask>().toList(), _error = null));
      _poll?.cancel();
      // While something is running, check again every 20 seconds.
      if (_tasks!.any((t) => t.isActive)) _poll = Timer(const Duration(seconds: 20), _refresh);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  int get _active => _tasks?.where((t) => t.isActive).length ?? 0;

  Future<void> _run() async {
    final text = _task.text.trim();
    if (text.isEmpty || _token == null) return;
    setState(() => _sending = true);
    try {
      final issue = AroBackgroundTask.issueFor(text);
      await _gh.createIssue(_token!, _owner, _name, title: issue.title, body: issue.body);
      _task.clear();
      _snack('Started. GitHub runs it in the background; you can close the app.');
      await _refresh();
    } on GitHubApiException catch (e) {
      _snack(e.statusCode == 403 || e.statusCode == 404
          ? 'Your GitHub token can\'t open issues here. Give it "Issues: Read and write" (Code → Connect GitHub).'
          : "Couldn't start it: ${e.message}");
    } catch (e) {
      _snack("Couldn't start it: $e");
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _reply(AroBackgroundTask t, String answer) async {
    if (answer.trim().isEmpty) return;
    try {
      await _gh.addComment(_token!, _owner, _name, t.number, '@aro ${answer.trim()}');
      _snack('Sent. ARO carries on in the background.');
      await _refresh();
    } catch (e) {
      _snack("Couldn't send it: $e");
    }
  }

  Future<void> _addWorkflow() async {
    try {
      await _gh.createFile(_token!, _owner, _name, workflowPath, aroWorkflowYaml, 'Add ARO workflow (@aro in issues and pull requests)');
      setState(() => _hasWorkflow = true);
      _snack('Workflow added. Now save your ARO API key as the ARO_API_KEY secret.');
    } on GitHubApiException catch (e) {
      _snack(e.statusCode == 403 || e.statusCode == 404
          ? 'Your GitHub token can\'t add workflow files. Give it "Workflows: Read and write", or add the file yourself.'
          : "Couldn't add it: ${e.message}");
    }
  }

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _open(String url) => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);

  @override
  Widget build(BuildContext context) {
    final tasks = _tasks;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Background tasks'),
        actions: [IconButton(tooltip: 'Refresh', onPressed: _refresh, icon: const Icon(Icons.refresh_rounded))],
      ),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: [
            Text('$_owner/$_name', style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            const Text(
              'Tasks here run on your repository\'s own GitHub runner, several at once, each on its own branch. '
              'They keep going when the app is closed and come back as pull requests.',
              style: TextStyle(color: AppColors.textSecondary, height: 1.4),
            ),
            const SizedBox(height: 12),
            if (_error != null) Text(_error!, style: const TextStyle(color: AppColors.warning)),
            if (_hasWorkflow == false) _setupCard(),
            if (_hasWorkflow == true) _composer(),
            const SizedBox(height: 16),
            if (tasks == null && _error == null)
              const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
            else if (tasks != null && tasks.isEmpty)
              const Padding(padding: EdgeInsets.symmetric(vertical: 16), child: Text('No background tasks yet.', style: TextStyle(color: AppColors.textMuted)))
            else if (tasks != null)
              for (final t in tasks) _TaskCard(task: t, repo: widget.repo, onReply: (a) => _reply(t, a), onOpen: _open),
          ],
        ),
      ),
    );
  }

  Widget _setupCard() => Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.warning.withValues(alpha: 0.5))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Set up ARO on GitHub for this repository', style: TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 6),
          const Text(
            'It needs the ARO workflow file and your ARO API key saved as the ARO_API_KEY secret. '
            'ARO can add the workflow for you; the secret you add on GitHub yourself.',
            style: TextStyle(color: AppColors.textSecondary, height: 1.4),
          ),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 8, children: [
            FilledButton.icon(onPressed: _addWorkflow, icon: const Icon(Icons.add_rounded), label: const Text('Add the workflow for me')),
            OutlinedButton(onPressed: () => context.push('/aro-github'), child: const Text('API key and steps')),
          ]),
        ]),
      );

  Widget _composer() {
    final full = _active >= maxActive;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      TextField(
        controller: _task,
        minLines: 2,
        maxLines: 6,
        decoration: const InputDecoration(hintText: 'Describe a task, e.g. "Add a dark mode toggle to the settings page"', border: OutlineInputBorder()),
      ),
      const SizedBox(height: 8),
      Row(children: [
        FilledButton.icon(
          onPressed: _sending || full ? null : _run,
          icon: const Icon(Icons.rocket_launch_outlined),
          label: Text(_sending ? 'Starting…' : 'Run in background'),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Text(
            full ? 'You have $maxActive tasks running. Wait for one to finish.' : '$_active of $maxActive running',
            style: const TextStyle(color: AppColors.textMuted, fontSize: 13),
          ),
        ),
      ]),
      const SizedBox(height: 4),
      const Text('Tasks that change the same files may conflict; ARO says so in its pull request.',
          style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
    ]);
  }
}

class _TaskCard extends StatefulWidget {
  final AroBackgroundTask task;
  final GitHubRepo repo;
  final ValueChanged<String> onReply;
  final Future<void> Function(String url) onOpen;
  const _TaskCard({required this.task, required this.repo, required this.onReply, required this.onOpen});

  @override
  State<_TaskCard> createState() => _TaskCardState();
}

class _TaskCardState extends State<_TaskCard> {
  final _answer = TextEditingController();

  @override
  void dispose() {
    _answer.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = widget.task;
    final color = switch (t.state) {
      BackgroundTaskState.done => AppColors.success,
      BackgroundTaskState.question || BackgroundTaskState.paused => AppColors.accentViolet,
      BackgroundTaskState.stopped || BackgroundTaskState.stalled => AppColors.warning,
      _ => AppColors.accentBlue,
    };
    return Card(
      color: AppColors.surface,
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            if (t.isActive) const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)) else Icon(Icons.circle, size: 10, color: color),
            const SizedBox(width: 8),
            Text(t.label, style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 13)),
            const Spacer(),
            Text('#${t.number} · ${DateFormat.MMMd().add_jm().format(t.createdAt)}', style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ]),
          const SizedBox(height: 6),
          Text(t.title, style: const TextStyle(fontWeight: FontWeight.w600)),
          if (t.summary != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(t.summary!, style: const TextStyle(color: AppColors.textSecondary))),
          if (t.state == BackgroundTaskState.stalled)
            const Padding(
              padding: EdgeInsets.only(top: 4),
              child: Text('GitHub hasn\'t started it. Check that the ARO_API_KEY secret is saved and Actions are on for this repository.',
                  style: TextStyle(color: AppColors.textSecondary)),
            ),
          if (t.state == BackgroundTaskState.question) ...[
            if (t.question != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(t.question!, style: const TextStyle(fontWeight: FontWeight.w600))),
            const SizedBox(height: 6),
            Wrap(spacing: 6, runSpacing: 6, children: [for (final o in t.options) ActionChip(label: Text(o), onPressed: () => widget.onReply(o))]),
            const SizedBox(height: 6),
            Row(children: [
              Expanded(child: TextField(controller: _answer, decoration: const InputDecoration(hintText: 'Or write your answer', isDense: true))),
              IconButton(tooltip: 'Send', icon: const Icon(Icons.send_rounded), onPressed: () => widget.onReply(_answer.text)),
            ]),
          ],
          if (t.state == BackgroundTaskState.paused)
            Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: () => widget.onReply('continue'), child: const Text('Let ARO continue'))),
          const SizedBox(height: 4),
          Wrap(spacing: 8, children: [
            if (t.pullRequest != null)
              FilledButton.tonalIcon(
                onPressed: () => widget.onOpen('https://github.com/${widget.repo.owner}/${widget.repo.name}/pull/${t.pullRequest}'),
                icon: const Icon(Icons.merge_type_rounded, size: 18),
                label: Text('Pull request #${t.pullRequest}'),
              ),
            TextButton(onPressed: () => widget.onOpen(t.url), child: const Text('Open on GitHub')),
          ]),
        ]),
      ),
    );
  }
}
