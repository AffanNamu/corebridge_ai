import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import 'package:uuid/uuid.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/network/agent_client.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/agent_story.dart';
import '../../core/utils/cancel_token.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/entities/aro_connection.dart';
import '../../domain/entities/github_repo.dart';
import '../../core/network/tool_servers_client.dart';
import '../../domain/entities/user_api_keys.dart';
import '../widgets/composer_attachments.dart';
import '../widgets/connect_card.dart';
import '../widgets/handover_card.dart';
import '../widgets/live_work.dart';
import '../widgets/model_picker_chip.dart';
import '../widgets/repo_picker.dart';
import '../widgets/environment_card.dart';
import '../widgets/screenshot_strip.dart';
import '../widgets/read_aloud.dart';
import '../widgets/glass.dart';
import '../widgets/voice_input_button.dart';
import 'background_tasks_screen.dart';
import '../widgets/message_queue.dart';
import '../../core/utils/text_direction.dart';

/// Works inside one repository (GitHub, GitLab or Bitbucket) with the ARO coding agent: the user
/// describes a task, ARO explores the code, edits it and pushes commits.
class RepoAgentScreen extends ConsumerStatefulWidget {
  final GitHubRepo repo;

  /// A past task to reopen (from History).
  final AgentSession? initialSession;

  /// The repository was just created in ARO: the first message is a project to build from scratch.
  final bool newProject;

  /// Opened by name from another chat: sends its task here, with that chat's conversation.
  final OpenRepoRequest? opening;

  const RepoAgentScreen({super.key, required this.repo, this.initialSession, this.newProject = false, this.opening});

  /// Opens [session] from History: the repo is rebuilt from what the session saved.
  factory RepoAgentScreen.forSession(AgentSession session, {Key? key}) => RepoAgentScreen(
        key: key,
        repo: GitHubRepo(
          provider: session.provider,
          host: session.host,
          owner: session.repoOwner,
          name: session.repoName,
          defaultBranch: session.baseBranch,
          isPrivate: true,
          canPush: true,
        ),
        initialSession: session,
      );

  @override
  ConsumerState<RepoAgentScreen> createState() => _RepoAgentScreenState();
}

class _RepoAgentScreenState extends ConsumerState<RepoAgentScreen> {
  /// Spec mode for new messages (kept with the task).
  bool _specMode = false;
  final _input = TextEditingController();
  final _scroll = ScrollController();
  final _mic = GlobalKey<VoiceInputButtonState>();

  AgentSession? _session;
  final List<AgentTimelineItem> _timeline = [];
  bool _running = false;
  String? _liveStatus;
  CancelToken? _cancelToken;
  AgentPlan? _plan;

  // Live run details shown around the timeline.
  PendingQuestion? _question;
  final List<OutgoingMessage> _queue = [];
  final _attachments = ComposerAttachments();
  DateTime? _runStarted;
  /// Stop was tapped: no next round, even between two of them.
  bool _stopAsked = false;
  double? _context;
  String? _workBranch;
  String? _prUrl;
  final Set<int> _expandedGroups = {};

  // Settings for the next new session.
  late String _baseBranch = widget.repo.defaultBranch;
  bool _pushDirect = false;
  List<String> _branches = const [];

  /// The user's setting (saved with their account): new packages with no warning signs install without asking.
  bool _autoPackages = false;

