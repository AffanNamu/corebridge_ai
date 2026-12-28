import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:intl/intl.dart';

import '../../core/l10n/ui.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';
import 'screenshot_strip.dart';

/// What ARO is waiting for in a background build: an answer to a question, or approval for an action.
class BuildWaiting {
  final bool isQuestion;
  final String text;
  final List<String> options;
  final int? recommended;
  final List<String> details;
  final bool planApproval;

  /// Asked by the build itself: 'budget' (its limit is reached) or 'paused' (the user paused it).
  final String? own;
  const BuildWaiting(
      {required this.isQuestion, required this.text, this.options = const [], this.recommended, this.details = const [], this.planApproval = false, this.own});
}

class BuildCommit {
  final String sha;
  final String url;
  final String message;
  const BuildCommit(this.sha, this.url, this.message);
}

/// Model use of a build so far (every model call of every round, retries included).
class BuildUsage {
  final int calls;
  final int tokens;
  final double costUsd;
  const BuildUsage({required this.calls, required this.tokens, required this.costUsd});

  String get text {
    final t = tokens >= 1000000
        ? '${(tokens / 1000000).toStringAsFixed(1)}M'
        : tokens >= 1000
            ? '${(tokens / 1000).round()}k'
            : '$tokens';
    final cost = costUsd <= 0 ? '' : ' · about \$${costUsd < 0.01 ? costUsd.toStringAsFixed(4) : costUsd.toStringAsFixed(2)}';
    return 'Model use: $calls call${calls == 1 ? '' : 's'} · $t tokens$cost';
  }
}

/// One entry of the audit log (aro_audit_list): who did what, when.
class BuildActivity {
  final DateTime? at;
  final String actor;
  final String action;
  final String? target;
  final Map<String, dynamic> detail;
  const BuildActivity({this.at, required this.actor, required this.action, this.target, this.detail = const {}});

  factory BuildActivity.fromMap(Map<String, dynamic> m) => BuildActivity(
        at: DateTime.tryParse('${m['at'] ?? ''}')?.toLocal(),
        actor: '${m['actor'] ?? 'system'}',
        action: '${m['action'] ?? ''}',
        target: m['target'] as String?,
        detail: m['detail'] is Map ? Map<String, dynamic>.from(m['detail'] as Map) : const {},
      );

  /// In plain words.
  String get text => switch (action) {
        'build.started' => 'You started the build on ${target ?? 'the repository'}',
        'secret.stored' => 'Your GitHub key was stored, encrypted for this build only',
        'secret.used' => 'ARO used your GitHub key (round ${detail['round'] ?? '?'})',
        'secret.deleted' => 'Your GitHub key was deleted',
        'build.waiting' => target == null ? 'ARO waited for you' : 'ARO waited for you: $target',
        'build.answered' => 'You answered: ${detail['answer'] ?? ''}',
        'build.approved' => target == null ? 'You approved what ARO asked' : 'You approved: $target',
        'build.declined' => target == null ? 'You declined what ARO asked' : 'You declined: $target',
        'build.recovered' => 'ARO picked up where a cut-off round left off',
        'github.commit' => 'ARO committed "${detail['message'] ?? ''}" to ${target ?? ''}',
        'github.pull_request' => 'ARO opened a pull request',
        'github.blocked' => 'ARO was stopped from doing this on GitHub: ${detail['why'] ?? target ?? ''}',
        'github.stopped' => 'A GitHub change was not made because the build had stopped',
        'build.paused' => 'You paused the build',
        'build.finished' => 'The build finished',
        'build.failed' => 'The build stopped with work left',
        'job.cancelled' => 'You stopped the build',
        _ => action,
      };
}

/// A background build (the code.project job), read from the job's live output (aro-jobs/code_engine.ts).
class ServerBuild {
  final AroJob job;
  final String repo;
  final String? branch;
  final String? goal;
  final List<({String title, String status})> steps;
  final List<BuildCommit> commits;
  final String? pullRequestUrl;
  final BuildWaiting? waiting;
  final String? summary;
  final String? report;
  final BuildUsage? usage;

  /// Screenshots of the real product, taken in a browser from the build's own branch.
  final List<AgentScreenshot> pictures;

  /// Why there is no picture of a page that changed, in plain words.
  final String? noPicture;

