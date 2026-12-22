import 'dart:math' as math;

import 'avatar_pack.dart';
import 'mouth.dart';
import 'speech.dart';

enum Doing { idle, listening, thinking, speaking }

/// How much a person of this manner smiles, moves and frowns.
const _manners = <String, ({double smile, double move, double frown})>{
  'friendly': (smile: 0.6, move: 1.1, frown: 0), 'supportive': (smile: 0.5, move: 1, frown: 0), 'conversational': (smile: 0.4, move: 1.15, frown: 0),
  'professional': (smile: 0.24, move: 0.9, frown: 0), 'experienced': (smile: 0.26, move: 0.85, frown: 0), 'technical': (smile: 0.15, move: 0.8, frown: 0.08),
  'formal': (smile: 0.12, move: 0.6, frown: 0), 'challenging': (smile: 0.06, move: 0.95, frown: 0.18), 'strict': (smile: 0, move: 0.6, frown: 0.22),
};

/// What the figure says shows a little on its face.
final _warmWords = RegExp(r'\b(welcome|thank|thanks|great|nice|glad|happy|pleasure|congratulations|excellent|wonderful|perfect|well done|good (morning|afternoon|evening|luck|answer|point))\b', caseSensitive: false);
final _graveWords = RegExp(r'\b(unfortunately|sorry|however|concern|concerned|problem|difficult|worried|not enough|disappoint\w*)\b', caseSensitive: false);

/// Moves a value towards its goal, quickly or slowly, whatever the number of pictures a second.
double _towards(double from, double to, double ms, double slow) => from + (to - from) * (1 - math.exp(-ms / slow));

/// The mouth goes after its goal so softly that a corrected place in the sentence is never seen; it looks as much ahead.
const _late = 18.0;
double _bell(double x) => x <= 0 || x >= 1 ? 0 : math.pow(math.sin(math.pi * x), 2).toDouble();
double _one(double x) => x.clamp(-1, 1).toDouble();
final _question = RegExp(r'[?？؟]\s*$'), _next = RegExp(r'[^\s.,;:!?]+');

/// What keeps the avatar alive: the mouth follows the voice, and between the words it breathes, blinks, looks and nods like
/// somebody in a conversation. It only knows who is talking and what the figure itself says; it never judges the user's face
/// or voice. The website has the same (apps/web/src/lib/conversation/life.ts). Times are in milliseconds.
class AvatarLife {
  final bool calm;
  final double Function() _random;
  final ({double smile, double move, double frown}) _manner;
  Doing doing = Doing.idle;

  SpeechTrack? _track;
  double? _speed;
  double _last = 0;
  MouthPlace _mouth = closedMouth;
  double _talk = 0;
  double _smile, _brow = 0, _frown = 0, _energy = 0, _tilt = 0, _lean = 0, _roll = 0;
  int _warm = 0;
  double _eyeX = 0, _eyeY = 0, _asideX = 0, _asideY = 0;

  /// Where the head is turned (right and down are positive), and the way there, so that it starts and stops softly.
  double _headX = 0, _headY = 0, _wayX = 0, _wayY = 0, _aimX = 0, _aimY = 0;
  double _nextLook = 0, _nextAim = 0, _nextBlink = 1500, _blinkAt = -1000;
  bool _twice = false;
  double _nextNod = 3000, _nodAt = -10000, _nodSize = 0, _stressAt = -10000;
  int _nods = 1;

  AvatarLife({String style = 'professional', this.calm = false, double Function()? random})
      : _random = random ?? math.Random().nextDouble,
        _manner = _manners[style] ?? _manners['professional']!,
        _smile = (_manners[style] ?? _manners['professional']!).smile;

  /// The voice starts this sentence now.
  void speak(String sentence, double now, [String lang = '']) => _speak(SpeechTrack(sentence, now, _speed, lang), now);

  /// The same with ARO's own voice, which knows when every sound is heard.
  void speakHeard(String sentence, List<Beat> beats, double ms, double now) => _speak(SpeechTrack.heard(sentence, beats, ms, now), now);
  void at(double ms, double now) => _track?.exact == true ? _track!.at(ms, now) : null;

  void _speak(SpeechTrack track, double now) {
    final sentence = track.text;
    _track = track;
    doing = Doing.speaking;
    _stressAt = now;
    _warm = _warmWords.hasMatch(sentence) ? 1 : _graveWords.hasMatch(sentence) ? -1 : 0;
  }

  void word(int char, double now) {
    final track = _track;
    track?.word(char, now);
    // A small beat of the head and the brows on some of the longer words.
    final long = track != null && char < track.text.length && (_next.matchAsPrefix(track.text, char)?.end ?? char) - char > 4;
    if (now - _stressAt > 900 && _random() < (long ? 0.6 : 0.2)) _stressAt = now;
  }

  /// The sentence is over; the next one uses the speed this voice really had.
  void quiet() {
    if (_track case final t? when !t.exact) _speed = t.speed;
    _track = null;
  }

  /// The user is saying something: sometimes that earns a nod, now and then two.
  void heard(double now) {
    if (now < _nextNod) return;
    _nodAt = now;
    _nodSize = 0.45 + _random() * 0.4;
    _nods = _random() < 0.4 ? 2 : 1;
    _nextNod = now + 3000 + _random() * 4500;
  }

