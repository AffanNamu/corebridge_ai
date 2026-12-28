import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import '../../domain/entities/visual_project.dart';
import '../l10n/speech_choice.dart';
import '../network/visual_client.dart';
import '../utils/cancel_token.dart';
import 'live_voice.dart';
import 'talk_over.dart';
import 'voice_input_service.dart';

enum LiveState { quiet, listening, thinking, speaking }

/// Somebody who stops at such a word is still thinking.
final _unfinished = RegExp(
    r'(?:^|\s)(?:and|or|but|so|because|then|also|the|a|an|to|of|with|for|like|um+|uh+|er+|hmm+|well|et|ou|mais|donc|parce que|euh|y|o|pero|porque|und|oder|aber|weil|äh|e|mas|da|ko|amma|saboda|kuma)[,.…]?$',
    caseSensitive: false);
Duration pauseFor(String heard, Duration normal) => _unfinished.hasMatch(heard.trim()) ? normal * 2 : normal;
final _whole = RegExp(r'[.?!؟।。？！]$');

/// A conversation with ARO by voice, as in a call: it listens until the user stops talking, asks ARO (with one still picture
/// when the camera is on), says the answer, and listens again. The microphone stays on meanwhile: when the user talks, ARO is
/// quiet at once, hears them out, and answers what they said. Its own voice in the microphone is told apart by the words
/// (talk_over.dart).
class LiveTalk extends ChangeNotifier {
  final VisualClient client;
  final VoiceInputService ears;
  final LiveVoice voice;

  /// Runs a request; the screen shows the terms first when they have not been accepted.
  final Future<void> Function(Future<void> Function() request) run;

  /// A still picture from the camera, or null when it is off.
  Future<VisualPicture?> Function()? picture;

  /// A pause this long ends what the user is saying. After a finished sentence ("?") a shorter one is enough: when the user
  /// goes on after all, their words are added to the question.
  final Duration pause;

  /// The microphone goes off after this long without a word.
  final Duration idle;

  LiveTalk({required this.client, required this.ears, required this.voice, required this.run, this.projectId, this.pause = const Duration(milliseconds: 950), this.idle = const Duration(minutes: 2)});

  LiveState state = LiveState.quiet;

  /// What the user is saying, and what ARO answers.
  String heard = '', answer = '';

  /// A problem or something to know, in plain words.
  String notice = '';

  /// The ARO Vision project the talk moved into, and its field of work.
  String? projectId;
  String category = '';
  VisualProject? project;

  /// The studio the talk belongs to: ARO then leads it to what that studio makes.
  String? studio;

  final _said = <({bool user, String text})>[];

  /// What the user has said so far, for the studio that takes the talk over.
  String get userWords => [for (final s in _said) if (s.user) s.text].join('\n');
  bool _mic = false, _closed = false, _looking = false, _first = false;
  int _turn = 0;
  Timer? _pauseTimer, _idleTimer, _shotTimer, _lateTimer;
  CancelToken? _cancel;

  // ── listening ──
  int _hearing = 0;
  Future<void>? _earsNow;

  /// The microphone can't stay on while ARO speaks: another language, or a phone that hears ARO too badly to tell it apart.
  bool _deaf = false, _otherLanguage = false;
  int _misheard = 0;

  /// The user's words begin at this one; before it the phone heard ARO.
  int? _from;

  /// The question so far, when the user goes on after a pause.
  String _before = '';

  // ── this answer ──
  String _asked = '', _lastHeard = '';

  /// Everything the voice has said or is saying in this answer, and what was said to the end.
  String _aloud = '', _out = '';

  /// ARO stopped in the middle of a sentence, because somebody may be talking.
  Completer<void>? _held;
  int _heldWords = 0;
  Timer? _heldTimer;

  Future<VisualPicture?>? _shot;
  final _shotAge = Stopwatch(), _sinceReady = Stopwatch();

  bool get micOn => _mic;
  bool get busy => state == LiveState.thinking || state == LiveState.speaking;

  /// The user can just talk while ARO thinks or speaks.
  bool get hearsYou => _mic && !_deaf && !_otherLanguage;

  /// ARO may look by itself now: nobody is talking.
  bool get mayLook => !busy && !_looking && heard.isEmpty && !_closed;

  /// The camera has just gone on, and ARO is about to say what it sees.
  bool get firstLook => _first;