  /// What the user said while it worked.
  final List<String> notes;
  final double? budgetUsd;
  final bool nearLimit;
  final ({String owns, List<String> limits, List<String> done})? brief;

  const ServerBuild({
    required this.job,
    required this.repo,
    this.branch,
    this.goal,
    this.steps = const [],
    this.commits = const [],
    this.pullRequestUrl,
    this.waiting,
    this.summary,
    this.report,
    this.usage,
    this.pictures = const [],
    this.noPicture,
    this.notes = const [],
    this.budgetUsd,
    this.nearLimit = false,
    this.brief,
  });

  factory ServerBuild.fromJob(AroJob job) {
    final o = job.output;
    final plan = o['plan'] is Map ? Map<String, dynamic>.from(o['plan'] as Map) : null;
    final w = o['waiting'] is Map ? Map<String, dynamic>.from(o['waiting'] as Map) : null;
    final pr = o['pull_request'] is Map ? Map<String, dynamic>.from(o['pull_request'] as Map) : null;
    final u = o['usage'] is Map ? Map<String, dynamic>.from(o['usage'] as Map) : null;
    return ServerBuild(
      job: job,
      repo: o['repo'] as String? ?? job.title.split(' · ').first,
      branch: o['branch'] as String?,
      goal: plan?['goal'] as String?,
      steps: [
        for (final s in (plan?['steps'] as List? ?? const []))
          if (s is Map) (title: '${s['title'] ?? ''}', status: '${s['status'] ?? 'pending'}'),
      ],
      commits: [
        for (final c in (o['commits'] as List? ?? const []))
          if (c is Map) BuildCommit('${c['sha'] ?? ''}', '${c['url'] ?? ''}', '${c['message'] ?? ''}'.split('\n').first),
      ],
      pullRequestUrl: pr?['url'] as String?,
      waiting: w == null
          ? null
          : BuildWaiting(
              isQuestion: w['kind'] == 'question',
              text: '${w['text'] ?? ''}',
              options: [
                for (final x in (w['options'] as List? ?? const []))
                  if (x is Map) '${x['label'] ?? ''}' else '$x'
              ],
              recommended: (w['recommended'] as num?)?.toInt(),
              details: [for (final d in (w['details'] as List? ?? const [])) '$d'],
              planApproval: w['plan_approval'] == true,
              own: w['own'] as String?,
            ),
      summary: o['summary'] as String?,
      report: o['report'] as String?,
      pictures: AgentScreenshot.fromList(o['pictures']),
      noPicture: o['no_picture'] as String?,
      notes: [
        for (final n in (o['notes'] as List? ?? const []))
          if (n is Map) '${n['text'] ?? ''}',
      ],
      budgetUsd: (o['budget_usd'] as num?)?.toDouble(),
      nearLimit: o['near_limit'] == true,
      brief: o['brief'] is Map
          ? (
              owns: '${(o['brief'] as Map)['owns'] ?? ''}',
              limits: [for (final x in ((o['brief'] as Map)['limits'] as List? ?? const [])) '$x'],
              done: [for (final x in ((o['brief'] as Map)['done'] as List? ?? const [])) '$x'],
            )
          : null,
      usage: u == null || (u['calls'] as num? ?? 0) == 0
          ? null
          : BuildUsage(
              calls: (u['calls'] as num).toInt(),
              tokens: ((u['input_tokens'] as num? ?? 0) + (u['output_tokens'] as num? ?? 0)).toInt(),
              costUsd: (u['cost_usd'] as num? ?? 0).toDouble(),
            ),
    );
  }

  /// Waiting for the user (the job state the server uses for both plan approval and a build's question).
  bool get isWaiting => job.state == JobState.waitingForUserApproval && waiting != null;
  bool get isActive => job.state.isActive;
  bool get canCancel => !job.state.isTerminal;
  int get stepsDone => steps.where((s) => s.status == 'done' || s.status == 'skipped').length;

  bool get isPaused => isWaiting && waiting!.own == 'paused';
  bool get isReady => job.plain == 'ready';

  /// Honest status in plain words (docs/SEVERAL_JOBS.md).
  String get label => job.plain != null
      ? job.plainWord
      : switch (job.state) {
          JobState.completed => 'Done',
          JobState.failed => 'Not finished',
          JobState.cancelled => 'Stopped',
          JobState.waitingForUserApproval => isWaiting ? 'Needs you' : 'Waiting its turn',
          JobState.queued => 'Waiting its turn',
          _ => 'Working',
        };
}