  AvatarPose pose(double now) {
    final ms = (now - _last).clamp(0, 100).toDouble();
    _last = now;
    final t = now / 1000, track = _track;
    final talking = doing == Doing.speaking, thinking = doing == Doing.thinking, listening = doing == Doing.listening;

    // The mouth.
    final says = track != null && !track.still(now), want = says ? track.mouth(now + _late) : closedMouth, slow = says ? _late : 70.0;
    _mouth = (jaw: _towards(_mouth.jaw, want.jaw, ms, slow), shape: _towards(_mouth.shape, want.shape, ms, slow), third: _towards(_mouth.third, want.third, ms, slow));
    _talk = _towards(_talk, says ? 1 : 0, ms, says ? 35 : 90);

    // The face.
    final question = track != null && _question.hasMatch(track.text) && track.part(now) > 0.45;
    final beat = talking ? _bell((now - _stressAt) / 460) : 0.0;
    final nodding = (now - _nodAt) / 620, nod = nodding < _nods ? _bell(nodding % 1) * _nodSize * (nodding >= 1 ? 0.6 : 1) : 0.0;
    final warm = talking ? _warm : 0;
    _smile = _towards(_smile, (_manner.smile * (talking ? 0.65 : thinking ? 0.45 : 1) + (warm > 0 ? 0.35 : warm < 0 ? -0.2 : 0) + (listening && nod > 0 ? 0.12 : 0)).clamp(0, 1).toDouble(), ms, 420);
    _brow = _towards(_brow, question ? 0.8 : talking ? 0.1 + beat * 0.35 : listening ? 0.12 : 0, ms, 130);
    _frown = _towards(_frown, math.min(0.7, _manner.frown + (thinking || warm < 0 ? 0.25 : 0)) * (question ? 0.4 : 1), ms, 350);
    _energy = _towards(_energy, talking ? 1 : 0.6, ms, 400);

    // The eyes: mostly at the user; to the side while thinking or looking for a word. They jump, and the head follows.
    if (now >= _nextLook) {
      final far = _random() < (thinking ? 0.75 : talking ? 0.2 : 0.06);
      _asideX = far ? (_random() < 0.5 ? -1 : 1) * (0.35 + _random() * 0.35) : (_random() - 0.5) * 0.12;
      _asideY = far ? (thinking ? -0.45 : 0.15) : (_random() - 0.5) * 0.08;
      _nextLook = now + (far ? 500 + _random() * 900 : 700 + _random() * 1800);
      // With a big jump of the eyes people often blink.
      if (far && _random() < 0.4) _nextBlink = math.min(_nextBlink, now + 20);
    }

    // Blinking: every few seconds, now and then twice. The lids fall faster than they rise.
    if (now >= _nextBlink) {
      _blinkAt = now;
      _twice = !_twice && _random() < 0.14;
      _nextBlink = now + (_twice ? 280 : (talking ? 1900 : 2300) + _random() * 3400);
    }
    final b = (now - _blinkAt) / 230;
    final shut = b < 0 || b > 1 ? 0.0 : b < 0.3 ? b / 0.3 : b < 0.45 ? 1.0 : math.pow((1 - b) / 0.55, 1.4).toDouble();

    // The head: it takes a new place every few seconds, drifts a little and is never quite still.
    final move = _manner.move * _energy * (calm ? 0.25 : 1);
    if (now >= _nextAim) {
      _aimX = (_random() - 0.5) * (talking ? 0.85 : 0.5);
      _aimY = (_random() - 0.5) * (talking ? 0.4 : 0.25);
      _tilt = (_random() - 0.5) * (listening ? 1.1 : 0.7);
      _nextAim = now + (talking ? 1300 : 2600) + _random() * 2600;
    }
    _wayX = _towards(_wayX, (_aimX + math.sin(t * 0.53) * 0.1 + math.sin(t * 1.31 + 1) * 0.05) * move + _asideX * 0.45, ms, 130);
    _wayY = _towards(_wayY, (_aimY + math.sin(t * 0.71 + 2) * 0.08) * move + _asideY * 0.4, ms, 130);
    _headX = _towards(_headX, _wayX, ms, 170);
    _headY = _towards(_headY, _wayY, ms, 170);
    _lean = _towards(_lean, _tilt, ms, 220);
    _roll = _towards(_roll, _lean, ms, 260);
    // The eyes stay where they look while the head turns.
    _eyeX = _towards(_eyeX, _asideX - _headX * 0.3, ms, 26);
    _eyeY = _towards(_eyeY, _asideY - _headY * 0.3, ms, 26);
    final down = _one(_headY + nod * (calm ? 0.3 : 0.75) + beat * 0.28 * move), side = _one(_headX);
    return {
      'jaw': _mouth.jaw, 'shape': _mouth.shape, 'third': _mouth.third, 'talk': _talk,
      'smile': _smile * (1 - _talk * (0.15 + 0.25 * (_mouth.shape / 1.75).clamp(0, 1))), 'shut': shut, 'brow': _brow, 'frown': _frown,
      'left': math.max(0, side), 'right': math.max(0, -side), 'down': math.max(0, down), 'up': math.max(0, -down),
      'gazeX': _eyeX, 'gazeY': _eyeY,
      'roll': _one((_roll + math.sin(t * 0.43 + 4) * 0.12) * move),
      'sway': math.sin(t * 0.37 + 1) * 0.4 * move + side * 0.25, 'breath': calm ? 0.3 : (math.sin(t * 1.55) + 1) * 0.5,
    };
  }
}
