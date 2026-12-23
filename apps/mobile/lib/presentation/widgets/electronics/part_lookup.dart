import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/di/providers.dart';
import '../../../core/l10n/ui.dart';
import '../../../core/studios/parts.dart';
import '../../../core/theme/app_theme.dart';
import '../aro_ui.dart';

const _examples = ['LM317', 'STM32F103C8T6', '3.3 V regulator 500 mA', 'N-channel MOSFET 60 V'];

/// Look up a real part: its pins, package and data sheet.
class PartLookup extends ConsumerStatefulWidget {
  /// Puts the part into the brief.
  final ValueChanged<String> onUse;
  const PartLookup({super.key, required this.onUse});

  @override
  ConsumerState<PartLookup> createState() => _PartLookupState();
}

class _PartLookupState extends ConsumerState<PartLookup> {
  final _query = TextEditingController();
  PartsFound? _found;
  String _asked = '', _error = '';

  /// What is loading: 'search', 'more' or the number of a part.
  Object? _busy;

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  Future<void> _run(Object what, Future<void> Function() work) async {
    if (_busy != null) return;
    setState(() { _busy = what; _error = ''; });
    try {
      await work();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst(RegExp(r'^\w+Exception: |^Bad state: '), ''));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<PartsFound> _ask(String query, [int offset = 0]) async => PartsFound.fromMap(await ref.read(knowledgeClientProvider).call('parts_find', {'query': query, 'offset': offset}));

  void _search(String text) {
    final q = text.trim();
    if (q.length < 2) return;
    FocusScope.of(context).unfocus();
    _query.text = q;
    LibraryPart? only;
    _run('search', () async {
      final r = await _ask(q);
      if (!mounted) return;
      setState(() { _asked = q; _found = r; });
      if (r.parts.length == 1) only = await _get(r.parts.first.id);
    }).then((_) { if (only != null && mounted) _show(only!, _found!.note); });
  }

  Future<LibraryPart> _get(int id) async => LibraryPart.fromMap(Map<String, dynamic>.from((await ref.read(knowledgeClientProvider).call('part_get', {'id': id}))['part'] as Map));

  void _open(LibraryPart p) {
    LibraryPart? got;
    _run(p.id, () async => got = await _get(p.id)).then((_) { if (got != null && mounted) _show(got!, ''); });
  }

  void _show(LibraryPart part, String note) => showModalBottomSheet<void>(
        context: context, isScrollControlled: true, useSafeArea: true, backgroundColor: AppColors.surfaceRaised,
        shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
        builder: (_) => DraggableScrollableSheet(expand: false, initialChildSize: 0.85, maxChildSize: 0.95, builder: (_, scroll) => PartDetails(part: part, note: note, scroll: scroll, onUse: widget.onUse)),
      );

  @override
  Widget build(BuildContext context) {
    final f = _found, muted = TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.35);
    return GlassCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Look up a part', style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text('Pins, package and data sheet of 20,888 real parts.', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        const SizedBox(height: 12),
        TextField(
          controller: _query, textInputAction: TextInputAction.search, autocorrect: false, enableSuggestions: false, onSubmitted: _search,
          decoration: InputDecoration(
            hintText: 'Part number or what it does',
            suffixIcon: _busy == 'search'
                ? const Padding(padding: EdgeInsets.all(14), child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)))
                : IconButton(tooltip: tr('Search'), icon: const Icon(Icons.search_rounded), onPressed: () => _search(_query.text)),
          ),
        ),
        if (f == null)
          Wrap(spacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text('Examples:', style: muted),
            for (final x in _examples)
              TextButton(
                style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 8), minimumSize: const Size(0, 40), tapTargetSize: MaterialTapTargetSize.shrinkWrap),
                onPressed: () => _search(x), child: PlainText(x),
              ),
          ]),
        if (_error.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: Text(_error, style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
        if (f != null) ...[
          if (f.note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 12), child: Text(f.note, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35))),
          const SizedBox(height: 8),
          for (final p in f.parts) ...[
            Divider(color: AppColors.border, height: 1),
            InkWell(
              onTap: _busy != null ? null : () => _open(p),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Row(children: [
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      PlainText(p.name, style: TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w600)),
                      if (p.about.isNotEmpty) PlainText(p.about, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
                    ]),
                  ),
                  const SizedBox(width: 12),
                  Text('${p.pinCount} pins', style: muted),
                  const SizedBox(width: 4),
                  if (_busy == p.id) const SizedBox(width: 20, height: 20, child: Padding(padding: EdgeInsets.all(2), child: CircularProgressIndicator(strokeWidth: 2)))
                  else Icon(Icons.chevron_right_rounded, size: 20, color: AppColors.textMuted),
                ]),
              ),
            ),
          ],
          if (f.more)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: OutlinedButton(
                onPressed: _busy != null ? null : () => _run('more', () async { final r = await _ask(_asked, f.parts.length); if (mounted) setState(() => _found = f.plus(r)); }),
                child: Text(_busy == 'more' ? 'Loading…' : 'Show more'),
              ),
            ),
          const SizedBox(height: 10),
          InkWell(
            onTap: () => launchUrl(Uri.parse('https://www.kicad.org/libraries/license/'), mode: LaunchMode.externalApplication),
            child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text('Source: KiCad library, CC BY-SA 4.0', style: TextStyle(color: AppColors.textMuted, fontSize: 12, decoration: TextDecoration.underline))),
          ),
        ],
      ]),
    );
  }
}

