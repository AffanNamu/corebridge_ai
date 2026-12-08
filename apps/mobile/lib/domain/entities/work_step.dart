import 'package:equatable/equatable.dart';

/// A page, source or document a step used ("Flutter 4.2 released", with its link).
class WorkStepItem extends Equatable {
  final String title;
  final String? url;
  const WorkStepItem({required this.title, this.url});

  static WorkStepItem? fromMap(Object? raw) {
    if (raw is! Map) return null;
    final title = '${raw['title'] ?? ''}'.trim();
    final url = raw['url'] is String ? raw['url'] as String : null;
    if (title.isEmpty && url == null) return null;
    return WorkStepItem(title: title.isEmpty ? url! : title, url: url);
  }

  Map<String, dynamic> toMap() => {'title': title, if (url != null) 'url': url};

  @override
  List<Object?> get props => [title, url];
}

/// One thing ARO did while answering: "Searched the web · 5 results", "Read 2 pages", "Thought for 8s".
/// The server streams it as a `step` frame (supabase/functions/_shared/steps.ts), first as running and then, with the
/// same id, as done or error. "think" steps are added by the app from how long the model took to start writing.
class WorkStep extends Equatable {
  final String id;

  /// search, read, docs, memory, help, compute, verify, review, continue, plan, think.
  final String kind;
  final String title;
  final String? detail;

  /// running, done or error.
  final String state;

  /// How long it took, once it has ended.
  final int? ms;
  final List<WorkStepItem> items;

  const WorkStep({
    required this.id,
    required this.kind,
    required this.title,
    this.detail,
    this.state = 'done',
    this.ms,
    this.items = const [],
  });

  bool get isRunning => state == 'running';
  bool get failed => state == 'error';

  static WorkStep? fromMap(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'];
    final title = raw['title'];
    if (id is! String || title is! String || id.isEmpty) return null;
    final state = raw['state'];
    return WorkStep(
      id: id,
      kind: raw['kind'] is String ? raw['kind'] as String : 'step',
      title: title,
      detail: raw['detail'] is String && (raw['detail'] as String).isNotEmpty ? raw['detail'] as String : null,
      state: state == 'running' || state == 'error' ? state as String : 'done',
      ms: (raw['ms'] as num?)?.toInt(),
      items: ((raw['items'] as List?) ?? const []).map(WorkStepItem.fromMap).whereType<WorkStepItem>().toList(),
    );
  }

  static List<WorkStep> listFrom(Object? raw) =>
      raw is List ? raw.map(WorkStep.fromMap).whereType<WorkStep>().toList() : const [];

  Map<String, dynamic> toMap() => {
        'id': id,
        'kind': kind,
        'title': title,
        if (detail != null) 'detail': detail,
        'state': state,
        if (ms != null) 'ms': ms,
        if (items.isNotEmpty) 'items': items.map((i) => i.toMap()).toList(),
      };

  /// [steps] with [step] added, or replacing the step with the same id (running → done).
  static List<WorkStep> upsert(List<WorkStep> steps, WorkStep step) {
    final i = steps.indexWhere((s) => s.id == step.id);
    if (i == -1) return [...steps, step];
    return [...steps]..[i] = step;
  }

  /// When the answer ends, steps still marked running did not finish.
  static List<WorkStep> settle(List<WorkStep> steps) =>
      [for (final s in steps) s.isRunning ? WorkStep(id: s.id, kind: s.kind, title: s.title, detail: s.detail, state: 'error', ms: s.ms, items: s.items) : s];

  @override
  List<Object?> get props => [id, kind, title, detail, state, ms, items];
}

/// "0.4s", "8s", "1m 2s".
String stepDuration(int ms) {
  if (ms < 1000) return '${(ms / 1000).toStringAsFixed(1)}s';
  final s = (ms / 1000).round();
  if (s < 60) return '${s}s';
  return '${s ~/ 60}m ${s % 60}s';
}
