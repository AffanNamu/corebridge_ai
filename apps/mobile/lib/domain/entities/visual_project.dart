import 'dart:math';
import 'dart:ui';

// ARO Vision's projects (supabase/functions/aro-visual, docs/VISUAL_INTELLIGENCE.md), as the app sees them.

String _s(Object? v) => v is String ? v : '';
int _i(Object? v) => v is num ? v.toInt() : 0;
double? _d(Object? v) => v is num ? v.toDouble() : null;
List<String> _strings(Object? v) => [for (final e in (v is List ? v : const [])) if (e is String) e];
Map<String, dynamic> _map(Object? v) => v is Map ? Map<String, dynamic>.from(v) : {};
List<Map<String, dynamic>> _maps(Object? v) => [for (final e in (v is List ? v : const [])) if (e is Map) Map<String, dynamic>.from(e)];

String plainNumber(double n) {
  final r = double.parse(n.toStringAsPrecision(6));
  return r == r.roundToDouble() && r.abs() < 1e15 ? r.toInt().toString() : r.toString();
}

/// "4.98 V", and "1 MΩ" rather than "1000000 Ω", as on the server.
String shownValue(double n, String unit) {
  final scaled = unit == 'Ω' || unit == 'Hz';
  if (scaled && n.abs() >= 1e6) return '${plainNumber(n / 1e6)} M$unit';
  if (scaled && n.abs() >= 1e3) return '${plainNumber(n / 1e3)} k$unit';
  return '${plainNumber(n)} $unit';
}

enum RecordTone { good, bad, plain }

/// One thing ARO remembers: a reading, a specification, a test, an idea about the cause…
class VisualRecord {
  final String id, ref, kind, text, basis, status;
  final Map<String, dynamic> body;
  final List<String> evidence;
  final String? imageId;
  const VisualRecord({required this.id, required this.ref, required this.kind, required this.text, required this.basis, required this.status, this.body = const {}, this.evidence = const [], this.imageId});

  factory VisualRecord.fromMap(Map<String, dynamic> m) => VisualRecord(
        id: _s(m['id']), ref: _s(m['ref']), kind: _s(m['kind']), text: _s(m['text']), basis: _s(m['basis']), status: _s(m['status']),
        body: _map(m['body']), evidence: _strings(m['evidence']), imageId: m['image_id'] as String?,
      );

  double? get value => _d(body['value']);
  String get unit => _s(body['unit']);
  String get result => _s(body['result']);
  String get reason => _s(body['reason']);
  bool get typical => body['typical'] == true;
  List<String> get safety => _strings(body['safety']);
  bool get replaced => status == 'superseded';

  /// "4.75 V to 5.25 V", when the test or reading has a range.
  String get expects {
    final a = _d(body['min']), b = _d(body['max']);
    return a != null && b != null && unit.isNotEmpty ? '${shownValue(a, unit)} to ${shownValue(b, unit)}' : '';
  }

  String get basisLabel => const {
        'user': 'You said',
        'instrument_photo': 'Read from a meter in a photo',
        'document': 'From a document',
        'picture': 'Seen in a photo',
        'model': 'ARO’s idea',
      }[basis] ?? '';

  /// How a reading compares, or where the entry stands.
  String get statusLabel {
    if (replaced) return 'Replaced';
    final verdict = const {'in_range': 'In range', 'low': 'Too low', 'high': 'Too high'}[body['verdict']];
    return verdict ??
        const {
          'passed': 'Passed', 'failed': 'Failed', 'unclear': 'Unclear', 'skipped': 'Skipped', 'next': 'Next step', 'likely': 'Likely', 'possible': 'Possible',
          'unlikely': 'Unlikely', 'rejected': 'Ruled out', 'confirmed': 'Confirmed', 'uncertain': 'Not confirmed', 'open': 'Open', 'answered': 'Answered',
        }[status] ?? '';
  }

  RecordTone get tone {
    if (replaced) return RecordTone.plain;
    if (body['verdict'] == 'in_range' || status == 'passed' || status == 'confirmed') return RecordTone.good;
    return body['verdict'] != null || status == 'failed' ? RecordTone.bad : RecordTone.plain;
  }

  static const groups = <(String, String)>[
    ('finding', 'Findings'), ('measurement', 'Measurements'), ('spec', 'Specifications'), ('test', 'Tests'), ('hypothesis', 'Possible causes'),
    ('observation', 'Seen and reported'), ('question', 'Questions'), ('decision', 'Decisions'),
  ];
}

/// The part of a photo to show for a close-up of [box] (thousandths): with some room around it, in the shape of the window it is
/// shown in, and inside the photo where it fits. In parts (0 to 1) of the photo.
Rect closeUp(Rect box, double photoAspect, double windowAspect) {
  // In units of the photo's height, where both directions have the same scale.
  final l = box.left / 1000 * photoAspect, r = box.right / 1000 * photoAspect, t = box.top / 1000, b = box.bottom / 1000;
  var w = max((r - l) * 1.6, 0.22), h = max((b - t) * 1.6, 0.22);
  if (w / h < windowAspect) {
    w = h * windowAspect;
  } else {
    h = w / windowAspect;
  }
  double place(double middle, double size, double whole) => size >= whole ? (whole - size) / 2 : (middle - size / 2).clamp(0.0, whole - size);
  return Rect.fromLTWH(place((l + r) / 2, w, photoAspect) / photoAspect, place((t + b) / 2, h, 1), w / photoAspect, h);
}

