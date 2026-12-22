import 'dart:math' as math;

/// Mouth shapes for spoken words, from the letters. The phone's voice says which word it is at; between the words the
/// speed is estimated and corrected. The website does the same (apps/web/src/lib/conversation/speech.ts), and both are
/// tested with the same words (scripts/avatars/shapes.json).
class MouthShape {
  final double jaw, wide, round, press, bite;
  const MouthShape(this.jaw, [this.wide = 0, this.round = 0, this.press = 0, this.bite = 0]);
  static const rest = MouthShape(0);

  List<double> get values => [jaw, wide, round, press, bite];

  MouthShape towards(MouthShape b, double k) {
    double m(double x, double y) => x + (y - x) * k;
    return MouthShape(m(jaw, b.jaw), m(wide, b.wide), m(round, b.round), m(press, b.press), m(bite, b.bite));
  }
}

const _a = MouthShape(0.72, 0.12), _e = MouthShape(0.42, 0.42), _i = MouthShape(0.24, 0.62), _o = MouthShape(0.5, 0, 0.6), _u = MouthShape(0.22, 0, 0.9);
const _lips = MouthShape(0, 0, 0, 1), _teeth = MouthShape(0.1, 0, 0, 0, 0.9), _tongue = MouthShape(0.2, 0.1), _hiss = MouthShape(0.1, 0.34);
const _back = MouthShape(0.3), _hush = MouthShape(0.16, 0, 0.45);

const _pairs = {
  'oo': _u, 'ou': _u, 'ow': _o, 'oa': _o, 'ee': _i, 'ea': _i, 'ie': _i, 'ei': _e, 'ai': _e, 'ay': _e, 'au': _o, 'aw': _o, 'sh': _hush, 'ch': _hush, 'zh': _hush,
  'th': _tongue, 'ph': _teeth, 'wh': _u, 'qu': _u, 'ck': _back, 'ng': _back, 'gh': _back,
};
const _groups = [
  // Latin
  ('a', _a), ('e', _e), ('iy', _i), ('o', _o), ('uw', _u), ('mbp', _lips), ('fv', _teeth), ('tdnl', _tongue), ('szcx', _hiss), ('jr', _hush), ('kgqh', _back),
  // Cyrillic and Greek
  ('аяα', _a), ('еэєεη', _e), ('иіїыйιυ', _i), ('оёоωό', _o), ('уюў', _u), ('мбпμβπ', _lips), ('вфφ', _teeth), ('тднлτδνλθ', _tongue), ('сзцσςζξ', _hiss), ('шщжчрρ', _hush), ('кгхґκγχ', _back),
  // Arabic letters (also Hausa Ajami, Persian, Urdu)
  ('اآأعىة', _a), ('إيیېئ', _i), ('وؤۆۇ', _u), ('مبپ', _lips), ('فڤ', _teeth), ('تدنلطضظثذ', _tongue), ('سزصژ', _hiss), ('شجچر', _hush), ('كکقگغخحهء', _back),
  // Adlam (Fulfulde): small letters
  ('𞤢', _a), ('𞤫', _e), ('𞤭𞤴', _i), ('𞤮', _o), ('𞤵𞤱', _u), ('𞤥𞤦𞤨𞤩', _lips), ('𞤬', _teeth), ('𞤣𞤤𞤲𞤼𞤯', _tongue), ('𞤧', _hiss), ('𞤪𞤶𞤷', _hush), ('𞤳𞤺𞤸𞤹𞤻', _back),
  // Letters of Hausa, Fulfulde, Yoruba and Igbo that are not a plain letter with a mark
  ('ɗ', _tongue), ('ɓ', _lips), ('ƙɣŋ', _back), ('ƴ', _i), ('ɔ', _o), ('ɛə', _e),
];

/// Letters with marks, behind the plain letter they are made of (Dart can't take a letter apart itself).
const _marked =
    'aàáâãäåāăąǎǟǡǻȁȃȧḁạảấầẩẫậắằẳẵặ bḃḅḇ cçćĉċčḉ dďḋḍḏḑḓ eèéêëēĕėęěȅȇȩḕḗḙḛḝẹẻẽếềểễệ fḟ gĝğġģǧǵḡ hĥȟḣḥḧḩḫẖ iìíîïĩīĭįǐȉȋḭḯỉị jĵǰ kķǩḱḳḵ lĺļľḷḹḻḽ mḿṁṃ nñńņňǹṅṇṉṋ oòóôõöōŏőơǒǫǭȍȏȫȭȯȱṍṏṑṓọỏốồổỗộớờởỡợ pṕṗ rŕŗřȑȓṙṛṝṟ sśŝşšșṡṣṥṧṩ tţťțṫṭṯṱẗ uùúûüũūŭůűųưǔǖǘǚǜȕȗṳṵṷṹṻụủứừửữự vṽṿ wŵẁẃẅẇẉẘ xẋẍ yýÿŷȳẏẙỳỵỷỹ zźżžẑẓẕ αάἀἁἂἃἄἅἆἇὰάᾀᾁᾂᾃᾄᾅᾆᾇᾰᾱᾲᾳᾴᾶᾷ εέἐἑἒἓἔἕὲέ ηήἠἡἢἣἤἥἦἧὴήᾐᾑᾒᾓᾔᾕᾖᾗῂῃῄῆῇ ιΐίϊἰἱἲἳἴἵἶἷὶίῐῑῒΐῖῗ ρῤῥ υΰϋύὐὑὒὓὔὕὖὗὺύῠῡῢΰῦῧ ωώὠὡὢὣὤὥὦὧὼώᾠᾡᾢᾣᾤᾥᾦᾧῲῳῴῶῷ аӑӓ гѓ еѐӗ жӂӝ зӟ ийѝӣӥ кќ оӧ уӯӱӳ чӵ ыӹ эӭ';