/// One background build: status, plan with ticks, commits, pull request, and ARO's question with answer buttons.
class ServerBuildCard extends StatefulWidget {
  final ServerBuild build;
  final Future<void> Function(Map<String, dynamic> reply) onReply;
  final VoidCallback onCancel;
  final Future<void> Function(String url) onOpen;

  /// The build's audit log (newest first).
  final Future<List<BuildActivity>> Function()? onActivity;

  /// Says something to the build while it works; true when it was sent.
  final Future<bool> Function(String text)? onTell;
  final VoidCallback? onPause;

  /// The user looked at the finished work and is happy with it.
  final VoidCallback? onAccept;

  /// Starts the next build from this one's branch with what should change; true when it started.
  final Future<bool> Function(String text)? onChange;
  const ServerBuildCard(
      {super.key,
      required this.build,
      required this.onReply,
      required this.onCancel,
      required this.onOpen,
      this.onActivity,
      this.onTell,
      this.onPause,
      this.onAccept,
      this.onChange});

  @override
  State<ServerBuildCard> createState() => _ServerBuildCardState();
}

class _ServerBuildCardState extends State<ServerBuildCard> {
  final _answer = TextEditingController();
  final _note = TextEditingController();
  bool _sending = false;

  @override
  void dispose() {
    _answer.dispose();
    _note.dispose();
    super.dispose();
  }

