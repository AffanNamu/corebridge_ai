import 'dart:math' as math;
import 'dart:typed_data';

import '../avatar/speech.dart';
import 'sounds.dart';

/// The mouth of a sentence that ARO's own voice says: not estimated, but from the real beginning and end of every sound.

/// One second of a [Beat]'s length ([SpeechTrack] counts in steps of 80 ms).
const _second = 12.5;

/// A sound is heard this much before the time the model gives for it (measured: scripts/voice/timing.py).
const soundLead = 0.055;

/// Vowels: the mouth or the two mouths, how strongly, and which part of the time the first one has.
const _vowels = <String, List<(String, double, double)>>{
  'a': [('aa', 0.85, 1)], 'æ': [('aa', 0.8, 1)], 'ɐ': [('aa', 0.5, 1)], 'ɑ': [('aa', 0.95, 1)], 'ʌ': [('aa', 0.6, 1)],
  'e': [('eh', 0.75, 1)], 'ɛ': [('eh', 0.85, 1)], 'A': [('eh', 0.85, 0.6), ('ee', 0.65, 0.4)],
  'ə': [('ih', 0.5, 1)], 'ᵊ': [('ih', 0.35, 1)], 'ɪ': [('ih', 0.8, 1)], 'ᵻ': [('ih', 0.65, 1)], 'i': [('ee', 0.85, 1)], 'j': [('ee', 0.6, 1)],
  'I': [('aa', 0.95, 0.6), ('ee', 0.55, 0.4)], 'W': [('aa', 0.9, 0.55), ('oo', 0.8, 0.45)], 'Y': [('oh', 0.9, 0.55), ('ee', 0.6, 0.45)],
  'O': [('oh', 0.95, 0.55), ('oo', 0.8, 0.45)], 'Q': [('oh', 0.95, 0.55), ('oo', 0.8, 0.45)], 'o': [('oh', 0.95, 1)], 'ɔ': [('oh', 0.85, 1)], 'ɒ': [('oh', 0.9, 1)],
  'u': [('oo', 0.95, 1)], 'ʊ': [('oo', 0.7, 1)], 'ɜ': [('oo', 0.4, 1)], 'w': [('oo', 0.95, 1)], 'ɹ': [('oo', 0.5, 1)],
};
const _consonants = <String, (String, double)>{
  'm': ('mm', 1), 'b': ('mm', 1), 'p': ('mm', 1), 'f': ('ff', 1), 'v': ('ff', 1), 'ʋ': ('ff', 0.6), 's': ('ss', 0.8), 'z': ('ss', 0.75),
  'ʃ': ('oo', 0.65), 'ʒ': ('oo', 0.6), 'ʧ': ('oo', 0.65), 'ʤ': ('oo', 0.6), 'θ': ('ih', 0.6), 'ð': ('ih', 0.55),
};

/// The tongue does the work: the lips are already on their way to the next vowel.
const _inside = 'tdnlɾʈɖkɡŋh';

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

  final parts = <({Sound sound, double at, double long, double loud})>[];
  var t = from - soundLead, waiting = 0.0;
  for (var k = 0; k < sounds.length; k++) {
    final s = sounds[k].s, long = lengths[k];
    if (s == 'ː' && parts.isNotEmpty) {
      final p = parts.removeLast();
      parts.add((sound: p.sound, at: p.at, long: p.long + long, loud: loud(p.at, p.at + p.long + long)));
    } else if (s == 'ˈ' || s == 'ˌ' || (s == ' ' && long < 0.09)) {
      waiting += long; // no sound of its own: the mouth is already at the next one
    } else {
      parts.add((sound: sounds[k], at: t - waiting, long: long + waiting, loud: loud(t, t + long)));
      waiting = 0;
    }
    t += long;
  }
  if (parts.isEmpty) return (beats: const [], start: from);
  final vowels = [for (final p in parts) if (_vowels.containsKey(p.sound.s)) p.loud]..sort();
  final usual = vowels.isEmpty ? 1.0 : math.max(1e-6, vowels[vowels.length ~/ 2]);

  final beats = <Beat>[];
  void add(int at, String mouth, double size, double seconds) => beats.add((at: at, mouth: mouth, size: size, long: seconds * _second));
  for (var k = 0; k < parts.length; k++) {
    final p = parts[k], s = p.sound.s, at = p.sound.at;
    if (_vowels[s] case final mouths?) {
      final open = math.sqrt(p.loud / usual).clamp(0.72, 1.15);
      for (final (mouth, size, part) in mouths) {
        add(at, mouth, math.min(1, size * open), p.long * part);
      }
    } else if (_consonants[s] case final c?) {
      add(at, c.$1, c.$2, p.long);
    } else if (_inside.contains(s)) {
      final next = parts.skip(k + 1).take(3).where((n) => _vowels.containsKey(n.sound.s)).firstOrNull;
      final mouth = next == null ? 'ih' : _vowels[next.sound.s]!.first.$1, tongue = !'kɡŋh'.contains(s);
      add(at, tongue && mouth != 'oo' && mouth != 'oh' ? 'ih' : mouth, tongue ? 0.42 : 0.5, p.long);
    } else {
      add(at, 'rest', 1, p.long);
    }
  }
  // Lips that touch must be seen to touch, also in fast speech: they take a little of the sounds beside them.
  const shut = 0.9;
  for (var k = 0; k < beats.length; k++) {
    final b = beats[k];
    if (b.mouth != 'mm' && b.mouth != 'ff' || b.long >= shut) continue;
    var more = shut - b.long;
    for (final n in [k - 1, k + 1]) {
      if (n < 0 || n >= beats.length) continue;
      final o = beats[n], take = math.min(more / (n < k ? 2 : 1), math.max(0.0, o.long - 0.6));
      beats[n] = (at: o.at, mouth: o.mouth, size: o.size, long: o.long - take);
      more -= take;
    }
    beats[k] = (at: b.at, mouth: b.mouth, size: b.size, long: shut - more);
  }
  return (beats: beats, start: parts.first.at);
}
