import 'dart:math' as math;
import 'dart:typed_data';

import '../avatar/mouth_data.dart';
import '../avatar/speech.dart';
import 'sounds.dart';

/// The sounds of a sentence that ARO's own voice says, for the mouth (core/avatar/mouth.dart): not estimated, but with the
/// real beginning, end and loudness of each. The model learned from sentences read in the same way
/// (scripts/voice/mouth_train.py).

/// One second of a [Beat]'s length ([SpeechTrack] counts in steps of 80 ms).
const _second = 12.5;

/// A sound is heard this much before the time the model gives for it (measured: scripts/voice/timing.py).
const soundLead = 0.055;

const _vowels = 'aæɐɑʌeɛAəɪiIWYOQoɔɒuʊɜ';

/// Sounds the mouth makes like another one.
const _like = {'ᵊ': 'ə', 'ᵻ': 'ɪ', 'ʋ': 'v', 'ɾ': 't', 'ʈ': 't', 'ɖ': 'd', 'ʔ': 't', 'T': 't'};

/// [lengths]: seconds of every sound, starting at [from]. [wave] (24,000 a second) tells how loudly a vowel is said: people
/// open the mouth more for a loud one.
({List<Beat> beats, double start}) lipsOf(List<Sound> sounds, List<double> lengths, double from, Float32List wave) {
  double loud(double a, double b) {
    final i = (a * 24000).round().clamp(0, wave.length), j = (b * 24000).round().clamp(i, wave.length);
    var sum = 0.0;
    for (var k = i; k < j; k += 4) {
      sum += wave[k] * wave[k];
    }
    return j - i < 4 ? 0 : math.sqrt(sum * 4 / (j - i));
  }

  final parts = <({int at, String sound, double from, double long})>[];
  var t = from - soundLead, waiting = 0.0;
  for (var k = 0; k < sounds.length; k++) {
    final s = _like[sounds[k].s] ?? sounds[k].s, long = lengths[k], silent = s == ' ' || !mouthKinds.contains(s);
    if (s == 'ː' && parts.isNotEmpty) {
      final p = parts.removeLast();
      parts.add((at: p.at, sound: p.sound, from: p.from, long: p.long + long));
    } else if (s == 'ˈ' || s == 'ˌ' || (silent && long < 0.09)) {
      waiting += long; // no sound of its own: the mouth is already at the next one
    } else {
      parts.add((at: sounds[k].at, sound: silent ? ' ' : s, from: t - waiting, long: long + waiting));
      waiting = 0;
    }
    t += long;
  }
  if (parts.isEmpty) return (beats: const [], start: from);
  bool vowel(String s) => _vowels.contains(s);
  final louds = [for (final p in parts) if (vowel(p.sound)) loud(p.from, p.from + p.long)]..sort();
  final usual = louds.isEmpty ? 1.0 : math.max(1e-6, louds[louds.length ~/ 2]);
  return (
    beats: [
      for (final p in parts)
        (at: p.at, sound: p.sound, size: vowel(p.sound) ? (loud(p.from, p.from + p.long) / usual).clamp(0.25, 2.0).toDouble() : 1.0, long: p.long * _second),
    ],
    start: parts.first.from,
  );
}
