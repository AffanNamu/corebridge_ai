import 'dart:convert';

import 'package:equatable/equatable.dart';

/// One line in an agent session's activity timeline.
class AgentTimelineItem extends Equatable {
  /// 'user' | 'text' | 'tool' | 'commit' | 'pr' | 'status' | 'error'
  final String kind;
  final String text;

  /// Tool name, commit SHA or PR number — depends on [kind].
  final String? detail;
  final bool ok;
  final String? url;
  final DateTime at;

  /// For tools: the full input (the command, the edit, the query).
  final String? input;

  /// For tools: the output, shortened in the middle when long.
  final String? output;

  /// For ARO's answers: the user's 👍 (1) or 👎 (-1), or null.
  final int? rating;

  const AgentTimelineItem({
    required this.kind,
    required this.text,
    this.detail,
    this.ok = true,
    this.url,
    required this.at,
    this.input,
    this.output,
    this.rating,
  });

  factory AgentTimelineItem.fromMap(Map<String, dynamic> map) {
    return AgentTimelineItem(
      kind: map['kind'] as String? ?? 'status',
      text: map['text'] as String? ?? '',
      detail: map['detail'] as String?,
      ok: map['ok'] as bool? ?? true,
      url: map['url'] as String?,
      at: DateTime.fromMillisecondsSinceEpoch((map['at'] as num?)?.toInt() ?? 0),
      input: map['input'] as String?,
      output: map['output'] as String?,
      rating: (map['rating'] as num?)?.toInt(),
    );
  }

  Map<String, dynamic> toMap() => {
        'kind': kind,
        'text': text,
        if (detail != null) 'detail': detail,
        'ok': ok,
        if (url != null) 'url': url,
        'at': at.millisecondsSinceEpoch,
        if (input != null) 'input': input,
        if (output != null) 'output': output,
        if (rating != null) 'rating': rating,
      };

  AgentTimelineItem copyWith({bool? ok, String? text, String? output, bool dropDetails = false, int? rating, bool clearRating = false}) =>
      AgentTimelineItem(
        kind: kind,
        text: text ?? this.text,
        detail: detail,
        ok: ok ?? this.ok,
        url: url,
        at: at,
        input: dropDetails ? null : input,
        output: dropDetails ? null : (output ?? this.output),
        rating: clearRating ? null : (rating ?? this.rating),
      );

  @override
  List<Object?> get props => [kind, text, detail, ok, url, at, input, output, rating];
}

/// A coding-agent session in one repository (GitHub, GitLab or Bitbucket). [stateJson] is the opaque
/// state the aro-agent function returns; it's sent back to continue.
class AgentSession extends Equatable {
  final String id;
  final String ownerId;

  /// The code host: 'github' (older sessions), 'gitlab' or 'bitbucket', and its address.
  final String provider;
  final String host;
  final String repoOwner;
  final String repoName;
  final String title;
  final String baseBranch;
  final String? workBranch;

  /// 'branch' (push to an aro/... branch) or 'direct' (push to [baseBranch]).
  final String pushMode;

  /// 'idle' | 'paused' | 'awaiting_confirmation' | 'awaiting_input' | 'error'
  final String status;
  final String? stateJson;
  final List<AgentTimelineItem> timeline;
  final int commitCount;
  final String? pullRequestUrl;
  final DateTime createdAt;
  final DateTime updatedAt;

  const AgentSession({
    required this.id,
    required this.ownerId,
    this.provider = 'github',
    this.host = 'github.com',
    required this.repoOwner,
    required this.repoName,
    required this.title,
    required this.baseBranch,
    this.workBranch,
    required this.pushMode,
    this.status = 'idle',
    this.stateJson,
    this.timeline = const [],
    this.commitCount = 0,
    this.pullRequestUrl,
    required this.createdAt,
    required this.updatedAt,
  });