/// One part with its pins.
class PartDetails extends StatefulWidget {
  final LibraryPart part;
  final String note;
  final ScrollController? scroll;
  final ValueChanged<String> onUse;
  const PartDetails({super.key, required this.part, this.note = '', this.scroll, required this.onUse});

  @override
  State<PartDetails> createState() => _PartDetailsState();
}

class _PartDetailsState extends State<PartDetails> {
  String _words = '';

  @override
  Widget build(BuildContext context) {
    final p = widget.part, pins = [for (final x in p.pins) if (x.has(_words)) x];
    final secondary = TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35), muted = TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.35);
    final head = <Widget>[
      Center(child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2)))),
      const SizedBox(height: 16),
      PlainText(p.name, style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w700)),
      if (p.about.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: PlainText(p.about, style: secondary)),
      const SizedBox(height: 4),
      Wrap(spacing: 8, children: [if (p.package.isNotEmpty) PlainText(p.package, style: muted), Text('${p.pinCount} pins', style: muted)]),
      if (widget.note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(widget.note, style: secondary)),
      const SizedBox(height: 14),
      Wrap(spacing: 8, runSpacing: 8, children: [
        FilledButton.icon(
          icon: const Icon(Icons.add_rounded), label: const Text('Use in my design'),
          onPressed: () { widget.onUse(p.name); final say = ScaffoldMessenger.of(context); Navigator.pop(context); say.showSnackBar(const SnackBar(content: Text('Added to your brief'))); },
        ),
        if (p.sheet.isNotEmpty) OutlinedButton.icon(icon: const Icon(Icons.description_outlined), label: const Text('Data sheet'), onPressed: () => launchUrl(Uri.parse(p.sheet), mode: LaunchMode.externalApplication)),
      ]),
      const SizedBox(height: 14),
      if (p.pins.length > 12) TextField(autocorrect: false, onChanged: (t) => setState(() => _words = t), decoration: const InputDecoration(hintText: 'Find a pin', prefixIcon: Icon(Icons.search_rounded))),
      const SizedBox(height: 8),
      if (pins.isEmpty) Text(p.pins.isEmpty ? 'The library has no pins for this part.' : 'No pin has this name.', style: muted),
    ];
    return ListView.builder(
      controller: widget.scroll,
      padding: EdgeInsets.fromLTRB(20, 10, 20, 24 + MediaQuery.viewInsetsOf(context).bottom),
      itemCount: head.length + pins.length + 1,
      itemBuilder: (_, i) => i < head.length ? head[i] : i < head.length + pins.length ? _pin(pins[i - head.length], muted) : Padding(padding: const EdgeInsets.only(top: 14), child: Text('Pin numbers are for this package only. Compare them with the data sheet before you solder.', style: muted)),
    );
  }

  Widget _pin(PartPin x, TextStyle muted) => Container(
        padding: const EdgeInsets.symmetric(vertical: 10),
        decoration: BoxDecoration(border: Border(top: BorderSide(color: AppColors.border))),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          ConstrainedBox(constraints: const BoxConstraints(minWidth: 44), child: Padding(padding: const EdgeInsetsDirectional.only(end: 10), child: PlainText(x.number, style: TextStyle(color: AppColors.textSecondary, fontSize: 14, fontFeatures: const [FontFeature.tabularFigures()])))),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              PlainText.rich(
                TextSpan(children: [for (final s in x.pieces) TextSpan(text: s.text, style: s.low ? TextStyle(decoration: TextDecoration.overline, decorationColor: AppColors.textPrimary) : null)], text: x.name.isEmpty ? '-' : null),
                style: TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w600),
              ),
              if (x.uses.isNotEmpty) PlainText(x.uses.join(', '), style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
            ]),
          ),
          if (x.kindLabel.isNotEmpty) Padding(padding: const EdgeInsetsDirectional.only(start: 10), child: Text(x.kindLabel, style: muted)),
        ]),
      );
}