  @override
  void initState() {
    super.initState();
    _attachments.watch(_input);
    _input.addListener(_warmOnTyping);
    WidgetsBinding.instance.addPostFrameCallback((_) => _warmAro());
    _loadBranches();
    _loadAutoPackages();
    final initial = widget.initialSession;
    if (initial != null) WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? _openSession(initial) : null);
    final opening = widget.opening;
    if (opening != null) {
      _carried = opening.carried;
      _carriedFrom = opening.carriedFrom;
      _queue.addAll(opening.waiting);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        final from = opening.carriedFrom;
        setState(() => _timeline.add(AgentTimelineItem(
              kind: 'status',
              text: 'Opened ${widget.repo.fullName}${from != null ? ' from $from' : ''}.'
                  '${opening.task.isEmpty ? ' What should ARO do here?' : ''}',
              at: DateTime.now(),
            )));
        if (opening.task.isNotEmpty) _run(message: opening.task);
      });
    }
  }

  // Opened by name from another chat: that chat's conversation, sent with the first message here.
  String? _carried;
  String? _carriedFrom;

  /// The repository the last run asked to open ("open bakery-site and …"): opened when the run ends.
  Map<String, dynamic>? _openRepo;

  @override
  void dispose() {
    _cancelToken?.cancel();
    _input.dispose();
    _attachments.dispose();
    _scroll.dispose();
    super.dispose();
  }

  /// Wakes ARO's model while the user writes, so the first step starts sooner (throttled in the client and server).
  void _warmAro() {
    if (mounted && ref.read(selectedModelProvider).isAro) ref.read(aiRouterClientProvider).warm();
  }

  bool _hadText = false;
  void _warmOnTyping() {
    final has = _input.text.isNotEmpty;
    if (has && !_hadText) _warmAro();
    _hadText = has;
  }

  Future<void> _loadBranches() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      // The branch list comes from GitHub's own API for now; elsewhere the default branch is used.
      if (!widget.repo.isGitHub) return;
      final github = await ref.read(connectClientProvider).github(uid, ref.read(userSettingsRepositoryProvider));
      if (github == null) return;
      final branches = await ref.read(gitHubApiProvider).listBranches(github.id, widget.repo.owner, widget.repo.name);
      if (mounted) setState(() => _branches = branches);
    } catch (_) {
      // The default branch still works without the list.
    }
  }

  void _scrollToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) {
        _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      }
    });
  }

  void _openSession(AgentSession session) {
    setState(() {
      _session = session;
      _specMode = session.specMode;
      _timeline
        ..clear()
        ..addAll(session.timeline);
      _liveStatus = null;
      _plan = session.plan;
      _question = null;
      _context = null;
      _workBranch = session.workBranch;
      _prUrl = session.pullRequestUrl;
      _expandedGroups.clear();
      // Messages waiting for another task aren't sent to this one.
      _queue.clear();
    });
    _scrollToEnd();
  }

  void _newSession() {
    if (_running) return;
    setState(() {
      _session = null;
      _specMode = false;
      _timeline.clear();
      _liveStatus = null;
      _plan = null;
      _question = null;
      _context = null;
      _workBranch = null;
      _prUrl = null;
      _queue.clear();
      _expandedGroups.clear();
    });
  }

  Future<void> _loadAutoPackages() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      final on = await ref.read(userSettingsRepositoryProvider).getAutoPackages(uid);
      if (mounted) setState(() => _autoPackages = on);
    } catch (_) {
      // Not readable now: stays off (ARO asks before new packages).
    }
  }

  Future<void> _setAutoPackages(bool on) async {
    setState(() => _autoPackages = on);
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      await ref.read(userSettingsRepositoryProvider).setAutoPackages(uid, on);
    } catch (_) {
      if (!mounted) return;
      setState(() => _autoPackages = !on);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't save the setting. Try again.")));
    }
  }

  Future<void> _confirmDirectPush(bool value) async {
    if (!value) {
      setState(() => _pushDirect = false);
      return;
    }
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: Text('Push straight to $_baseBranch?'),
        content: Text(
          'ARO will commit directly to "$_baseBranch" with no pull request to review first. '
          'Leave this off to have ARO push to its own branch and open a pull request instead.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Keep it off')),
          FilledButton(onPressed: () => Navigator.pop(dialogContext, true), child: const Text('Push directly')),
        ],
      ),
    );
    if (mounted) setState(() => _pushDirect = ok == true);
  }

  /// Approves or declines the step the agent is waiting on, then lets it carry on.
  Future<void> _answer(PendingApproval pending, bool approve) async {
    final now = DateTime.now();
    setState(() => _timeline.add(AgentTimelineItem(
          kind: 'status',
          text: approve ? 'You approved: ${pending.summary}' : 'You declined: ${pending.summary}',
          at: now,
        )));
    await _run(continueRun: true, confirm: {'id': pending.id, 'approve': approve});
  }

  /// Sends the user's choice for the question the agent is waiting on.
  Future<void> _answerQuestion(PendingQuestion q, String choice) async {
    setState(() {
      _timeline.add(AgentTimelineItem(kind: 'user', text: choice, at: DateTime.now()));
      _question = null;
    });
    await _run(continueRun: true, answer: {'id': q.id, 'choice': choice});
  }

  /// Stops the run, also in the moment between two rounds.
  void _stop() {
    _stopAsked = true;
    _cancelToken?.cancel();
  }

  /// Sends what is in the box (text, files and pictures), or queues it while ARO works.
  void _sendComposer({required bool queue}) {
    if (_input.text.trim().isEmpty && _attachments.isEmpty) return;
    _mic.currentState?.stop();
    final out = _attachments.take(_input.text);
    _input.clear();
    if (out.text.length > maxAgentMessageChars) {
      _showError(
          'That message is too long for one task (about ${maxAgentMessageChars ~/ 1000}k characters at most). Attach only the files that matter.');
      return;
    }
    if (queue) {
      setState(() => _queue.add(out));
    } else {
      _run(outgoing: out);
    }
  }

  /// ARO stopped, failed or waits for an answer while messages wait: the user goes on with the first one.
  void _sendNextWaiting() {
    if (_running || _queue.isEmpty) return;
    unawaited(_run(outgoing: _queue.removeAt(0), waited: true));
  }

  /// The id of a task that has no saved state yet (see the run's sessionId).
  String? _firstRunId;
  // The message a dropped run was cut off on, sent again by Continue when no state came back during that run
  // (the server ignores it if it recovers a newer checkpoint, which already has it).
  String? _resendMessage;
  List<Map<String, String>> _resendImages = const [];
  bool _resendOnContinue = false;

  Future<void> _run({
    String? message,
    OutgoingMessage? outgoing,
    bool continueRun = false,
    Map<String, dynamic>? confirm,
    Map<String, dynamic>? answer,
    // The next round of a long job, started by ARO itself: the timer goes on and nothing flashes in between.
    bool auto = false,
    // The message waited in the queue: if it can't be sent, it goes back there.
    bool waited = false,
  }) async {
    message ??= outgoing?.text;
    if (_running) return;
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    if (auto) {
      setState(() {
        _running = true;
        _liveStatus = 'Carrying on…';
      });
    } else {
      _stopAsked = false;
      _runStarted = DateTime.now();
    }

    // The user's message shows at once, before the checks below reach the network; it is taken back if one fails.
    AgentTimelineItem? shown;
    if (message != null) {
      final typed = outgoing?.typed ?? message;
      shown = AgentTimelineItem(kind: 'user', text: typed.isNotEmpty ? typed : (outgoing?.summary ?? message), detail: outgoing?.summary, at: DateTime.now());
      setState(() {
        _timeline.add(shown!);
        _running = true;
        _liveStatus = 'Starting…';
      });
      _scrollToEnd();
    }
    void takeBack(String error) {
      if (!mounted) return;
      setState(() {
        if (shown != null) _timeline.remove(shown);
        _running = false;
        _runStarted = null;
        _liveStatus = null;
        if (waited && outgoing != null) {
          _queue.insert(0, outgoing);
        } else if (_input.text.trim().isEmpty && outgoing != null) {
          _input.text = outgoing.typed;
        }
      });
      _showError(error);
    }

    final UserApiKeys keys;
    try {
      keys = await ref.read(userSettingsRepositoryProvider).getApiKeys(uid);
    } catch (e) {
      takeBack('$e');
      return;
    }
    final AroConnection? github;
    final platform = widget.repo.platform;
    try {
      github = await ref.read(connectClientProvider).forRepo(uid, ref.read(userSettingsRepositoryProvider), widget.repo);
    } catch (e) {
      takeBack('$e');
      return;
    }
    if (github == null) {
      takeBack('Connect $platform first: Settings → Connections.');
      return;
    }
    if (github.needsReauth) {
      takeBack('$platform refused your saved key. Connect $platform again: Settings → Connections.');
      return;
    }
    final option = ref.read(selectedModelProvider);
    final apiKey = UserApiKeys.requiresKey(option.provider) ? (keys.forProvider(option.provider) ?? '') : '';
    if (UserApiKeys.requiresKey(option.provider) && !keys.hasKeyFor(option.provider)) {
      takeBack('No API key for ${option.label}. Add one in API Providers, or pick ARO 1.5.');
      return;
    }

    final now = DateTime.now();
    var session = _session ??
        AgentSession(
          id: '',
          ownerId: uid,
          provider: widget.repo.provider,
          host: widget.repo.host,
          repoOwner: widget.repo.owner,
          repoName: widget.repo.name,
          title: _titleFrom(outgoing?.typed.isNotEmpty == true ? outgoing!.typed : (message ?? 'Task')),
          baseBranch: _baseBranch,
          pushMode: _pushDirect ? 'direct' : 'branch',
          createdAt: now,
          updatedAt: now,
        );

    final itemsBefore = _timeline.length;
    final cancelToken = CancelToken();
    setState(() {
      _running = true;
      _liveStatus = auto ? 'Carrying on…' : 'Starting…';
      _cancelToken = cancelToken;
      _question = null;
      _runStarted ??= DateTime.now();
    });
    if (_stopAsked) {
      setState(() {
        _running = false;
        _liveStatus = null;
        _cancelToken = null;
        _runStarted = null;
      });
      return;
    }
    _scrollToEnd();

    final toolIndex = <String, int>{};
    var status = 'idle';
    var goesOn = false;
    String? stateJson = session.stateJson;
    String? workBranch = session.workBranch;
    var commitCount = session.commitCount;
    String? prUrl = session.pullRequestUrl;

    // Connected tool servers (MCP) are kept on ARO's server; older ones saved on this device are moved there once.
    await moveToolServersOnce(ref.read(mcpServersRepositoryProvider), ref.read(toolServersClientProvider), uid);
    if (!mounted) return;

    var carriedMessage = false;
    var gotState = false;
    try {
      // A new task gets its id now, so a run cut off before its first saved state can be continued from the server.
      if (stateJson == null && (!continueRun || _firstRunId == null)) _firstRunId = const Uuid().v4();
      final resend = _resendOnContinue && continueRun && message == null && confirm == null && answer == null;
      if (message != null) {
        _resendMessage = message;
        _resendImages = outgoing?.imagePayload ?? const [];
      }
      _resendOnContinue = false;
      carriedMessage = message != null || resend;
      final stream = ref.read(agentClientProvider).run(
            provider: option.provider,
            model: keys.modelFor(option.provider),
            apiKey: apiKey,
            connectionId: github.id,
            repoOwner: widget.repo.owner,
            repoName: widget.repo.name,
            baseBranch: session.baseBranch,
            pushMode: session.pushMode,
            message: resend ? _resendMessage : message,
            continueRun: continueRun,
            confirm: confirm,
            answer: answer,
            spec: message != null || resend ? _specMode : null,
            newProject: widget.newProject && stateJson == null,
            autoPackages: _autoPackages,
            images: resend ? _resendImages : (outgoing?.imagePayload ?? const []),
            state: stateJson == null ? null : jsonDecode(stateJson) as Map<String, dynamic>,
            sessionId: stateJson == null ? _firstRunId : null,
            resend: resend,
            carried: stateJson == null ? _carried : null,
            carriedFrom: stateJson == null ? _carriedFrom : null,
            cancelToken: cancelToken,
          );

      await for (final event in stream) {
        if (!mounted) return;
        final at = DateTime.now();
        setState(() {
          switch (event.type) {
            case 'status':
              _liveStatus = event.text;
            case 'text':
              _timeline.add(AgentTimelineItem(kind: 'text', text: event.text, at: at));
            case 'tool':
              toolIndex[event.data['id'] as String? ?? ''] = _timeline.length;
              _timeline.add(AgentTimelineItem(
                kind: 'tool',
                text: event.data['input'] as String? ?? '',
                detail: event.data['name'] as String?,
                input: event.data['detail'] as String?,
                at: at,
              ));
            case 'task':
              // One of the tasks ARO works on at the same time.
              upsertTask(_timeline, taskItem(event.data, at));
            case 'tool_result':
              final index = toolIndex[event.data['id'] as String? ?? ''];
              if (index != null) {
                final ok = event.data['ok'] == true;
                _timeline[index] = _timeline[index].copyWith(
                  ok: ok,
                  text: ok ? null : '${_timeline[index].text} — ${event.data['summary'] ?? 'failed'}',
                  output: event.data['output'] as String?,
                );
              }
            case 'commit':
              _timeline.add(AgentTimelineItem(
                kind: 'commit',
                text: event.data['message'] as String? ?? '',
                detail: '${(event.data['sha'] as String? ?? '').padRight(7).substring(0, 7)} → ${event.data['branch']}',
                url: event.data['url'] as String?,
                at: at,
              ));
            case 'pull_request':
              prUrl = event.data['url'] as String?;
              _prUrl = prUrl;
              _timeline.add(AgentTimelineItem(
                  kind: 'pr', text: '${widget.repo.provider == 'gitlab' ? 'Merge request' : 'Pull request'} #${event.data['number']}', url: prUrl, at: at));
            case 'merged':
              _timeline.add(AgentTimelineItem(
                kind: 'pr',
                text: 'Merged ${widget.repo.changeRequestWord} #${event.data['number']} into ${_session?.baseBranch ?? _baseBranch}',
                url: event.data['url'] as String?,
                at: at,
              ));
            case 'error':
              status = 'error';
              _timeline.add(AgentTimelineItem(kind: 'error', text: event.text, ok: false, at: at));
            case 'plan':
              _plan = AgentPlan.fromMap(event.data['plan']) ?? _plan;
            case 'skills':
              // The working methods ARO follows for this request (debugging, test first, security…).
              final titles = ((event.data['skills'] as List?) ?? const []).whereType<Map>().map((s) => '${s['title']}').toList();
              if (titles.isNotEmpty) _timeline.add(AgentTimelineItem(kind: 'skills', text: titles.join(' · '), at: at));
            case 'connect':
              // check_connection: an account ARO needs (GitLab, Supabase, Firebase…) isn't connected.
              _timeline.add(connectItem(event.data, at));
            case 'studio':
              // hand_over: work another Studio makes, with the whole request for it.
              final handover = handoverItem(event.data, at);
              if (handover != null) _timeline.add(handover);
            case 'screenshots':
              // What the pages looked like in the browser check (desktop and phone), stored for 7 days.
              final items = ((event.data['items'] as List?) ?? const []).whereType<Map>().toList();
              if (items.isNotEmpty) {
                _timeline.add(AgentTimelineItem(
                  kind: 'screenshots',
                  text: '${items.length} screenshot${items.length == 1 ? '' : 's'} from the browser check',
                  detail: jsonEncode(items),
                  at: at,
                ));
              }
            case 'environment':
              // What the project needs, what the sandbox has, and tools installed from ARO's catalogue.
              final env = AgentEnvironment.fromEvent(event.data);
              _timeline.add(AgentTimelineItem(kind: 'environment', text: env.summary, detail: jsonEncode(event.data), ok: !env.anyFailed, at: at));
            case 'experts':
              // The specialist ARO is working as, chosen from the files it is touching (Flutter, database…).
              final titles = ((event.data['experts'] as List?) ?? const []).whereType<Map>().map((s) => '${s['title']}').toList();
              if (titles.isNotEmpty) _timeline.add(AgentTimelineItem(kind: 'experts', text: titles.join(' · '), at: at));
            case 'review':
              final issues = ((event.data['issues'] as List?) ?? const []).whereType<Map>().toList();
              final held = event.data['verdict'] == 'revise';
              final reviewers = ((event.data['experts'] as List?) ?? const []).whereType<String>().toList();
              final by = reviewers.isEmpty ? '' : 'Checked as: ${reviewers.join(', ')}';
              _timeline.add(AgentTimelineItem(
                kind: 'review',
                text: held
                    ? 'Review held the commit back: ${issues.length} problem${issues.length == 1 ? '' : 's'} to fix first'
                    : issues.isEmpty
                        ? 'Review passed'
                        : 'Review passed with ${issues.length} note${issues.length == 1 ? '' : 's'}',
                detail: [
                  if (by.isNotEmpty) by,
                  ...issues.map(
                      (i) => '${i['severity'] == 'blocker' ? 'Must fix' : 'Note'}: ${i['file'] != null ? '${i['file']} — ' : ''}${i['problem']}'),
                ].join('\n'),
                ok: !held,
                at: at,
              ));
            case 'verify':
              final ok = event.data['ok'];
              final label = event.data['label'] as String? ?? 'tests';
              if (event.data['setup'] == true) {
                _timeline.add(AgentTimelineItem(
                  kind: 'review',
                  text: 'Tests did not run ($label): installing packages failed${ok == false ? ' — commit held back' : ''}',
                  detail: (event.data['summary'] as String? ?? '').trim(),
                  ok: false,
                  at: at,
                ));
              } else if (ok != null) {
                _timeline.add(AgentTimelineItem(
                  kind: 'review',
                  text: ok == true ? 'Tests passed ($label)' : 'Tests failed ($label) — commit held back',
                  detail: ok == true ? null : (event.data['summary'] as String? ?? '').trim(),
                  ok: ok == true,
                  at: at,
                ));
              } else {
                _liveStatus = 'Running $label… ${event.data['summary'] ?? ''}'.trim();
              }
            case 'open_repo':
              _openRepo = event.data;
              _timeline.add(AgentTimelineItem(kind: 'status', text: event.text, at: at));
            case 'question':
              final q = PendingQuestion.fromMap(event.data);
              _question = q;
              _timeline.add(AgentTimelineItem(kind: 'question', text: q.question, at: at));
            case 'context':
              final used = (event.data['used'] as num?)?.toDouble() ?? 0;
              final limit = (event.data['limit'] as num?)?.toDouble() ?? 0;
              if (limit > 0) _context = (used / limit).clamp(0.0, 1.0);
            case 'confirm':
              final pending = PendingApproval.fromEvent(event.data);
              _timeline.add(AgentTimelineItem(kind: 'confirm', text: pending.summary, detail: pending.details.join('\n'), at: at));
            case 'state':
              final state = event.data['state'] as Map<String, dynamic>?;
              if (state != null) {
                gotState = true;
                _carried = null;
                stateJson = jsonEncode(state);
                workBranch = state['workBranch'] as String?;
                commitCount = (state['commits'] as List?)?.length ?? commitCount;
                prUrl = (state['pullRequest'] as Map?)?['url'] as String? ?? prUrl;
                _workBranch = workBranch;
                _prUrl = prUrl;
              }
            case 'done':
              final s = event.data['status'] as String?;
              goesOn = event.data['auto'] == true;
              status = switch (s) {
                'paused' => 'paused',
                'awaiting_confirmation' => 'awaiting_confirmation',
                'awaiting_input' => 'awaiting_input',
                'error' || 'failed' => 'error',
                _ => 'idle',
              };
          }
        });
        _scrollToEnd();
      }
    } catch (e) {
      // A dropped connection isn't a failure of the task: the server saved its progress, so offer Continue.
      final dropped = isDroppedConnection(e);
      status = dropped ? 'paused' : 'error';
      // Nothing came back for the message this run carried: Continue sends it again.
      _resendOnContinue = dropped && carriedMessage && !gotState;
      if (mounted) {
        setState(() => _timeline.add(dropped
            ? AgentTimelineItem(kind: 'status', text: droppedConnectionMessage, at: DateTime.now())
            : AgentTimelineItem(kind: 'error', text: _friendly(e), ok: false, at: DateTime.now())));
      }
    } finally {
      if (!cancelToken.isCancelled && message != null && !goesOn && status != 'error' && _timeline.length == itemsBefore) {
        // The run ended without a word (e.g. the model never started): say so instead of leaving a lone bubble.
        status = 'error';
        _timeline.add(AgentTimelineItem(
          kind: 'error',
          text: "ARO didn't answer this time, and nothing was changed in your repository. Send it again, or pick another model.",
          ok: false,
          at: DateTime.now(),
        ));
      }
      if (cancelToken.isCancelled) {
        status = 'paused';
        _timeline.add(AgentTimelineItem(
          kind: 'status',
          text: 'Stopped. Steps after the last saved point may need to be redone.',
          at: DateTime.now(),
        ));
      }
      // A long job goes on by itself with the next round, unless the user stopped it or has something to say first.
      final next = goesOn && status == 'paused' && stateJson != null && !cancelToken.isCancelled && !_stopAsked;
      final started = _runStarted;
      if (!next && started != null && DateTime.now().difference(started).inSeconds >= 5 && status != 'error') {
        _timeline.add(AgentTimelineItem(kind: 'worked', text: 'Worked for ${workedTime(DateTime.now().difference(started))}', at: DateTime.now()));
      }
      session = session.copyWith(
        status: status,
        stateJson: stateJson,
        workBranch: workBranch,
        commitCount: commitCount,
        pullRequestUrl: prUrl,
        timeline: List.of(_timeline),
        updatedAt: DateTime.now(),
      );
      // A new chat whose only message opened another repository isn't kept in history.
      final openOnly = _openRepo != null && session.id.isEmpty && stateJson == null;
      try {
        if (!openOnly) session = await ref.read(agentSessionRepositoryProvider).save(session);
      } catch (e) {
        // Keep the session in memory so the user can continue, but say it isn't in history.
        if (mounted) _showError(saveFailureMessage(e));
      }
      // What the task produced (commits, a pull request) also goes to the Library.
      final result = session.id.isEmpty ? null : agentResultAsset(session);
      if (result != null) {
        ref.read(assetsClientProvider).call('asset_save', result).catchError((Object e) {
          debugPrint('Library save of the task result failed: $e');
          return <String, dynamic>{};
        });
      }
      if (mounted) {
        setState(() {
          _session = session;
          _running = false;
          _liveStatus = null;
          _cancelToken = null;
          if (!next) _runStarted = null;
        });
        final open = _openRepo;
        _openRepo = null;
        if (open != null) {
          // The user asked for another repository: its chat opens with this conversation.
          unawaited(openRepoFromChat(context, open,
              carried: carriedConversation(_timeline.where((t) => t.kind != 'status').toList()), carriedFrom: widget.repo.fullName, waiting: List.of(_queue)));
        } else if (next) {
          unawaited(_run(continueRun: true, auto: true));
        } else if (status == 'idle' && !_stopAsked) {
          // The work is finished: the first waiting message is next. While ARO waits for an approval or an answer, or
          // after a stop or an error, they keep waiting (sending one would drop the approval).
          _sendNextWaiting();
        }
      }
    }
  }

  String _titleFrom(String text) {
    final line = text.replaceAll('\n', ' ').trim();
    return line.length <= 60 ? line : '${line.substring(0, 60)}…';
  }

  String _friendly(Object e) => e.toString().replaceFirst('HttpException: ', '').replaceFirst('StateError: ', '').replaceFirst('Exception: ', '');

  /// Saves the user's 👍 / 👎 on one of ARO's answers with the session (tap again to clear it).
  Future<void> _rate(AgentTimelineItem item, int rating) async {
    final i = _timeline.indexOf(item);
    if (i < 0) return;
    final cleared = item.rating == rating;
    setState(() => _timeline[i] = item.copyWith(rating: rating, clearRating: cleared));
    if (!cleared) {
      ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(rating == 1 ? 'Thanks — glad that helped.' : 'Thanks — ARO will learn from this.'), duration: const Duration(seconds: 1)));
    }
    final session = _session;
    if (session == null || session.id.isEmpty || _running) return; // Saved with the session when the run ends.
    try {
      _session = await ref.read(agentSessionRepositoryProvider).save(session.copyWith(timeline: List.of(_timeline)));
    } catch (e) {
      if (mounted) _showError(saveFailureMessage(e));
    }
  }

  void _showError(String message) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  void _showSessions() {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheetContext) => SafeArea(
        child: StreamBuilder<List<AgentSession>>(
          stream: ref.read(agentSessionRepositoryProvider).watchSessions(uid, widget.repo.owner, widget.repo.name),
          builder: (context, snapshot) {
            final sessions = snapshot.data ?? const [];
            if (snapshot.hasError) {
              return Padding(
                padding: const EdgeInsets.all(32),
                child: Text("Couldn't load past tasks: ${_friendly(snapshot.error!)}"),
              );
            }
            if (snapshot.connectionState == ConnectionState.waiting) {
              return const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator()));
            }
            if (sessions.isEmpty) {
              return const Padding(padding: EdgeInsets.all(32), child: Text('No past tasks in this repo yet.'));
            }
            return ListView(
              shrinkWrap: true,
              children: sessions
                  .map((s) => ListTile(
                        leading: Icon(
                          switch (s.status) {
                            'paused' => Icons.pause_circle_outline_rounded,
                            'awaiting_confirmation' => Icons.help_outline_rounded,
                            _ => Icons.task_alt_rounded,
                          },
                          color: s.status == 'error' ? AppColors.error : AppColors.accentText,
                        ),
                        title: PlainText(s.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                        subtitle: Text(
                          '${s.commitCount} commit${s.commitCount == 1 ? '' : 's'} · ${s.workBranch ?? s.baseBranch}',
                          style: TextStyle(color: AppColors.textMuted, fontSize: 12),
                        ),
                        onTap: () {
                          Navigator.pop(sheetContext);
                          _openSession(s);
                        },
                      ))
                  .toList(),
            );
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // Top bar: the repository on the left with room to read it, three clear round buttons on the right. The work
      // branch, pull request and memory meter sit on their own slim row below, so nothing is squeezed or hidden.
      appBar: AppBar(
        toolbarHeight: 62,
        titleSpacing: 12,
        surfaceTintColor: Colors.transparent,
        scrolledUnderElevation: 0,
        title: Align(alignment: Alignment.centerLeft, child: RepoPickerChip(repo: widget.repo, enabled: !_running)),
        actions: [
          _BarButton(icon: Icons.rocket_launch_outlined, tooltip: tr('Background tasks'), onPressed: () => context.push('/code/background', extra: widget.repo)),
          _BarButton(icon: Icons.history_rounded, tooltip: tr('Past tasks'), onPressed: _showSessions),
          _BarButton(icon: Icons.add_rounded, tooltip: tr('New task'), onPressed: _running ? null : _newSession),
          const SizedBox(width: 10),
        ],
        bottom: (_workBranch != null || _prUrl != null || _context != null)
            ? PreferredSize(
                preferredSize: const Size.fromHeight(36),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                  child: Row(children: [
                    if (_workBranch != null || _prUrl != null) Flexible(child: _BranchChip(branch: _workBranch, prUrl: _prUrl)) else const Spacer(),
                    if (_context != null) ...[const SizedBox(width: 10), _ContextMeter(value: _context!)],
                  ]),
                ),
              )
            : null,
      ),
      body: Column(
        children: [
          if (_plan != null) _PlanCard(plan: _plan!, expanded: !_running && ((_question ?? _session?.pendingQuestion)?.plan ?? false)),
          Expanded(
            child: _timeline.isEmpty && _session == null
                ? _buildIntro()
                : Builder(builder: (context) {
                    final rows = _rows();
                    return ListView.builder(
                      controller: _scroll,
                      padding: const EdgeInsets.all(16),
                      itemCount: rows.length + (_liveStatus != null ? 1 : 0),
                      itemBuilder: (context, index) {
                        if (index == rows.length) {
                          return LiveWorkLine(text: _liveStatus!, startedAt: _runStarted);
                        }
                        final row = rows[index];
                        if (row is _ToolRun) {
                          if (row.items.length == 1) return _ToolTile(item: row.items.first, running: _running && row.items.first.output == null);
                          final open = _expandedGroups.contains(row.start) || (_running && index == rows.length - 1);
                          return _ToolGroup(
                            run: row,
                            running: _running,
                            expanded: open,
                            onToggle: () => setState(() => open ? _expandedGroups.remove(row.start) : _expandedGroups.add(row.start)),
                          );
                        }
                        final item = row as AgentTimelineItem;
                        return _TimelineTile(
                          item: item,
                          running: _running,
                          // Copy, read aloud and 👍/👎 on ARO's answers, like the chat; not while that answer is still coming.
                          showActions: item.kind == 'text' && _isAnswer(rows, index),
                          onRate: (r) => _rate(item, r),
                        );
                      },
                    );
                  }),
          ),
          if (!_running && (_question ?? _session?.pendingQuestion) != null)
            _QuestionCard(
              question: (_question ?? _session!.pendingQuestion)!,
              onChoose: (choice) => _answerQuestion((_question ?? _session!.pendingQuestion)!, choice),
            ),
          if (!_running && _session?.pendingApproval != null)
            _ApprovalCard(
              pending: _session!.pendingApproval!,
              onApprove: () => _answer(_session!.pendingApproval!, true),
              onDecline: () => _answer(_session!.pendingApproval!, false),
            ),
          if (!_running && _session?.status == 'paused')
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: OutlinedButton.icon(
                onPressed: () => _run(continueRun: true),
                icon: const Icon(Icons.play_arrow_rounded),
                label: const Text('Continue'),
              ),
            ),
          _buildComposer(),
        ],
      ),
    );
  }

  Widget _buildIntro() {
    final branches = {widget.repo.defaultBranch, ..._branches}.toList();
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Text('What should ARO do?', style: Theme.of(context).textTheme.headlineMedium),
        const SizedBox(height: 6),
        Text(
          'Describe a bug to fix or a change to make. ARO reads the code, edits it and pushes the change to ${widget.repo.platform}.',
          style: Theme.of(context).textTheme.bodyMedium,
        ),
        const SizedBox(height: 20),
        Row(
          children: [
            Icon(Icons.call_split_rounded, size: 18, color: AppColors.textMuted),
            const SizedBox(width: 8),
            Text('Base branch', style: TextStyle(color: AppColors.textSecondary)),
            const Spacer(),
            DropdownButton<String>(
              value: branches.contains(_baseBranch) ? _baseBranch : widget.repo.defaultBranch,
              dropdownColor: AppColors.surfaceRaised,
              items: branches.map((b) => DropdownMenuItem(value: b, child: Text(b))).toList(),
              onChanged: (b) => setState(() => _baseBranch = b ?? _baseBranch),
            ),
          ],
        ),
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          value: _pushDirect,
          activeThumbColor: AppColors.accentText,
          onChanged: _confirmDirectPush,
          title: Text('Push directly to $_baseBranch', style: TextStyle(color: AppColors.textPrimary)),
          subtitle: Text(
            _pushDirect
                ? 'Commits land on $_baseBranch right away.'
                : 'Off: ARO pushes to its own aro/… branch and opens a pull request for you to merge.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12),
          ),
        ),
        SwitchListTile(
          key: const ValueKey('auto-packages'),
          contentPadding: EdgeInsets.zero,
          value: _autoPackages,
          activeThumbColor: AppColors.accentText,
          onChanged: _setAutoPackages,
          title: Text('Install packages without asking', style: TextStyle(color: AppColors.textPrimary)),
          subtitle: Text(
            _autoPackages
                ? 'New packages with no warning signs install in the sandbox without asking. Look-alike names, brand-new or '
                    'rarely downloaded packages and other registries still ask.'
                : 'Off: ARO asks before adding a package your project doesn\'t use yet (well-known packages and your own '
                    'dependencies install without asking).',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12),
          ),
        ),
        Card(
          color: AppColors.surface,
          child: ListTile(
            key: const ValueKey('build-in-background'),
            leading: Icon(Icons.cloud_outlined, color: AppColors.accentText),
            title: const Text('Build it in the background'),
            subtitle:
                const Text('For big jobs: ARO works through the whole plan on its servers while the app is closed, and asks when it needs you.'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(
              builder: (_) => BackgroundTasksScreen(repo: widget.repo, newProject: widget.newProject),
            )),
          ),
        ),
        const SizedBox(height: 12),
        Text('Try:', style: TextStyle(color: AppColors.textMuted)),
        const SizedBox(height: 6),
        for (final example in const [
          'Find out why the login screen crashes and fix it',
          'Add input validation to the signup form',
          'Write a README explaining how to run this project',
        ])
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: ActionChip(
              label: Text(example),
              backgroundColor: AppColors.surface,
              side: BorderSide(color: AppColors.border),
              onPressed: () => _input.text = example,
            ),
          ),
      ],
    );
  }

  /// ARO's last words before the user's next message are the answer; what it said on the way there is a note.
  bool _isAnswer(List<Object> rows, int index) {
    for (var i = index + 1; i < rows.length; i++) {
      final kind = switch (rows[i]) { AgentTimelineItem(:final kind) => kind, _ => 'tool' };
      if (kind == 'user') return true;
      if (kind == 'text') return false;
    }
    return !_running;
  }

  /// Timeline rows: consecutive tool steps are grouped into one expandable row.
  List<Object> _rows() {
    final rows = <Object>[];
    for (var i = 0; i < _timeline.length; i++) {
      final item = _timeline[i];
      if (item.kind == 'tool') {
        if (rows.isNotEmpty && rows.last is _ToolRun) {
          (rows.last as _ToolRun).items.add(item);
        } else {
          rows.add(_ToolRun(i, [item]));
        }
      } else {
        rows.add(item);
      }
    }
    return rows;
  }

  Widget _buildComposer() {
    return SafeArea(
      top: false,
      child: Container(
        margin: const EdgeInsets.fromLTRB(12, 4, 12, 12),
        padding: const EdgeInsets.fromLTRB(16, 6, 8, 8),
        decoration: BoxDecoration(
          color: Glass.fill,
          borderRadius: BorderRadius.circular(26),
          border: Border.all(color: AppColors.isDark ? Glass.edge : AppColors.border),
          boxShadow: Glass.shadow,
        ),
        child: Column(
          children: [
            MessageQueueView(
              messages: [for (final m in _queue) m.typed.isNotEmpty ? m.typed : (m.summary ?? 'Attachment')],
              onRemove: (i) => setState(() => _queue.removeAt(i)),
              onSendNext: _running ? null : _sendNextWaiting,
            ),
            ComposerAttachmentsView(attachments: _attachments),
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: TextField(
                  controller: _input,
                  minLines: 1,
                  maxLines: 6,
                  style: TextStyle(color: AppColors.textPrimary),
                  decoration: InputDecoration(
                    hintText: _running
                        ? 'Send more, ARO takes it next…'
                        : (_question ?? _session?.pendingQuestion) != null
                            ? 'Or type your own answer…'
                            : _session == null
                                ? (widget.newProject ? 'Describe what to build: features, who it\'s for, any tech you want…' : 'Describe the task…')
                                : 'Ask for a follow-up change…',
                    border: InputBorder.none,
                    enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none,
                    disabledBorder: InputBorder.none,
                    filled: false,
                  ),
                ),
                ),
                VoiceInputButton(key: _mic, controller: _input),
                if (_running)
                  IconButton(
                    icon: Icon(Icons.stop_circle_rounded, color: AppColors.error, size: 30),
                    tooltip: tr('Stop'),
                    onPressed: _stop,
                  ),
                // While ARO works, a message waits its turn (it is numbered above the box).
                _SendButton(tooltip: tr(_running ? 'Send when ARO finishes' : 'Send'), onPressed: () => _sendComposer(queue: _running)),
              ],
            ),
            // Tools on their own full-width row, so the model, Thinking and Spec first are never cut off.
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                IconButton(
                  icon: Icon(Icons.add_circle_outline_rounded, color: AppColors.textSecondary),
                  tooltip: tr('Attach files or pictures'),
                  visualDensity: VisualDensity.compact,
                  onPressed: () => _attachments.showMenu(context),
                ),
                const ModelPickerChip(showChatMode: false),
                const SizedBox(width: 6),
                Tooltip(
                  message: 'Spec first: ARO writes a short spec (requirements and checks) for you to approve before it builds, '
                      'then checks every requirement at the end. Best for big features.',
                  child: FilterChip(
                    label: const Text('Spec first'),
                    avatar: Icon(Icons.assignment_outlined, size: 16, color: _specMode ? AppColors.accentText : AppColors.textMuted),
                    selected: _specMode,
                    showCheckmark: false,
                    visualDensity: VisualDensity.compact,
                    onSelected: _running ? null : (on) => setState(() => _specMode = on),
                  ),
                ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _TimelineTile extends StatelessWidget {
  final AgentTimelineItem item;
  final bool showActions;
  final ValueChanged<int>? onRate;

  /// The task is running (rows of tasks at the same time show a spinner).
  final bool running;
  const _TimelineTile({required this.item, this.showActions = false, this.onRate, this.running = false});

  Widget _mini(IconData icon, String tip, VoidCallback onTap, {Color? color}) => Tooltip(
        message: tip,
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: onTap,
          child: Padding(padding: const EdgeInsets.all(6), child: Icon(icon, size: 16, color: color ?? AppColors.textMuted)),
        ),
      );

  Widget _actions(BuildContext context) => Padding(
        padding: const EdgeInsets.only(left: 22, top: 2),
        child: Row(
          children: [
            _mini(Icons.copy_rounded, 'Copy', () {
              Clipboard.setData(ClipboardData(text: item.text));
              ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied to clipboard'), duration: Duration(seconds: 1)));
            }),
            ReadAloudButton(text: item.text),
            if (onRate != null) ...[
              _mini(item.rating == 1 ? Icons.thumb_up_alt_rounded : Icons.thumb_up_alt_outlined, 'Good answer', () => onRate!(1),
                  color: item.rating == 1 ? AppColors.accentText : null),
              _mini(item.rating == -1 ? Icons.thumb_down_alt_rounded : Icons.thumb_down_alt_outlined, 'Bad answer', () => onRate!(-1),
                  color: item.rating == -1 ? AppColors.accentText : null),
            ],
          ],
        ),
      );

  static const _toolLabels = {
    'list_files': ('Listed files', Icons.folder_open_rounded),
    'read_file': ('Read', Icons.description_outlined),
    'search_code': ('Searched', Icons.search_rounded),
    'write_file': ('Wrote', Icons.edit_document),
    'edit_file': ('Edited', Icons.edit_outlined),
    'apply_patch': ('Patched', Icons.difference_outlined),
    'show_changes': ('Reviewed the changes', Icons.difference_outlined),
    'discard_changes': ('Put back changes', Icons.undo_rounded),
    'revert_commit': ('Undid a commit', Icons.history_rounded),
    'delete_file': ('Deleted', Icons.delete_outline_rounded),
    'commit_and_push': ('Committed & pushed', Icons.cloud_upload_outlined),
    'create_pull_request': ('Opened pull request', Icons.merge_type_rounded),
    'merge_pull_request': ('Merged', Icons.call_merge_rounded),
    'get_ci_status': ('Checked CI', Icons.fact_check_outlined),
    'set_plan': ('Updated plan', Icons.checklist_rounded),
    'web_search': ('Searched the web', Icons.travel_explore_rounded),
    'lookup_docs': ('Checked the docs', Icons.menu_book_rounded),
    'check_in_browser': ('Checked in a browser', Icons.web_rounded),
    'read_webpage': ('Read', Icons.public_rounded),
    'calculate': ('Calculated', Icons.calculate_outlined),
    'date_math': ('Worked out dates', Icons.event_outlined),
    'run_in_sandbox': ('Ran', Icons.terminal_rounded),
    'run_python': ('Ran Python', Icons.code_rounded),
    'sandbox_result': ('Collected output of', Icons.terminal_rounded),
    'grep': ('Searched for', Icons.manage_search_rounded),
    'find_files': ('Found files', Icons.folder_open_rounded),
    'git_history': ('Checked history', Icons.history_rounded),
    'read_skill': ('Read the method', Icons.auto_awesome_outlined),
    'ask_user': ('Asked', Icons.help_outline_rounded),
    'inspect_environment': ('Checked the environment', Icons.construction_rounded),
    'provision_tool': ('Installed', Icons.download_for_offline_outlined),
    'work_in_parallel': ('Several tasks at once', Icons.call_split_rounded),
    'other_repo': ('Read', Icons.folder_copy_outlined),
  };

  Future<void> _open(String? url) async {
    if (url == null) return;
    await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    switch (item.kind) {
      case 'task':
        return ParallelTaskRow(item: item, running: running);
      case 'worked':
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Row(children: [
            Icon(Icons.schedule_rounded, size: 14, color: AppColors.textMuted),
            const SizedBox(width: 8),
            Text(item.text, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
          ]),
        );
      case 'user':
        return Align(
          alignment: Alignment.centerRight,
          child: Container(
            margin: const EdgeInsets.symmetric(vertical: 6),
            padding: const EdgeInsets.all(12),
            constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.8),
            decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.lg)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              mainAxisSize: MainAxisSize.min,
              children: [
                PlainText(item.text, style: TextStyle(color: AppColors.onAccent)),
                if (item.detail != null && item.detail != item.text) ...[
                  const SizedBox(height: 6),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.attach_file_rounded, size: 14, color: AppColors.onAccent.withValues(alpha: 0.85)),
                      const SizedBox(width: 4),
                      Flexible(
                        child: Text(item.detail!, style: TextStyle(color: AppColors.onAccent.withValues(alpha: 0.85), fontSize: 12)),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        );
      case 'text':
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 2, right: 8),
                    child: Icon(Icons.auto_awesome_rounded, size: 18, color: AppColors.accentText),
                  ),
                  Expanded(
                    child: Directionality(textDirection: directionOf(item.text), child: MarkdownBody(
                      data: item.text,
                      selectable: true,
                      styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
                        p: TextStyle(color: AppColors.textPrimary, fontSize: 15, height: 1.4),
                      ),
                    )),
                  ),
                ],
              ),
              if (showActions && item.text.trim().isNotEmpty) _actions(context),
            ],
          ),
        );
      case 'question':
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(Icons.help_outline_rounded, size: 18, color: AppColors.accentText),
              const SizedBox(width: 8),
              Flexible(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  decoration: BoxDecoration(
                    color: AppColors.surfaceRaised,
                    border: Border.all(color: AppColors.border),
                    borderRadius: const BorderRadius.only(
                      topLeft: Radius.circular(4),
                      topRight: Radius.circular(AppRadii.lg),
                      bottomLeft: Radius.circular(AppRadii.lg),
                      bottomRight: Radius.circular(AppRadii.lg),
                    ),
                  ),
                  child: Text(item.text, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                ),
              ),
            ],
          ),
        );
      case 'tool':
        return _ToolTile(item: item);
      case 'screenshots':
        return ScreenshotStrip(item: item);
      case 'environment':
        return EnvironmentCard(item: item);
      case 'connect':
        return ConnectCard(item: item);
      case 'studio':
        return HandoverCard(item: item);
      case 'experts':
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(
            children: [
              Icon(Icons.psychology_outlined, size: 16, color: AppColors.accentText),
              const SizedBox(width: 8),
              Expanded(
                child: Text('Expert: ${item.text}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13, fontStyle: FontStyle.italic)),
              ),
            ],
          ),
        );
      case 'skills':
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(
            children: [
              Icon(Icons.auto_awesome_rounded, size: 16, color: AppColors.accentText),
              const SizedBox(width: 8),
              Expanded(
                child: Text('Following: ${item.text}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13, fontStyle: FontStyle.italic)),
              ),
            ],
          ),
        );
      case 'commit':
      case 'pr':
        final isPr = item.kind == 'pr';
        return Container(
          margin: const EdgeInsets.symmetric(vertical: 6),
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.md),
            border: Border.all(color: AppColors.success.withValues(alpha: 0.35)),
          ),
          child: ListTile(
            dense: true,
            leading: Icon(isPr ? Icons.merge_type_rounded : Icons.commit_rounded, color: AppColors.success),
            title: Text(item.text, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
            subtitle:
                item.detail == null ? null : Text(item.detail!, style: TextStyle(color: AppColors.textMuted, fontFamily: 'monospace', fontSize: 12)),
            trailing: item.url == null ? null : Icon(Icons.open_in_new_rounded, size: 18, color: AppColors.textMuted),
            onTap: () => _open(item.url),
          ),
        );
      case 'review':
        final color = item.ok ? AppColors.success : AppColors.warning;
        return Container(
          margin: const EdgeInsets.symmetric(vertical: 6),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(AppRadii.md),
            border: Border.all(color: color.withValues(alpha: 0.4)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(item.ok ? Icons.verified_outlined : Icons.rate_review_outlined, size: 18, color: color),
                  const SizedBox(width: 8),
                  Expanded(child: Text(item.text, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600))),
                ],
              ),
              if ((item.detail ?? '').isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(item.detail!, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                ),
            ],
          ),
        );
      case 'confirm':
        return Container(
          margin: const EdgeInsets.symmetric(vertical: 6),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: AppColors.warning.withValues(alpha: 0.10),
            borderRadius: BorderRadius.circular(AppRadii.md),
            border: Border.all(color: AppColors.warning.withValues(alpha: 0.4)),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(Icons.front_hand_outlined, size: 18, color: AppColors.warning),
              const SizedBox(width: 8),
              Expanded(
                child: Text('Needs your approval: ${item.text}', style: TextStyle(color: AppColors.textPrimary)),
              ),
            ],
          ),
        );
      case 'error':
        return Container(
          margin: const EdgeInsets.symmetric(vertical: 6),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: AppColors.error.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(AppRadii.md),
            border: Border.all(color: AppColors.error.withValues(alpha: 0.4)),
          ),
          child: Text(item.text, style: TextStyle(color: AppColors.textPrimary)),
        );
      default:
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Text(item.text, style: TextStyle(color: AppColors.textMuted, fontStyle: FontStyle.italic)),
        );
    }
  }
}

