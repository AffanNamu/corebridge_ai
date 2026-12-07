import 'agent_session.dart';

/// A Workspace session in ARO Code ("Create with tools"): no repository. Kept in the agentSessions collection with
/// kind "workspace". [stateJson] is the opaque state aro-studio returns; it is sent back to continue.
class WorkspaceSession {
  final String id;
  final String ownerId;
  final String title;

  /// idle | running | awaiting_confirmation | paused | completed | failed | error
  final String status;
  final String? stateJson;
  final List<AgentTimelineItem> timeline;
  final DateTime createdAt;
  final DateTime updatedAt;

  const WorkspaceSession({
    required this.id,
    required this.ownerId,
    required this.title,
    this.status = 'idle',
    this.stateJson,
    this.timeline = const [],
    required this.createdAt,
    required this.updatedAt,
  });

  /// Firestore documents are capped at 1 MB: keep the newest steps and shorten old outputs.
  static const maxTimeline = 300;

  factory WorkspaceSession.fromMap(String id, Map<String, dynamic> m) => WorkspaceSession(
        id: id,
        ownerId: m['ownerId'] as String? ?? '',
        title: m['title'] as String? ?? 'Workspace',
        status: m['status'] as String? ?? 'idle',
        stateJson: m['stateJson'] as String?,
        timeline: (m['timeline'] as List? ?? const [])
            .whereType<Map>()
            .map((t) => AgentTimelineItem.fromMap(Map<String, dynamic>.from(t)))
            .toList(),
        createdAt: DateTime.fromMillisecondsSinceEpoch((m['createdAt'] as num?)?.toInt() ?? 0),
        updatedAt: DateTime.fromMillisecondsSinceEpoch((m['updatedAt'] as num?)?.toInt() ?? 0),
      );

  Map<String, dynamic> toMap() {
    final items = timeline.length > maxTimeline ? timeline.sublist(timeline.length - maxTimeline) : timeline;
    return {
      'ownerId': ownerId,
      'kind': 'workspace',
      'repoFullName': '',
      'title': title,
      'status': status,
      if (stateJson != null) 'stateJson': stateJson,
      'timeline': [
        for (final (i, t) in items.indexed) (i < items.length - 40 ? t.copyWith(dropDetails: true) : t).toMap(),
      ],
      'createdAt': createdAt.millisecondsSinceEpoch,
      'updatedAt': updatedAt.millisecondsSinceEpoch,
    };
  }

  WorkspaceSession copyWith({String? id, String? title, String? status, String? stateJson, List<AgentTimelineItem>? timeline, DateTime? updatedAt}) =>
      WorkspaceSession(
        id: id ?? this.id,
        ownerId: ownerId,
        title: title ?? this.title,
        status: status ?? this.status,
        stateJson: stateJson ?? this.stateJson,
        timeline: timeline ?? this.timeline,
        createdAt: createdAt,
        updatedAt: updatedAt ?? this.updatedAt,
      );
}
