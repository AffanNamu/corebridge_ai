// ARO Discuss (docs/ARO_DISCUSS.md): the text the user brought to think through with ARO. The original is version 1
// and is never changed; every suggestion the user accepts makes a new version marked "edited by you".

import 'dart:convert';

enum DiscussApproach { discuss, challenge, debate, analyse, develop, interpret, verify }

extension DiscussApproachInfo on DiscussApproach {
  String get label => switch (this) {
        DiscussApproach.discuss => 'Discuss',
        DiscussApproach.challenge => 'Challenge',
        DiscussApproach.debate => 'Debate',
        DiscussApproach.analyse => 'Analyse',
        DiscussApproach.develop => 'Develop',
        DiscussApproach.interpret => 'Interpret',
        DiscussApproach.verify => 'Verify',
      };

  /// What ARO does, in a few words (shown under the chip in the sheet).
  String get hint => switch (this) {
        DiscussApproach.discuss => 'Talk through its meaning and ideas',
        DiscussApproach.challenge => 'Find weak points, gaps and mistakes',
        DiscussApproach.debate => 'ARO argues the other side',
        DiscussApproach.analyse => 'Structure, reasoning, tone, implications',
        DiscussApproach.develop => 'Suggested edits you accept one by one',
        DiscussApproach.interpret => 'How different readers might take it',
        DiscussApproach.verify => 'Check the facts against sources',
      };

  /// The message sent when the user picks this approach (the text itself stays pinned, not repeated).
  String get starter => switch (this) {
        DiscussApproach.discuss => "Let's discuss my text.",
        DiscussApproach.challenge => 'Challenge my text: where is it weak or wrong?',
        DiscussApproach.debate => 'Take the opposing side and debate my text with me.',
        DiscussApproach.analyse => 'Analyse my text.',
        DiscussApproach.develop => 'Help me develop my text. Keep my voice.',
        DiscussApproach.interpret => 'How might different people read my text?',
        DiscussApproach.verify => 'Check the facts in my text.',
      };

  static DiscussApproach parse(Object? v) =>
      DiscussApproach.values.firstWhere((a) => a.name == v, orElse: () => DiscussApproach.discuss);
}

class DiscussVersion {
  final int n;
  final String text;

  /// 'user' (what the user brought) or 'user-approved' (made from edits the user accepted).
  final String by;
  final DateTime at;
  const DiscussVersion({required this.n, required this.text, required this.by, required this.at});

  Map<String, dynamic> toMap() => {'n': n, 'text': text, 'by': by, 'at': at.millisecondsSinceEpoch};
  static DiscussVersion? fromMap(Object? m) {
    if (m is! Map || m['text'] is! String) return null;
    return DiscussVersion(
      n: (m['n'] as num?)?.toInt() ?? 1,
      text: m['text'] as String,
      by: m['by'] == 'user-approved' ? 'user-approved' : 'user',
      at: DateTime.fromMillisecondsSinceEpoch((m['at'] as num?)?.toInt() ?? 0),
    );
  }
}

class Discussion {
  /// The longest text the server accepts (characters).
  static const maxChars = 60000;
  static const maxVersions = 8;
  static const maxNotes = 6;

  final String title;
  final List<DiscussVersion> versions;
  final DiscussApproach approach;

  /// The user's corrections of how ARO read the text.
  final List<String> readingNotes;

  /// ARO has replied about this text at least once (so it doesn't restate its reading every turn).
  final bool started;

  /// Verify was just chosen: the next reply checks the text's claims first.
  final bool checkPending;

  /// Suggested edits the user decided on: key → 'accepted' | 'rejected'.
  final Map<String, String> decisions;

  const Discussion({
    required this.title,
    required this.versions,
    this.approach = DiscussApproach.discuss,
    this.readingNotes = const [],
    this.started = false,
    this.checkPending = false,
    this.decisions = const {},
  });

  factory Discussion.start(String text, {String? title, DiscussApproach approach = DiscussApproach.discuss}) {
    final clean = text.replaceAll('\r\n', '\n').trim();
    final body = clean.length > maxChars ? clean.substring(0, maxChars) : clean;
    return Discussion(
      title: (title?.trim().isNotEmpty ?? false) ? title!.trim() : titleFrom(body),
      versions: [DiscussVersion(n: 1, text: body, by: 'user', at: DateTime.now())],
      approach: approach,
      checkPending: approach == DiscussApproach.verify,
    );
  }

  static String titleFrom(String text) {
    final line = text.split('\n').firstWhere((l) => l.trim().isNotEmpty, orElse: () => 'My text').trim();
    return line.length <= 60 ? line : '${line.substring(0, 59).trim()}…';
  }

  DiscussVersion get current => versions.last;
  String get text => current.text;
  DiscussVersion get original => versions.first;

  Discussion copyWith({
    String? title,
    List<DiscussVersion>? versions,
    DiscussApproach? approach,
    List<String>? readingNotes,
    bool? started,
    bool? checkPending,
    Map<String, String>? decisions,
  }) =>
      Discussion(
        title: title ?? this.title,
        versions: versions ?? this.versions,
        approach: approach ?? this.approach,
        readingNotes: readingNotes ?? this.readingNotes,
        started: started ?? this.started,
        checkPending: checkPending ?? this.checkPending,
        decisions: decisions ?? this.decisions,
      );

