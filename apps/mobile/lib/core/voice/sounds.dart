import 'dart:convert';

/// How English is pronounced by ARO's own voices ([OwnVoice]): the words of a text as the sounds the speech model knows
/// (the phonetic letters of misaki, Apache-2.0, whose dictionary is in assets/voice). An accent is a set of rules over the
/// British or American sounds of a word. Every sound remembers the character it comes from, so that the captions, the
/// lips and an interruption know where the voice is.
enum Accent { american, british, nigerian, indian }

/// One sound and the character of the text it belongs to.
typedef Sound = ({String s, int at});

class Sounds {
  final Map<String, String> _dict;
  final bool american;
  Sounds(this._dict, {this.american = false});

  /// [lines]: a word, a tab and its sounds on every line.
  factory Sounds.read(String lines, {bool american = false}) => Sounds({
        for (final l in const LineSplitter().convert(lines))
          if (l.indexOf('\t') case final t when t > 0) l.substring(0, t): l.substring(t + 1),
      }, american: american);

  static final _parts = RegExp(r"[A-Za-zÀ-ɏɓɗƙƴ]+(?:['’][A-Za-z]+)*['’]?|[$£€₦]?\d[\d,]*(?:[.:]\d+)*(?:st|nd|rd|th|s)?%?|[.,;:!?…—–&+@%()“”]|\S");
  static final _hump = RegExp('(?<=[a-z])(?=[A-Z])');
  static const _short = {'Mr': 'mister', 'Mrs': 'missus', 'Ms': 'miz', 'Dr': 'doctor', 'Prof': 'professor', 'vs': 'versus', 'etc': 'etcetera'};
  static final _vowelLetter = RegExp('^[aeiouAEIOU]');

  List<Sound> of(String text, Accent accent) {
    final out = <Sound>[];
    final parts = _parts.allMatches(text).toList();
    void put(String sounds, int at, int size) {
      if (sounds.isEmpty) return;
      if (out.isNotEmpty && out.last.s != ' ') out.add((s: ' ', at: at));
      final runes = sounds.split('');
      for (var k = 0; k < runes.length; k++) {
        out.add((s: runes[k], at: at + k * size ~/ runes.length));
      }
    }

    for (var i = 0; i < parts.length; i++) {
      final p = parts[i], w = p[0]!, at = p.start;
      if (RegExp(r'[A-Za-zÀ-ɏɓɗƙƴ]').hasMatch(w[0])) {
        final next = i + 1 < parts.length ? parts[i + 1][0]! : '';
        // "Mr." is not the end of a sentence.
        if (_short[w] case final long? when next == '.') {
          put(_word(long, accent), at, w.length);
          i++;
          continue;
        }
        // "YouTube", "PostgreSQL": names made of several words.
        final names = _look(w) == null ? w.split(_hump) : [w];
        for (var k = 0, from = at; k < names.length; from += names[k++].length) {
          put(_word(names[k].replaceAll('’', "'"), accent, next: k == names.length - 1 ? next : ''), from, names[k].length);
        }
      } else if (RegExp(r'\d').hasMatch(w)) {
        final said = numberWords(w).split(' ');
        for (var k = 0; k < said.length; k++) {
          put(_word(said[k], accent), at + k * w.length ~/ said.length, w.length ~/ said.length);
        }
      } else {
        final sign = const {'&': 'and', '+': 'plus', '@': 'at', '%': 'percent'}[w];
        if (sign != null) {
          put(_word(sign, accent), at, 1);
        } else if ('.,;:!?…'.contains(w)) {
          if (out.isNotEmpty && !'.,;:!?…'.contains(out.last.s)) out.add((s: w, at: at));
        } else if ('—–'.contains(w) && out.isNotEmpty && out.last.s != ',') {
          out.add((s: ',', at: at));
        }
      }
    }
    return out;
  }

