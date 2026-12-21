import '../../domain/entities/agent_session.dart';

/// How ARO's work reads on the screen while it runs and after it: what a group of steps did in one line, and the live
/// line's words. The web app has the same in apps/web/src/lib/steps.ts.

/// "8s", "1m 12s", "1h 4m".
String workedTime(Duration d) {
  final s = d.inSeconds;
  if (s < 60) return '${s}s';
  if (s < 3600) return '${s ~/ 60}m ${s % 60}s';
  return '${s ~/ 3600}h ${(s % 3600) ~/ 60}m';
}

/// The live line's words: a long thought says so instead of showing the same word for a minute.
String liveText(String status, Duration sinceStatus) {
  if (!status.startsWith('Thinking')) return status;
  final s = sinceStatus.inSeconds;
  if (s < 15) return status;
  final about = status.startsWith('Thinking about the next step: ') ? ': ${status.substring('Thinking about the next step: '.length)}' : '…';
  if (s < 45) return 'Still thinking$about';
  return 'This one needs a longer thought$about';
}

const _groups = <String, (String verb, String one, String many)>{
  'read': ('Read', 'file', 'files'),
  'search': ('searched', 'time', 'times'),
  'write': ('wrote', 'file', 'files'),
  'edit': ('edited', 'file', 'files'),
  'delete': ('deleted', 'file', 'files'),
  'run': ('ran', 'command', 'commands'),
  'web': ('looked online', 'time', 'times'),
};

const _kinds = <String, String>{
  'read_file': 'read',
  'other_repo': 'read',
  'grep': 'search',
  'search_code': 'search',
  'find_files': 'search',
  'list_files': 'search',
  'write_file': 'write',
  'edit_file': 'edit',
  'apply_patch': 'edit',
  'delete_file': 'delete',
  'run_in_sandbox': 'run',
  'run_python': 'run',
  'web_search': 'web',
  'read_webpage': 'web',
  'lookup_docs': 'web',
};

/// A group of steps in words: "Read 4 files, edited 2 files, ran 1 command".
String stepsSummary(List<AgentTimelineItem> items) {
  final files = <String, Set<String>>{};
  final counts = <String, int>{};
  final other = <String>[];
  for (final (i, item) in items.indexed) {
    final kind = _kinds[item.detail];
    if (kind == null) {
      final word = switch (item.detail) {
        'set_plan' => 'updated the plan',
        'show_changes' => 'checked the changes',
        'commit_and_push' => 'committed',
        'create_pull_request' => 'opened a pull request',
        'work_in_parallel' => 'worked on several tasks at once',
        'check_in_browser' => 'checked it in a browser',
        'git_history' => 'looked at the history',
        'get_ci_status' => 'checked CI',
        _ => null,
      };
      if (word != null && item.ok && !other.contains(word)) other.add(word);
      if (word == null) counts['other'] = (counts['other'] ?? 0) + 1;
      continue;
    }
    // The same file read or edited twice counts once; line ranges ("a.dart:1-40") are the same file.
    final name = item.text.split(' — ').first.replaceFirst(RegExp(r':\d+-\d*$'), '');
    final set = files.putIfAbsent(kind, () => {});
    set.add(kind == 'search' || kind == 'run' || kind == 'web' ? '$i' : name);
    counts[kind] = set.length;
  }
  final parts = <String>[
    for (final MapEntry(key: kind, value: (verb, one, many)) in _groups.entries)
      if (counts[kind] != null)
        (kind == 'search' || kind == 'web') && counts[kind] == 1
            ? (kind == 'search' ? 'searched the code' : verb)
            : '$verb ${counts[kind]} ${counts[kind] == 1 ? one : many}',
    ...other,
    if (counts['other'] != null) '${counts['other']} other ${counts['other'] == 1 ? 'step' : 'steps'}',
  ];
  if (parts.isEmpty) return '${items.length} steps';
  final text = parts.join(', ');
  return text[0].toUpperCase() + text.substring(1);
}

/// A helper working at the same time as others (`task` events): one row per helper, updated in place.
/// Kept as kind "task": text = its title, input = what it is doing or what it said, output = null while it runs.
AgentTimelineItem taskItem(Map<String, dynamic> data, DateTime at) {
  final state = data['state'] as String? ?? 'running';
  final ms = (data['ms'] as num?)?.toInt() ?? 0;
  return AgentTimelineItem(
    kind: 'task',
    text: data['title'] as String? ?? 'Task',
    detail: data['id'] as String?,
    input: data['text'] as String?,
    output: state == 'running' ? null : workedTime(Duration(milliseconds: ms)),
    ok: state != 'error',
    at: at,
  );
}

/// Adds a helper's row, or updates the one it already has.
void upsertTask(List<AgentTimelineItem> timeline, AgentTimelineItem task) {
  final i = timeline.lastIndexWhere((t) => t.kind == 'task' && t.detail == task.detail);
  if (i < 0) {
    timeline.add(task);
  } else {
    timeline[i] = task;
  }
}
