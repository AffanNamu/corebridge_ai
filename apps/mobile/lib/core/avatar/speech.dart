import 'dart:math' as math;

import 'mouth.dart';

/// The sounds of spoken words, from the letters. The phone's voice says which word it is at; between the words the speed is
/// estimated and corrected. English is spelled so differently from how it sounds that it has rules of its own; other
/// languages are read letter by letter. The website does the same (apps/web/src/lib/conversation/speech.ts), and both are
/// tested with the same sentences (scripts/avatars/shapes.json).

/// Every sound (mouthKinds in mouth_data.dart), and how long it lasts (1 is about 80 ms).
const _sounds = <String, List<(String, double)>>{
  // Vowels: cat, day, bed, see, sit, my, hot, go, cup, you, now, boy, a(bout), bird
  'a': [('æ', 1.3)], 'A': [('A', 1.8)], 'e': [('ɛ', 1.2)], 'E': [('i', 1.6)], 'i': [('ɪ', 1.1)], 'I': [('I', 1.9)], 'o': [('ɔ', 1.3)], 'O': [('O', 1.8)], 'u': [('ʌ', 1.1)], 'U': [('u', 1.6)], 'W': [('W', 1.8)], 'Y': [('Y', 1.8)], '@': [('ə', 0.7)], 'R': [('ɜ', 1.3)],
  // Consonants: lips together, lip at the teeth, s, sh, tongue at the teeth, th, back of the mouth, w, r
  'M': [('m', 0.95)], 'F': [('f', 0.95)], 'S': [('s', 0.95)], 'H': [('ʃ', 1)], 'T': [('t', 0.7)], 'D': [('ð', 0.8)], 'K': [('k', 0.7)], 'w': [('w', 0.75)], 'r': [('ɹ', 0.75)],
  // Silences: after a comma, after a sentence
  ',': [(' ', 2.4)], '.': [(' ', 4)],
  // Any other writing (Chinese, Hindi, Amharic ...): the mouth opens and closes with the syllables.
  '0': [('t', 0.7), ('ɑ', 1.7)], '1': [('s', 0.7), ('i', 1.7)], '2': [('k', 0.7), ('O', 1.7)], '3': [('t', 0.7), ('ɛ', 1.7)],
};

// English: the first pattern that fits at a letter gives the sounds.
final _rules = [
  for (final (p, s) in const [
  (r'^kn', 'T'), (r'^wr', 'r'), (r'^wh', 'w'), (r'^ps', 'S'), (r'tion|sion|cian', 'H@T'), (r'ture', 'HR'), (r'igh', 'I'), (r'ought', 'oT'), (r'ough', 'O'), (r'augh', 'o'), (r'eigh', 'A'), (r'gh', ''),
  (r'tch|ch|sh|dge', 'H'), (r'th', 'D'), (r'ph', 'F'), (r'ck|ng', 'K'), (r'qu', 'Kw'), (r'mb$', 'M'), (r'mm|bb|pp', 'M'), (r'ff', 'F'), (r'ss|zz', 'S'), (r'll|tt|dd|nn', 'T'), (r'rr', 'r'), (r'ould', 'uT'),
  (r'ear', 'ER'), (r'ee|ea|ie|ei|ey$', 'E'), (r'ai|ay|ey', 'A'), (r'oo|ew|ue|ui|eu', 'U'), (r'ow$', 'O'), (r'ou|ow', 'W'), (r'oa', 'O'), (r'oi|oy', 'Y'), (r'au|aw|a(?=ll)', 'o'), (r'er|ir|ur', 'R'),
  (r'a(?=[^aeiouywx]e[sd]?$)', 'A'), (r'i(?=[^aeiouywx]e[sd]?$|nd$|ld$)', 'I'), (r'o(?=[^aeiouywx]e[sd]?$|ld)', 'O'), (r'u(?=[^aeiouywx]e[sd]?$)', 'U'), (r'e(?=[sd]?$)', ''), (r'^y', 'T'), (r'y$', 'E'),
  (r'a', 'a'), (r'e', 'e'), (r'i|y', 'i'), (r'o', 'o'), (r'u', 'u'), (r'[mbp]', 'M'), (r'[fv]', 'F'), (r'c(?=[eiy])', 'S'), (r'[szx]', 'S'), (r'j|g(?=[ey])', 'H'), (r'[tdnl]', 'T'), (r'[kgcq]', 'K'), (r'w', 'w'), (r'r', 'r'),
  ]) (RegExp(p), s),
];

