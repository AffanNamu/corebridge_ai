import 'dart:math' as math;

import 'avatar_pack.dart';
import 'speech.dart';

enum Doing { idle, listening, thinking, speaking }

/// How much a person of this manner smiles, moves and frowns.
const _manners = <String, ({double smile, double move, double frown})>{
  'friendly': (smile: 0.42, move: 1.1, frown: 0), 'supportive': (smile: 0.36, move: 1, frown: 0), 'conversational': (smile: 0.28, move: 1.15, frown: 0),
  'professional': (smile: 0.16, move: 0.9, frown: 0), 'experienced': (smile: 0.18, move: 0.85, frown: 0), 'technical': (smile: 0.1, move: 0.8, frown: 0.08),
  'formal': (smile: 0.08, move: 0.6, frown: 0), 'challenging': (smile: 0.05, move: 0.95, frown: 0.18), 'strict': (smile: 0, move: 0.6, frown: 0.22),
};

/// Moves a value towards its goal, quickly or slowly, whatever the number of pictures a second.
double _towards(double from, double to, double ms, double slow) => from + (to - from) * (1 - math.exp(-ms / slow));
double _bell(double x) => x <= 0 || x >= 1 ? 0 : math.pow(math.sin(math.pi * x), 2).toDouble();
final _question = RegExp(r'[?？؟]\s*$');

/// What keeps the avatar alive: the mouth follows the voice, and between the words it breathes, blinks, looks and nods like
/// somebody in a conversation. It only knows who is talking; it never judges the user's face or voice. The website has the
/// same (apps/web/src/lib/conversation/life.ts). Times are in milliseconds.
class AvatarLife {
  final bool calm;
  final double Function() _random;
  final ({double smile, double move, double frown}) _manner;
  Doing doing = Doing.idle;

  SpeechTrack? _track;
  double? _speed;
  double _last = 0;
  final _mouth = List<double>.filled(5, 0);
  double _smile, _brow = 0, _frown = 0, _energy = 0;
  double _eyeX = 0, _eyeY = 0, _asideX = 0, _asideY = 0;
  double _nextLook = 0, _nextBlink = 1500, _blinkAt = -1000;
  bool _twice = false;
  double _nextNod = 3000, _nodAt = -10000, _nodSize = 0, _stressAt = -10000;

  AvatarLife({String style = 'professional', this.calm = false, double Function()? random})
      : _random = random ?? math.Random().nextDouble,
        _manner = _manners[style] ?? _manners['professional']!,
        _smile = (_manners[style] ?? _manners['professional']!).smile;

  /// The voice starts this sentence now.
  void speak(String sentence, double now) {
    _track = SpeechTrack(sentence, now, _speed);
    doing = Doing.speaking;
    _stressAt = now;
  }

  void word(int char, double now) {
    _track?.word(char, now);
    // A small beat of the head on some words.
    if (now - _stressAt > 1100 && _random() < 0.45) _stressAt = now;
  }

  /// The sentence is over; the next one uses the speed this voice really had.
  void quiet() {
    if (_track case final t?) _speed = t.speed;
    _track = null;
  }

  /// The user is saying something: sometimes that earns a nod.
  void heard(double now) {
    if (now < _nextNod) return;
    _nodAt = now;
    _nodSize = 0.5 + _random() * 0.4;
    _nextNod = now + 3500 + _random() * 5000;
  }

  AvatarPose pose(double now) {
    final ms = (now - _last).clamp(0, 100).toDouble();
    _last = now;
    final t = now / 1000, track = _track;

    // The mouth.
    final want = (track?.shape(now) ?? MouthShape.rest).values;
    for (var k = 0; k < 5; k++) {
      _mouth[k] = _towards(_mouth[k], want[k], ms, k >= 3 ? 28 : 48);
    }

    // The face.
    final question = track != null && _question.hasMatch(track.text) && track.position(now) > track.text.length * 0.45;
    final talking = doing == Doing.speaking, thinking = doing == Doing.thinking;
    _smile = _towards(_smile, _manner.smile * (talking ? 0.6 : thinking ? 0.45 : 1), ms, 500);
    _brow = _towards(_brow, question ? 0.75 : talking ? 0.12 : doing == Doing.listening ? 0.1 : 0, ms, 160);
    _frown = _towards(_frown, _manner.frown + (thinking ? 0.22 : 0), ms, 350);
    _energy = _towards(_energy, talking ? 1 : 0.55, ms, 400);

    // Blinking: every few seconds, now and then twice.
    if (now >= _nextBlink) {
      _blinkAt = now;
      _twice = !_twice && _random() < 0.14;
      _nextBlink = now + (_twice ? 260 : 2300 + _random() * 3600);
    }
    final b = (now - _blinkAt) / 190;
    final blink = b < 0 || b > 1 ? 0.0 : b < 0.38 ? b / 0.38 : b < 0.5 ? 1.0 : (1 - b) / 0.5;

    // The eyes: mostly at the user; to the side while thinking or looking for a word.
    if (now >= _nextLook) {
      final far = _random() < (thinking ? 0.75 : talking ? 0.22 : 0.08);
      _asideX = far ? (_random() < 0.5 ? -1 : 1) * (0.35 + _random() * 0.3) : (_random() - 0.5) * 0.14;
      _asideY = far ? (thinking ? -0.35 : 0.12) : (_random() - 0.5) * 0.1;
      _nextLook = now + (far ? 500 + _random() * 900 : 900 + _random() * 2200);
    }
    _eyeX = _towards(_eyeX, _asideX, ms, 38);
    _eyeY = _towards(_eyeY, _asideY, ms, 38);

    // The head: never quite still, a little more while speaking, and nodding while listening.
    final move = _manner.move * _energy * (calm ? 0.25 : 1);
    final nod = _bell((now - _nodAt) / 620) * _nodSize * (calm ? 0.4 : 1);
    final stress = talking ? _bell((now - _stressAt) / 420) * 0.22 * move : 0;
    return {
      'jaw': _mouth[0], 'wide': _mouth[1], 'round': _mouth[2], 'press': _mouth[3], 'bite': _mouth[4],
      'smile': _smile * (1 - _mouth[3] * 0.4), 'brow': _brow, 'frown': _frown, 'blinkR': blink, 'blinkL': blink, 'gazeX': _eyeX, 'gazeY': _eyeY,
      'yaw': (math.sin(t * 0.53) * 0.16 + math.sin(t * 1.31 + 1) * 0.09) * move + _eyeX * 0.22,
      'pitch': (math.sin(t * 0.71 + 2) * 0.12 + math.sin(t * 1.7) * 0.05) * move + nod * 0.5 + stress + _eyeY * 0.12,
      'roll': (math.sin(t * 0.43 + 4) * 0.2 + math.sin(t * 0.97) * 0.08) * move + (doing == Doing.listening ? 0.12 : 0),
      'sway': math.sin(t * 0.37 + 1) * 0.35 * move, 'breath': calm ? 0.3 : (math.sin(t * 1.55) + 1) * 0.5,
    };
  }
}