  String _word(String w, Accent accent, {String next = ''}) {
    final low = w.toLowerCase(), vowelNext = _vowelLetter.hasMatch(next);
    if (accent == Accent.nigerian) {
      final own = _pidgin[low];
      if (own != null) return own;
    }
    final s = switch (low) {
      'the' => vowelNext ? 'ði' : 'ðə',
      'a' => 'ɐ',
      'an' => 'ɐn',
      'to' => vowelNext ? 'tʊ' : 'tə',
      'used' when next == 'to' => 'jˈuːst',
      _ => _own[low] ?? _find(w) ?? (accent == Accent.nigerian ? _plain(low) : _guess(low)),
    };
    return switch (accent) { Accent.nigerian => _nigerian(low, s), Accent.indian => _indian(s), _ => s };
  }

  String? _look(String w) => _dict[w] ?? _dict[w.toLowerCase()] ?? (w.length > 1 ? _dict['${w[0].toUpperCase()}${w.substring(1).toLowerCase()}'] : null);

  String? _find(String w) {
    if (w.endsWith("'")) w = w.substring(0, w.length - 1);
    // "CV", "NGO": spelled out, unless it is a word in capital letters.
    final capitals = w.length > 1 && w.length < 6 && w == w.toUpperCase() && !w.contains("'");
    if (capitals && (_dict[w.toLowerCase()] == null || !RegExp('[AEIOUY]').hasMatch(w))) return _spelled(w);
    final whole = _look(w);
    if (whole != null) return whole;
    final low = w.toLowerCase(), i = american ? 'ᵻ' : 'ɪ';
    // The dictionary writes "organize".
    final z = low.replaceFirstMapped(RegExp(r'is(e|ed|es|er|ing|ation)$'), (m) => 'iz${m[1]}');
    if (z != low && _find(z) != null && _find(z.replaceFirst(RegExp(r'iz(e|ed|es|er|ing|ation)$'), 'ize')) != null) return _find(z);
    String? stem(int cut, [String end = '']) => low.length - cut < 2 ? null : _look(low.substring(0, low.length - cut) + end);
    if (low.endsWith("'s") || (low.endsWith('s') && !low.endsWith('ss'))) {
      final s = low.endsWith("'s") ? stem(2) : stem(1) ?? (low.endsWith('es') ? stem(2) : null) ?? (low.endsWith('ies') ? stem(3, 'y') : null);
      if (s != null) return 'ptkfθ'.contains(s[s.length - 1]) ? '${s}s' : 'szʃʒʧʤ'.contains(s[s.length - 1]) ? '$s${i}z' : '${s}z';
    }
    if (low.endsWith('ed')) {
      final s = stem(1) ?? stem(2) ?? (low.endsWith('ied') ? stem(3, 'y') : null) ?? _double(low, 2);
      if (s != null) return 'pkfθʃsʧ'.contains(s[s.length - 1]) ? '${s}t' : 'td'.contains(s[s.length - 1]) ? '$s${i}d' : '${s}d';
    }
    if (low.endsWith('ing')) {
      final s = stem(3) ?? stem(3, 'e') ?? _double(low, 3);
      if (s != null) return '$sɪŋ';
    }
    if (low.endsWith('ly')) {
      final s = stem(2);
      if (s != null) return '${s}li';
    }
    for (final (front, sound) in const [('un', 'ʌn'), ('re', 'ɹi'), ('non', 'nɒn'), ('pre', 'pɹi')]) {
      if (low.startsWith(front) && low.length > front.length + 3) {
        final s = _look(low.substring(front.length));
        if (s != null) return '$sound$s';
      }
    }
    // Two words in one: "classroom", "cloudburst".
    for (var k = low.length - 3; k > 2; k--) {
      final a = _dict[low.substring(0, k)], b = _dict[low.substring(k)];
      if (a != null && b != null) return '$a${b.replaceAll('ˈ', 'ˌ')}';
    }
    return null;
  }

  String? _double(String low, int cut) => low.length > cut + 3 && low[low.length - cut - 1] == low[low.length - cut - 2] ? _look(low.substring(0, low.length - cut - 1)) : null;