/// Common words that follow no rule.
final _words = {for (final w in 'enough iTuF|rough ruF|tough TuF|laugh TaF|cough KoF|the D@|a @|i I|i\'m IM|i\'ll IT|you TU|your Tor|you\'re Tor|are ar|one wuT|once wuTS|to TU|do TU|two TU|who U|of uF|what wuT|was wuS|have aF|some SuM|come KuM|me ME|we wE|he E|she HE|be ME|been MiT|my MI|by MI|why wI|try TrI|they DA|so SO|go KO|no TO|how W|now TW|said SeT|does TuS|love TuF|give KiF|live TiF|hello eTO|there Der|their Der|where wer|were wR|work wRK|world wRTT|word wRT|people MEMT|know TO|own OT|other uDR|because MiKoS|today TUTA|great KrAT|want woTT|talk ToK|walk woK|okay OKA|hi I|any eTE|many MeTE|good KuT|look TuK|book MuK|don\'t TOT|won\'t wOT|yes TeS'.split('|')) w.split(' ').first: w.split(' ').last};

/// Small words are said lightly.
final _light = 'the a an of to and in is it for on at as or be was are with that this from but if'.split(' ').toSet();

const _pairs = {'oo': 'U', 'ou': 'U', 'ow': 'o', 'oa': 'o', 'ee': 'E', 'ea': 'E', 'ie': 'E', 'ei': 'e', 'ai': 'e', 'ay': 'e', 'au': 'o', 'aw': 'o', 'sh': 'H', 'ch': 'H', 'zh': 'H', 'th': 'T', 'ph': 'F', 'wh': 'w', 'qu': 'w', 'ck': 'K', 'ng': 'K', 'gh': 'K'};
const _groups = [
  // Latin
  ('a', 'a'), ('e', 'e'), ('iy', 'E'), ('o', 'o'), ('uw', 'U'), ('mbp', 'M'), ('fv', 'F'), ('tdnl', 'T'), ('szcx', 'S'), ('jr', 'H'), ('kgqh', 'K'),
  // Cyrillic and Greek
  ('аяα', 'a'), ('еэєεη', 'e'), ('иіїыйιυ', 'E'), ('оёоωό', 'o'), ('уюў', 'U'), ('мбпμβπ', 'M'), ('вфφ', 'F'), ('тднлτδνλθ', 'T'), ('сзцσςζξ', 'S'), ('шщжчрρ', 'H'), ('кгхґκγχ', 'K'),
  // Arabic letters (also Hausa Ajami, Persian, Urdu)
  ('اآأعىة', 'a'), ('إيیېئ', 'E'), ('وؤۆۇ', 'U'), ('مبپ', 'M'), ('فڤ', 'F'), ('تدنلطضظثذ', 'T'), ('سزصژ', 'S'), ('شجچر', 'H'), ('كکقگغخحهء', 'K'),
  // Adlam (Fulfulde): small letters, as after toLowerCase
  ('𞤢', 'a'), ('𞤫', 'e'), ('𞤭𞤴', 'E'), ('𞤮', 'o'), ('𞤵𞤱', 'U'), ('𞤥𞤦𞤨𞤩', 'M'), ('𞤬', 'F'), ('𞤣𞤤𞤲𞤼𞤯', 'T'), ('𞤧', 'S'), ('𞤪𞤶𞤷', 'H'), ('𞤳𞤺𞤸𞤹𞤻', 'K'),
  // Letters of Hausa, Fulfulde, Yoruba and Igbo that are not a plain letter with a mark
  ('ɗ', 'T'), ('ɓ', 'M'), ('ƙɣŋ', 'K'), ('ƴ', 'E'), ('ɔ', 'o'), ('ɛə', 'e'),
];

