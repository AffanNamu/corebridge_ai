import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/local/local_cache.dart';
import '../di/providers.dart';

/// The languages ARO can be set to answer in, by their own names: the same list as the server's (ANSWER_LANGUAGES in _shared/languages.ts) and
/// the website's. Without a choice it answers in the language of the message.
const answerNames = {
  'en': 'English',
  'pcm': 'Naijá (Pidgin)',
  'fr': 'Français',
  'es': 'Español',
  'pt': 'Português',
  'de': 'Deutsch',
  'ar': 'العربية',
  'hi': 'हिन्दी',
  'zh': '中文',
};

/// The languages of the menus.
const appNames = {'en': 'English', 'pcm': 'Naijá (Pidgin)'};

/// Four choices that never change one another (docs/LANGUAGES.md): the language of the app's own texts, the language ARO answers in, the
/// language it listens for, and the voice with its accent. What isn't chosen is left to the phone and to the message.
class SpeechChoice {
  /// A woman's voice, a man's voice, or null for the phone's own.
  final bool? woman;

  /// The country whose English the voice should have ("NG", "GB"), or XF (African) or XS (Asian): the nearest one the phone
  /// has. Empty for the phone's own.
  final String accent;

  /// The menus, buttons and messages of the app: one of [appNames].
  final String app;

  /// What ARO writes and says: one of [answerNames], or empty for the language of the message.
  final String answer;

  /// What ARO listens for: one of [answerNames], or empty for the language it answers in, else the phone's.
  final String hear;
  const SpeechChoice({this.woman, this.accent = '', this.app = 'en', this.answer = '', this.hear = ''});

  /// The choice now, for code that can't watch a provider (requests, the voice, the texts on the screen).
  static SpeechChoice current = const SpeechChoice();

  /// A copy with one thing changed; everything else stays as it was.
  SpeechChoice but({bool? Function()? woman, String? accent, String? app, String? answer, String? hear}) =>
      SpeechChoice(woman: woman == null ? this.woman : woman(), accent: accent ?? this.accent, app: app ?? this.app, answer: answer ?? this.answer, hear: hear ?? this.hear);

  bool get appInPidgin => app == 'pcm';
  bool get picksVoice => woman != null || accent.isNotEmpty || answer.isNotEmpty;

  /// The language to listen for; empty for the phone's own.
  String get listensFor => hear.isNotEmpty ? hear : answer;

  /// What the server needs to answer in the chosen language.
  Map<String, dynamic> get forServer => {if (answer.isNotEmpty) 'answer_in': answer};

  /// What ARO Voice (read aloud) needs. It has American and British voices.
  Map<String, dynamic> get toVoice => {if (woman != null) 'gender': woman! ? 'female' : 'male', if (accent.isNotEmpty) 'accent': accent, if (answer.isNotEmpty) 'answer_in': answer};

  /// The codes are free for own use in ISO 3166.
  static const groups = {'XF': ['NG', 'GH', 'KE', 'TZ', 'ZA'], 'XS': ['IN', 'SG', 'PH', 'HK', 'MY', 'PK', 'BD', 'LK']};

  /// The countries whose English comes closest, best first. No phone has a Pidgin voice; an African one says it best.
  List<String> accentsFor(String lang) => {...?groups[accent], if (accent.isNotEmpty && !groups.containsKey(accent)) accent, if (lang == 'pcm') ...groups['XF']!}.toList();

  /// `language` is what earlier versions of the app read: their one switch for everything.
  Map<String, dynamic> toMap() => {
        'who': woman == null ? 'auto' : woman! ? 'woman' : 'man', 'accent': accent, 'app': app, 'answer': answer, 'hear': hear,
        'language': app == 'pcm' && answer == 'pcm' ? 'pcm' : 'auto',
      };

  factory SpeechChoice.fromMap(Object? raw) {
    if (raw is! Map) return const SpeechChoice();
    final accent = raw['accent'], before = !raw.containsKey('app') && raw['language'] == 'pcm';
    String known(String key, Map<String, String> names, String other) => names.containsKey(raw[key]) ? raw[key] as String : other;
    return SpeechChoice(
      woman: raw['who'] == 'woman' ? true : raw['who'] == 'man' ? false : null,
      accent: accent is String && RegExp(r'^[A-Z]{2}$').hasMatch(accent) ? accent : '',
      app: known('app', appNames, before ? 'pcm' : 'en'),
      answer: known('answer', answerNames, before ? 'pcm' : ''),
      hear: known('hear', answerNames, ''),
    );
  }

  @override
  bool operator ==(Object other) =>
      other is SpeechChoice && other.woman == woman && other.accent == accent && other.app == app && other.answer == answer && other.hear == hear;
  @override
  int get hashCode => Object.hash(woman, accent, app, answer, hear);
}

/// Saved on the phone (so it is there at the next start) and on the account (users/{uid}.speech), like the theme.
class SpeechChoiceController extends StateNotifier<SpeechChoice> {
  SpeechChoiceController(this._ref) : super(SpeechChoice.fromMap(LocalCache.speech)) {
    SpeechChoice.current = state;
    _auth = _ref.listen<AsyncValue<User?>>(authStateProvider, (_, next) {
      final uid = next.valueOrNull?.uid;
      if (uid != null) unawaited(_pull(uid));
    }, fireImmediately: true);
  }

  final Ref _ref;
  ProviderSubscription<AsyncValue<User?>>? _auth;

  Future<void> choose(SpeechChoice choice) async {
    SpeechChoice.current = choice;
    state = choice;
    await LocalCache.setSpeech(choice.toMap());
    try {
      final uid = _ref.read(firebaseServiceProvider).currentUserId;
      if (uid != null) await _ref.read(firestoreProvider).collection('users').doc(uid).set({'speech': choice.toMap()}, SetOptions(merge: true));
    } catch (_) {
      // Offline: the phone's copy holds; the account catches up with the next choice.
    }
  }

  Future<void> _pull(String uid) async {
    try {
      final remote = (await _ref.read(firestoreProvider).collection('users').doc(uid).get()).data()?['speech'];
      if (remote is! Map || !mounted) return;
      final choice = SpeechChoice.fromMap(remote);
      SpeechChoice.current = choice;
      state = choice;
      await LocalCache.setSpeech(choice.toMap());
    } catch (_) {
      // Keep the phone's choice.
    }
  }

  @override
  void dispose() {
    _auth?.close();
    super.dispose();
  }
}

final speechChoiceProvider = StateNotifierProvider<SpeechChoiceController, SpeechChoice>((ref) => SpeechChoiceController(ref));
