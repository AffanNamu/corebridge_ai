import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/network/jobs_client.dart' show newRequestId;
import '../../core/theme/app_theme.dart';
import '../../data/remote/github/github_api.dart';
import '../../domain/entities/aro_background_task.dart';
import '../../domain/entities/aro_connection.dart';
import '../../domain/entities/github_repo.dart';
import '../widgets/server_build_card.dart';
import 'aro_github_screen.dart' show aroWorkflowYaml;

/// Where background work runs.
enum RunPlace { server, runner }

/// Background work on a repository, while the app is closed:
/// - on ARO's servers (docs/ARO_CODE_BACKGROUND.md): nothing to set up; ARO keeps a copy of the GitHub key encrypted for the
///   build and works through its plan, stopping to ask when it needs you;
/// - on the repository's own GitHub runner (the @aro action), several at once; each task is a GitHub issue.
class BackgroundTasksScreen extends ConsumerStatefulWidget {
  final GitHubRepo repo;

  /// For tests: the GitHub connection id and login (default: the user's GitHub connection).
  final String? connectionId;
  final String? login;
  final RunPlace initialPlace;

  /// Start a new project from scratch (a repository ARO just created): README.md and PLAN.md first.
  final bool newProject;

  const BackgroundTasksScreen(
      {super.key, required this.repo, this.connectionId, this.login, this.initialPlace = RunPlace.server, this.newProject = false});

  @override
  ConsumerState<BackgroundTasksScreen> createState() => _BackgroundTasksScreenState();
}

class _BackgroundTasksScreenState extends ConsumerState<BackgroundTasksScreen> {
  static const workflowPath = '.github/workflows/aro.yml';
  static const maxActive = 5;

  /// The user's GitHub connection id (aro-connect).
  String? _token;
  String? _login;
  bool? _hasWorkflow;

  /// Connected with one tap (ARO's GitHub App): GitHub tells ARO about @aro directly, so no workflow file or API key.
  bool _viaApp = false;
  List<AroBackgroundTask>? _tasks;
  String? _error;
  bool _sending = false;
  Timer? _poll;
  final _task = TextEditingController();

