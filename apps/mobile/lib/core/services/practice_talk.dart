import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';

import '../../domain/entities/practice.dart';
import '../avatar/avatar_life.dart';
import '../network/practice_client.dart';
import 'live_talk.dart';
import 'live_voice.dart';
import 'talk_over.dart';
import 'voice_input_service.dart';

export 'live_talk.dart' show pauseFor;

enum TalkState { ready, listening, thinking, speaking, paused, quiet, ended }

/// A practice conversation: listen until the user has finished, get the partner's words, say them while they arrive, listen
/// again. Same rules as the website (apps/web/src/lib/conversation/talk.ts). The microphone stays on meanwhile, as in a call:
/// when the user talks, the partner is quiet at once and hears them out. The partner's own voice in the microphone is told
/// apart by the words (talk_over.dart).
class PracticeTalk extends ChangeNotifier {
  final PracticeSession session;
  final PracticeClient client;
  final VoiceInputService ears;
  final PartnerVoice voice;
  final AvatarLife life;

  /// The avatar's clock, in milliseconds.
  final double Function() now;

  /// Runs a request; the screen shows the terms first when they have not been accepted.
  final Future<void> Function(Future<void> Function() request) run;
  final Duration pauseTime, silenceTime, idleTime;

  PracticeTalk({
    required this.session, required this.client, required this.ears, required this.voice, required this.life, required this.now, required this.run,
    this.pauseTime = const Duration(milliseconds: 1200), this.silenceTime = const Duration(seconds: 16), this.idleTime = const Duration(seconds: 90),
  })  : seconds = session.seconds,
        lines = List.of(session.turns) {
    ears.language = session.setup.language;
  }

  TalkState state = TalkState.ready;
  bool mic = true;
  String heard = '', caption = '', notice = '';
  List<PracticeTurn> lines;
  int seconds;

  /// The last thing said didn't get through and can be sent again.
  bool canRetry = false;

  /// This phone has no voice for the language: the words are shown and must be read.
  bool silent = false;

  /// This phone did not say that it can write down speech in the language.
  bool mayMishear = false;

  /// Times from the end of the user's words to the first sound, in milliseconds.
  final delays = <int>[];

  int _turn = 0;
  bool _closed = false, _prompted = false, _over = false, _muted = false;
  Future<void> _inFlight = Future.value();
  VoidCallback? _failed;

  /// What was heard of the partner's last words, when they were interrupted.
  String _cut = '';
  String _before = '', _said = '', _nowText = '';
  int _nowAt = 0, _repeats = 0, _delay = 0;
  double _firstWord = 0, _lastWord = 0;

  /// Answers the user talked over: they are not added when the rest arrives.
  final _dropped = <int>{};
  Timer? _pauseTimer, _silenceTimer, _idleTimer, _clock;

  // ── the microphone while the partner thinks and speaks ──
  int _hearing = 0;
  Future<void>? _earsNow;

  /// This phone hears the partner too badly to tell the voices apart: the microphone goes off while the partner speaks.
  bool _deaf = false;
  int _misheard = 0;

  /// The user's words begin at this one; before it the phone heard the partner. And words that don't count at all.
  int? _from;
  int _skip = 0;
  String _lastHeard = '';

  /// Everything the partner has said or is saying in this turn.
  String _aloud = '';

  /// The partner stopped in the middle of a sentence, because somebody may be talking.
  Completer<void>? _held;
  int _heldWords = 0;
  Timer? _heldTimer;

  bool get busy => state == TalkState.thinking || state == TalkState.speaking;

  /// The user can just talk while the partner thinks or speaks.
  bool get hearsYou => mic && !_muted && !_deaf && !_over;

  void _set(VoidCallback change) {
    if (_closed) return;
    change();
    life.doing = switch (state) { TalkState.listening => Doing.listening, TalkState.thinking => Doing.thinking, TalkState.speaking => Doing.speaking, _ => Doing.idle };
    notifyListeners();
  }

  void _stopTimers() {
    _pauseTimer?.cancel();
    _silenceTimer?.cancel();
    _idleTimer?.cancel();
  }

  /// Begins, or goes on where an open conversation stopped.
  void begin() {
    _clock = Timer.periodic(const Duration(seconds: 1), (_) {
      if (state != TalkState.paused && state != TalkState.ended && state != TalkState.ready) _set(() => seconds++);
    });
    // The voice first: afterwards the iPhone's sound settings belong to the listening.
    voice.warm(session.setup.language).whenComplete(() { if (!_closed) _say(lines.isEmpty ? 'start' : 'resume'); });
    ears.understands(session.setup.language).then((ok) { if (!ok) _set(() => mayMishear = true); }).ignore();
  }