  factory AgentSession.fromMap(String id, Map<String, dynamic> map) {
    return AgentSession(
      id: id,
      ownerId: map['ownerId'] as String,
      provider: map['provider'] as String? ?? 'github',
      host: map['host'] as String? ?? 'github.com',
      repoOwner: map['repoOwner'] as String,
      repoName: map['repoName'] as String,
      title: map['title'] as String? ?? 'Task',
      baseBranch: map['baseBranch'] as String? ?? 'main',
      workBranch: map['workBranch'] as String?,
      pushMode: map['pushMode'] as String? ?? 'branch',
      status: map['status'] as String? ?? 'idle',
      stateJson: map['stateJson'] as String?,
      timeline: ((map['timeline'] as List?) ?? const []).map((e) => AgentTimelineItem.fromMap(Map<String, dynamic>.from(e as Map))).toList(),
      commitCount: (map['commitCount'] as num?)?.toInt() ?? 0,
      pullRequestUrl: map['pullRequestUrl'] as String?,
      createdAt: DateTime.fromMillisecondsSinceEpoch((map['createdAt'] as num).toInt()),
      updatedAt: DateTime.fromMillisecondsSinceEpoch((map['updatedAt'] as num).toInt()),
    );
  }

  /// Firestore documents max out at 1 MB, so only the latest items are kept,
  /// and only the latest [maxDetailedSteps] steps keep their full input/output.
  static const int maxTimelineItems = 400;
  static const int maxDetailedSteps = 60;

  Map<String, dynamic> toMap() => fitDocument(_rawMap());

  /// Firestore rejects documents over 1 MiB, so the saved form is kept under
  /// [maxDocumentBytes]: first every step loses its full input/output, then the
  /// oldest steps go, and only as a last resort the resumable state is dropped
  /// (the task stays in history; continuing it starts from the branch).
  static const int maxDocumentBytes = 900 * 1024;

  static int documentBytes(Map<String, dynamic> map) => utf8.encode(jsonEncode(map)).length;

  static Map<String, dynamic> fitDocument(Map<String, dynamic> map, {int maxBytes = maxDocumentBytes}) {
    if (documentBytes(map) <= maxBytes) return map;
    final out = Map<String, dynamic>.from(map);
    var timeline = List<Map<String, dynamic>>.from((out['timeline'] as List).map((e) => Map<String, dynamic>.from(e as Map)));
    timeline = timeline
        .map((e) => e
          ..remove('input')
          ..remove('output'))
        .toList();
    out['timeline'] = timeline;
    while (documentBytes(out) > maxBytes && timeline.length > 20) {
      timeline = timeline.sublist(timeline.length ~/ 4);
      out['timeline'] = timeline;
    }
    if (documentBytes(out) > maxBytes) out['stateJson'] = null;
    return out;
  }

  Map<String, dynamic> _rawMap() {
    var items = timeline.length > maxTimelineItems ? timeline.sublist(timeline.length - maxTimelineItems) : timeline;
    var detailed = 0;
    items = items.reversed
        .map((e) => (e.input != null || e.output != null) && ++detailed > maxDetailedSteps ? e.copyWith(dropDetails: true) : e)
        .toList()
        .reversed
        .toList();
    return {
      'ownerId': ownerId,
      'provider': provider,
      'host': host,
      'repoOwner': repoOwner,
      'repoName': repoName,
      'repoFullName': '$repoOwner/$repoName',
      'title': title,
      'baseBranch': baseBranch,
      'workBranch': workBranch,
      'pushMode': pushMode,
      'status': status,
      'stateJson': stateJson,
      'timeline': items.map((e) => e.toMap()).toList(),
      'commitCount': commitCount,
      'pullRequestUrl': pullRequestUrl,
      'createdAt': createdAt.millisecondsSinceEpoch,
      'updatedAt': updatedAt.millisecondsSinceEpoch,
    };
  }