/// Shown while the agent waits for approval of a risky step.
class _ApprovalCard extends StatelessWidget {
  final PendingApproval pending;
  final VoidCallback onApprove;
  final VoidCallback onDecline;
  const _ApprovalCard({required this.pending, required this.onApprove, required this.onDecline});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.warning.withValues(alpha: 0.5)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text('ARO wants to:', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          const SizedBox(height: 4),
          Text(pending.summary, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
          for (final line in pending.details)
            if (line.contains('\n'))
              // SQL, a rules diff: shown whole, in a box that scrolls.
              Container(
                margin: const EdgeInsets.only(top: 6),
                constraints: const BoxConstraints(maxHeight: 220),
                width: double.infinity,
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.sm)),
                child: Scrollbar(
                  child: SingleChildScrollView(
                    child: SelectableText(line, style: TextStyle(color: AppColors.textSecondary, fontSize: 12, fontFamily: 'monospace')),
                  ),
                ),
              )
            else
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text('• $line', style: TextStyle(color: line.startsWith('⚠') ? AppColors.warning : AppColors.textSecondary, fontSize: 13)),
              ),
          const SizedBox(height: 4),
          Text(
            'Or type a message instead to tell ARO what to do differently.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(onPressed: onDecline, child: const Text('Decline')),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton(onPressed: onApprove, child: const Text('Approve')),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The agent's plan, collapsed to one line by default.
class _PlanCard extends StatelessWidget {
  final AgentPlan plan;

  /// Opened while ARO waits for the user to approve the plan.
  final bool expanded;
  const _PlanCard({required this.plan, this.expanded = false});

  // A getter, so the colours follow the theme.
  static Map<String, (IconData, Color)> get _icons => {
        'done': (Icons.check_circle_rounded, AppColors.success),
        'in_progress': (Icons.radio_button_checked_rounded, AppColors.accentText),
        'skipped': (Icons.remove_circle_outline_rounded, AppColors.textMuted),
      };

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: AppColors.accent.withValues(alpha: 0.3)),
      ),
      // A see-through Material so the tile's tap ripple paints above the card's colour (and debug builds don't assert).
      child: Material(
        type: MaterialType.transparency,
          child: Theme(
          data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
          child: ExpansionTile(
            key: ValueKey(expanded),
            initiallyExpanded: expanded,
            dense: true,
            leading: Icon(Icons.checklist_rounded, color: AppColors.accentText, size: 20),
            title: Text(
              'Plan · ${plan.done}/${plan.steps.length} done${plan.complexity != null ? ' · ${plan.complexity}' : ''}',
              style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 14),
            ),
            subtitle: Text(plan.goal, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
            children: [
              for (final step in plan.steps)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(
                        _icons[step.status]?.$1 ?? Icons.radio_button_unchecked_rounded,
                        size: 16,
                        color: _icons[step.status]?.$2 ?? AppColors.textMuted,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              step.title,
                              style: TextStyle(
                                color: step.status == 'done' ? AppColors.textMuted : AppColors.textPrimary,
                                decoration: step.status == 'skipped' ? TextDecoration.lineThrough : null,
                                fontSize: 13,
                              ),
                            ),
                            if (step.files.isNotEmpty)
                              Text(step.files.join(', '), style: TextStyle(color: AppColors.textMuted, fontSize: 11, fontFamily: 'monospace')),
                          ],
                        ),
                      ),
                      if (step.risk == 'high' || step.risk == 'medium')
                        Padding(
                          padding: const EdgeInsets.only(left: 6),
                          child: Text(
                            '${step.risk} risk',
                            style:
                                TextStyle(color: step.risk == 'high' ? AppColors.error : AppColors.warning, fontSize: 11, fontWeight: FontWeight.w600),
                          ),
                        ),
                    ],
                  ),
                ),
              for (final (title, items) in [
                ('Requirements', plan.requirements),
                ('Risks', plan.risks),
                ('Testing', [if (plan.testing != null) plan.testing!]),
                ('Done when', plan.successCriteria),
              ])
                if (items.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(title, style: TextStyle(color: AppColors.textSecondary, fontSize: 12, fontWeight: FontWeight.w600)),
                        for (final item in items) Text('• $item', style: TextStyle(color: AppColors.textPrimary, fontSize: 12)),
                      ],
                    ),
                  ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A run of consecutive tool steps (grouped in the timeline).