  /// Switching approach; choosing Verify asks for a fresh check of the claims.
  Discussion withApproach(DiscussApproach a) => copyWith(approach: a, checkPending: a == DiscussApproach.verify);

  Discussion withNote(String note) {
    final notes = [...readingNotes, note.trim()];
    return copyWith(readingNotes: notes.length > maxNotes ? notes.sublist(notes.length - maxNotes) : notes);
  }

  /// Accepting an edit makes a new version (the original always stays as version 1).
  Discussion accept(DiscussSuggestion s) {
    final at = text.indexOf(s.original);
    final decided = {...decisions, s.key: 'accepted'};
    if (at < 0) return copyWith(decisions: decided);
    final next = text.replaceRange(at, at + s.original.length, s.suggested);
    var list = [...versions, DiscussVersion(n: current.n + 1, text: next, by: 'user-approved', at: DateTime.now())];
    // Keep the original and the newest ones.
    if (list.length > maxVersions) list = [list.first, ...list.sublist(list.length - maxVersions + 1)];
    return copyWith(versions: list, decisions: decided);
  }

  Discussion reject(DiscussSuggestion s) => copyWith(decisions: {...decisions, s.key: 'rejected'});

  /// Back to an earlier version: it becomes the newest one again (nothing is deleted).
  Discussion restore(DiscussVersion v) {
    if (v.n == current.n) return this;
    var list = [...versions, DiscussVersion(n: current.n + 1, text: v.text, by: v.by, at: DateTime.now())];
    if (list.length > maxVersions) list = [list.first, ...list.sublist(list.length - maxVersions + 1)];
    return copyWith(versions: list);
  }

  /// The `discussion` object ai-router expects.
  Map<String, dynamic> toRequest() => {
        'text': text,
        'approach': approach.name,
        if (readingNotes.isNotEmpty) 'readingNotes': readingNotes,
        'title': title,
        'version': current.n,
        if (!started) 'firstTurn': true,
        if (checkPending && approach == DiscussApproach.verify) 'check': true,
      };

  Map<String, dynamic> toMap() => {
        'title': title,
        'versions': versions.map((v) => v.toMap()).toList(),
        'approach': approach.name,
        'readingNotes': readingNotes,
        'started': started,
        if (checkPending) 'checkPending': true,
        if (decisions.isNotEmpty) 'decisions': decisions,
      };

  static Discussion? fromMap(Object? m) {
    if (m is! Map) return null;
    final versions = (m['versions'] as List? ?? const []).map(DiscussVersion.fromMap).whereType<DiscussVersion>().toList();
    if (versions.isEmpty) return null;
    return Discussion(
      title: m['title'] as String? ?? titleFrom(versions.first.text),
      versions: versions,
      approach: DiscussApproachInfo.parse(m['approach']),
      readingNotes: [for (final n in (m['readingNotes'] as List? ?? const [])) if (n is String) n],
      started: m['started'] == true,
      checkPending: m['checkPending'] == true,
      decisions: {
        for (final e in ((m['decisions'] as Map?) ?? const {}).entries)
          if (e.value is String) '${e.key}': e.value as String,
      },
    );
  }
}

/// One suggested edit from ARO (Develop): the user's exact words, ARO's proposal and why.
class DiscussSuggestion {
  final String original;
  final String suggested;
  final String why;
  const DiscussSuggestion({required this.original, required this.suggested, required this.why});

  /// Stable id for remembering the user's decision.
  String get key => _hash('$original\u0000$suggested');

  static String _hash(String s) {
    var h = 0x811c9dc5;
    for (final c in utf8.encode(s)) {
      h ^= c;
      h = (h * 0x01000193) & 0xffffffff;
    }
    return h.toRadixString(16).padLeft(8, '0');
  }

  static final _block = RegExp(r'```aro-suggestions\s*\n([\s\S]*?)```');

  /// The edits in an answer. [text] given: only those whose original is in some version of it (others are invented).
  static List<DiscussSuggestion> parse(String answer, {Iterable<String>? texts}) {
    final m = _block.firstMatch(answer);
    if (m == null) return const [];
    Object? raw;
    try {
      raw = jsonDecode(m.group(1)!);
    } on FormatException {
      return const [];
    }
    if (raw is! List) return const [];
    final seen = <String>{};
    final out = <DiscussSuggestion>[];
    for (final s in raw) {
      if (s is! Map || s['original'] is! String || s['suggested'] is! String) continue;
      final o = (s['original'] as String).trim();
      final sug = (s['suggested'] as String).trim();
      if (o.isEmpty || o == sug || !seen.add(o)) continue;
      if (texts != null && !texts.any((t) => t.contains(o))) continue;
      out.add(DiscussSuggestion(original: o, suggested: sug, why: (s['why'] as String? ?? '').trim()));
      if (out.length >= 8) break;
    }
    return out;
  }

  /// The answer without its suggestions block (the cards show it instead).
  static String strip(String answer) => answer.replaceAll(_block, '').trimRight();
}