  void _set(VoidCallback change) {
    if (_closed) return;
    change();
    notifyListeners();
  }

  /// A new listening session. One thing at a time: a phone can't begin to listen while it is still stopping.
  Future<bool> _open() {
    final mine = ++_hearing;
    _from = null;
    _lastHeard = '';
    final done = (_earsNow ?? Future<void>.value()).then((_) async {
      if (_closed || mine != _hearing) return true;
      await ears.stopListening();
      if (_closed || mine != _hearing) return true;
      return ears.startListening(onResult: (text, _) {
        if (mine == _hearing && !_closed && text.trim().isNotEmpty) _words(text.trim());
      });
    });
    _earsNow = done.then((_) {}, onError: (_) {});
    return done.onError((_, __) => false);
  }

  Future<void> _shut() {
    _hearing++;
    return _earsNow = (_earsNow ?? Future<void>.value()).then((_) => ears.stopListening()).onError((_, __) {});
  }

  void _ready() {
    if (_sinceReady.isRunning && _sinceReady.elapsed < const Duration(seconds: 50)) return;
    _sinceReady..reset()..start();
    unawaited(client.ready());
  }

  Future<void> listen() async {
    if (_closed) return;
    final begins = !_mic || !_sinceReady.isRunning;
    _mic = true;
    _before = '';
    _set(() { heard = ''; state = LiveState.listening; });
    _rest();
    _ready();
    if (begins) await voice.warm();
    if (_closed || !_mic || state != LiveState.listening) return;
    if (await _open() || _closed) return;
    _mic = false;
    _set(() { state = LiveState.quiet; notice = 'ARO can’t hear you. Allow the microphone and speech recognition in your phone’s settings.'; });
  }

  /// The phone has heard something: [text] is everything since this listening session began.
  void _words(String text) {
    _lastHeard = text;
    if (state == LiveState.listening) {
      final mine = _from == null ? text : wordsFrom(text, _from!);
      if (mine.isEmpty) return;
      _set(() { heard = [if (_before.isNotEmpty) _before, mine].join(' '); notice = ''; });
      _idleTimer?.cancel();
      return _waitForEnd();
    }
    if (!busy || !hearsYou) return;
    if (_aloud.isEmpty) {
      // ARO hasn't said anything yet: the user goes on with the question.
      if (onlyNods(text)) return;
      final stop = onlyStop(text);
      return _yield(from: 0, before: stop ? '' : _asked);
    }
    final over = talkedOver(text, _aloud);
    if (over == null) return;
    if (over.sure || (_held != null && over.own > _heldWords)) return _yield(from: over.from, before: over.stop || answer.isNotEmpty ? '' : _asked);
    if (_held == null) _hold(over.own);
  }

  /// Two strange words may be the user, or a mistake of the phone: ARO is quiet for a moment and listens.
  void _hold(int words) {
    _held = Completer();
    _heldWords = words;
    unawaited(voice.stop());
    _heldTimer = Timer(const Duration(milliseconds: 800), () {
      final over = talkedOver(_lastHeard, _aloud);
      if (over != null && over.last) return _yield(from: over.from, before: '');
      // It was ARO's own voice. When that happens again, the microphone goes off while ARO speaks.
      if (++_misheard >= 2) {
        _deaf = true;
        unawaited(_shut());
      }
      _release();
    });
  }

  void _release() {
    _heldTimer?.cancel();
    final held = _held;
    _held = null;
    held?.complete();
  }

  /// The user talks: ARO stops at once and listens. What it hasn't said is dropped.
  void _yield({required int from, required String before}) {
    _leave(keepQuestion: before.isEmpty);
    unawaited(voice.stop());
    _from = from;
    _before = before;
    final mine = wordsFrom(_lastHeard, from);
    _set(() { state = LiveState.listening; notice = ''; heard = [if (before.isNotEmpty) before, mine].join(' '); });
    _waitForEnd();
  }

  /// Ends the answer that is running. ARO remembers what it was asked and how far it came.
  void _leave({bool keepQuestion = true}) {
    _turn++;
    _cancel?.cancel();
    _lateTimer?.cancel();
    if (keepQuestion && _asked.isNotEmpty) _remember(user: true, text: _asked);
    final spoken = _aloud.trim();
    if (keepQuestion && spoken.isNotEmpty) _remember(user: false, text: _aloud.length > _out.length ? '${spoken.replaceFirst(RegExp(r'[.!?…]+$'), '')}…' : spoken);
    _asked = '';
    _looking = _first = false;
    _release();
  }

