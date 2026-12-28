import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/l10n/ui.dart';
import '../../core/providers/studio_prefill_provider.dart';
import '../../core/studios/electronics.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../../domain/entities/circuit_reading.dart';
import '../widgets/aro_ui.dart';
import '../widgets/asset_widgets.dart';
import '../widgets/chat_result.dart' show electronicsSummary;
import '../widgets/electronics/circuit_pictures.dart';
import '../widgets/electronics/part_lookup.dart';
import '../widgets/explain_film.dart' show hasFilm;
import '../widgets/plan_card.dart';
import '../widgets/shell_menu_button.dart';
import 'ask_aro_screen.dart';

/// The circuits and chips ARO designed and the explanations it drew, newest first.
final electronicsDesignsProvider = FutureProvider.autoDispose<List<AroAsset>>((ref) async {
  if (ref.watch(firebaseServiceProvider).currentUserId == null) return const [];
  final texts = await ref.watch(assetsClientProvider).listAssets(kind: AssetKind.text, limit: 100);
  return [for (final a in texts) if (electronicsSummary(a) != null || hasFilm(a)) a];
});

/// What is switched on.
final electronicsReadyProvider = FutureProvider.autoDispose<Set<String>>((ref) async {
  final engines = await ref.watch(jobsClientProvider).engines();
  return {for (final e in engines) '${e['id']}'};
});

/// Electronics Studio (docs/ELECTRONICS_AND_CHIPS.md): a brief becomes a circuit or a chip that real tools have tested.
class ElectronicsStudioScreen extends ConsumerStatefulWidget {
  const ElectronicsStudioScreen({super.key});

  @override
  ConsumerState<ElectronicsStudioScreen> createState() => _ElectronicsStudioScreenState();
}

class _ElectronicsStudioScreenState extends ConsumerState<ElectronicsStudioScreen> {
  // What the user already asked for in the chat (docs/STUDIO_HINTS.md).
  late final _brief = TextEditingController(text: takeStudioPrefill(ref));
  DesignKind _kind = DesignKind.circuit;
  CircuitSeen? _seen;
  bool _reading = false;
  String? _planId;
  bool _starting = false;

  bool get _explain => _kind == DesignKind.explain;

  @override
  void dispose() {
    _brief.dispose();
    super.dispose();
  }

