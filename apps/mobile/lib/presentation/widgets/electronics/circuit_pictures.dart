import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../../core/di/providers.dart';
import '../../../core/l10n/ui.dart';
import '../../../core/network/visual_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/utils/cancel_token.dart';
import '../../../domain/entities/circuit_reading.dart';
import '../../screens/live_screen.dart';
import '../terms_sheet.dart';

const _maxPictures = 4;

/// The user's pictures of a circuit, a board or a diagram: ARO reads them at once, and the user checks what it read.
class CircuitPictures extends ConsumerStatefulWidget {
  /// The brief as it stands, for the reading.
  final String Function() words;
  final CircuitSeen? seen;
  final ValueChanged<CircuitSeen?> onSeen;
  final ValueChanged<PictureReading> onRead;

  /// What the user said in the live talk.
  final ValueChanged<String> onWords;
  final ValueChanged<bool> onBusy;
  const CircuitPictures({super.key, required this.words, required this.seen, required this.onSeen, required this.onRead, required this.onWords, required this.onBusy});

  @override
  ConsumerState<CircuitPictures> createState() => _CircuitPicturesState();
}

class _CircuitPicturesState extends ConsumerState<CircuitPictures> {
  final _pictures = <VisualPicture>[];
  String _status = '', _note = '';
  List<String> _cautions = const [];
  CancelToken? _cancel;

  @override
  void dispose() {
    _cancel?.cancel();
    super.dispose();
  }

  Future<void> _read(String words) async {
    _cancel?.cancel();
    final mine = _cancel = CancelToken();
    bool current() => mounted && !mine.isCancelled && _cancel == mine;
    if (_pictures.isEmpty) {
      setState(() { _status = _note = ''; _cautions = const []; });
      widget.onSeen(null);
      return widget.onBusy(false);
    }
    setState(() { _status = 'Looking at the picture…'; _note = ''; _cautions = const []; });
    widget.onBusy(true);
    try {
      final r = await runWithTerms(context, ref, () => ref.read(visualClientProvider).readCircuit(List.of(_pictures), message: words, cancel: mine, onStatus: (t) { if (current()) setState(() => _status = t); }));
      if (!current()) return;
      widget.onSeen(r.seen?.keeping(widget.seen));
      if (r.seen != null) widget.onRead(r);
      setState(() {
        _cautions = r.cautions;
        if (r.seen == null) _note = '${tr("ARO can't see a circuit or a chip here.")} ${r.summary}';
      });
    } catch (e) {
      if (current()) setState(() => _note = e is HttpException ? e.message : 'The picture could not be read just now. Try again in a moment.');
    } finally {
      if (current()) {
        setState(() => _status = '');
        widget.onBusy(false);
      }
    }
  }

  Future<void> _pick(ImageSource source) async {
    final List<XFile> files;
    try {
      final picker = ImagePicker();
      files = source == ImageSource.camera
          ? [if (await picker.pickImage(source: source, maxWidth: 1568, maxHeight: 1568, imageQuality: 90) case final f?) f]
          : await picker.pickMultiImage(maxWidth: 1568, maxHeight: 1568, imageQuality: 90);
    } catch (_) {
      if (mounted) setState(() => _note = source == ImageSource.camera ? 'The camera could not be opened. Allow it in your phone’s settings.' : 'Your photos could not be opened. Allow them in your phone’s settings.');
      return;
    }
    final got = <VisualPicture>[];
    for (final f in files) {
      final b = await f.readAsBytes();
      final png = b.length > 3 && b[0] == 0x89 && b[1] == 0x50;
      final webp = b.length > 11 && String.fromCharCodes(b, 8, 12) == 'WEBP';
      got.add(VisualPicture(b, png ? 'image/png' : webp ? 'image/webp' : 'image/jpeg'));
    }
    if (mounted) await _add(got, widget.words());
  }

  Future<void> _add(List<VisualPicture> more, String words) async {
    if (more.isEmpty) return;
    final room = _maxPictures - _pictures.length;
    setState(() => _pictures.addAll(more.take(room)));
    await _read(words);
    if (mounted && more.length > room) setState(() => _note = 'ARO reads up to four pictures at once.');
  }

  Future<void> _live() async {
    final got = await openLiveFor(context, const LiveUse(studio: 'electronics', label: 'Use for the design', hint: 'Show ARO your circuit, board or drawing, and say what you want from it.'));
    if (got == null || !mounted) return;
    final before = widget.words();
    if (got.words.isNotEmpty) widget.onWords(got.words);
    if (got.picture != null) await _add([got.picture!], [before, got.words].where((x) => x.isNotEmpty).join('\n'));
  }

