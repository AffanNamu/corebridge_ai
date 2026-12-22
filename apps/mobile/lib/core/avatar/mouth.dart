import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'mouth_data.dart';
import 'speech.dart';

/// How a mouth moves while it says something. People don't make one mouth for every sound: the jaw goes up and down softly
/// with the syllables, and the lips are already on their way to the next sound. A small model has learned this from a large
/// one that has seen many people talk (scripts/voice/mouth_train.py). The website has the same
/// (apps/web/src/lib/conversation/mouth.ts), and both are tested with the same sentences.

/// The place of a mouth: how far the jaw is down, the lips from wide to round, and a smaller third movement.
typedef MouthPlace = ({double jaw, double shape, double third});
const closedMouth = (jaw: 0.0, shape: 0.0, third: 0.0);

/// Pictures a sound (a [Beat]'s length of 1 is 80 ms, a picture 40 ms), and those before and after the words.
const _perBeat = 2.0, _before = 4, _after = 8;
const _narrow = 16, _wide = 40, _reach = 7, _soft = 0.22;

final _tables = () {
  final bytes = ByteData.sublistView(base64Decode(mouthTables));
  final kinds = mouthKinds.length + 1, out = <Float32List>[];
  var at = 0;
  for (final (k, size) in [kinds * _narrow, _wide * _narrow * _reach, _wide, _wide * _wide * _reach, _wide, _wide * _wide * _reach, _wide, 3 * _wide, 3].indexed) {
    out.add(Float32List.fromList([for (var i = 0; i < size; i++) bytes.getInt16((at + i) * 2, Endian.little) * mouthScales[k]]));
    at += size;
  }
  return out;
}();

/// Lips that touch must be seen to touch, whatever the jaw is about to do: how far it may be down for these sounds. Round lips
/// reach each other with a lower jaw.
const _shut = {'m': 0.05, 'b': 0.05, 'p': 0.05, 'f': 0.6, 'v': 0.6};

/// The mouth of a whole sentence, 25 places a second.
class MouthCurve {
  final Float32List _places;
  MouthCurve._(this._places);

  factory MouthCurve(List<Beat> beats) {
    final length = beats.fold(0.0, (n, b) => n + b.long), n = (length * _perBeat).ceil() + _before + _after;
    final [sounds, a, aPlus, b, bPlus, c, cPlus, last, lastPlus] = _tables;
    const kinds = mouthKinds.length;

    // Which sounds a picture belongs to, and how loud they are.
    var x = Float32List(n * _narrow);
    final silent = Float32List(n)..fillRange(0, n, 1);
    var at = _before.toDouble();
    for (final s in beats) {
      final end = at + s.long * _perBeat, kind = math.max(0, mouthKinds.indexOf(s.sound)), loud = math.log(s.size) / math.ln2;
      for (var i = math.max(0, at.floor() - 1); i < math.min(n, end.floor() + 2); i++) {
        final part = math.min(end, i + 0.5) - math.max(at, i - 0.5);
        if (part <= 0) continue;
        silent[i] -= part;
        for (var k = 0; k < _narrow; k++) {
          x[i * _narrow + k] += part * (sounds[kind * _narrow + k] + loud * sounds[kinds * _narrow + k]);
        }
      }
      at = end;
    }
    for (var i = 0; i < n; i++) {
      for (var k = 0; k < _narrow; k++) {
        x[i * _narrow + k] += math.max(0.0, silent[i]) * sounds[k];
      }
    }
    x = _layer(_layer(_layer(x, n, _narrow, a, aPlus), n, _wide, b, bPlus), n, _wide, c, cPlus);
    final raw = Float32List(n * 3), out = Float32List(n * 3);
    for (var i = 0; i < n; i++) {
      for (var o = 0; o < 3; o++) {
        var v = lastPlus[o];
        for (var k = 0; k < _wide; k++) {
          v += x[i * _wide + k] * last[o * _wide + k];
        }
        raw[i * 3 + o] = v;
      }
    }
    // A little of the pictures before and after: a jaw is heavy and never jumps.
    for (var k = 0; k < n * 3; k++) {
      out[k] = (1 - 2 * _soft) * raw[k] + _soft * (raw[k < 3 ? k : k - 3] + raw[k + 3 < n * 3 ? k + 3 : k]);
    }

    at = _before.toDouble();
    for (final s in beats) {
      final middle = at + s.long * _perBeat / 2;
      at += s.long * _perBeat;
      final most = _shut[s.sound];
      if (most == null) continue;
      final k = middle.round().clamp(0, n - 1), over = out[k * 3] - most - out[k * 3 + 1] * 0.6;
      if (over <= 0) continue;
      final half = 2.8 + s.long * _perBeat / 2;
      for (var i = math.max(0, (middle - half).ceil()); i <= math.min(n - 1, middle + half); i++) {
        out[i * 3] -= over * math.pow(math.cos((i - middle) / half * math.pi / 2), 2);
      }
    }
    return MouthCurve._(out);
  }

  static Float32List _layer(Float32List x, int n, int wide, Float32List by, Float32List plus) {
    final size = wide * _reach, out = Float32List(n * _wide), near = Float32List(size);
    for (var i = 0; i < n; i++) {
      for (var r = 0; r < _reach; r++) {
        near.setRange(r * wide, (r + 1) * wide, x, (i + r - _reach ~/ 2).clamp(0, n - 1) * wide);
      }
      for (var o = 0; o < _wide; o++) {
        var v = plus[o];
        for (var k = 0, w = o * size; k < size; k += 2, w += 2) {
          v += near[k] * by[w] + near[k + 1] * by[w + 1];
        }
        if (v > 0) out[i * _wide + o] = v;
      }
    }
    return out;
  }

  /// The place at this moment of the sentence, in sounds. Between two pictures it goes on in a soft curve.
  MouthPlace at(double position) {
    final n = _places.length ~/ 3, p = (position * _perBeat + _before).clamp(0, n - 1).toDouble(), i = p.floor(), t = p - i;
    double one(int o) {
      double v(int k) => _places[k.clamp(0, n - 1) * 3 + o];
      final a = v(i - 1), b = v(i), c = v(i + 1), d = v(i + 2);
      return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    }

    return (jaw: one(0), shape: one(1), third: one(2));
  }
}