  void _waitForEnd() {
    _pauseTimer?.cancel();
    _shotTimer?.cancel();
    final wait = _whole.hasMatch(heard) ? pause * 0.7 : pauseFor(heard, pause);
    // The picture is taken in the pause, so that nobody waits for it afterwards.
    if (picture != null) _shotTimer = Timer(wait * 0.4, _shoot);
    _pauseTimer = Timer(wait, finish);
  }

  void _shoot() {
    if (state != LiveState.listening) return;
    _shotAge..reset()..start();
    _shot = picture?.call().onError((_, __) => null);
  }

  Future<VisualPicture?> _look() async {
    final ready = _shot;
    _shot = null;
    if (ready != null && _shotAge.elapsed < const Duration(milliseconds: 2500)) {
      if (await ready case final p?) return p;
    }
    return picture?.call();
  }

  void _rest() {
    _idleTimer?.cancel();
    _idleTimer = Timer(idle, () async {
      if (state != LiveState.listening) return;
      await mute();
      _set(() => notice = 'The microphone is off. Tap it to go on talking.');
    });
  }

  void _stopTimers() {
    _pauseTimer?.cancel();
    _shotTimer?.cancel();
    _idleTimer?.cancel();
  }

  /// Switches the microphone off. What the user was saying is dropped.
  Future<void> mute() async {
    _mic = false;
    _stopTimers();
    if (state == LiveState.listening) _set(() { state = LiveState.quiet; heard = ''; });
    _set(() {});
    await _shut();
  }

  Future<void> toggleMic() async {
    if (_mic) return mute();
    if (!busy) return listen();
    _set(() => _mic = true);
    if (hearsYou) await _open();
  }

  /// The user has finished: ask now instead of waiting for the pause.
  Future<void> finish() async {
    _pauseTimer?.cancel();
    final text = heard.trim();
    if (state != LiveState.listening || text.isEmpty) return;
    // "Stop", "wait": ARO is quiet, and goes on listening.
    if (_from != null && onlyStop(text)) return listen();
    await ask(text);
  }