final Map<int, MouthShape> _letters = () {
  final m = {for (final (all, shape) in _groups) for (final c in all.runes) c: shape};
  for (final g in _marked.split(' ')) {
    final runes = g.runes.toList();
    for (final c in runes.skip(1)) {
      m.putIfAbsent(c, () => m[runes.first]!);
    }
  }
  return m;
}();

/// Any other writing (Chinese, Hindi, Amharic ...): the mouth opens and closes with the syllables.
const _other = [MouthShape(0.6, 0.15), MouthShape(0.2, 0.3), MouthShape(0.42, 0, 0.5), MouthShape(0.12, 0.1)];
final _letter = RegExp(r'\p{L}|\p{N}', unicode: true);
final _stop = RegExp('[.,;:!?…。，、？！؟،؛।]');

/// The mouth's shapes over a text; `at` counts characters (as string positions).
List<({int at, MouthShape shape})> beatsOf(String text) {
  final beats = <({int at, MouthShape shape})>[];
  void add(int at, MouthShape shape) {
    if (beats.isEmpty || !identical(beats.last.shape, shape)) beats.add((at: at, shape: shape));
  }

  final low = text.toLowerCase();
  // A letter whose small form has another length would shift everything behind it.
  final t = low.length == text.length ? low : text;
  var skip = 0, at = 0;
  for (var rune in t.runes) {
    final here = at;
    at += rune > 0xFFFF ? 2 : 1;
    if (here < skip) continue;
    final pair = here + 2 <= t.length ? _pairs[t.substring(here, here + 2)] : null;
    if (pair != null) {
      add(here, pair);
      skip = here + 2;
      continue;
    }
    // Capital Adlam letters: Dart leaves them as they are.
    if (rune >= 0x1E900 && rune <= 0x1E921) rune += 0x22;
    final known = _letters[rune];
    final c = String.fromCharCode(rune);
    if (known != null) {
      add(here, known);
    } else if (_letter.hasMatch(c)) {
      add(here, _other[rune % _other.length]);
    } else if (_stop.hasMatch(c)) {
      // Between words the mouth stays nearly as it is; only a stop closes it.
      add(here, MouthShape.rest);
    }
  }
  return beats;
}

final _dense = RegExp('[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]');

/// Characters a second of a usual voice. One character of Chinese or Korean is a whole syllable.
double usualSpeed(String text) => _dense.allMatches(text).length > text.length / 3 ? 4.6 : 14.5;

/// Where the voice is in one sentence, and the mouth that belongs to it. Times are in milliseconds.
class SpeechTrack {
  final String text;
  late final beats = beatsOf(text);
  double speed;
  double _from;
  int _at = 0;
  SpeechTrack(this.text, double now, [double? speed]) : speed = speed ?? usualSpeed(text), _from = now;

  double position(double now) => (_at + (now - _from) / 1000 * speed).clamp(0, text.length).toDouble();

  /// The voice begins the word at this character.
  void word(int char, double now) {
    final passed = (now - _from) / 1000;
    if (char > _at && passed > 0.15) speed += (math.min(40.0, math.max(2.0, (char - _at) / passed)) - speed) * 0.35;
    _at = char;
    _from = now;
  }

  bool done(double now) => position(now) >= text.length;

  MouthShape shape(double now) {
    // The lips are a little ahead of the sound, as in people.
    final p = position(now + 40);
    if (p >= text.length || beats.isEmpty) return MouthShape.rest;
    var k = 0;
    while (k + 1 < beats.length && beats[k + 1].at <= p) {
      k++;
    }
    final here = beats[k];
    if (here.at > p) return MouthShape.rest;
    if (k + 1 >= beats.length) return here.shape;
    final next = beats[k + 1];
    final part = (p - here.at) / math.max(1, next.at - here.at);
    return part < 0.5 ? here.shape : here.shape.towards(next.shape, (part - 0.5) * 2);
  }
}