/// Letters with marks, behind the plain letter they are made of (Dart can't take a letter apart itself).
const _marked =
    'aàáâãäåāăąǎǟǡǻȁȃȧḁạảấầẩẫậắằẳẵặ bḃḅḇ cçćĉċčḉ dďḋḍḏḑḓ eèéêëēĕėęěȅȇȩḕḗḙḛḝẹẻẽếềểễệ fḟ gĝğġģǧǵḡ hĥȟḣḥḧḩḫẖ iìíîïĩīĭįǐȉȋḭḯỉị jĵǰ kķǩḱḳḵ lĺļľḷḹḻḽ mḿṁṃ nñńņňǹṅṇṉṋ oòóôõöōŏőơǒǫǭȍȏȫȭȯȱṍṏṑṓọỏốồổỗộớờởỡợ pṕṗ rŕŗřȑȓṙṛṝṟ sśŝşšșṡṣṥṧṩ tţťțṫṭṯṱẗ uùúûüũūŭůűųưǔǖǘǚǜȕȗṳṵṷṹṻụủứừửữự vṽṿ wŵẁẃẅẇẉẘ xẋẍ yýÿŷȳẏẙỳỵỷỹ zźżžẑẓẕ αάἀἁἂἃἄἅἆἇὰάᾀᾁᾂᾃᾄᾅᾆᾇᾰᾱᾲᾳᾴᾶᾷ εέἐἑἒἓἔἕὲέ ηήἠἡἢἣἤἥἦἧὴήᾐᾑᾒᾓᾔᾕᾖᾗῂῃῄῆῇ ιΐίϊἰἱἲἳἴἵἶἷὶίῐῑῒΐῖῗ ρῤῥ υΰϋύὐὑὒὓὔὕὖὗὺύῠῡῢΰῦῧ ωώὠὡὢὣὤὥὦὧὼώᾠᾡᾢᾣᾤᾥᾦᾧῲῳῴῶῷ аӑӓ гѓ еѐӗ жӂӝ зӟ ийѝӣӥ кќ оӧ уӯӱӳ чӵ ыӹ эӭ';

final Map<int, String> _letters = () {
  final m = {for (final (all, sound) in _groups) for (final c in all.runes) c: sound};
  for (final g in _marked.split(' ')) {
    final runes = g.runes.toList();
    for (final c in runes.skip(1)) {
      m.putIfAbsent(c, () => m[runes.first]!);
    }
  }
  return m;
}();

final _letter = RegExp(r'\p{L}|\p{N}', unicode: true);
final _short = RegExp('[,;:，、،؛]'), _stop = RegExp('[.!?…。！？؟।]');
final _english = RegExp(r'^en\b'), _plainWord = RegExp("[a-z]+(['’][a-z]+)?");

/// [at] counts characters (as string positions); [size] is the loudness of a vowel (1 is usual), and a space is a pause.
typedef Beat = ({int at, String sound, double size, double long});