class _ToolRun {
  final int start;
  final List<AgentTimelineItem> items;
  _ToolRun(this.start, this.items);
}

(String, IconData) _toolLabel(AgentTimelineItem item) =>
    _TimelineTile._toolLabels[item.detail] ??
    (item.detail?.startsWith('mcp_') == true ? ('Used a connected tool', Icons.extension_outlined) : (item.detail ?? 'Tool', Icons.build_outlined));

/// One tool step; tap to see its full input and output.
class _ToolTile extends StatelessWidget {
  final AgentTimelineItem item;

  /// The step has started and has no result yet: a spinner instead of its icon.
  final bool running;
  const _ToolTile({required this.item, this.running = false});

  @override
  Widget build(BuildContext context) {
    final (label, icon) = _toolLabel(item);
    final hasDetails = item.input != null || item.output != null;
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadii.sm),
      onTap: () => _showStep(context, item),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            running
                ? Padding(
                    padding: const EdgeInsets.all(1),
                    child: SizedBox(width: 13, height: 13, child: CircularProgressIndicator(strokeWidth: 1.8, color: AppColors.accentText)),
                  )
                : Icon(icon, size: 15, color: item.ok ? AppColors.textMuted : AppColors.error),
            const SizedBox(width: 8),
            Expanded(
              child: Text.rich(
                TextSpan(children: [
                  TextSpan(text: '$label ', style: TextStyle(color: AppColors.textSecondary, fontWeight: FontWeight.w600)),
                  TextSpan(text: item.text, style: TextStyle(color: item.ok ? AppColors.textMuted : AppColors.error, fontFamily: 'monospace')),
                ]),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12.5),
              ),
            ),
            if (hasDetails) Icon(Icons.chevron_right_rounded, size: 16, color: AppColors.textMuted),
          ],
        ),
      ),
    );
  }
}