  late RunPlace _place = widget.repo.isGitHub ? widget.initialPlace : RunPlace.server;
  List<ServerBuild>? _builds;
  Timer? _buildPoll;
  late bool _fromScratch = widget.newProject;
  bool _runnerLoaded = false;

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
    _buildPoll?.cancel();
    _task.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    try {
      var token = widget.connectionId;
      var login = widget.login;
      if (token == null) {
        final uid = ref.read(firebaseServiceProvider).currentUserId;
        final github = uid == null ? null : await ref.read(connectClientProvider).forRepo(uid, ref.read(userSettingsRepositoryProvider), widget.repo);
        token = github?.id;
        login = github?.login;
      }
      if (token == null || token.isEmpty) return setState(() => _error = 'Connect ${widget.repo.platform} first: Settings → Connections.');
      final conn = (await ref.read(connectClientProvider).list(kind: 'source').catchError((_) => const <AroConnection>[]))
          .where((c) => c.id == token)
          .firstOrNull;
      _viaApp = conn?.isApp == true;
      _token = token;
      _login = login;
      if (_place == RunPlace.server) {
        await _refreshBuilds();
      } else {
        await _loadRunner();
      }
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _loadRunner() async {
    if (_runnerLoaded || _token == null) return;
    _runnerLoaded = true;
    try {
      _login ??= await _gh.viewerLogin(_token!);
      final has = await _gh.fileExists(_token!, _owner, _name, workflowPath);
      if (!mounted) return;
      setState(() => _hasWorkflow = has);
      await _refresh();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  // ---------------------------------------------------------------- on ARO's servers

  Future<void> _refreshBuilds() async {
    try {
      final jobs = await ref.read(jobsClientProvider).listJobs(engine: 'code.project', limit: 30);
      final mine = jobs.map(ServerBuild.fromJob).where((b) => b.repo.toLowerCase() == '$_owner/$_name'.toLowerCase()).toList();
      if (!mounted) return;
      setState(() => (_builds = mine, _error = null));
      _buildPoll?.cancel();
      // While a build is working, check every 10 seconds (checking also moves it along on the server).
      if (mine.any((b) => b.isActive)) _buildPoll = Timer(const Duration(seconds: 10), _refreshBuilds);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  /// One id per build request: a retry of the same text (after a lost connection) reuses it, so only one build starts.
  ({String text, String id})? _request;

  /// The build that is working on this repository now: a new idea joins it instead of starting a second one.
  ServerBuild? get _running => _builds?.where((b) => b.isActive || b.isWaiting).firstOrNull;

  /// US dollars of model use after which a build stops and asks.
  static const _limits = [0.5, 1.0, 3.0, 10.0];
  double _limit = 1;

  Future<bool> _tellBuild(ServerBuild b, String text) async {
    try {
      await ref.read(jobsClientProvider).noteJob(b.job.id, text);
      _snack(b.isWaiting ? 'Sent. ARO reads it after you answer its question.' : 'Sent. ARO reads it within about two minutes.');
      return true;
    } catch (e) {
      _snack("Couldn't send it: ${'$e'.replaceFirst('HttpException: ', '')}");
      return false;
    }
  }

  Future<void> _pauseBuild(ServerBuild b) async {
    try {
      await ref.read(jobsClientProvider).pauseJob(b.job.id);
      _snack('It pauses as soon as its current step is saved.');
    } catch (e) {
      _snack("Couldn't pause it: ${'$e'.replaceFirst('HttpException: ', '')}");
    }
  }

  Future<void> _acceptBuild(ServerBuild b) async {
    try {
      await ref.read(jobsClientProvider).acceptJob(b.job.id);
      await _refreshBuilds();
    } catch (e) {
      _snack("Couldn't save it: ${'$e'.replaceFirst('HttpException: ', '')}");
    }
  }

  Future<void> _startPressed() async {
    final text = _task.text.trim();
    if (text.isEmpty) return;
    final running = _running;
    if (running == null) {
      await _startBuild();
      return;
    }
    setState(() => _sending = true);
    if (await _tellBuild(running, text)) _task.clear();
    if (mounted) setState(() => _sending = false);
  }

  /// Starts a build. A change to a finished one ([from]) goes on from its branch.
  Future<bool> _startBuild({String? change, ServerBuild? from}) async {
    final text = (change ?? _task.text).trim();
    if (text.isEmpty || _token == null) return false;
    final request = _request?.text == text ? _request! : (text: text, id: newRequestId());
    _request = request;
    setState(() => _sending = true);
    try {
      await ref.read(jobsClientProvider).submitBuild(
            owner: _owner,
            name: _name,
            message: text,
            connectionId: _token!,
            newProject: _fromScratch && from == null,
            baseBranch: from?.branch ?? widget.repo.defaultBranch,
            requestId: request.id,
            budgetUsd: _limit,
          );
      _request = null;
      if (change == null) _task.clear();
      _snack('Started. ARO works on it on its servers; you can close the app.');
      await _refreshBuilds();
      return true;
    } catch (e) {
      _snack("Couldn't start it: ${'$e'.replaceFirst('HttpException: ', '')}");
      return false;
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _replyBuild(ServerBuild b, Map<String, dynamic> reply) async {
    try {
      await ref.read(jobsClientProvider).replyJob(b.job.id, reply);
      _snack('Sent. ARO carries on.');
      await _refreshBuilds();
    } catch (e) {
      _snack("Couldn't send it: ${'$e'.replaceFirst('HttpException: ', '')}");
    }
  }

  Future<void> _stopBuild(ServerBuild b) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Stop this build?'),
        content: const Text('ARO stops working on it. Commits it already pushed stay on GitHub.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep going')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Stop')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(jobsClientProvider).cancelJob(b.job.id);
      await _refreshBuilds();
    } catch (e) {
      _snack("Couldn't stop it: $e");
    }
  }

  void _switchPlace(RunPlace place) {
    setState(() => _place = place);
    if (place == RunPlace.runner) {
      _loadRunner();
    } else if (_builds == null) {
      _refreshBuilds();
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
        actions: [
          IconButton(tooltip: tr('Refresh'), onPressed: _place == RunPlace.server ? _refreshBuilds : _refresh, icon: const Icon(Icons.refresh_rounded)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _place == RunPlace.server ? _refreshBuilds : _refresh,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: [
            Text('$_owner/$_name', style: const TextStyle(fontWeight: FontWeight.w600)),
            const SizedBox(height: 8),
            // The repository's own runner (@aro issues) is a GitHub Actions workflow; other hosts build on ARO's servers.
            if (widget.repo.isGitHub) ...[
              SegmentedButton<RunPlace>(
                segments: const [
                  ButtonSegment(value: RunPlace.server, label: Text("ARO's servers"), icon: Icon(Icons.cloud_outlined)),
                  ButtonSegment(value: RunPlace.runner, label: Text('GitHub runner'), icon: Icon(Icons.play_circle_outline_rounded)),
                ],
                selected: {_place},
                onSelectionChanged: (s) => _switchPlace(s.first),
              ),
              const SizedBox(height: 8),
            ],
            if (_place == RunPlace.server) ..._serverSection() else ..._runnerSection(tasks),
          ],
        ),
      ),
    );
  }

  List<Widget> _serverSection() {
    final builds = _builds;
    final running = _running != null;
    return [
      Text(
        'ARO works through its plan on its servers and pushes commits to a branch. Nothing to set up. It stops and asks '
        'when it needs a decision, and tells you plainly what it finished and what it didn\'t. Model use counts against your plan.',
        style: TextStyle(color: AppColors.textSecondary, height: 1.4),
      ),
      const SizedBox(height: 12),
      if (_error != null) Text(_error!, style: TextStyle(color: AppColors.warning)),
      TextField(
        key: const ValueKey('build-task'),
        controller: _task,
        minLines: 2,
        maxLines: 8,
        decoration: InputDecoration(
          hintText: _fromScratch
              ? 'Describe what to build: features, who it\'s for, any tech you want…'
              : 'Describe the work, e.g. "Add sign-in with email and a profile page"',
          border: const OutlineInputBorder(),
        ),
      ),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        value: _fromScratch,
        onChanged: (v) => setState(() => _fromScratch = v),
        title: const Text('New project'),
        subtitle: const Text('ARO writes README.md and PLAN.md first, then builds phase by phase.'),
      ),
      Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        FilledButton.icon(
          key: const ValueKey('build-start'),
          onPressed: _sending || _token == null ? null : _startPressed,
          icon: Icon(running ? Icons.add_comment_outlined : Icons.rocket_launch_outlined),
          label: Text(running ? (_sending ? 'Sending…' : 'Add to the running build') : (_sending ? 'Starting…' : 'Build in background')),
        ),
        if (!running)
          Row(mainAxisSize: MainAxisSize.min, children: [
            Text('Ask me at', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
            const SizedBox(width: 8),
            DropdownButton<double>(
              key: const ValueKey('build-limit'),
              value: _limit,
              underline: const SizedBox.shrink(),
              items: [for (final l in _limits) DropdownMenuItem(value: l, child: PlainText('\$${l.toStringAsFixed(2)}'))],
              onChanged: (v) => setState(() => _limit = v ?? _limit),
            ),
          ]),
      ]),
      const SizedBox(height: 16),
      if (builds == null && _error == null)
        const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
      else if (builds != null && builds.isEmpty)
        Padding(
            padding: const EdgeInsets.symmetric(vertical: 16), child: Text('No background builds yet.', style: TextStyle(color: AppColors.textMuted)))
      else if (builds != null)
        for (final b in builds)
          ServerBuildCard(
              build: b,
              onReply: (r) => _replyBuild(b, r),
              onCancel: () => _stopBuild(b),
              onOpen: _open,
              onTell: (text) => _tellBuild(b, text),
              onPause: () => _pauseBuild(b),
              onAccept: () => _acceptBuild(b),
              onChange: (text) => _startBuild(change: text, from: b),
              onActivity: () async => [for (final e in await ref.read(jobsClientProvider).audit(jobId: b.job.id)) BuildActivity.fromMap(e)]),
    ];
  }

  List<Widget> _runnerSection(List<AroBackgroundTask>? tasks) => [
        Text(
          'Tasks here run on your repository\'s own GitHub runner, several at once, each on its own branch. '
          'They keep going when the app is closed and come back as pull requests.',
          style: TextStyle(color: AppColors.textSecondary, height: 1.4),
        ),
        const SizedBox(height: 12),
        if (_error != null) Text(_error!, style: TextStyle(color: AppColors.warning)),
        if (_hasWorkflow == false && !_viaApp) _setupCard(),
        if (_hasWorkflow == true || (_viaApp && _hasWorkflow != null)) _composer(),
        const SizedBox(height: 16),
        if (tasks == null && _error == null)
          const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
        else if (tasks != null && tasks.isEmpty)
          Padding(
              padding: const EdgeInsets.symmetric(vertical: 16),
              child: Text('No background tasks yet.', style: TextStyle(color: AppColors.textMuted)))
        else if (tasks != null)
          for (final t in tasks) _TaskCard(task: t, repo: widget.repo, onReply: (a) => _reply(t, a), onOpen: _open),
      ];

  Widget _setupCard() => Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.md),
            border: Border.all(color: AppColors.warning.withValues(alpha: 0.5))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Set up ARO on GitHub for this repository', style: TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 6),
          Text(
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
        decoration:
            const InputDecoration(hintText: 'Describe a task, e.g. "Add a dark mode toggle to the settings page"', border: OutlineInputBorder()),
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
            style: TextStyle(color: AppColors.textMuted, fontSize: 13),
          ),
        ),
      ]),
      const SizedBox(height: 4),
      Text('Tasks that change the same files may conflict; ARO says so in its pull request.',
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
      BackgroundTaskState.question || BackgroundTaskState.paused => AppColors.accentText,
      BackgroundTaskState.stopped || BackgroundTaskState.stalled => AppColors.warning,
      _ => AppColors.accentText,
    };
    return Card(
      color: AppColors.surface,
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            if (t.isActive)
              const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
            else
              Icon(Icons.circle, size: 10, color: color),
            const SizedBox(width: 8),
            Text(t.label, style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 13)),
            const Spacer(),
            Text('#${t.number} · ${DateFormat.MMMd().add_jm().format(t.createdAt)}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ]),
          const SizedBox(height: 6),
          PlainText(t.title, style: const TextStyle(fontWeight: FontWeight.w600)),
          if (t.summary != null)
            Padding(padding: const EdgeInsets.only(top: 4), child: PlainText(t.summary!, style: TextStyle(color: AppColors.textSecondary))),
          if (t.state == BackgroundTaskState.stalled)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                  'GitHub hasn\'t started it. Check that ARO\'s GitHub App can use this repository (Connections → Choose repositories), '
                  'or, with the workflow file, that the ARO_API_KEY secret is saved and Actions are on.',
                  style: TextStyle(color: AppColors.textSecondary)),
            ),
          if (t.state == BackgroundTaskState.question) ...[
            if (t.question != null)
              Padding(padding: const EdgeInsets.only(top: 8), child: Text(t.question!, style: const TextStyle(fontWeight: FontWeight.w600))),
            const SizedBox(height: 6),
            Wrap(spacing: 6, runSpacing: 6, children: [for (final o in t.options) ActionChip(label: Text(o), onPressed: () => widget.onReply(o))]),
            const SizedBox(height: 6),
            Row(children: [
              Expanded(child: TextField(controller: _answer, decoration: const InputDecoration(hintText: 'Or write your answer', isDense: true))),
              IconButton(tooltip: tr('Send'), icon: const Icon(Icons.send_rounded), onPressed: () => widget.onReply(_answer.text)),
            ]),
          ],
          if (t.state == BackgroundTaskState.paused)
            Align(
                alignment: Alignment.centerLeft,
                child: TextButton(onPressed: () => widget.onReply('continue'), child: const Text('Let ARO continue'))),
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