  /// A new listening session. One thing at a time: a phone can't begin to listen while it is still stopping.
  Future<bool> _open() {
    final mine = ++_hearing;
    _from = null;
    _skip = 0;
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
    return _earsNow = (_earsNow ?? Future<void>.value()).then((_) => _closed ? null : ears.stopListening()).onError((_, __) {});
  }

  /// The phone has heard something: [text] is everything since this listening session began.
  void _words(String text) {
    _lastHeard = text;
    if (state == TalkState.listening) {
      final mine = _from == null ? text : wordsFrom(text, _from!);
      if (mine.isEmpty) return;
      final t = now();
      if (_firstWord == 0) _firstWord = t;
      _lastWord = t;
      life.heard(t);
      _set(() { heard = [if (_before.isNotEmpty) _before, mine].join(' '); notice = ''; });
      return _waitForEnd();
    }
    if (!busy || !hearsYou) return;
    final fresh = wordsFrom(text, _skip);
    if (_aloud.isEmpty) {
      // Nothing was said yet. After an answer the user goes on with it; before the partner's first words it means nothing.
      if (lines.isNotEmpty && lines.last.user && !onlyNods(fresh)) return _yield(_skip);
      _skip = countWords(text);
      return;
    }
    final over = talkedOver(fresh, _aloud);
    if (over == null) return;
    if (over.sure || (_held != null && over.own > _heldWords)) return _yield(_skip + over.from);
    if (_held == null) _hold(over.own);
  }