/// Several tool steps in a row, folded into one line ("Read 4 files, edited 2 files"); open while ARO works on them.
class _ToolGroup extends StatelessWidget {
  final _ToolRun run;
  final bool expanded;
  final VoidCallback onToggle;

  /// The task is running: the step without a result yet shows a spinner.
  final bool running;
  const _ToolGroup({required this.run, required this.expanded, required this.onToggle, this.running = false});

  @override
  Widget build(BuildContext context) {
    final failed = run.items.where((i) => !i.ok).length;
    final (lastLabel, lastIcon) = _toolLabel(run.items.last);
    final busy = running && run.items.last.output == null;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 4),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            borderRadius: BorderRadius.circular(AppRadii.md),
            onTap: onToggle,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              child: Row(
                children: [
                  busy
                      ? SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 1.8, color: AppColors.accentText))
                      : Icon(lastIcon, size: 16, color: AppColors.textMuted),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      busy ? '${stepsSummary(run.items)} · $lastLabel ${run.items.last.text}' : '${stepsSummary(run.items)}${failed > 0 ? ' · $failed failed' : ''}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: failed > 0 ? AppColors.error : AppColors.textSecondary, fontSize: 13),
                    ),
                  ),
                  Icon(expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 18, color: AppColors.textMuted),
                ],
              ),
            ),
          ),
          if (expanded)
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 0, 10, 6),
              child: Column(children: [for (final item in run.items) _ToolTile(item: item, running: running && item.output == null)]),
            ),
        ],
      ),
    );
  }
}

