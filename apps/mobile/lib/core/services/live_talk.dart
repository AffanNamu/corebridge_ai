import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import '../../domain/entities/visual_project.dart';
import '../network/visual_client.dart';
import '../utils/cancel_token.dart';
import 'live_voice.dart';
import 'voice_input_service.dart';

enum LiveState { quiet, listening, thinking, speaking }

/// Somebody who stops at such a word is still thinking.
final _unfinished = RegExp(
    r'(?:^|\s)(?:and|or|but|so|because|then|also|the|a|an|to|of|with|for|like|um+|uh+|er+|hmm+|well|et|ou|mais|donc|parce que|euh|y|o|pero|porque|und|oder|aber|weil|äh|e|mas|da|ko|amma|saboda|kuma)[,.…]?$',
    caseSensitive: false);
Duration pauseFor(String heard, Duration normal) => _unfinished.hasMatch(heard.trim()) ? normal * 2 : normal;

/// A conversation with ARO by voice: it listens until the user stops talking, asks ARO (with one still picture when the
/// camera is on), says the answer, and listens again. It never listens while it speaks, so ARO doesn't hear itself.
class LiveTalk extends ChangeNotifier {
  final VisualClient client;
  final VoiceInputService ears;
  final LiveVoice voice;

  /// Runs a request; the screen shows the terms first when they have not been accepted.
  final Future<void> Function(Future<void> Function() request) run;

  /// A still picture from the camera, or null when it is off.
  Future<VisualPicture?> Function()? picture;

  /// A pause this long ends what the user is saying.
  final Duration pause;

  /// The microphone goes off after this long without a word.
  final Duration idle;

  LiveTalk({required this.client, required this.ears, required this.voice, required this.run, this.projectId, this.pause = const Duration(milliseconds: 1200), this.idle = const Duration(minutes: 2)});

  LiveState state = LiveState.quiet;

  /// What the user is saying, and what ARO answers.
  String heard = '', answer = '';

  /// A problem or something to know, in plain words.
  String notice = '';

  /// The ARO Vision project the talk moved into, and its field of work.
  String? projectId;
  String category = '';
  VisualProject? project;

  final _said = <({bool user, String text})>[];
  bool _mic = false, _closed = false, _looking = false, _first = false;
  int _turn = 0;
  Timer? _pauseTimer, _idleTimer;
  CancelToken? _cancel;

  bool get micOn => _mic;
  bool get busy => state == LiveState.thinking || state == LiveState.speaking;

  /// ARO may look by itself now: nobody is talking.
  bool get mayLook => !busy && !_looking && heard.isEmpty && !_closed;

  /// The camera has just gone on, and ARO is about to say what it sees.
  bool get firstLook => _first;

  void _set(VoidCallback change) {
    if (_closed) return;
    change();
    notifyListeners();
  }

  Future<void> listen() async {
    if (_closed) return;
    _mic = true;
    _set(() { heard = ''; state = LiveState.listening; });
    _rest();
    final ok = await ears.startListening(onResult: (text, _) {
      if (state != LiveState.listening || text.trim().isEmpty) return;
      _set(() { heard = text; notice = ''; });
      _idleTimer?.cancel();
      _pauseTimer?.cancel();
      _pauseTimer = Timer(pauseFor(text, pause), finish);
    });
    if (!ok) {
      _mic = false;
      _set(() { state = LiveState.quiet; notice = 'ARO can’t hear you. Allow the microphone and speech recognition in your phone’s settings.'; });
    } else if (_closed || !_mic || state != LiveState.listening) {
      await ears.stopListening();
    }
  }

  void _rest() {
    _idleTimer?.cancel();
    _idleTimer = Timer(idle, () async {
      if (state != LiveState.listening) return;
      await mute();
      _set(() => notice = 'The microphone is off. Tap it to go on talking.');
    });
  }

  /// Switches the microphone off. What the user was saying is dropped.
  Future<void> mute() async {
    _mic = false;
    _pauseTimer?.cancel();
    _idleTimer?.cancel();
    if (state == LiveState.listening) _set(() { state = LiveState.quiet; heard = ''; });
    _set(() {});
    await ears.stopListening();
  }

  Future<void> toggleMic() => _mic ? mute() : busy ? _micNext() : listen();
  Future<void> _micNext() async => _set(() => _mic = true); // it listens when ARO has finished

  /// The user has finished: ask now instead of waiting for the pause.
  Future<void> finish() async {
    _pauseTimer?.cancel();
    final text = heard.trim();
    if (state == LiveState.listening && text.isNotEmpty) await ask(text);
  }

  /// Stops ARO in the middle of an answer and listens again.
  Future<void> interrupt() async {
    if (!busy) return finish();
    _turn++;
    _cancel?.cancel();
    if (answer.isNotEmpty) _remember(user: false, text: answer);
    await voice.stop();
    await _next();
  }