  /// Two strange words may be the user, or a mistake of the phone: the partner is quiet for a moment and listens.
  void _hold(int words) {
    _held = Completer();
    _heldWords = words;
    voice.stop();
    life.quiet();
    _heldTimer = Timer(const Duration(milliseconds: 800), () {
      final over = talkedOver(wordsFrom(_lastHeard, _skip), _aloud);
      if (over != null && over.last) return _yield(_skip + over.from);
      // It was the partner's own voice. When that happens again, the microphone goes off while the partner speaks.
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

  /// The user talks: the partner stops at once and hears them out.
  void _yield(int from) {
    _cutOff();
    _from = from;
    final mine = wordsFrom(_lastHeard, from), stop = onlyStop(mine);
    // "Wait a moment" is not an answer.
    if (stop) _from = countWords(_lastHeard);
    _firstWord = _lastWord = stop ? 0 : now();
    _set(() { state = TalkState.listening; notice = ''; heard = stop ? '' : mine; });
    stop ? _wait() : _waitForEnd();
  }

  void _waitForEnd() {
    _stopTimers();
    _pauseTimer = Timer(_whole.hasMatch(heard) ? pauseTime * 0.75 : pauseFor(heard, pauseTime), finishAnswer);
  }

  static final _whole = RegExp(r'[.?!؟।。？！]$');

  /// After the partner's words: listen, unless the user turned the microphone off.
  Future<void> _next() async {
    if (_muted) return _set(() { state = TalkState.quiet; mic = false; heard = _before; });
    // "Shall we begin?" - "Yes": the answer may have come before the last word was over.
    final quick = hearsYou && _aloud.trim().endsWith('?') ? afterwards(wordsFrom(_lastHeard, _skip), _aloud) : (text: '', from: 0);
    if (quick.text.isEmpty) return listen();
    _from = _skip + quick.from;
    _firstWord = _lastWord = now();
    _set(() { state = TalkState.listening; heard = quick.text; });
    _waitForEnd();
  }

  Future<void> listen() async {
    if (_closed || _over) return;
    _muted = false;
    _firstWord = 0;
    _set(() { state = TalkState.listening; heard = _before; mic = true; });
    _wait();
    final mine = _turn;
    final ok = await _open();
    if (_closed || mine != _turn || ok) return;
    _stopTimers();
    _muted = true;
    _set(() { state = TalkState.quiet; mic = false; notice = 'ARO can’t hear you. Allow the microphone and speech recognition in your phone’s settings, or type your answers.'; });
  }

  /// Nobody says anything: the partner helps once, and after a longer time the conversation pauses.
  void _wait() {
    _stopTimers();
    if (!_prompted && _before.isEmpty) {
      _silenceTimer = Timer(silenceTime, () {
        if (state != TalkState.listening || heard.isNotEmpty) return;
        _prompted = true;
        _say('silence');
      });
    }
    _idleTimer = Timer(idleTime, () {
      if (state != TalkState.listening) return;
      pause();
      _set(() => notice = 'Paused, because it was quiet for a while.');
    });
  }

  void finishAnswer() {
    _pauseTimer?.cancel();
    final text = heard.trim();
    if (state == TalkState.listening && text.isNotEmpty) _say('answer', text);
  }

  bool get mayType => state == TalkState.listening || state == TalkState.quiet;
  void type(String text) {
    if (text.trim().isEmpty || !mayType) return;
    _lastWord = now();
    _firstWord = 0;
    _say('answer', text.trim());
  }

  /// The user takes the word: while the partner speaks, or before it began ("I wasn't finished").
  void interrupt() {
    if (!busy) return;
    _cutOff();
    listen();
  }

  /// Ends the partner's turn; only what was heard of it stays.
  void _cutOff() {
    final early = state == TalkState.thinking;
    _dropped.add(_turn);
    _turn++;
    voice.stop();
    life.quiet();
    final spoken = '$_said${_nowText.substring(0, _nowAt.clamp(0, _nowText.length))}'.trim();
    _cut = spoken.isEmpty ? '…' : spoken;
    if (early) {
      _set(() => caption = '');
    } else if (lines.isNotEmpty && !lines.last.user) {
      _set(() => lines = [...lines.sublist(0, lines.length - 1), PracticeTurn(user: false, text: _cut, cut: true)]);
    }
    _release();
  }

  /// The same words again at once; asked a second time, the partner says it in another way.
  Future<void> repeat() async {
    if (!mayType) return;
    final last = lines.where((l) => !l.user).lastOrNull;
    if (last == null) return;
    _stopTimers();
    if (_repeats++ > 0 || last.cut) return _say('repeat');
    final mine = ++_turn;
    _aloud = '';
    _set(() { state = TalkState.thinking; heard = ''; });
    unawaited(hearsYou ? _open() : _shut());
    var rest = last.text;
    while (rest.trim().isNotEmpty && mine == _turn && !_closed) {
      final at = LiveTalk.sentenceEnd(rest), end = at == 0 ? rest.length : at;
      await _voice(rest.substring(0, end), mine);
      rest = rest.substring(end);
    }
    if (mine == _turn) await _next();
  }

  void pause() {
    if (_over || _closed) return;
    _turn++;
    _stopAll();
    _set(() { state = TalkState.paused; mic = false; });
  }

  Future<void> resume() async {
    if (state != TalkState.paused) return;
    _set(() { notice = ''; state = TalkState.thinking; });
    // Words that were on their way when it was paused.
    await _inFlight;
    if (_closed || state != TalkState.thinking) return;
    _repeats = 0;
    if (lines.isNotEmpty && !lines.last.user && heard.isEmpty) {
      // They may not remember the question.
      _set(() => state = TalkState.quiet);
      await repeat();
    } else {
      _before = heard;
      await listen();
    }
  }

  void toggleMic() {
    if (mic) {
      _stopTimers();
      unawaited(_shut());
      _muted = true;
      if (state == TalkState.listening) _before = heard;
      _set(() { mic = false; if (state == TalkState.listening) state = TalkState.quiet; });
    } else if (mayType) {
      listen();
    } else {
      _muted = false;
      _set(() => mic = true);
      if (busy && hearsYou) unawaited(_open());
    }
  }

  void retry() {
    final f = _failed;
    _failed = null;
    _set(() { canRetry = false; notice = ''; });
    f?.call();
  }

  void _stopAll() {
    _stopTimers();
    unawaited(_shut());
    voice.stop();
    life.quiet();
    _release();
  }

  static final _marks = RegExp(r'[*_#`]');
  static String _plain(String s) => s.replaceAll(_marks, '').replaceAll(RegExp(r'\s+'), ' ').trim();
  double get _rate => session.setup.difficulty == 'beginner' ? calmPace : usualPace;

  /// Says one sentence with the lips moving.
  Future<void> _voice(String sentence, int mine) async {
    final text = _plain(sentence);
    if (text.isEmpty || mine != _turn || _closed) return;
    _nowText = text;
    _aloud += '$text ';
    var begun = false;
    void start([VoidCallback? lips]) {
      if (mine != _turn) return;
      if (begun) return lips?.call();
      begun = true;
      final t = now();
      if (_lastWord > 0) {
        _delay = (t - _lastWord).round();
        delays.add(_delay);
        _lastWord = 0;
      }
      lips == null ? life.speak(text, t, session.setup.language) : lips();
      _set(() { state = TalkState.speaking; caption = text; });
    }

    var spoke = false;
    do {
      await _held?.future;
      if (mine != _turn || _closed) return;
      begun = false;
      _nowAt = 0;
      spoke = !silent &&
          await voice.speak(text, lang: session.setup.language, female: partnerOf(session.setup.partner).female, person: session.setup.partner, rate: _rate, onStart: start, onLips: (part, beats, ms) => start(() => life.speakHeard(part, beats, ms, now())), onAt: (ms) => life.at(ms, now()), onWord: (char) {
            if (mine != _turn || _held != null) return;
            start(); // some engines don't say that they started
            _nowAt = char;
            life.word(char, now());
          });
    } while (_held != null); // it was quiet for a moment: the same sentence again
    if (mine != _turn || _closed) return;
    if (!spoke) {
      // Read instead of heard: the words stay long enough.
      if (!silent) _set(() => silent = true);
      start();
      await Future<void>.delayed(Duration(milliseconds: 900 + text.length * 55));
    }
    if (mine != _turn) return;
    life.quiet();
    _said += '$text ';
    _nowText = '';
    _nowAt = 0;
  }

  Future<void> _say(String kind, [String text = '']) async {
    final mine = ++_turn;
    _stopTimers();
    if (kind == 'answer') {
      _prompted = false;
      _repeats = 0;
    }
    _before = '';
    final speech = _firstWord > 0 && kind == 'answer' ? (_lastWord - _firstWord).round() : 0;
    if (kind != 'answer') _lastWord = 0;
    _set(() {
      state = TalkState.thinking;
      heard = notice = '';
      canRetry = false;
      if (text.isNotEmpty) lines = [...lines, PracticeTurn(user: true, text: text)];
    });
    final ask = PracticeAsk(id: session.id, turnId: const Uuid().v4(), kind: kind, text: text, cut: _cut, speechMs: speech, heardMs: _delay, seconds: seconds);
    _cut = '';
    _aloud = '';
    // The request doesn't wait for the microphone.
    unawaited(hearsYou ? _open() : _shut());
    await _send(ask, mine, 0);
  }

  Future<void> _send(PracticeAsk ask, int mine, int tries) async {
    bool gone() => _closed || mine != _turn;
    // The answer before this one may still be arriving after an interruption; it is saved first.
    await _inFlight;
    if (gone()) return;
    _said = '';
    var unsaid = '', all = '', ended = false, line = -1;
    var speech = Future<void>.value();
    void say(String s) {
      if (!gone()) voice.prepare(_plain(s), lang: session.setup.language, person: session.setup.partner, rate: _rate);
      speech = speech.then((_) => gone() ? null : _voice(s, mine));
    }

    final arrived = Completer<void>();
    _inFlight = arrived.future;
    try {
      await run(() async {
        await for (final e in client.ask(ask)) {
          if (e.ended case final over?) {
            ended = over;
            continue;
          }
          all += e.say;
          unsaid += e.say;
          if (gone()) continue; // interrupted: let it finish, so it is saved
          _set(() {
            if (line < 0) line = lines.length;
            lines = [...lines.take(line), PracticeTurn(user: false, text: all.trim())];
          });
          for (var cut = LiveTalk.sentenceEnd(unsaid); cut > 0; cut = LiveTalk.sentenceEnd(unsaid)) {
            say(unsaid.substring(0, cut));
            unsaid = unsaid.substring(cut);
          }
        }
      });
    } catch (e) {
      arrived.complete();
      if (gone()) return;
      final words = e.toString().replaceFirst(RegExp(r'^\w*(Exception|Error): |^Bad state: '), '');
      // Nothing was said yet: once more by itself, then the user decides.
      if (all.isEmpty && tries < 1 && !RegExp('limit|terms|sign|ended|switched', caseSensitive: false).hasMatch(words)) {
        await Future<void>.delayed(const Duration(milliseconds: 1200));
        return gone() ? null : _send(ask, mine, tries + 1);
      }
      _stopAll();
      _failed = () {
        final again = ++_turn;
        _aloud = '';
        _set(() { state = TalkState.thinking; mic = !_muted; });
        if (hearsYou) unawaited(_open());
        _send(ask, again, 0);
      };
      _set(() {
        state = TalkState.quiet;
        mic = false;
        canRetry = true;
        notice = words;
        if (line >= 0) lines = lines.sublist(0, line);
      });
      return;
    }
    if (gone()) {
      // Paused meanwhile: the words wait to be heard.
      if (!_dropped.contains(mine) && all.trim().isNotEmpty && !_closed) {
        final whole = PracticeTurn(user: false, text: all.trim());
        if (line >= 0 && line < lines.length && !lines[line].user) {
          _set(() => lines = [...lines]..[line] = whole);
        } else if (line < 0 && (lines.isEmpty || lines.last.user)) {
          _set(() => lines = [...lines, whole]);
        }
      }
      arrived.complete();
      return;
    }
    arrived.complete();
    if (unsaid.trim().isNotEmpty) say(unsaid);
    await speech;
    if (gone()) return;
    if (ended) {
      _over = true;
      _stopAll();
      _set(() { state = TalkState.ended; mic = false; });
      return;
    }
    await _next();
  }

  @override
  void dispose() {
    _turn++;
    _closed = true;
    _stopTimers();
    _clock?.cancel();
    _release();
    ears.dispose();
    life.quiet();
    voice.release();
    super.dispose();
  }
}