void _showStep(BuildContext context, AgentTimelineItem item) {
  final (label, _) = _toolLabel(item);
  showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surfaceRaised,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
    builder: (sheetContext) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (context, controller) => ListView(
        controller: controller,
        padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
        children: [
          Row(
            children: [
              Expanded(child: Text(label, style: Theme.of(context).textTheme.titleLarge)),
              IconButton(icon: const Icon(Icons.close_rounded), onPressed: () => Navigator.pop(sheetContext)),
            ],
          ),
          Text(item.text, style: TextStyle(color: AppColors.textSecondary)),
          if (item.input != null) _CodeSection(title: 'Input', text: item.input!),
          if (item.output != null) _CodeSection(title: item.ok ? 'Output' : 'Output (failed)', text: item.output!),
          if (item.input == null && item.output == null)
            Padding(
              padding: const EdgeInsets.only(top: 16),
              child: Text('Details aren\'t available for this step (older steps keep only a summary).', style: TextStyle(color: AppColors.textMuted)),
            ),
        ],
      ),
    ),
  );
}

class _CodeSection extends StatelessWidget {
  final String title;
  final String text;
  const _CodeSection({required this.title, required this.text});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(child: Text(title, style: TextStyle(color: AppColors.textMuted, fontSize: 13))),
              IconButton(
                icon: const Icon(Icons.copy_rounded, size: 18),
                tooltip: tr('Copy'),
                onPressed: () {
                  Clipboard.setData(ClipboardData(text: text));
                  ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied')));
                },
              ),
            ],
          ),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppColors.canvas,
              borderRadius: BorderRadius.circular(AppRadii.md),
              border: Border.all(color: AppColors.border),
            ),
            child: SelectableText(text, style: TextStyle(fontFamily: 'monospace', fontSize: 12.5, color: AppColors.textPrimary, height: 1.35)),
          ),
        ],
      ),
    );
  }
}