  void _say(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _start() async {
    final brief = _brief.text.trim();
    if (brief.length < 10) return _say('Say in a sentence or two what it should do.');
    FocusScope.of(context).unfocus();
    setState(() => _starting = true);
    try {
      final plan = await ref.read(jobsClientProvider).submit(
            engine: _kind.engine,
            input: {'brief': brief, if (!_explain) 'kind': _kind.name, if (!_explain && _seen != null) 'seen': _seen!.toMap()},
            title: _kind.title,
          );
      if (mounted) setState(() => _planId = plan.id);
    } catch (e) {
      if (mounted) _say(e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final studio = studioById('electronics')!;
    final designs = ref.watch(electronicsDesignsProvider);
    final on = ref.watch(electronicsReadyProvider).valueOrNull;
    final off = on != null && !on.contains(_kind.engine);
    final wide = MediaQuery.sizeOf(context).width >= 900;
    final form = _form(studio, off, explain: on?.contains(DesignKind.explain.engine) ?? false), tested = _tested();
    return Scaffold(
      appBar: AppBar(
        leading: shellMenuButton(context),
        backgroundColor: Colors.transparent,
        title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), const Flexible(child: Text('Electronics Studio', overflow: TextOverflow.ellipsis))]),
        actions: const [AskAroButton(place: 'electronics')],
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(electronicsDesignsProvider),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
          children: [
            Text(studio.tagline, style: Theme.of(context).textTheme.bodyMedium),
            const SizedBox(height: 16),
            if (wide)
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(flex: 8, child: form), const SizedBox(width: 16), Expanded(flex: 5, child: tested)])
            else ...[
              form,
              const SizedBox(height: 12),
              tested,
            ],
            const SizedBox(height: 12),
            PartLookup(onUse: (name) => setState(() {
                  if (_explain) _kind = DesignKind.circuit;
                  final all = [_brief.text.trim(), 'Use the part $name.'].where((x) => x.isNotEmpty).join('\n');
                  _brief.text = all.length > maxBrief ? all.substring(0, maxBrief) : all;
                })),
            const SizedBox(height: 20),
            Text('Your designs', style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 8),
            designs.when(
              loading: () => const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator())),
              error: (_, __) => Text("Couldn't load your designs. Pull down to try again.", style: TextStyle(color: AppColors.textMuted)),
              data: (list) => list.isEmpty
                  ? Text('No designs yet. Start one above.', style: TextStyle(color: AppColors.textMuted))
                  : Column(children: [
                      for (final a in list)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            AssetTile(asset: a, onTap: () => showAssetSheet(context, ref, a, onChanged: () => ref.invalidate(electronicsDesignsProvider))),
                            Padding(padding: const EdgeInsetsDirectional.only(start: 14, top: 4), child: Text(electronicsSummary(a) ?? 'Step-by-step explanation', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5))),
                          ]),
                        ),
                    ]),
            ),
          ],
        ),
      ),
    );
  }

  /// [explain]: an explanation is offered only when it is switched on; a design always, with a word about it.
  Widget _form(Studio studio, bool off, {required bool explain}) => GlassCard(
        tint: studio.colors,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Wrap(spacing: 8, runSpacing: 4, children: [
            for (final k in DesignKind.values)
              if (k != DesignKind.explain || explain) ChoiceChip(label: Text(k.label), selected: _kind == k, onSelected: (_) => setState(() => _kind = k)),
          ]),
          const SizedBox(height: 10),
          TextField(controller: _brief, minLines: 4, maxLines: 9, maxLength: _explain ? 4000 : maxBrief, decoration: InputDecoration(hintText: _kind.hint, hintMaxLines: 4)),
          if (!_explain) CircuitPictures(
            words: () => _brief.text.trim(),
            seen: _seen,
            onSeen: (s) => setState(() => _seen = s),
            onBusy: (b) => setState(() => _reading = b),
            onWords: (t) { final all = [_brief.text.trim(), t].where((x) => x.isNotEmpty).join('\n'); _brief.text = all.length > maxBrief ? all.substring(0, maxBrief) : all; },
            onRead: (r) => setState(() {
              if (_kind != DesignKind.board) _kind = switch (r.design) { 'logic' => DesignKind.logic, 'circuit' => DesignKind.circuit, _ => _kind };
              if (_brief.text.trim().isEmpty) _brief.text = r.brief;
            }),
          ),
          const SizedBox(height: 8),
          Wrap(spacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text('Examples:', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
            for (final (name, brief) in _kind.examples)
              TextButton(
                style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 8), minimumSize: const Size(0, 40), tapTargetSize: MaterialTapTargetSize.shrinkWrap),
                onPressed: () => setState(() => _brief.text = brief),
                child: Text(name),
              ),
          ]),
          const SizedBox(height: 6),
          Text(
            off ? 'Not switched on yet. ARO already answers electronics questions in the chat.' : _explain ? 'Runs in the background. You can leave this page.' : 'Runs in the background. A larger design takes longer.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 13),
          ),
          const SizedBox(height: 10),
          Align(
            alignment: AlignmentDirectional.centerEnd,
            child: FilledButton.icon(
              onPressed: _starting || _reading || off ? null : _start,
              icon: _starting ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.play_arrow_rounded),
              label: Text(_kind.action),
            ),
          ),
          if (_planId != null) PlanCard(key: ValueKey(_planId), planId: _planId!),
        ]),
      );

  Widget _tested() => GlassCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(_kind.list, style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w700)),
          const SizedBox(height: 10),
          for (final (what, how) in _kind.checks)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.check_rounded, size: 18, color: AppColors.accentText),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(what, style: TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w600)),
                    Text(how, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
                  ]),
                ),
              ]),
            ),
          Divider(color: AppColors.border),
          const SizedBox(height: 4),
          Text(_kind.note, style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.35)),
        ]),
      );
}
