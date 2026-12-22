/// Telling the user's voice from ARO's own (docs/VISUAL_INTELLIGENCE.md, "Talking over ARO").
///
/// The microphone stays on while ARO speaks, so the phone also writes down ARO's words from the loudspeaker. ARO knows what
/// it is saying: words that follow its own text are its echo, the others are the user's. The same rules as the website
/// (apps/web/src/lib/talk-over.ts); test/fixtures/talk_over.json holds the examples both must pass.
library;

/// What the user said over ARO. [sure]: certainly them, and not a word of ARO's that was misheard. [stop]: they only asked
/// ARO to be quiet. [from]: the place of their first word in what was heard; [last]: ARO said nothing after it.
typedef Over = ({String text, bool sure, bool stop, int from, bool last, int own});

final _marks = RegExp(r'[^\p{L}\p{N}\p{M}]', unicode: true);
final _packed = RegExp(r'[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u3040-\u30FF\u3400-\u9FFF]'); // scripts without spaces
String _plain(String w) => w.toLowerCase().replaceAll(_marks, '');

/// Sounds somebody makes while listening. They don't mean "stop".
const _nods = {'uh', 'um', 'umm', 'uhh', 'ah', 'oh', 'ooh', 'hm', 'hmm', 'mm', 'mmm', 'mhm', 'mmhm', 'mmhmm', 'uhhuh', 'yeah', 'yes', 'yep', 'ya', 'ok', 'okay', 'right', 'sure', 'wow', 'nice', 'cool', 'ehen', 'eh', 'oui', 'si', 'sí', 'ja', 'sim', 'eyh', 'toh', 'to'};
const _stops = {'stop', 'wait', 'hold', 'pause', 'quiet', 'enough', 'aro', 'abeg', 'dakata', 'jira', 'bari', 'arrête', 'arrete', 'attends', 'espera', 'basta', 'alto', 'pare', 'halt', 'warte', 'subiri'};
const _small = {'on', 'it', 'up', 'a', 'minute', 'second', 'moment', 'please', 'now', 'there', 'talking', 'first', 'hey', 'one', 'just', 'be', 'that', 's', 'me', 'small', 'un', 'peu', 'momento', 'dan'};
const _numbers = {'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'point', 'percent', 'hundred', 'thousand'};

List<String> _split(String s) => [
      for (final w in s.split(RegExp(r'\s+')))
        if (_packed.hasMatch(w)) ...[for (final r in w.runes) if (_plain(String.fromCharCode(r)).isNotEmpty) String.fromCharCode(r)] else if (_plain(w).isNotEmpty) w,
    ];

/// How many letters differ, up to 3.
int _far(String a, String b) {
  if ((a.length - b.length).abs() > 2) return 3;
  var row = [for (var j = 0; j <= b.length; j++) j];
  for (var i = 1; i <= a.length; i++) {
    final next = [i];
    for (var j = 1; j <= b.length; j++) {
      final change = row[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1);
      next.add([change, row[j] + 1, next[j - 1] + 1].reduce((x, y) => x < y ? x : y));
    }
    row = next;
  }
  return row.last < 3 ? row.last : 3;
}

bool _same(String a, String b) {
  if (a == b) return true;
  final n = a.length < b.length ? a.length : b.length;
  if (n < 4) return false;
  return _far(a, b) <= (n >= 7 ? 2 : 1) || (a.startsWith(b) || b.startsWith(a));
}

/// Only sounds of listening ("mm-hmm", "okay"): nobody wants to say anything.
bool onlyNods(String heard) => _split(heard).every((w) => _nods.contains(_plain(w)));

/// Only "stop", "wait a minute": ARO is quiet and listens, and has nothing to answer.
bool onlyStop(String heard) {
  final words = [for (final w in _split(heard)) _plain(w)];
  return words.any(_stops.contains) && words.every((w) => _stops.contains(w) || _small.contains(w) || _nods.contains(w));
}

/// How many words there are, as [wordsFrom] counts them.
int countWords(String heard) => _split(heard).length;

/// Everything from word [from] on.
String wordsFrom(String heard, int from) => _split(heard).skip(from).join(_packed.hasMatch(heard) ? '' : ' ');

/// For every word: ARO's (true), somebody else's (false), or not worth anything (null).
List<bool?> _whose(List<String> raw, String aloud) {
  final said = [for (final w in _split(aloud)) _plain(w)], joined = said.join();
  final whose = <bool?>[];
  var at = 0;
  for (final word in raw) {
    final w = _plain(word);
    var found = -1;
    for (var j = 0; j < said.length; j++) {
      // Small words are everywhere: they only count near the place where ARO is.
      if (w.length < 4 && (j < at - 3 || j > at + 10)) continue;
      if (_same(w, said[j]) && (found < 0 || (j - at).abs() < (found - at).abs())) found = j;
    }
    if (found >= 0) {
      at = found + 1;
      whose.add(true);
    } else if (w.length >= 5 && joined.contains(w)) {
      whose.add(true); // two of ARO's words written as one
    } else {
      whose.add(_nods.contains(w) || _numbers.contains(w) || RegExp(r'\d').hasMatch(w) ? null : false);
    }
  }
  return whose;
}

/// What came after ARO's last word, "yes" included: the answer to a question ARO has just asked. Empty when there is none.
({String text, int from}) afterwards(String heard, String aloud) {
  final raw = _split(heard), whose = _whose(raw, aloud), from = whose.lastIndexOf(true) + 1;
  return (text: wordsFrom(heard, from), from: from);
}

/// The user's own words in [heard], while ARO was saying [aloud]; null while there are none.
Over? talkedOver(String heard, String aloud) {
  final raw = _split(heard), whose = _whose(raw, aloud), packed = _packed.hasMatch(heard);
  // The last group of foreign words; three of ARO's own words in a row end a group.
  var start = -1, end = -1, foreign = 0, echo = 0, stop = false;
  for (var i = 0; i < raw.length; i++) {
    if (whose[i] == true) {
      echo++;
    } else if (whose[i] == false) {
      final new_ = _stops.contains(_plain(raw[i]));
      if (start < 0 || echo >= 3) {
        start = i;
        foreign = 0;
        stop = false;
      }
      foreign++;
      stop = stop || new_;
      echo = 0;
      end = i;
    }
  }
  if (start < 0 || !(stop || foreign >= (packed ? 4 : 2))) return null;
  // A few common words after the last foreign one still belong to the user ("what is that").
  final last = echo >= 3 ? end : raw.length - 1;
  final text = raw.sublist(start, last + 1).join(packed ? '' : ' ');
  final own = whose.where((w) => w == true).length;
  return (text: text, sure: stop || own < 3 || foreign >= (packed ? 8 : 4), stop: onlyStop(text), from: start, last: whose.last != true, own: foreign);
}