  /// Stops ARO in the middle of an answer and listens again.
  Future<void> interrupt() async {
    if (!busy) return finish();
    _leave();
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

  static String get _phoneLanguage => PlatformDispatcher.instance.locale.languageCode;

  /// The phone writes down speech in one language. When ARO speaks another one it can't tell their voices apart.
  void _speaksIn(String lang) {
    String base(String l) => l == 'pcm' ? 'en' : l.split('-').first;
    _otherLanguage = lang.isNotEmpty && base(lang) != base(SpeechChoice.current.listensFor.isEmpty ? _phoneLanguage : SpeechChoice.current.listensFor);
    if (_otherLanguage) unawaited(_shut());
  }

  Future<void> _request(String text, {required bool watching, bool first = false}) async {
    if (_closed || busy || (watching && _looking)) return;
    final mine = ++_turn;
    bool gone() => _closed || mine != _turn;
    _stopTimers();
    _asked = text;
    _aloud = _out = '';
    _otherLanguage = false;
    if (watching) {
      _set(() { _looking = true; _first = first; }); // it goes on listening: the user may be about to say something
    } else {
      _set(() { heard = text; answer = ''; notice = ''; state = LiveState.thinking; });
      // The user may go on talking. The request doesn't wait for the microphone.
      unawaited(hearsYou ? _open() : _shut());
    }
    final cancel = _cancel = CancelToken();
    var lang = '', written = '', unsaid = '', dumb = false, work = projectId != null && !watching, late = false;
    var speech = Future<void>.value();
    void say(String sentence) {
      speech = speech.then((_) async {
        if (gone() || dumb) return;
        _aloud += '$sentence ';
        if (state != LiveState.speaking) _set(() => state = LiveState.speaking);
        do {
          await _held?.future;
          if (gone()) return;
          dumb = !await voice.say(sentence, lang: lang);
        } while (_held != null); // it was quiet for a moment: the same sentence again
        if (!gone()) _out = _aloud;
      });
    }

    // Never a long silence: after this the user hears what is wrong.
    void waitAgain() {
      _lateTimer?.cancel();
      if (gone()) return;
      _lateTimer = Timer(Duration(seconds: work ? 90 : 30), () { late = true; cancel.cancel(); });
    }

    try {
      final photo = await _look().timeout(const Duration(seconds: 4), onTimeout: () => null);
      if (gone() || (watching && photo == null)) return;
      final ask = VisualAsk(turnId: const Uuid().v4(), message: text, pictures: [if (photo != null) photo], taken: 'live');
      await run(() async {
        waitAgain();
        await for (final e in client.live(ask, id: projectId, said: List.of(_said), watching: watching, first: first, lang: _phoneLanguage, studio: studio, cancel: cancel)) {
          if (gone()) return;
          switch (e.type) {
            case 'live':
              lang = e.lang;
              _speaksIn(lang);
              if (e.text == 'work') {
                work = true;
                _set(() => category = e.category);
                if (e.moment.isNotEmpty) {
                  say(e.moment);
                  speech = speech.then((_) { if (!gone() && answer.isEmpty) _set(() => state = LiveState.thinking); });
                }
              }
            case 'project':
              _set(() => projectId = e.text);
            case 'say':
              if (watching && !busy) {
                if (heard.isNotEmpty) return cancel.cancel(); // the user began to talk: they go first
                _set(() { answer = ''; state = LiveState.thinking; });
                if (!hearsYou) unawaited(_shut());
              }
              written += e.text;
              _set(() => answer = written);
              // In a project the answer is checked first, then said.
              if (!work) {
                unsaid += e.text;
                for (var cut = sentenceEnd(unsaid); cut > 0; cut = sentenceEnd(unsaid)) {
                  say(unsaid.substring(0, cut));
                  unsaid = unsaid.substring(cut);
                }
              }
            case 'result':
              project = e.project;
              if (e.lang.isNotEmpty) _speaksIn(lang = e.lang);
              say(e.text.isNotEmpty ? e.text : written);
          }
          waitAgain();
        }
      });
      _lateTimer?.cancel();
      if (gone()) return;
      if (late) throw const _TooLate();
      if (unsaid.trim().isNotEmpty) say(unsaid);
      await speech;
      if (gone()) return;
      if (!watching) _remember(user: true, text: text);
      if (written.trim().isNotEmpty) _remember(user: false, text: written.trim());
      if (dumb) _set(() => notice = 'Your phone has no voice for this language, so ARO writes. You can add one in your phone’s settings.');
    } catch (e) {
      _lateTimer?.cancel();
      await speech;
      if (gone() || (watching && !first)) return;
      _set(() => notice = '$e'.replaceFirst(RegExp(r'^\w*(Exception|Error): |^Bad state: '), ''));
      // Somebody who isn't looking at the screen must hear it too.
      if (written.isEmpty && !watching) {
        final answer = SpeechChoice.current.answer, pidgin = answer == 'pcm';
        if (pidgin || (answer.isEmpty ? _phoneLanguage : answer) == 'en') say(pidgin ? 'Abeg no vex, I no fit answer now. Talk am again.' : 'Sorry, I could not answer that. Please say it again.');
        await speech;
      }
    } finally {
      if (mine == _turn) _lateTimer?.cancel();
      if (watching && mine == _turn) _set(() => _looking = _first = false);
      if (!gone()) {
        _asked = '';
        if (busy) {
          final keep = notice;
          // "Shall I go on?" - "Yes": the answer may have come before the last word was over.
          final quick = hearsYou && _aloud.trim().endsWith('?') ? afterwards(_lastHeard, _aloud) : (text: '', from: 0);
          _aloud = _out = '';
          if (quick.text.isNotEmpty) {
            _from = quick.from;
            _before = '';
            _set(() { state = LiveState.listening; heard = quick.text; });
            _waitForEnd();
          } else {
            await _next();
          }
          if (keep.isNotEmpty) _set(() => notice = keep);
        } else if (state == LiveState.listening && heard.isEmpty) {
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
    _leave(keepQuestion: busy);
    _mic = false;
    _stopTimers();
    _set(() { state = LiveState.quiet; heard = ''; });
    await Future.wait([_shut(), voice.stop()]);
  }

  @override
  void dispose() {
    _closed = true;
    _turn++;
    _cancel?.cancel();
    _stopTimers();
    _lateTimer?.cancel();
    _release();
    ears.dispose();
    voice.stop();
    super.dispose();
  }
}

class _TooLate implements Exception {
  const _TooLate();
  @override
  String toString() => 'ARO took too long to answer. Say it again.';
}