/// A multiple-choice question from ARO; the recommended option comes first.
class _QuestionCard extends StatelessWidget {
  final PendingQuestion question;
  final void Function(String choice) onChoose;
  const _QuestionCard({required this.question, required this.onChoose});

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: question.plan ? AppColors.accent.withValues(alpha: 0.10) : AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.accent.withValues(alpha: 0.5)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Icon(question.plan ? Icons.checklist_rounded : Icons.help_outline_rounded, size: 16, color: AppColors.accentText),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  question.plan ? 'Plan ready: needs your OK (see the plan above)' : 'ARO is asking',
                  style: TextStyle(color: AppColors.accentText, fontSize: 12, fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(question.question, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
          const SizedBox(height: 10),
          for (final o in question.ordered)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: SizedBox(
                width: double.infinity,
                child: (o.recommended ? FilledButton.new : OutlinedButton.new)(
                  onPressed: () => onChoose(o.label),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    child: Column(
                      children: [
                        Text(o.recommended ? '${o.label} (Recommended)' : o.label, textAlign: TextAlign.center),
                        if (o.description != null)
                          Text(o.description!, textAlign: TextAlign.center, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w400)),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          Text('Or type your own answer below.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ],
      ),
    );
  }
}

/// How full ARO's working memory is for this task (older steps get shortened past this).
/// A round top-bar button with room around it.
class _BarButton extends StatelessWidget {
  final IconData icon;
  final String tooltip;
  final VoidCallback? onPressed;
  const _BarButton({required this.icon, required this.tooltip, this.onPressed});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(left: 6),
        child: IconButton(
          icon: Icon(icon, size: 21),
          tooltip: tr(tooltip),
          onPressed: onPressed,
          style: IconButton.styleFrom(
            fixedSize: const Size(42, 42),
            backgroundColor: Glass.fill,
            foregroundColor: AppColors.textPrimary,
            side: BorderSide(color: AppColors.isDark ? Glass.edge : AppColors.border),
          ),
        ),
      );
}

/// The send button: a green gradient circle.
class _SendButton extends StatelessWidget {
  final VoidCallback onPressed;
  final String tooltip;
  const _SendButton({required this.onPressed, this.tooltip = 'Send'});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(left: 4, bottom: 2),
        child: Tooltip(
          message: tooltip,
          child: Material(
            shape: const CircleBorder(),
            clipBehavior: Clip.antiAlias,
            color: Colors.transparent,
            child: Ink(
              width: 42,
              height: 42,
              decoration: BoxDecoration(shape: BoxShape.circle, gradient: AppColors.buttonGradient),
              child: InkWell(onTap: onPressed, child: Icon(Icons.arrow_upward_rounded, color: AppColors.onAccent, size: 22)),
            ),
          ),
        ),
      );
}

class _ContextMeter extends StatelessWidget {
  final double value;
  const _ContextMeter({required this.value});

