import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/local/local_cache.dart';
import '../di/providers.dart';

/// How ARO speaks and which language it uses: who the voice is, its accent in English, and Nigerian Pidgin for the whole
/// app (docs/PIDGIN.md). What isn't chosen is left to the phone.
class SpeechChoice {
  /// A woman's voice, a man's voice, or null for the phone's own.
  final bool? woman;

  /// The country whose English the voice should have ("NG", "GB"), or XF (African) or XS (Asian): the nearest one the phone
  /// has. Empty for the phone's own.
  final String accent;

  /// ARO answers, speaks and shows its menus in Nigerian Pidgin.
  final bool pidgin;
  const SpeechChoice({this.woman, this.accent = '', this.pidgin = false});

  /// The choice now, for code that can't watch a provider (requests, the voice, the texts on the screen).
  static SpeechChoice current = const SpeechChoice();

  bool get picksVoice => woman != null || accent.isNotEmpty || pidgin;

  /// What the server needs to answer in the chosen language.
  Map<String, dynamic> get forServer => {if (pidgin) 'answer_in': 'pcm'};

  /// What ARO Voice (read aloud) needs. It has American and British voices.
  Map<String, dynamic> get toVoice => {if (woman != null) 'gender': woman! ? 'female' : 'male', if (accent.isNotEmpty) 'accent': accent, if (pidgin) 'answer_in': 'pcm'};

  /// The codes are free for own use in ISO 3166.
  static const groups = {'XF': ['NG', 'GH', 'KE', 'TZ', 'ZA'], 'XS': ['IN', 'SG', 'PH', 'HK', 'MY', 'PK', 'BD', 'LK']};

  /// The countries whose English comes closest, best first. No phone has a Pidgin voice; an African one says it best.
  List<String> accentsFor(String lang) => {...?groups[accent], if (accent.isNotEmpty && !groups.containsKey(accent)) accent, if (lang == 'pcm') ...groups['XF']!}.toList();

  Map<String, dynamic> toMap() => {'who': woman == null ? 'auto' : woman! ? 'woman' : 'man', 'accent': accent, 'language': pidgin ? 'pcm' : 'auto'};

  factory SpeechChoice.fromMap(Object? raw) {
    if (raw is! Map) return const SpeechChoice();
    final accent = raw['accent'];
    return SpeechChoice(
      woman: raw['who'] == 'woman' ? true : raw['who'] == 'man' ? false : null,
      accent: accent is String && RegExp(r'^[A-Z]{2}$').hasMatch(accent) ? accent : '',
      pidgin: raw['language'] == 'pcm',
    );
  }

  @override
  bool operator ==(Object other) => other is SpeechChoice && other.woman == woman && other.accent == accent && other.pidgin == pidgin;
  @override
  int get hashCode => Object.hash(woman, accent, pidgin);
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
