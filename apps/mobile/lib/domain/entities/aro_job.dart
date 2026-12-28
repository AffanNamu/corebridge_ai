import 'package:equatable/equatable.dart';

DateTime? _date(Object? v) => v == null ? null : DateTime.tryParse('$v')?.toLocal();

/// A background job's state (docs/ARO_PLATFORM_PLAN.md §8.2).
enum JobState {
  waitingForUserApproval('waiting_for_user_approval', 'Waiting for your approval'),
  waitingForDependency('waiting_for_dependency', 'Waiting for the step before'),
  queued('queued', 'Queued'),
  planning('planning', 'Planning'),
  running('running', 'Running'),
  processing('processing', 'Processing'),
  reviewing('reviewing', 'Reviewing'),
  completed('completed', 'Done'),
  failed('failed', 'Failed'),
  cancelled('cancelled', 'Cancelled');

  final String wire;
  final String label;
  const JobState(this.wire, this.label);

  static JobState parse(String? v) => JobState.values.firstWhere((s) => s.wire == v, orElse: () => JobState.failed);

  bool get isTerminal => this == completed || this == failed || this == cancelled;
  bool get isActive => this == queued || this == planning || this == running || this == processing || this == reviewing;
}

class AroJob extends Equatable {
  final String id;
  final String? planId;
  final String engine;
  final String title;
  final JobState state;
  final String stage;
  final double progress;
  final String? errorMessage;
  final int quoteCredits;
  final String? assetId;
  final String? conversationId;
  final Map<String, dynamic> output;
  final DateTime? createdAt;
  final DateTime? completedAt;

  /// Where it stands in plain words, as the server says (docs/SEVERAL_JOBS.md): working, needs_you, waiting, paused, ready,
  /// done, failed or stopped. Null from an older server.
  final String? plain;

  /// A browser task's control lock while it runs: {owner: aro|user|paused, inputs, …}. Null for other jobs.
  final Map<String, dynamic>? control;

  const AroJob({
    required this.id,
    this.planId,
    required this.engine,
    required this.title,
    required this.state,
    this.stage = '',
    this.progress = 0,
    this.errorMessage,
    this.quoteCredits = 0,
    this.assetId,
    this.conversationId,
    this.output = const {},
    this.createdAt,
    this.completedAt,
    this.control,
    this.plain,
  });

  factory AroJob.fromMap(Map<String, dynamic> m) => AroJob(
        id: m['id'] as String,
        planId: m['plan_id'] as String?,
        engine: (m['engine'] as String?) ?? '',
        title: (m['title'] as String?) ?? 'Job',
        state: JobState.parse(m['state'] as String?),
        stage: (m['stage'] as String?) ?? '',
        progress: (m['progress'] as num?)?.toDouble() ?? 0,
        errorMessage: m['error_message'] as String?,
        quoteCredits: (m['quote_credits'] as num?)?.toInt() ?? 0,
        assetId: m['asset_id'] as String?,
        conversationId: m['conversation_id'] as String?,
        output: m['output'] is Map ? Map<String, dynamic>.from(m['output'] as Map) : const {},
        createdAt: _date(m['created_at']),
        completedAt: _date(m['completed_at']),
        control: m['control'] is Map ? Map<String, dynamic>.from(m['control'] as Map) : null,
        plain: m['plain'] as String?,
      );

  /// Who is using a browser task's page: 'aro', 'user' (took control) or 'paused'.
  String get controlOwner => switch (control?['owner']) { 'user' => 'user', 'paused' => 'paused', _ => 'aro' };

  /// Its state in the words people use; the same words on the website (apps/web/src/lib/jobStates.ts).
  String get plainWord => switch (plain) {
        'working' => 'Working',
        'needs_you' => 'Needs you',
        'waiting' => 'Waiting its turn',
        'paused' => 'Paused',
        'ready' => 'Ready to check',
        'done' => 'Done',
        'failed' => 'Not finished',
        'stopped' => 'Stopped',
        _ => state.label,
      };

  /// What to show under the title right now.
  String get statusLine {
    if (state == JobState.failed) return errorMessage ?? 'Failed';
    if (state.isActive && state != JobState.queued && stage.isNotEmpty) return stage;
    return plainWord;
  }

  @override
  List<Object?> get props => [id, state, stage, progress, errorMessage, assetId, controlOwner, plain];
}

/// A plan ARO proposed: one or more jobs, approved together.
class AroPlan extends Equatable {
  final String id;
  final String title;
  final String summary;
  final List<String> notes;
  final String state;
  final int totalCredits;
  final List<AroJob> jobs;

  const AroPlan({
    required this.id,
    required this.title,
    this.summary = '',
    this.notes = const [],
    required this.state,
    this.totalCredits = 0,
    this.jobs = const [],
  });

  factory AroPlan.fromMap(Map<String, dynamic> m) => AroPlan(
        id: m['id'] as String,
        title: (m['title'] as String?) ?? 'Plan',
        summary: (m['summary'] as String?) ?? '',
        notes: ((m['notes'] as List?) ?? const []).map((e) => '$e').toList(),
        state: (m['state'] as String?) ?? 'proposed',
        totalCredits: (m['total_credits'] as num?)?.toInt() ?? 0,
        jobs: ((m['jobs'] as List?) ?? const []).map((e) => AroJob.fromMap(Map<String, dynamic>.from(e as Map))).toList(),
      );

  bool get isProposed => state == 'proposed';
  bool get isRunning => jobs.any((j) => !j.state.isTerminal && j.state != JobState.waitingForUserApproval);
  bool get isFinished => state != 'proposed' && jobs.every((j) => j.state.isTerminal);

  /// Overall progress: each job counts equally.
  double get progress => jobs.isEmpty ? 0 : jobs.map((j) => j.state == JobState.completed ? 1.0 : j.progress).reduce((a, b) => a + b) / jobs.length;

  @override
  List<Object?> get props => [id, state, jobs, notes];
}

/// A picture of the page after the user's own input while they control a browser task. It comes straight back to
/// the app and is never saved.
class BrowserFrame {
  final List<int> bytes;
  final String mime;
  final String url;
  final String title;
  const BrowserFrame({required this.bytes, required this.mime, this.url = '', this.title = ''});
}