  AgentSession copyWith({
    String? id,
    String? workBranch,
    String? status,
    String? stateJson,
    List<AgentTimelineItem>? timeline,
    int? commitCount,
    String? pullRequestUrl,
    DateTime? updatedAt,
  }) {
    return AgentSession(
      id: id ?? this.id,
      ownerId: ownerId,
      provider: provider,
      host: host,
      repoOwner: repoOwner,
      repoName: repoName,
      title: title,
      baseBranch: baseBranch,
      workBranch: workBranch ?? this.workBranch,
      pushMode: pushMode,
      status: status ?? this.status,
      stateJson: stateJson ?? this.stateJson,
      timeline: timeline ?? this.timeline,
      commitCount: commitCount ?? this.commitCount,
      pullRequestUrl: pullRequestUrl ?? this.pullRequestUrl,
      createdAt: createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }

  /// Whether the task runs in Spec mode (read from the saved state).
  bool get specMode {
    final raw = stateJson;
    if (raw == null) return false;
    try {
      return (jsonDecode(raw) as Map)['specMode'] == true;
    } catch (_) {
      return false;
    }
  }

  /// The agent's plan for the current request, read from the saved state.
  AgentPlan? get plan {
    if (stateJson == null) return null;
    try {
      return AgentPlan.fromMap((jsonDecode(stateJson!) as Map<String, dynamic>)['plan']);
    } catch (_) {
      return null;
    }
  }

  /// The question waiting for the user's answer (status 'awaiting_input'), read from the saved state.
  PendingQuestion? get pendingQuestion {
    if (status != 'awaiting_input' || stateJson == null) return null;
    try {
      final run = (jsonDecode(stateJson!) as Map<String, dynamic>)['run'];
      if (run is! Map || run['phase'] != 'awaiting_answer') return null;
      return PendingQuestion.fromMap(Map<String, dynamic>.from(run), idKey: 'callId');
    } catch (_) {
      return null;
    }
  }

  /// The step waiting for the user's approval (status 'awaiting_confirmation'), read from the saved state.
  PendingApproval? get pendingApproval {
    if (status != 'awaiting_confirmation' || stateJson == null) return null;
    try {
      final run = (jsonDecode(stateJson!) as Map<String, dynamic>)['run'];
      if (run is! Map || run['phase'] != 'awaiting_confirmation') return null;
      return PendingApproval(
        id: run['callId'] as String? ?? '',
        tool: run['name'] as String? ?? '',
        summary: run['summary'] as String? ?? '',
        details: ((run['details'] as List?) ?? const []).map((e) => '$e').toList(),
      );
    } catch (_) {
      return null;
    }
  }

  @override
  List<Object?> get props => [id, repoOwner, repoName, status, stateJson, timeline, commitCount, pullRequestUrl, updatedAt];
}

/// The plan the agent writes before changing anything, kept up to date as it works. Larger plans also carry the
/// requirements, risks and success criteria (ECC-style planner).
class AgentPlan {
  final String goal;

  /// status is 'pending' | 'in_progress' | 'done' | 'skipped'; risk is 'low' | 'medium' | 'high' or null.
  final List<({String title, String status, List<String> files, String? risk})> steps;

  /// 'small' | 'medium' | 'large', when the agent sized the work.
  final String? complexity;
  final List<String> requirements;
  final List<String> risks;
  final List<String> successCriteria;
  final String? testing;

  const AgentPlan({
    required this.goal,
    required this.steps,
    this.complexity,
    this.requirements = const [],
    this.risks = const [],
    this.successCriteria = const [],
    this.testing,
  });

  int get done => steps.where((s) => s.status == 'done').length;

  static List<String> _strings(Object? v) => ((v as List?) ?? const []).map((x) => '$x'.trim()).where((x) => x.isNotEmpty).toList();

  static AgentPlan? fromMap(Object? raw) {
    if (raw is! Map) return null;
    final steps = ((raw['steps'] as List?) ?? const [])
        .whereType<Map>()
        .map((s) => (
              title: '${s['title'] ?? ''}',
              status: '${s['status'] ?? 'pending'}',
              files: _strings(s['files']),
              risk: s['risk'] is String ? s['risk'] as String : null,
            ))
        .where((s) => s.title.isNotEmpty)
        .toList();
    if (steps.isEmpty) return null;
    final risks = ((raw['risks'] as List?) ?? const [])
        .whereType<Map>()
        .map((r) =>
            [if (r['level'] is String) '${(r['level'] as String).toUpperCase()}:', '${r['risk'] ?? ''}', '→', '${r['mitigation'] ?? ''}'].join(' '))
        .toList();
    return AgentPlan(
      goal: '${raw['goal'] ?? ''}',
      steps: steps,
      complexity: raw['complexity'] is String ? raw['complexity'] as String : null,
      requirements: _strings(raw['requirements']),
      risks: risks,
      successCriteria: _strings(raw['successCriteria']),
      testing: raw['testing'] is String ? raw['testing'] as String : null,
    );
  }
}

/// A multiple-choice question from the agent (ask_user); the user can also type their own answer.
class PendingQuestion {
  final String id;
  final String question;
  final List<({String label, String? description})> options;
  final int? recommended;