  String _spelled(String w) {
    final all = [for (final c in w.split('')) (_dict[c] ?? '').replaceAll('ˈ', '')];
    if (all.isEmpty) return '';
    final last = all.removeLast();
    final k = last.indexOf(_vowelSound);
    return '${all.join()}${k < 0 ? last : '${last.substring(0, k)}ˈ${last.substring(k)}'}';
  }

  static final _vowelSound = RegExp('[AIOQWYaeiouæɐɑɒɔəɛɜɪʊʌᵊᵻ]');

  /// A word that is in no dictionary, by the usual English spelling.
  String _guess(String low) => _stressed(_byRules(low, _english).replaceAll('O', american ? 'O' : 'Q'));

  /// The same as African languages and names are written: every vowel letter has one sound.
  String _plain(String low) => _stressed(_byRules(low, _african));

  static String _byRules(String low, List<(RegExp, String)> rules) {
    final out = StringBuffer();
    for (var k = 0; k < low.length;) {
      var step = 1;
      for (final (rule, sound) in rules) {
        final hit = rule.matchAsPrefix(low, k);
        if (hit == null || hit.end == hit.start) continue;
        out.write(sound);
        step = hit.end - hit.start;
        break;
      }
      k += step;
    }
    return out.toString();
  }

  /// The beat of an unknown word: the last vowel but one.
  static String _stressed(String s) {
    final vowels = _vowelSound.allMatches(s).toList();
    if (vowels.isEmpty) return s;
    final at = vowels[vowels.length < 2 ? 0 : vowels.length - 2].start;
    return '${s.substring(0, at)}ˈ${s.substring(at)}';
  }

  static List<(RegExp, String)> _made(String rules) => [for (final r in rules.split(' ')) (RegExp(r.split('>').first), r.split('>').last)];

  static final _english = _made(
      'tion>ʃən sion>ʃən tch>ʧ ch>ʧ sh>ʃ th>θ ph>f wh>w qu>kw ck>k ng\\b>ŋ ng>ŋɡ kn>n wr>ɹ igh>I ee>i ea>i oo>u ou>W ow>O oa>O ai>A ay>A ey\\b>i oi>Y oy>Y au>ɔ aw>ɔ er\\b>ə or\\b>ə ar>ɑ er>ɜɹ ir>ɜɹ ur>ɜɹ or>ɔ '
      'a(?=[^aeiou]e\\b)>A i(?=[^aeiou]e\\b)>I o(?=[^aeiou]e\\b)>O u(?=[^aeiou]e\\b)>u e\\b> y\\b>i o\\b>O a\\b>ə a>a e>ɛ i>ɪ o>ɒ u>ʌ y>j bb>b cc>k dd>d ff>f gg>ɡ ll>l mm>m nn>n pp>p rr>ɹ ss>s tt>t zz>z '
      'c(?=[eiy])>s c>k g(?=[eiy])>ʤ g>ɡ j>ʤ x>ks b>b d>d f>f h>h k>k l>l m>m n>n p>p q>k r>ɹ s>s t>t v>v w>w z>z');
  static final _african = _made(
      'ch>ʧ sh>ʃ th>t ph>f igh>I gb>ɡb kp>kp ng\\b>ŋ ny>nj ai>I ay>e ei>e ey>e au>W oo>u ee>i aa>a ii>i uu>u [aàáâãāạ]>a [eèéêë]>e ẹ>ɛ [iìíîïị]>i [oòóôõō]>o ọ>ɔ [uùúûüụ]>u bb>b dd>d kk>k ll>l mm>m nn>n rr>ɹ ss>s tt>t zz>z '
      '[bɓ]>b c>ʧ [dɗ]>d f>f g>ɡ h>h j>ʤ [kƙ]>k l>l m>m [nñ]>n p>p q>k r>ɹ ṣ>ʃ s>s t>t v>v w>w x>ks [yƴ]>j z>z');

  static const _own = {'alright': 'ɔːlɹˈIt', 'miz': 'mˈɪz', 'kubernetes': 'kuːbənˈɛtiːz', 'postgre': 'pˈQstɡɹɛ', 'naira': 'nˈIɹə', 'app': 'ˈap', 'apps': 'ˈaps', 'auwal': 'ˈWwal'};