  Future<void> _next() async => _mic ? listen() : _set(() { state = LiveState.quiet; heard = ''; });

  void _remember({required bool user, required String text}) {
    _said.add((user: user, text: text));
    if (_said.length > 12) _said.removeAt(0);
  }

  Future<void> ask(String text) => _request(text, watching: false);

  /// The camera shows something else now; ARO says what it is, or nothing when there is nothing new. [first]: the camera
  /// has just gone on, so ARO speaks first, as in a call. The user can talk at any time, and then they go first.
  Future<void> look({bool first = false}) async {
    if (mayLook) await _request('', watching: true, first: first);
  }

  Future<void> _request(String text, {required bool watching, bool first = false}) async {
    if (_closed || busy || (watching && _looking)) return;
    final mine = ++_turn;
    bool gone() => _closed || mine != _turn;
    _pauseTimer?.cancel();
    _idleTimer?.cancel();
    if (watching) {
      _set(() { _looking = true; _first = first; }); // it goes on listening: the user may be about to say something
    } else {
      _set(() { heard = text; answer = ''; notice = ''; state = LiveState.thinking; });
      await ears.stopListening();
    }
    final cancel = _cancel = CancelToken();
    var lang = '', written = '', unsaid = '', dumb = false;
    var speech = Future<void>.value();
    void say(String sentence) {
      speech = speech.then((_) async {
        if (gone() || dumb) return;
        if (state != LiveState.speaking) _set(() => state = LiveState.speaking);
        dumb = !await voice.say(sentence, lang: lang);
      });
    }

    try {
      final photo = await picture?.call();
      if (gone() || (watching && photo == null)) return;
      final ask = VisualAsk(turnId: const Uuid().v4(), message: text, pictures: [if (photo != null) photo], taken: 'live');
      await run(() async {
        var work = projectId != null && !watching;
        await for (final e in client.live(ask, id: projectId, said: List.of(_said), watching: watching, first: first, lang: PlatformDispatcher.instance.locale.languageCode, cancel: cancel)) {
          if (gone()) return;
          switch (e.type) {
            case 'live':
              lang = e.lang;
              if (e.text == 'work') {
                work = true;
                _set(() => category = e.category);
              }
            case 'project':
              _set(() => projectId = e.text);
            case 'say':
              if (watching && !busy) {
                if (heard.isNotEmpty) return cancel.cancel(); // the user began to talk: they go first
                _set(() { answer = ''; state = LiveState.thinking; });
                await ears.stopListening();
              }
              written += e.text;
              _set(() => answer = written);
              // In a project the answer is checked first, then said.
              if (work) continue;
              unsaid += e.text;
              for (var cut = sentenceEnd(unsaid); cut > 0; cut = sentenceEnd(unsaid)) {
                say(unsaid.substring(0, cut));
                unsaid = unsaid.substring(cut);
              }
            case 'result':
              project = e.project;
              if (e.lang.isNotEmpty) lang = e.lang;
              say(e.text.isNotEmpty ? e.text : written);
          }
        }
      });
      if (gone()) return;
      if (unsaid.trim().isNotEmpty) say(unsaid);
      await speech;
      if (gone()) return;
      if (!watching) _remember(user: true, text: text);
      if (written.trim().isNotEmpty) _remember(user: false, text: written.trim());
      if (dumb) _set(() => notice = 'Your phone has no voice for this language, so ARO writes. You can add one in your phone’s settings.');
    } catch (e) {
      await speech;
      if (gone() || (watching && !first)) return;
      _set(() => notice = e.toString().replaceFirst(RegExp(r'^\w*(Exception|Error): |^Bad state: '), ''));
    } finally {
      if (watching) _set(() => _looking = _first = false);
      if (!gone()) {
        if (busy) {
          final keep = notice;
          await _next();
          if (keep.isNotEmpty) _set(() => notice = keep);
        } else if (state == LiveState.listening) {
          _rest();
        }
      }
    }
  }

  static final _end = RegExp(r'[.!?؟।](?=\s)|[。！？]|\n');

  /// Where the first whole sentence ends, or 0. "3.3" is not an end.
  static int sentenceEnd(String s) => _end.firstMatch(s)?.end ?? 0;

  /// Everything off, for instance when the app goes to the background.
  Future<void> rest() async {
    _turn++;
    _cancel?.cancel();
    _mic = false;
    _looking = _first = false;
    _pauseTimer?.cancel();
    _idleTimer?.cancel();
    _set(() { state = LiveState.quiet; heard = ''; });
    await Future.wait([ears.stopListening(), voice.stop()]);
  }

  @override
  void dispose() {
    _closed = true;
    _turn++;
    _cancel?.cancel();
    _pauseTimer?.cancel();
    _idleTimer?.cancel();
    ears.dispose();
    voice.stop();
    super.dispose();
  }
}