  @override
  Widget build(BuildContext context) {
    Widget button(Key key, IconData icon, String label, VoidCallback onTap) => OutlinedButton.icon(
          key: key,
          style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 14)),
          onPressed: onTap,
          icon: Icon(icon, size: 18),
          label: Text(label),
        );
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Wrap(spacing: 8, runSpacing: 4, children: [
        button(const ValueKey('circuit-gallery'), Icons.add_photo_alternate_outlined, 'Add a picture', () => _pick(ImageSource.gallery)),
        button(const ValueKey('circuit-camera'), Icons.photo_camera_outlined, 'Take a photo', () => _pick(ImageSource.camera)),
        button(const ValueKey('circuit-live'), Icons.videocam_outlined, 'Live camera', _live),
      ]),
      const SizedBox(height: 8),
      if (_pictures.isEmpty)
        Text('A schematic, a hand drawing, a board, or a block or timing diagram. ARO reads the parts, and you check them.', style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.35))
      else
        Wrap(spacing: 10, runSpacing: 10, children: [
          for (final (i, p) in _pictures.indexed)
            Stack(clipBehavior: Clip.none, children: [
              ClipRRect(borderRadius: BorderRadius.circular(12), child: ColoredBox(color: Colors.white, child: Image.memory(p.bytes, width: 96, height: 80, fit: BoxFit.contain, semanticLabel: 'Picture ${i + 1}', errorBuilder: (_, __, ___) => const SizedBox(width: 96, height: 80)))),
              PositionedDirectional(
                top: -10,
                end: -10,
                child: IconButton(
                  tooltip: tr('Remove picture'),
                  onPressed: () { setState(() => _pictures.removeAt(i)); unawaited(_read(widget.words())); },
                  icon: const CircleAvatar(radius: 11, backgroundColor: Colors.black87, child: Icon(Icons.close_rounded, size: 14, color: Colors.white)),
                ),
              ),
            ]),
        ]),
      if (_status.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: Semantics(
            liveRegion: true,
            child: Row(children: [const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)), const SizedBox(width: 10), Expanded(child: Text(_status, style: TextStyle(color: AppColors.textSecondary, fontSize: 14)))]),
          ),
        ),
      if (_note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 12), child: Semantics(liveRegion: true, child: Text(_note, style: TextStyle(color: AppColors.textSecondary, fontSize: 14)))),
      if (widget.seen != null && _status.isEmpty) _SeenList(seen: widget.seen!, cautions: _cautions, onSeen: widget.onSeen),
    ]);
  }
}

/// What ARO read, with every value open to correction.
class _SeenList extends StatelessWidget {
  final CircuitSeen seen;
  final List<String> cautions;
  final ValueChanged<CircuitSeen> onSeen;
  const _SeenList({required this.seen, required this.cautions, required this.onSeen});

  @override
  Widget build(BuildContext context) {
    final soft = TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.4), muted = TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.35);
    final strong = TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w600);
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('What ARO read', style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w700)),
        Text('${seen.title}. ${tr('Correct a value by typing over it.')}', style: muted),
        const SizedBox(height: 8),
        for (final p in seen.parts)
          Container(
            padding: const EdgeInsets.symmetric(vertical: 8),
            decoration: BoxDecoration(border: Border(bottom: BorderSide(color: AppColors.border.withValues(alpha: 0.6)))),
            child: Row(children: [
              SizedBox(width: 40, child: Text(p.ref, style: strong)),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(p.what, style: soft),
                  Text(p.basis, style: TextStyle(color: p.sure == 'sure' && p.value.isNotEmpty ? AppColors.accentText : AppColors.textMuted, fontSize: 12)),
                ]),
              ),
              const SizedBox(width: 8),
              SizedBox(width: 112, child: _ValueField(key: ValueKey('value-${p.ref}'), part: p, onChanged: (v) => onSeen(seen.corrected(p.ref, v)))),
            ]),
          ),
        if (seen.figures.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: Text.rich(TextSpan(children: [TextSpan(text: '${tr('Figures')}: ', style: strong), TextSpan(text: [for (final (n, v) in seen.figures) '$n $v'].join(', '), style: soft)]))),
        if (seen.nets.isNotEmpty || seen.links.isNotEmpty)
          Theme(
            data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
            child: ExpansionTile(
              tilePadding: EdgeInsets.zero,
              childrenPadding: const EdgeInsets.only(bottom: 8),
              expandedCrossAxisAlignment: CrossAxisAlignment.start,
              title: Text('${tr('Connections')} (${seen.nets.length + seen.links.length})', style: strong),
              children: [
                for (final (name, pins, sure) in seen.nets) Text('$name: $pins${sure ? '' : ' (${tr('not certain')})'}', style: soft),
                for (final l in seen.links) Text(l, style: soft),
              ],
            ),
          ),
        if (seen.unclear.isNotEmpty)
          Container(
            width: double.infinity,
            margin: const EdgeInsets.only(top: 10),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: AppColors.surfaceRaised, borderRadius: BorderRadius.circular(12)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [Icon(Icons.error_outline_rounded, size: 18, color: AppColors.textSecondary), const SizedBox(width: 8), Expanded(child: Text('Not clear in the picture', style: strong))]),
              const SizedBox(height: 6),
              for (final u in seen.unclear) Text('• $u', style: soft),
              const SizedBox(height: 6),
              Text('Answer in the brief, or leave it: ARO then chooses and says so in the report.', style: muted),
            ]),
          ),
        for (final c in cautions) Padding(padding: const EdgeInsets.only(top: 10), child: Text(c, style: soft)),
      ]),
    );
  }
}

class _ValueField extends StatefulWidget {
  final SeenPart part;
  final ValueChanged<String> onChanged;
  const _ValueField({super.key, required this.part, required this.onChanged});

  @override
  State<_ValueField> createState() => _ValueFieldState();
}

class _ValueFieldState extends State<_ValueField> {
  late final _text = TextEditingController(text: widget.part.value);

  @override
  void didUpdateWidget(_ValueField old) {
    super.didUpdateWidget(old);
    if (widget.part.value != _text.text) _text.text = widget.part.value; // read again
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TextField(
        controller: _text,
        maxLength: 60,
        style: TextStyle(color: AppColors.textPrimary, fontSize: 14),
        decoration: const InputDecoration(isDense: true, counterText: '', hintText: 'Value?', contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 12), semanticCounterText: ''),
        onChanged: (v) => widget.onChanged(v.trim()),
      );
}