/// A mark on a photo, placed in thousandths of it so it stays right at any size.
class VisualMark {
  final String id, imageId, kind, label, confidence, explanation, source, status;
  final Rect box;
  const VisualMark({required this.id, required this.imageId, required this.kind, required this.label, required this.box, this.confidence = 'sure', this.explanation = '', this.source = 'aro', this.status = 'unverified'});

  static VisualMark? fromMap(Map<String, dynamic> m) {
    final b = m['box'];
    if (b is! List || b.length != 4 || b.any((e) => e is! num)) return null;
    final n = [for (final e in b) (e as num).toDouble().clamp(0.0, 1000.0)];
    return VisualMark(
      id: _s(m['id']), imageId: _s(m['image_id']), kind: _s(m['kind']), label: _s(m['label']), box: Rect.fromLTRB(n[0], n[1], n[2], n[3]),
      confidence: _s(m['confidence']), explanation: _s(m['explanation']), source: _s(m['source']), status: _s(m['status']),
    );
  }
}

class VisualPhoto {
  final String id, caption;
  final int n, width, height;
  final String? url;
  final List<String> unsure;
  const VisualPhoto({required this.id, required this.n, this.width = 0, this.height = 0, this.caption = '', this.url, this.unsure = const []});

  factory VisualPhoto.fromMap(Map<String, dynamic> m) => VisualPhoto(
        id: _s(m['id']), n: _i(m['n']), width: _i(m['width']), height: _i(m['height']), caption: _s(m['caption']), url: m['url'] as String?,
        unsure: _strings(_map(m['report'])['unsure']),
      );

  double get aspect => width > 0 && height > 0 ? width / height : 4 / 3;
}

class VisualTurn {
  final bool user;
  final String text;
  final List<String> imageIds, notes;

  /// The marks this answer names, and where in the spoken text (thousandths).
  final List<({String mark, int at})> parts;
  const VisualTurn({required this.user, required this.text, this.imageIds = const [], this.notes = const [], this.parts = const []});

  factory VisualTurn.fromMap(Map<String, dynamic> m) =>
      VisualTurn(user: m['role'] == 'user', text: _s(m['text']), imageIds: _strings(m['image_ids']), notes: _strings(_map(m['data'])['notes']), parts: [for (final p in _maps(m['parts'])) (mark: _s(p['mark']), at: _i(p['at']))]);
}

/// A project as the list shows it.
class VisualCard {
  final String id, name, equipment, problem, status, next, nextRef;
  final int photos, measurements;
  final DateTime? lastActivity;
  const VisualCard({required this.id, required this.name, this.equipment = '', this.problem = '', this.status = 'active', this.next = '', this.nextRef = '', this.photos = 0, this.measurements = 0, this.lastActivity});

  factory VisualCard.fromMap(Map<String, dynamic> m) => VisualCard(
        id: _s(m['id']), name: _s(m['name']), equipment: _s(m['equipment']), problem: _s(m['problem']), status: _s(m['status']),
        next: _s(_map(m['state'])['next']), nextRef: _s(_map(m['state'])['next_ref']),
        photos: _i(m['photos']), measurements: _i(m['measurements']), lastActivity: DateTime.tryParse(_s(m['last_activity'])),
      );
}

/// A whole visual project.
class VisualProject {
  final VisualCard card;
  final List<VisualPhoto> photos;
  final List<VisualMark> marks;
  final List<VisualRecord> records;
  final List<VisualTurn> turns;
  final List<String> cautions;
  const VisualProject({required this.card, this.photos = const [], this.marks = const [], this.records = const [], this.turns = const [], this.cautions = const []});

  factory VisualProject.fromMap(Map<String, dynamic> m) => VisualProject(
        card: VisualCard.fromMap(m),
        photos: _maps(m['images']).map(VisualPhoto.fromMap).toList(),
        marks: _maps(m['annotations']).map(VisualMark.fromMap).whereType<VisualMark>().toList(),
        records: _maps(m['records']).map(VisualRecord.fromMap).toList(),
        turns: _maps(m['turns']).map(VisualTurn.fromMap).toList(),
        cautions: _strings(m['cautions']),
      );

  String get id => card.id;

  /// The step the user should do next, while the work is going on.
  VisualRecord? get nextStep => card.status == 'active' && card.nextRef.isNotEmpty ? records.where((r) => r.ref == card.nextRef).firstOrNull : null;
  List<VisualMark> marksOn(String photo) => marks.where((m) => m.imageId == photo && m.status != 'rejected').toList();
}

/// One piece of an answer from ARO Vision or ARO Live.
class VisualEvent {
  final String type, text;

  /// `live`: talk, work or quiet is in [text]; [category] is the field of work. `result`: [text] is the answer to say aloud.
  final String category, lang;

  /// `live`: something short to say at once, because the answer needs some seconds.
  final String moment;
  final VisualProject? project;
  final bool suggestSolved;
  const VisualEvent(this.type, {this.text = '', this.project, this.suggestSolved = false, this.category = '', this.lang = '', this.moment = ''});

  static VisualEvent? fromMap(Map<String, dynamic> m) => switch (m['type']) {
        'status' || 'say' => VisualEvent(m['type'] as String, text: _s(m['text'])),
        'project' => VisualEvent('project', text: _s(m['id'])),
        'live' => VisualEvent('live', text: _s(m['mode']), category: _s(m['category']), lang: _s(m['lang']), moment: _s(m['moment'])),
        'result' => VisualEvent('result', text: _s(_map(m['spoken'])['text']), lang: _s(_map(m['spoken'])['lang']), project: VisualProject.fromMap(_map(m['visual'])), suggestSolved: m['suggest_solved'] == true),
        _ => null,
      };
}