/// The sounds of a text.
List<Beat> beatsOf(String text, [String lang = '']) {
  final beats = <Beat>[];
  var before = '';
  void add(int at, String sound, [double light = 1]) {
    if (sound == before) return;
    before = sound;
    for (final (kind, long) in _sounds[sound]!) {
      beats.add((at: at, sound: kind, size: light, long: long));
    }
  }

  final low = text.toLowerCase();
  // A letter whose small form has another length would shift everything behind it.
  final t = low.length == text.length ? low : text;
  final english = _english.hasMatch(lang);
  for (var at = 0; at < t.length;) {
    final word = english ? _plainWord.matchAsPrefix(t, at)?.group(0) : null;
    if (word != null) {
      final plain = word.replaceFirst('’', "'"), light = _light.contains(plain) ? 0.8 : 1.0, known = _words[plain];
      if (known != null) {
        for (var k = 0; k < known.length; k++) {
          add(at + k * word.length ~/ known.length, known[k], light);
        }
      } else {
        for (var k = 0; k < plain.length;) {
          var step = 1;
          for (final (rule, sounds) in _rules) {
            final hit = rule.matchAsPrefix(plain, k);
            if (hit == null) continue;
            for (final s in sounds.split('')) {
              add(at + k, s, light);
            }
            step = hit.end - hit.start;
            break;
          }
          k += step;
        }
      }
      at += word.length;
      continue;
    }
    var rune = t.codeUnitAt(at), size = 1;
    if (rune & 0xFC00 == 0xD800 && at + 1 < t.length) {
      rune = 0x10000 + ((rune & 0x3FF) << 10) + (t.codeUnitAt(at + 1) & 0x3FF);
      size = 2;
    }
    if (at + 2 <= t.length) {
      if (_pairs[t.substring(at, at + 2)] case final pair?) {
        add(at, pair);
        at += 2;
        continue;
      }
    }
    // Capital Adlam letters: Dart leaves them as they are.
    if (rune >= 0x1E900 && rune <= 0x1E921) rune += 0x22;
    final known = _letters[rune], c = String.fromCharCode(rune);
    if (known != null) {
      add(at, known);
    } else if (_letter.hasMatch(c)) {
      add(at, '${rune % 4}');
    } else if (_short.hasMatch(c)) {
      // Between words the mouth stays nearly as it is; only a stop closes it.
      add(at, ',');
    } else if (_stop.hasMatch(c)) {
      add(at, '.');
    }
    at += size;
  }
  return beats;
}

/// Sounds a second of a usual voice, and how long the mouth still moves after the last one.
const _usual = 12.5, _after = 3.5;

/// Where the voice is in one sentence, and the mouth that belongs to it. Times are in milliseconds.
class SpeechTrack {
  final String text;
  final List<Beat> beats;

  /// When each sound begins, in sounds; and the end.
  final _starts = <double>[];
  double length = 0;
  double speed;
  double _from, _at = 0;
  late final _curve = MouthCurve(beats);

  /// The times are those of the real sound, not estimated.
  final bool exact;
  SpeechTrack(String text, double now, [double? speed, String lang = '']) : this._(text, beatsOf(text, lang), now, speed ?? _usual, false);

  /// The sounds of ARO's own voice (core/voice/lips.dart); [ms] of them have been heard (less than 0: they begin later).
  SpeechTrack.heard(String text, List<Beat> beats, double ms, double now) : this._(text, beats, now - ms, _usual, true);
  SpeechTrack._(this.text, this.beats, this._from, this.speed, this.exact) {
    for (final b in beats) {
      _starts.add(length);
      length += b.long;
    }
  }

  double _place(double now) => _at + (now - _from) / 1000 * speed;
  double position(double now) => _place(now).clamp(exact ? -2 : 0, length).toDouble();

  /// 0 at the beginning, 1 at the end.
  double part(double now) => length == 0 ? 1 : position(now) / length;

  /// [ms] of the sound have been heard. Small differences are taken in softly, so the mouth never jumps.
  void at(double ms, double now) {
    final off = now - ms - _from;
    _from += off.abs() > 120 ? off : off * 0.25;
  }

  /// The voice begins the word at this character.
  void word(int char, double now) {
    if (exact) return;
    final k = beats.indexWhere((b) => b.at >= char), at = k < 0 ? length : _starts[k], passed = (now - _from) / 1000;
    if (at > _at && passed > 0.15) speed += (math.min(26.0, math.max(5.0, (at - _at) / passed)) - speed) * 0.35;
    _at = at;
    _from = now;
  }

  bool done(double now) => position(now) >= length;

  /// The mouth of this moment. The sounds make it, not the letters: it is on its way to the next one, as in people.
  MouthPlace mouth(double now) {
    final p = _place(now);
    return beats.isNotEmpty && p < length + _after ? _curve.at(math.max(-2, p)) : closedMouth;
  }

  /// The mouth has nothing more to do.
  bool still(double now) => _place(now) >= length + _after;
}