  Future<void> _reply(Map<String, dynamic> reply) async {
    setState(() => _sending = true);
    try {
      await widget.onReply(reply);
      _answer.clear();
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  /// While it works, the user's words join it; when it is ready to check, they start the next round.
  Future<void> _say(Future<bool> Function(String text) send) async {
    final text = _note.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      if (await send(text)) _note.clear();
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  void _showBrief(({String owns, List<String> limits, List<String> done}) brief) => showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (ctx) => SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('What ARO works by', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 16)),
              for (final (title, lines) in [
                ('It owns', [brief.owns]),
                ('Limits', brief.limits),
                ('Finished means', brief.done),
              ]) ...[
                const SizedBox(height: 14),
                Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
                for (final line in lines)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(line, style: TextStyle(color: AppColors.textSecondary, height: 1.4)),
                  ),
              ],
            ]),
          ),
        ),
      );

  void _showReport(String report) => showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (ctx) => DraggableScrollableSheet(
          expand: false,
          initialChildSize: 0.8,
          builder: (ctx, scroll) => SingleChildScrollView(
            controller: scroll,
            padding: const EdgeInsets.all(16),
            child: MarkdownBody(data: report, selectable: true),
          ),
        ),
      );

  void _showActivity(Future<List<BuildActivity>> Function() load) => showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (ctx) => DraggableScrollableSheet(
          expand: false,
          initialChildSize: 0.7,
          builder: (ctx, scroll) => FutureBuilder<List<BuildActivity>>(
            future: load(),
            builder: (ctx, snap) {
              if (snap.hasError) return Padding(padding: const EdgeInsets.all(16), child: Text("Couldn't load the activity: ${snap.error}"));
              if (!snap.hasData) return const Center(child: CircularProgressIndicator());
              final items = snap.data!;
              return ListView(controller: scroll, padding: const EdgeInsets.all(16), children: [
                const Text('Activity', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 16)),
                const SizedBox(height: 4),
                Text('Everything important this build did, newest first. Your key itself is never shown or logged.',
                    style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                const SizedBox(height: 8),
                if (items.isEmpty) Text('Nothing yet.', style: TextStyle(color: AppColors.textSecondary)),
                for (final a in items)
                  ListTile(
                    key: ValueKey('activity-${a.action}'),
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(
                      switch (a.actor) { 'user' => Icons.person_outline_rounded, 'aro' => Icons.smart_toy_outlined, _ => Icons.lock_outline_rounded },
                      size: 18,
                      color: a.action == 'github.blocked' ? AppColors.error : AppColors.textMuted,
                    ),
                    title: Text(a.text, style: const TextStyle(fontSize: 13)),
                    subtitle: a.at == null ? null : Text(DateFormat.MMMd().add_jms().format(a.at!), style: const TextStyle(fontSize: 11)),
                  ),
              ]);
            },
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final b = widget.build;
    final job = b.job;
    final color = switch (job.state) {
      JobState.completed => b.isReady ? AppColors.accentText : AppColors.success,
      JobState.failed => AppColors.error,
      JobState.cancelled => AppColors.warning,
      JobState.waitingForUserApproval => AppColors.warning,
      _ => AppColors.accentText,
    };
    final when = job.createdAt == null ? '' : DateFormat.MMMd().add_jm().format(job.createdAt!);
    final w = b.waiting;
    final send = b.isReady ? widget.onChange : (b.isActive || b.isPaused) ? widget.onTell : null;
    return Card(
      key: ValueKey('build-${job.id}'),
      color: AppColors.surface,
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            if (b.isActive)
              const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
            else
              Icon(Icons.circle, size: 10, color: color),
            const SizedBox(width: 8),
            Expanded(child: Text(b.label, style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 13))),
            const SizedBox(width: 8),
            Text(when, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ]),
          const SizedBox(height: 6),
          Text(job.title.contains(' · ') ? job.title.split(' · ').skip(1).join(' · ') : job.title,
              style: const TextStyle(fontWeight: FontWeight.w600)),
          if (b.isActive && job.stage.isNotEmpty && job.stage != b.label)
            Padding(padding: const EdgeInsets.only(top: 4), child: Text(job.stage, style: TextStyle(color: AppColors.textSecondary))),
          if (job.state == JobState.failed && job.errorMessage != null)
            Padding(padding: const EdgeInsets.only(top: 4), child: Text(job.errorMessage!, style: TextStyle(color: AppColors.error))),
          if (b.pictures.isNotEmpty)
            Padding(
                padding: const EdgeInsets.only(top: 6),
                child: ScreenshotStrip.of(b.pictures, key: const ValueKey('build-pictures'), title: 'Pictures of the real product, not drawings')),
          if (b.noPicture != null)
            Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(b.noPicture!, key: const ValueKey('build-no-picture'), style: TextStyle(color: AppColors.warning, fontSize: 13))),
          if (b.steps.isNotEmpty) ...[
            const SizedBox(height: 8),
            LinearProgressIndicator(
                value: b.steps.isEmpty ? null : b.stepsDone / b.steps.length, minHeight: 4, borderRadius: BorderRadius.circular(2)),
            const SizedBox(height: 6),
            Text('Plan: ${b.stepsDone} of ${b.steps.length} steps done', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            for (final s in b.steps)
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(
                    switch (s.status) {
                      'done' => Icons.check_circle_rounded,
                      'in_progress' => Icons.timelapse_rounded,
                      'skipped' => Icons.remove_circle_outline_rounded,
                      _ => Icons.radio_button_unchecked_rounded,
                    },
                    size: 16,
                    color: s.status == 'done' ? AppColors.success : AppColors.textMuted,
                  ),
                  const SizedBox(width: 6),
                  Expanded(child: Text(s.title, style: TextStyle(fontSize: 13, color: AppColors.textSecondary))),
                ]),
              ),
          ],
          if (b.isWaiting && w != null) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: AppColors.accentText.withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(AppRadii.md),
              ),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(
                    switch (w.own) {
                      'paused' => 'You paused it',
                      'budget' => 'Its limit is reached',
                      _ => w.isQuestion ? (w.planApproval ? 'ARO wants your OK on its plan' : 'ARO asks') : 'ARO wants to go ahead with this',
                    },
                    style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                const SizedBox(height: 4),
                Text(w.text, style: const TextStyle(fontWeight: FontWeight.w600)),
                for (final d in w.details.take(8)) Text('• $d', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                const SizedBox(height: 8),
                if (w.isQuestion) ...[
                  Wrap(spacing: 6, runSpacing: 6, children: [
                    for (final (i, o) in w.options.indexed)
                      ActionChip(
                        key: ValueKey('build-option-$i'),
                        label: Text(i == w.recommended ? '$o (recommended)' : o),
                        onPressed: _sending ? null : () => _reply({'choice': o}),
                      ),
                  ]),
                  Row(children: [
                    Expanded(
                      child: TextField(
                        key: const ValueKey('build-answer'),
                        controller: _answer,
                        decoration: const InputDecoration(hintText: 'Or write your answer', isDense: true),
                      ),
                    ),
                    IconButton(
                      tooltip: tr('Send'),
                      icon: const Icon(Icons.send_rounded),
                      onPressed: _sending ? null : () => _answer.text.trim().isEmpty ? null : _reply({'choice': _answer.text.trim()}),
                    ),
                  ]),
                ] else
                  Wrap(spacing: 8, children: [
                    FilledButton(
                        key: const ValueKey('build-approve'),
                        onPressed: _sending ? null : () => _reply({'approve': true}),
                        child: Text(switch (w.own) { 'paused' => 'Continue', 'budget' => 'Go on', _ => 'Approve' })),
                    if (w.own != 'paused')
                      OutlinedButton(
                          key: const ValueKey('build-decline'),
                          onPressed: _sending ? null : () => _reply({'approve': false}),
                          child: Text(w.own == 'budget' ? 'End it here' : 'Decline')),
                  ]),
              ]),
            ),
          ],
          if (b.commits.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text('${b.commits.length} commit${b.commits.length == 1 ? '' : 's'}${b.branch != null ? ' on ${b.branch}' : ''}',
                style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            for (final c in b.commits.reversed.take(3))
              InkWell(
                onTap: c.url.isEmpty ? null : () => widget.onOpen(c.url),
                child: Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: Text('${c.sha.length >= 7 ? c.sha.substring(0, 7) : c.sha}  ${c.message}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, color: AppColors.textSecondary, fontFamily: 'monospace')),
                ),
              ),
          ],
          if (b.notes.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text('What you added on the way', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            for (final n in b.notes.reversed.take(3).toList().reversed)
              PlainText(n, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: AppColors.textSecondary)),
          ],
          if (b.usage != null)
            Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('${b.usage!.text}${b.budgetUsd == null ? '' : ' · asks you at \$${b.budgetUsd!.toStringAsFixed(2)}'}',
                    key: const ValueKey('build-usage'), style: TextStyle(color: b.nearLimit ? AppColors.warning : AppColors.textMuted, fontSize: 12))),
          if (job.state == JobState.completed && b.summary != null)
            Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(b.summary!, maxLines: 6, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary))),
          if (send != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Row(children: [
                Expanded(
                  child: TextField(
                    key: const ValueKey('build-note'),
                    controller: _note,
                    minLines: 1,
                    maxLines: 4,
                    maxLength: 4000,
                    decoration: InputDecoration(
                        hintText: b.isReady ? 'What should change?' : 'Tell ARO something', isDense: true, counterText: ''),
                  ),
                ),
                IconButton(
                  key: const ValueKey('build-note-send'),
                  tooltip: tr('Send'),
                  icon: const Icon(Icons.send_rounded),
                  onPressed: _sending ? null : () => _say(send),
                ),
              ]),
            ),
          const SizedBox(height: 6),
          Wrap(spacing: 8, runSpacing: 4, children: [
            if (b.isReady && widget.onAccept != null)
              FilledButton(key: const ValueKey('build-accept'), onPressed: widget.onAccept, child: const Text('Looks good')),
            if (b.isActive && widget.onPause != null)
              TextButton.icon(
                  key: const ValueKey('build-pause'),
                  onPressed: widget.onPause,
                  icon: const Icon(Icons.pause_rounded, size: 18),
                  label: const Text('Pause')),
            if (b.brief != null)
              TextButton(key: const ValueKey('build-brief'), onPressed: () => _showBrief(b.brief!), child: const Text('Rules')),
            if (b.pullRequestUrl != null)
              FilledButton.tonalIcon(
                  onPressed: () => widget.onOpen(b.pullRequestUrl!),
                  icon: const Icon(Icons.merge_type_rounded, size: 18),
                  label: const Text('Pull request')),
            if (b.report != null)
              TextButton(key: const ValueKey('build-report'), onPressed: () => _showReport(b.report!), child: const Text('Report')),
            if (widget.onActivity != null)
              TextButton(key: const ValueKey('build-activity'), onPressed: () => _showActivity(widget.onActivity!), child: const Text('Activity')),
            TextButton(onPressed: () => widget.onOpen('https://github.com/${b.repo}'), child: const Text('Open on GitHub')),
            if (b.canCancel) TextButton(onPressed: widget.onCancel, child: Text('Stop', style: TextStyle(color: AppColors.error))),
          ]),
        ]),
      ),
    );
  }
}