  /// Words of Pidgin, and English ones that Nigerians say in a way of their own.
  static final _pidgin = {
    for (final w in 'the di|di di|a a|an an|of ɔf|to tu|and and|for fɔ|dey dˈe|wey wˈe|wetin wˈetin|dis dˈis|dat dˈat|dem dˈɛm|dia dˈia|una ˈuna|abi ˈabi|sabi sˈabi|pikin pˈikin|oga ˈoɡa|wahala wahˈala|abeg abˈɛɡ|sef sˈɛf|don dˈɔn|'
            'na nˈa|e e|im ˈim|am am|weda wˈɛda|waka wˈaka|wan wˈan|dia dˈia|kpele kpˈɛlɛ|chop ʧˈɔp|commot kɔmˈɔt|naija nˈIʤa|naijá nIʤˈa|omo ˈɔmɔ|shey ʃˈe|sey sˈe|pesin pˈɛsin|pipol pˈipul|tins tˈins|tin tˈin|tori tˈɔɹi|'
            'gist ʤˈist|como kˈɔmɔ|kom kˈɔm|dey dˈe|howfar hW fˈa|biko bikˈo|wella wˈɛla|sharp-sharp ʃˈap ʃˈap|oyibo ojˈibo|yab jˈab|moni mˈɔni|bin bin|neva nˈɛva|ova ˈova|moto mˈɔto|broda bɹˈɔda|sista sˈista|mama mˈama|papa pˈapa|'
            'something sˈɔmtin|nothing nˈɔtin|everything ˈɛvɹitin|people pˈipul|little lˈitul|auwal ˈawal|theory tˈiɔɹi|chocolate ʧˈɔkolet|government ɡˈɔvamɛnt'
        .split('|'))
      w.substring(0, w.indexOf(' ')): w.substring(w.indexOf(' ') + 1),
  };

  // Nigerian English: no long and short vowels, a full vowel in every syllable (mostly the one that is written), t and d for th, no r
  // after a vowel. After U. Gut, "Nigerian English: phonology" (2008).
  static final _written = RegExp('[aeiouy]+'), _silent = RegExp(r'(?<=[^aeiou])e(?=s?$)|(?<=[^aeioutd])e(?=d$)'), _dark = RegExp('[ou]r');
  static String _nigerian(String word, String s) {
    final plain = word.replaceAll(_silent, ''), letters = _written.allMatches(plain).toList();
    final vowels = _vowelSound.allMatches(s.replaceAll('ɪə', 'ɪ').replaceAll('ɛə', 'ɛ').replaceAll('ʊə', 'ʊ')).length;
    // The vowel that is written where the weak one is said.
    String weak(int k, bool last) {
      if (last || letters.isEmpty) return 'a';
      final m = letters[(k * letters.length / vowels).floor().clamp(0, letters.length - 1)], l = m[0]!;
      if (k > 0 && l == 'e' && _r.hasMatch(plain.substring(m.end))) return 'a'; // interview, government
      return switch (l[l.startsWith('io') ? 1 : 0]) { 'o' || 'u' => 'ɔ', 'a' => 'a', 'i' || 'y' => 'i', _ => 'ɛ' };
    }

    final out = StringBuffer();
    var k = 0;
    for (var i = 0; i < s.length; i++) {
      final c = s[i], next = i + 1 < s.length ? s[i + 1] : '', then = i + 2 < s.length ? s[i + 2] : '';
      if (!_vowelSound.hasMatch(c)) {
        out.write(switch (c) { 'ː' => '', 'ˌ' => '', 'θ' => 't', 'ð' => 'd', 'ʒ' => 'ʃ', 'ɾ' => 't', _ => c });
        continue;
      }
      final v = k++;
      if (next == 'ə' && 'ɪɛʊ'.contains(c) || c == 'ɛ' && next == 'ː') {
        i++;
        final r = then == 'ɹ';
        out.write(switch (c) {
          'ɪ' => r ? 'i' : 'nd'.contains(then) && then != '' && word.contains('ie') ? 'iɛ' : 'nds'.contains(then) && then != '' && word.contains('io') ? 'iɔ' : 'ia',
          'ɛ' => then == '' || 'dz'.contains(then) ? 'ɛa' : 'ɛ',
          _ => r ? 'u' : 'ua',
        });
        continue;
      }
      out.write(switch (c) {
        'A' => 'e', 'O' || 'Q' => 'o', 'æ' || 'ɑ' => 'a', 'ɒ' || 'ʌ' => 'ɔ', 'ɪ' || 'ᵻ' => 'i', 'ʊ' => 'u',
        'ɜ' => _dark.hasMatch(word) ? 'ɔ' : 'ɛ',
        'ᵊ' when next == 'l' => 'u',
        'ə' || 'ɐ' || 'ᵊ' => i > 0 && 'IW'.contains(s[i - 1]) && word.contains(_fire) ? 'a' : weak(v, i == s.length - 1),
        _ => c,
      });
    }
    var said = out.toString();
    for (final (written, sound, full) in _full) {
      if (written.hasMatch(word)) said = said.replaceFirstMapped(sound, (m) => '${m[1]}$full${m[2]}');
    }
    return said;
  }

