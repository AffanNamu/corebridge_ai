/// A background ARO Code task: a GitHub issue that calls @aro, worked on by the repository's own
/// GitHub runner (the ARO action). Several can run at once, each on its own branch, while the app is closed.
enum BackgroundTaskState { queued, stalled, working, done, question, paused, stopped }

class AroBackgroundTask {
  static const titlePrefix = '[ARO] ';

  final int number;
  final String title;
  final String url;
  final DateTime createdAt;
  final BackgroundTaskState state;

  /// ARO's latest summary (first paragraph of its reply), if any.
  final String? summary;
  final String? question;
  final List<String> options;
  final int? pullRequest;
  final bool closed;

  const AroBackgroundTask({
    required this.number,
    required this.title,
    required this.url,
    required this.createdAt,
    required this.state,
    this.summary,
    this.question,
    this.options = const [],
    this.pullRequest,
    this.closed = false,
  });

  bool get isActive => state == BackgroundTaskState.queued || state == BackgroundTaskState.working;

  String get label => switch (state) {
        BackgroundTaskState.queued => 'Waiting for GitHub',
        BackgroundTaskState.stalled => 'Not started',
        BackgroundTaskState.working => 'Working',
        BackgroundTaskState.done => 'Done',
        BackgroundTaskState.question => 'Needs your answer',
        BackgroundTaskState.paused => 'Paused',
        BackgroundTaskState.stopped => 'Stopped',
      };

  /// The issue a new task opens: the title has a prefix so the app can find its tasks again.
  static ({String title, String body}) issueFor(String task) {
    final text = task.trim();
    final firstLine = text.split('\n').first.trim();
    final short = firstLine.length > 80 ? '${firstLine.substring(0, 77)}…' : firstLine;
    return (title: '$titlePrefix$short', body: '@aro $text\n\n_Started from the ARO app._');
  }

  /// A task from its issue and comments. [now] decides when a task that never started is "stalled".
  static AroBackgroundTask? fromIssue(Map<String, dynamic> issue, List<Map<String, dynamic>> comments, {DateTime? now}) {
    final title = issue['title'] as String? ?? '';
    if (!title.startsWith(titlePrefix)) return null;
    final created = DateTime.tryParse(issue['created_at'] as String? ?? '')?.toLocal() ?? DateTime.now();
    final closed = issue['state'] == 'closed';

    Map<String, dynamic>? lastAro;
    DateTime? lastAroAt;
    DateTime? lastReplyAt;
    for (final c in comments) {
      final body = c['body'] as String? ?? '';
      final at = DateTime.tryParse(c['updated_at'] as String? ?? c['created_at'] as String? ?? '');
      final isBot = (c['user'] as Map?)?['type'] == 'Bot';
      if (isBot && body.startsWith('**ARO** ·')) {
        lastAro = c;
        lastAroAt = DateTime.tryParse(c['created_at'] as String? ?? '');
      } else if (!isBot && RegExp(r'(^|\s)@aro\b', caseSensitive: false).hasMatch(body)) {
        lastReplyAt = at;
      }
    }

    final base = (BackgroundTaskState state, {String? summary, String? question, List<String> options = const [], int? pr}) => AroBackgroundTask(
          number: issue['number'] as int,
          title: title.substring(titlePrefix.length),
          url: issue['html_url'] as String? ?? '',
          createdAt: created,
          state: state,
          summary: summary,
          question: question,
          options: options,
          pullRequest: pr,
          closed: closed,
        );

    if (lastAro == null) {
      final waited = (now ?? DateTime.now()).difference(created);
      return base(closed ? BackgroundTaskState.stopped : waited > const Duration(minutes: 5) ? BackgroundTaskState.stalled : BackgroundTaskState.queued);
    }
    final parsed = parseReply(lastAro['body'] as String? ?? '');
    // The user answered after ARO's last reply: a new run is on its way.
    if (lastReplyAt != null && lastAroAt != null && lastReplyAt.isAfter(lastAroAt) && parsed.state != BackgroundTaskState.working) {
      return base(BackgroundTaskState.queued, summary: 'Your reply was sent; ARO picks it up shortly.', pr: parsed.pullRequest);
    }
    return base(parsed.state, summary: parsed.summary, question: parsed.question, options: parsed.options, pr: parsed.pullRequest);
  }

  /// Reads ARO's reply comment (written by integrations/github-action/lib.js renderComment).
  static ({BackgroundTaskState state, String? summary, String? question, List<String> options, int? pullRequest}) parseReply(String body) {
    final lines = body.split('\n');
    final headline = lines.first;
    final state = headline.contains('✅')
        ? BackgroundTaskState.done
        : headline.contains('❓')
            ? BackgroundTaskState.question
            : headline.contains('⏸')
                ? BackgroundTaskState.paused
                : headline.contains('🛠')
                    ? BackgroundTaskState.working
                    : BackgroundTaskState.stopped;
    String? summary;
    String? question;
    final options = <String>[];
    final para = <String>[];
    var inSummary = true;
    for (final raw in lines.skip(1)) {
      final line = raw.trimRight();
      if (line.startsWith('<details') || line.startsWith('<sub>') || line.startsWith('<!--')) break;
      if (line.startsWith('**')) {
        inSummary = false;
        final bold = RegExp(r'^\*\*(.+?)\*\*$').firstMatch(line.trim());
        if (bold != null && question == null && state == BackgroundTaskState.question) question = bold.group(1);
        continue;
      }
      final option = RegExp(r'^\d+\.\s+(.+)$').firstMatch(line.trim());
      if (option != null && question != null) {
        options.add(option.group(1)!.replaceAll(' _(recommended)_', '').split(' — ').first.trim());
        continue;
      }
      if (inSummary) {
        if (line.trim().isEmpty && para.isNotEmpty) {
          inSummary = false;
        } else if (line.trim().isNotEmpty) {
          para.add(line.trim().replaceFirstMapped(RegExp(r'^_(.+)_$'), (m) => m.group(1)!));
        }
      }
    }
    if (para.isNotEmpty) summary = para.join(' ');
    final pr = RegExp(r'\*\*Pull request:\*\* #(\d+)').firstMatch(body);
    return (state: state, summary: summary, question: question, options: options, pullRequest: pr == null ? null : int.parse(pr.group(1)!));
  }
}
