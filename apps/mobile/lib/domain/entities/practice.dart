/// Live Practice (supabase/functions/aro-practice, docs/LIVE_CONVERSATIONS.md).
library;

String _s(Object? v) => v is String ? v : '';
int _n(Object? v) => v is num ? v.toInt() : 0;
Map<String, dynamic> _m(Object? v) => v is Map ? Map<String, dynamic>.from(v) : {};
List<Map<String, dynamic>> _l(Object? v) => [for (final x in v is List ? v : const []) _m(x)];
List<String> _t(Object? v) => [for (final x in v is List ? v : const []) if (x is String && x.isNotEmpty) x];

/// The people on the screen; made by AI (scripts/avatars).
class PracticePartner {
  final String id, name, look;
  final bool female;
  const PracticePartner(this.id, this.name, this.female, this.look);
}

const partners = [
  PracticePartner('lena', 'Lena', true, 'Dark suit, blue tie'),
  PracticePartner('daniel', 'Daniel', false, 'Grey cardigan, short beard'),
  PracticePartner('grace', 'Grace', true, 'Grey suit, long grey hair'),
  PracticePartner('victor', 'Victor', false, 'Dark cardigan, moustache'),
  PracticePartner('clara', 'Clara', true, 'Grey cardigan, dark hair'),
  PracticePartner('ruth', 'Ruth', true, 'Grey suit, glasses'),
  PracticePartner('auwal', 'Auwal', false, 'Grey suit, blue tie, short beard'),
];
PracticePartner partnerOf(String id) => partners.firstWhere((p) => p.id == id, orElse: () => partners.first);

const practiceLanguages = {
  'en': 'English', 'ar': 'العربية', 'de': 'Deutsch', 'es': 'Español', 'fr': 'Français', 'ff': 'Fulfulde', 'ha': 'Hausa', 'hi': 'हिन्दी', 'ig': 'Igbo', 'id': 'Indonesia',
  'it': 'Italiano', 'ja': '日本語', 'ko': '한국어', 'nl': 'Nederlands', 'pcm': 'Naijá (Pidgin)', 'pt': 'Português', 'ru': 'Русский', 'sw': 'Kiswahili', 'tr': 'Türkçe', 'yo': 'Yorùbá', 'zh': '中文',
};

class PracticeScenario {
  final String id, name, about, partner;
  final int minutes;

  /// What is asked before this kind of conversation (the job, the company ...).
  final List<({String key, String label, String hint})> asks;
  PracticeScenario.fromMap(Map<String, dynamic> m)
      : id = _s(m['id']), name = _s(m['name']), about = _s(m['about']), partner = _s(m['partner']), minutes = _n(m['minutes']),
        asks = [for (final a in _l(m['asks'])) (key: _s(a['key']), label: _s(a['label']), hint: _s(a['hint']))];
}

class PracticeOptions {
  final List<PracticeScenario> scenarios;
  final Map<String, String> difficulties, styles;
  PracticeOptions.fromMap(Map<String, dynamic> m)
      : scenarios = [for (final s in _l(m['scenarios'])) PracticeScenario.fromMap(s)],
        difficulties = {for (final d in _l(m['difficulties'])) _s(d['id']): _s(d['name'])},
        styles = {for (final d in _l(m['styles'])) _s(d['id']): _s(d['name'])};
}

class PracticeSetup {
  final String scenario, mode, difficulty, style, language, partner, role;
  final Map<String, String> details;
  final int minutes;
  PracticeSetup.fromMap(Map<String, dynamic> m)
      : scenario = _s(m['scenario']), mode = _s(m['mode']), difficulty = _s(m['difficulty']), style = _s(m['style']), language = _s(m['language']), partner = _s(m['partner']), role = _s(m['role']),
        details = {for (final e in _m(m['details']).entries) e.key: _s(e.value)}, minutes = _n(m['minutes']);
}

/// What ARO took from the preparation. Kept as the server sent it, so nothing is lost on the way back.
class PracticeBrief {
  final Map<String, dynamic> map;
  PracticeBrief(this.map);

  /// The parts the user looks over, with their titles.
  static const parts = {
    'facts': 'What is true about you', 'points': 'What you want to say', 'questions': 'Questions you expect', 'challenges': 'Points they may press on', 'topics': 'Topics',
  };
  static PracticeBrief get empty => PracticeBrief({
        'background': '', for (final k in const ['facts', 'points', 'questions', 'challenges', 'topics', 'focus', 'last_time', 'sources']) k: <String>[],
      });

  String get background => _s(map['background']);
  List<String> part(String key) => _t(map[key]);
  PracticeBrief without(String key, String text) => PracticeBrief({...map, key: part(key)..remove(text)});
}