  static final _r = RegExp('^r[^aeiouy]'), _fire = RegExp('[iyou]re|ower|our');

  /// The full vowels of beginnings and endings: "moment" is not "momint", "today" is "tuday", "potato" begins like "post".
  static final _full = [
    for (final (written, sound, full) in const [
      ('^to(day|night|geth|ward)', '^(t)[ɔo]()', 'u'),
      ('^([^aeiouy]*o([^aeiouy]|th|ch|ph)[aeiouy]|pro)', '^([^aeiouɔɛIWYˈ]*)ɔ()', 'o'),
      ('^ex', '^()i([kɡ])', 'ɛ'),
      ('^e[mn][^aeiouymn]', '^()i([mn])', 'ɛ'),
      ('ion', '([ʃʧʤj])[iaɛ](n)', 'ɔ'),
      ('ments?', '(m)[iae]?(nts?)', 'ɛ'),
      ('[cptlnvs]ial', '(ʃ)()(?=l)', 'a'),
      (r'al(s|ly|ity|i[sz].*)?$', r'()u(l(?!.*l))', 'a'),
      (r'el(s|l?ed|l?ing)?$', r'()u(l(?!.*l))', 'ɛ'),
      ('cult', '(k)u?(lt)', 'ɔ'),
      ('and', '([dtsz])()(?=nd?s?z?\$)', 'a'),
      ('[ae]nt', '([dtsz])()(?=nts?\$)', 'ɛ'),
      (r'[^e]ens?$', r'([^ˈ])i(nz?$)', 'ɛ'),
      (r'ains?$', r'([^ˈ])[ia](nz?$)', 'ɛ'),
      (r'ons?$', r'([^ˈ])[iɛ](nz?$)', 'ɔ'),
      (r'ans?$', r'([^ˈ])[iɛ](nz?$)', 'a'),
      (r'en(ce|cy|t|ts|tly|ces)$', r'([^ˈ])[ia](n[st])', 'ɛ'),
      (r'ants?$', r'([^ˈ])[iɛ](nts?$)', 'a'),
      ('iety', '(I)i(t)', 'ɛ'),
      ('oyal', '(Y)ɔ?(l)', 'a'),
      (r'ages?$', '([^ˈ])i(ʤ)', 'ɛ'),
      (r'ates?(ly)?$', r'([^ˈ])[iaɛ](t(s|li)?$)', 'e'),
      (r'ab(le|ly)$', '([^ˈaeiouɛɔ])[aɛiɔ]?(b[ul])', 'e'),
      (r'(est|ect|ess|et|[td]ed)s?$', r'([^ˈ])i([sktd]t?s?$)', 'ɛ'),
    ])
      (RegExp(written), RegExp(sound), full),
  ];