  @override
  Widget build(BuildContext context) {
    final pct = (value * 100).round();
    return Tooltip(
      message: "ARO's working memory for this task is $pct% full. Older steps get shortened beyond this.",
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: SizedBox(
          width: 30,
          height: 30,
          child: Stack(
            alignment: Alignment.center,
            children: [
              CircularProgressIndicator(
                value: value,
                strokeWidth: 3,
                backgroundColor: AppColors.border,
                color: value > 0.85 ? AppColors.warning : AppColors.accentText,
              ),
              Text('$pct', style: TextStyle(fontSize: 10, color: AppColors.textSecondary)),
            ],
          ),
        ),
      ),
    );
  }
}

/// The working branch and pull request of this task, under the repo name.
class _BranchChip extends StatelessWidget {
  final String? branch;
  final String? prUrl;
  const _BranchChip({this.branch, this.prUrl});

  @override
  Widget build(BuildContext context) {
    final pr = prUrl == null ? null : RegExp(r'/pull/(\d+)').firstMatch(prUrl!)?.group(1);
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadii.pill),
      onTap: prUrl == null ? null : () => launchUrl(Uri.parse(prUrl!), mode: LaunchMode.externalApplication),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(color: Glass.tint, borderRadius: BorderRadius.circular(AppRadii.pill)),
        child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.call_split_rounded, size: 14, color: AppColors.accentText),
          const SizedBox(width: 5),
          Flexible(
            child: Text(
              [if (branch != null) branch!, if (pr != null) 'PR #$pr'].join(' · '),
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppColors.accentText),
            ),
          ),
        ],
      ),
      ),
    );
  }
}

/// Longest message the agent accepts (the server's limit, kept in step).
const int maxAgentMessageChars = 60000;

/// What to tell the user when the task can't be saved to their history.
String saveFailureMessage(Object error) {
  final text = error.toString();
  if (RegExp(r'permission[-_ ]denied', caseSensitive: false).hasMatch(text)) {
    return "This task couldn't be saved to your history: the app's database refused it (its access rules need an update). "
        'The task stays open here until you leave this screen.';
  }
  return "This task couldn't be saved to your history: ${text.replaceFirst(RegExp(r'^(\w*Exception|\w*Error|Bad state): '), '')}";
}