class PracticeTurn {
  final bool user, cut;
  final String text;
  const PracticeTurn({required this.user, required this.text, this.cut = false});
  PracticeTurn.fromMap(Map<String, dynamic> m) : user = m['role'] == 'user', text = _s(m['text']), cut = _m(m['data'])['cut'] == true;
}

class PracticeAnswer {
  final String question, rating, quote, why, better;
  PracticeAnswer.fromMap(Map<String, dynamic> m) : question = _s(m['question']), rating = _s(m['rating']), quote = _s(m['quote']), why = _s(m['why']), better = _s(m['better']);
  bool get hard => rating == 'weak' || rating == 'unanswered';
}

class PracticeFeedback {
  final String summary, next;
  final List<PracticeAnswer> answers;
  final List<({String name, String level, String why})> scores;
  final List<String> improve, study;
  final int wordsPerAnswer, wordsPerMinute;

  /// Too little was said for a judgement.
  final bool short;
  PracticeFeedback.fromMap(Map<String, dynamic> m)
      : summary = _s(m['summary']), next = _s(m['next']), improve = _t(m['improve']), study = _t(m['study']), short = m['short'] == true,
        answers = [for (final a in _l(m['answers'])) PracticeAnswer.fromMap(a)],
        scores = [for (final s in _l(m['scores'])) (name: _s(s['name']), level: _s(s['level']), why: _s(s['why']))],
        wordsPerAnswer = _n(_m(m['speaking'])['words_per_answer']), wordsPerMinute = _n(_m(m['speaking'])['words_per_minute']);
}

/// What changed since the last practice of the same conversation, counted by the server from both feedbacks.
class PracticeProgress {
  final List<({DateTime? at, String difficulty, int strong, int answers})> practices;
  final List<String> better, worse, still;
  final List<({String question, String before, String now})> questions;
  PracticeProgress.fromMap(Map<String, dynamic> m)
      : practices = [for (final p in _l(m['practices'])) (at: DateTime.tryParse(_s(p['at']))?.toLocal(), difficulty: _s(p['difficulty']), strong: _n(p['strong']), answers: _n(p['answers']))],
        better = _t(m['better']), worse = _t(m['worse']), still = _t(m['still']),
        questions = [for (final q in _l(m['questions'])) (question: _s(q['question']), before: _s(q['before']), now: _s(q['now']))];
}

class PracticeSession {
  final String id, title;
  final bool finished, keepsWords;
  final PracticeSetup setup;
  final PracticeFeedback? feedback;
  final PracticeProgress? progress;
  final String? chatId;
  final int seconds, answers;
  final List<PracticeTurn> turns;
  PracticeSession.fromMap(Map<String, dynamic> m)
      : id = _s(m['id']), title = _s(m['title']), finished = m['status'] == 'finished', keepsWords = m['keep_transcript'] == true,
        setup = PracticeSetup.fromMap(_m(m['setup'])), feedback = m['feedback'] is Map ? PracticeFeedback.fromMap(_m(m['feedback'])) : null,
        progress = m['progress'] is Map ? PracticeProgress.fromMap(_m(m['progress'])) : null,
        chatId = m['chat_id'] is String ? m['chat_id'] as String : null, seconds = _n(m['seconds']), answers = _n(m['answers']),
        turns = [for (final t in _l(m['turns'])) if (_s(t['text']).isNotEmpty) PracticeTurn.fromMap(t)];
}

class PracticeCard {
  final String id, title, summary, partner;
  final bool finished;
  final int hard, seconds;
  final DateTime? lastActivity;
  PracticeCard.fromMap(Map<String, dynamic> m)
      : id = _s(m['id']), title = _s(m['title']), summary = _s(m['summary']), partner = _s(_m(m['setup'])['partner']), finished = m['status'] == 'finished',
        hard = _n(m['hard']), seconds = _n(m['seconds']), lastActivity = DateTime.tryParse(_s(m['last_activity']))?.toLocal();
}

/// A chat that becomes the preparation: nothing has to be said again.
class PracticeFromChat {
  final String? chatId, scenario;
  final List<({bool user, String text})> messages;
  const PracticeFromChat({required this.messages, this.chatId, this.scenario});
}

/// An earlier practice the chat found: opened with its feedback, or its difficult questions repeated at once.
class PracticeAgain {
  final String id;
  final bool difficult;

  /// The chat to go back to afterwards.
  final String? chatId;
  const PracticeAgain(this.id, {this.difficult = false, this.chatId});
}

String practiceMinutes(int seconds) => seconds < 60 ? 'under a minute' : '${(seconds / 60).round()} min';