  // Indian English: the tongue is curled back for t and d, one sound for v and w, plain long e and o, r with the tip of the tongue.
  static String _indian(String s) {
    final out = StringBuffer();
    for (final c in s.split('')) {
      out.write(switch (c) { 't' || 'ɾ' => 'ʈ', 'd' => 'ɖ', 'θ' => 't', 'ð' => 'd', 'w' || 'v' => 'ʋ', 'A' => 'eː', 'O' || 'Q' => 'oː', 'ɹ' => 'ɾ', 'ɒ' => 'ɔ', _ => c });
    }
    return out.toString();
  }

  static const _ones = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  static const _tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  static const _nth = {'one': 'first', 'two': 'second', 'three': 'third', 'five': 'fifth', 'eight': 'eighth', 'nine': 'ninth', 'twelve': 'twelfth'};
  static String _count(int n) {
    if (n < 20) return _ones[n];
    if (n < 100) return '${_tens[n ~/ 10]}${n % 10 == 0 ? '' : ' ${_ones[n % 10]}'}';
    if (n < 1000) return '${_ones[n ~/ 100]} hundred${n % 100 == 0 ? '' : ' and ${_count(n % 100)}'}';
    for (final (size, name) in const [(1000000000000, 'trillion'), (1000000000, 'billion'), (1000000, 'million'), (1000, 'thousand')]) {
      if (n >= size) return '${_count(n ~/ size)} $name${n % size == 0 ? '' : '${n % size < 100 ? ' and' : ''} ${_count(n % size)}'}';
    }
    return '';
  }

  static String _digits(String s) => s.split('').map((c) => _ones[int.parse(c)]).join(' ');

  /// "2027" → twenty twenty seven, "$3.50" → three dollars fifty, "20%" → twenty percent, "3:30" → three thirty.
  static String numberWords(String w) {
    final m = RegExp(r'^([$£€₦]?)([\d,]+)((?:[.:]\d+)*)(st|nd|rd|th|s)?(%?)$').firstMatch(w);
    if (m == null) return '';
    final money = m[1]!, whole = m[2]!.replaceAll(',', ''), more = m[3]!, end = m[4] ?? '', percent = m[5]! == '%';
    if (whole.isEmpty) return '';
    if (whole.length > 15) return _digits(whole);
    final n = int.parse(whole);
    if (more.startsWith(':')) {
      final minutes = int.parse(more.substring(1).split(RegExp('[.:]')).first);
      return minutes == 0 ? "${_count(n)} o'clock" : '${_count(n)} ${minutes < 10 ? 'oh ' : ''}${_count(minutes)}';
    }
    var said = whole.length > 1 && whole.startsWith('0') ? _digits(whole) : _count(n);
    final year = money.isEmpty && !percent && more.isEmpty && !m[2]!.contains(',') && n >= 1100 && n < 2100;
    if (year && (n < 2000 || n > 2009)) said = n % 100 == 0 ? '${_count(n ~/ 100)} hundred' : '${_count(n ~/ 100)} ${n % 100 < 10 ? 'oh ' : ''}${_count(n % 100)}';
    if (money.isNotEmpty) {
      final name = const {r'$': 'dollar', '£': 'pound', '€': 'euro', '₦': 'naira'}[money]!, part = more.isEmpty ? 0 : int.parse(more.substring(1).padRight(2, '0').substring(0, 2));
      return '$said $name${n == 1 || money == '₦' ? '' : 's'}${part == 0 ? '' : ' ${_count(part)}'}';
    }
    if (more.isNotEmpty) said = '$said${more.substring(1).split(RegExp('[.:]')).map((p) => ' point ${_digits(p)}').join()}';
    if (end == 's') said = said.endsWith('y') ? '${said.substring(0, said.length - 1)}ies' : '${said}s';
    if (end.length == 2) {
      final k = said.lastIndexOf(' ') + 1, last = said.substring(k);
      said = said.substring(0, k) + (_nth[last] ?? (last.endsWith('y') ? '${last.substring(0, last.length - 1)}ieth' : '${last}th'));
    }
    return percent ? '$said percent' : said;
  }
}
