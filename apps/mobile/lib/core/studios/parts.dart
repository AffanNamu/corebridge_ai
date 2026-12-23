/// ARO's parts library (docs/PARTS_LIBRARY.md). The website has the same: apps/web/src/lib/parts.ts.
library;

class PartPin {
  final String number, name, kind;
  final List<String> uses;
  const PartPin(this.number, this.name, this.kind, [this.uses = const []]);
  factory PartPin.fromList(List<dynamic> p) => PartPin('${p[0]}', p.length > 1 ? '${p[1]}' : '', p.length > 2 ? '${p[2]}' : '', p.length > 3 && p[3] is List ? [for (final u in p[3] as List) '$u'] : const []);

  /// Whether its number, name or another use has the words.
  bool has(String words) {
    final w = words.trim().toLowerCase();
    return w.isEmpty || number.toLowerCase() == w || [name, ...uses].any((n) => n.replaceAll(RegExp(r'[~{}]'), '').toLowerCase().contains(w));
  }

  String get kindLabel => _kinds[kind] ?? '';

  /// "~{RESET}/PC6" in pieces; `low`: written with a line above, active when low.
  List<({String text, bool low})> get pieces => [
        for (final m in RegExp(r'~\{([^}]*)\}|([^~]+|~)').allMatches(name))
          if ((m.group(1) ?? m.group(2)!).isNotEmpty) (text: m.group(1) ?? m.group(2)!, low: m.group(1) != null),
      ];
}

const _kinds = {
  'in': 'Input', 'out': 'Output', 'in/out': 'Input or output', 'power in': 'Supply', 'power out': 'Supply output', 'three-state': 'Three-state output', 'passive': 'Passive', 'open collector': 'Open collector',
  'open emitter': 'Open emitter', 'not connected': 'Not connected', 'free': 'Free',
};

class LibraryPart {
  final int id, pinCount;
  final String name, about, package, sheet;
  final List<PartPin> pins;
  const LibraryPart({required this.id, required this.name, required this.about, required this.package, required this.sheet, required this.pinCount, this.pins = const []});
  factory LibraryPart.fromMap(Map<String, dynamic> m) => LibraryPart(
        id: (m['id'] as num).toInt(), name: '${m['name']}', about: '${m['about'] ?? ''}', package: '${m['package'] ?? ''}'.replaceAll('_', ' '), sheet: '${m['sheet'] ?? ''}',
        pinCount: (m['pin_count'] as num?)?.toInt() ?? 0, pins: [for (final p in m['pins'] as List? ?? const []) PartPin.fromList(p as List)],
      );
}

class PartsFound {
  final String match;
  final bool whole, more;
  final List<LibraryPart> parts;
  const PartsFound({required this.match, required this.whole, required this.more, required this.parts});
  factory PartsFound.fromMap(Map<String, dynamic> m) => PartsFound(
        match: '${m['match']}', whole: m['whole'] == true, more: m['more'] == true, parts: [for (final p in m['parts'] as List? ?? const []) LibraryPart.fromMap(Map<String, dynamic>.from(p as Map))],
      );

  PartsFound plus(PartsFound next) => PartsFound(match: match, whole: whole, more: next.more, parts: [...parts, for (final p in next.parts) if (!parts.any((x) => x.id == p.id)) p]);

  /// What the user should know about how the results fit what they typed.
  String get note => parts.isEmpty
      ? 'Nothing found. Check the number, or describe what the part does.'
      : switch (match) {
          'order' => 'Found by its ordering code. The end of the code stands for the package, temperature or packing.',
          'family' => 'No part has exactly this name. These begin the same way and may differ from it.',
          'mention' => 'No part has this name. These carry it or name it.',
          'search' when !whole => 'Nothing matches every word. These are the nearest parts.',
          _ => '',
        };
}
