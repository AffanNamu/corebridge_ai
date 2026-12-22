// What ARO read in the user's pictures of a circuit (supabase/functions/_shared/electronics/picture.ts).
// The website has the same: apps/web/src/lib/electronics.ts.

String _s(Object? v) => v is String ? v : '';
List<Map<String, dynamic>> _maps(Object? v) => [for (final e in (v is List ? v : const [])) if (e is Map) Map<String, dynamic>.from(e)];
List<String> _strings(Object? v) => [for (final e in (v is List ? v : const [])) if (e is String) e];

class SeenPart {
  final Map<String, dynamic> _map;
  const SeenPart(this._map);

  String get ref => _s(_map['ref']);
  String get what => _s(_map['what']);
  String get value => _s(_map['value']);

  /// sure, likely or guess.
  String get sure => _s(_map['sure']);
  bool get mine => _map['basis'] == 'user';

  /// How sure ARO is of the value, in words.
  String get basis => mine
      ? 'Yours'
      : value.isEmpty
          ? 'Not readable'
          : _map['basis'] == 'worked_out'
              ? 'From its marking'
              : switch (sure) { 'sure' => 'Read clearly', 'likely' => 'Likely', _ => 'A guess' };
}

/// The longest brief for a design: a specification of some twenty pages (MAX_BRIEF on the server).
const maxBrief = 40000;

/// What a design may take from the pictures. [toMap] goes back to the server with the user's corrections.
class CircuitSeen {
  final Map<String, dynamic> _map;
  const CircuitSeen(this._map);

  Map<String, dynamic> toMap() => _map;
  String get title => _s(_map['title']);
  List<SeenPart> get parts => [for (final p in _maps(_map['parts'])) SeenPart(p)];
  List<String> get unclear => _strings(_map['unclear']);
  List<(String name, String value)> get figures => [for (final f in _maps(_map['figures'])) (_s(f['name']), _s(f['value']))];

  /// Wires, and arrows between blocks, each as a line.
  List<(String name, String pins, bool sure)> get nets => [for (final n in _maps(_map['nets'])) (_s(n['name']), _strings(n['pins']).join(', '), n['sure'] == 'sure')];
  List<String> get links => _strings(_map['links']);

  /// The user corrects a part. ARO's question about its value is answered with that.
  CircuitSeen corrected(String ref, String value) {
    final names = RegExp('(?<![A-Za-z0-9])${RegExp.escape(ref)}(?![A-Za-z0-9])', caseSensitive: false), about = RegExp('value|marking|read', caseSensitive: false);
    return CircuitSeen({
      ..._map,
      'parts': [for (final p in _maps(_map['parts'])) p['ref'] == ref ? ({...p, 'value': value, 'sure': 'sure', 'basis': 'user'}..remove('from')) : p],
      'unclear': [for (final u in unclear) if (value.isEmpty || !names.hasMatch(u) || !about.hasMatch(u)) u],
    });
  }

  /// A new reading of more pictures keeps what the user corrected.
  CircuitSeen keeping(CircuitSeen? before) {
    var now = this;
    for (final p in before?.parts ?? const <SeenPart>[]) {
      if (p.mine && now.parts.any((x) => x.ref == p.ref)) now = now.corrected(p.ref, p.value);
    }
    return now;
  }
}

class PictureReading {
  /// Null when the picture has nothing to do with electronics.
  final CircuitSeen? seen;

  /// circuit or logic.
  final String design;
  final String brief, summary;
  final List<String> cautions;
  const PictureReading({this.seen, this.design = '', this.brief = '', this.summary = '', this.cautions = const []});

  factory PictureReading.fromMap(Map<String, dynamic> m) => PictureReading(
        seen: m['seen'] is Map ? CircuitSeen(Map<String, dynamic>.from(m['seen'] as Map)) : null,
        design: _s(m['design']),
        brief: _s(m['brief']),
        summary: _s(m['summary']),
        cautions: _strings(m['cautions']),
      );
}