  /// True when ARO is asking the user to approve its plan before it changes anything.
  final bool plan;
  const PendingQuestion({required this.id, required this.question, required this.options, this.recommended, this.plan = false});

  factory PendingQuestion.fromMap(Map<String, dynamic> data, {String idKey = 'id'}) {
    final options = ((data['options'] as List?) ?? const [])
        .whereType<Map>()
        .map((o) => (label: '${o['label'] ?? ''}', description: o['description'] as String?))
        .where((o) => o.label.isNotEmpty)
        .toList();
    final rec = (data['recommended'] as num?)?.toInt();
    return PendingQuestion(
      id: data[idKey] as String? ?? '',
      question: data['question'] as String? ?? '',
      options: options,
      recommended: rec != null && rec >= 0 && rec < options.length ? rec : null,
      plan: data['kind'] == 'plan_approval' || data['name'] == 'set_plan',
    );
  }

  /// Options with the recommended one first.
  List<({String label, String? description, bool recommended})> get ordered {
    final list = [
      for (var i = 0; i < options.length; i++) (label: options[i].label, description: options[i].description, recommended: i == recommended)
    ];
    list.sort((a, b) => (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0));
    return list;
  }
}

/// A risky step (opening a pull request, pushing to the base branch, deleting
/// files, touching CI or secrets…) the agent won't take without approval.
class PendingApproval {
  final String id;
  final String tool;
  final String summary;
  final List<String> details;
  const PendingApproval({required this.id, required this.tool, required this.summary, this.details = const []});

  factory PendingApproval.fromEvent(Map<String, dynamic> data) => PendingApproval(
        id: data['id'] as String? ?? '',
        tool: data['tool'] as String? ?? '',
        summary: data['summary'] as String? ?? '',
        details: ((data['details'] as List?) ?? const []).map((e) => '$e').toList(),
      );
}

/// One event streamed by the aro-agent Edge Function.
class AgentEvent {
  final String type;
  final Map<String, dynamic> data;
  const AgentEvent(this.type, this.data);

  String get text => (data['text'] ?? data['message'] ?? data['summary'] ?? '') as String;
}

/// The Library entry for what an ARO Code task produced (commits, a pull
/// request): a short Markdown record that links back to GitHub. Null when the
/// task changed nothing yet.
Map<String, dynamic>? agentResultAsset(AgentSession s) {
  if (s.commitCount == 0 && s.pullRequestUrl == null) return null;
  final commits = s.timeline.where((t) => t.kind == 'commit').toList();
  final texts = s.timeline.where((t) => t.kind == 'text' && t.text.trim().isNotEmpty);
  final String? lastText = texts.isEmpty ? null : texts.last.text.trim();
  final lines = <String>[
    '# ${s.title}',
    '',
    '- Repository: ${s.repoOwner}/${s.repoName}',
    '- Branch: ${s.workBranch ?? s.baseBranch}',
    '- Commits: ${s.commitCount}',
    if (s.pullRequestUrl != null) '- Pull request: ${s.pullRequestUrl}',
    if (commits.isNotEmpty) ...['', '## Commits', for (final c in commits) '- ${c.text}${c.url != null ? ' (${c.url})' : ''}'],
    if (lastText != null && lastText.isNotEmpty) ...['', '## Summary', lastText.length > 4000 ? '${lastText.substring(0, 4000)}…' : lastText],
  ];
  return {
    'kind': 'code',
    'title': s.pullRequestUrl != null ? 'PR: ${s.title}' : 'Changes: ${s.title}',
    'source': 'agent',
    'source_ref': s.id,
    'version': {
      'text': lines.join('\n'),
      'mime': 'text/markdown',
      'meta': {'repo': '${s.repoOwner}/${s.repoName}', 'branch': s.workBranch, 'pr_url': s.pullRequestUrl, 'commits': s.commitCount},
    },
  };
}
