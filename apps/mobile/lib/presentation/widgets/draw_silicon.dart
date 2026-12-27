import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/l10n/ui.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import 'plan_card.dart';
import 'terms_sheet.dart';

/// A digital design that passed all of its tests can be drawn as silicon (docs/CHIP_LAYOUT.md). The website has the same:
/// apps/web/src/components/DrawSilicon.tsx.
bool canBeDrawn(AroAsset a) {
  final checks = a.meta['checks'];
  return checks is Map && checks['kind'] == 'logic' && checks['passed'] == true;
}

/// The step from tested code to a chip layout. The layout is a new item beside the design. Shown only while it is switched on.
class DrawSilicon extends ConsumerStatefulWidget {
  final AroAsset asset;
  final VoidCallback? onChanged;
  const DrawSilicon({super.key, required this.asset, this.onChanged});

  @override
  ConsumerState<DrawSilicon> createState() => _DrawSiliconState();
}

class _DrawSiliconState extends ConsumerState<DrawSilicon> {
  bool _on = false;
  bool _busy = false;
  String? _planId;

  @override
  void initState() {
    super.initState();
    ref.read(jobsClientProvider).engines().then((list) {
      if (mounted) setState(() => _on = list.any((e) => e['id'] == 'electronics.chip'));
    }, onError: (_) {});
  }

  Future<void> _start() async {
    setState(() => _busy = true);
    try {
      final plan = await runWithTerms(
        context,
        ref,
        () => ref.read(jobsClientProvider).submit(engine: 'electronics.chip', title: 'Draw the silicon', input: {'from_assets': [widget.asset.id]}, projectId: widget.asset.projectId),
      );
      if (mounted) setState(() => _planId = plan.id);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst(RegExp(r'^\w+(Exception|Error): '), ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_on) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('Draw it as silicon', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
        const SizedBox(height: 4),
        Text(
          'Cells, wires and layers up to the layout file (GDSII), in the open 130 nm process. About a quarter of an hour.',
          style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.4),
        ),
        const SizedBox(height: 10),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: FilledButton.icon(
            key: const ValueKey('draw-silicon'),
            onPressed: _busy || _planId != null ? null : _start,
            icon: const Icon(Icons.memory_rounded, size: 18),
            label: const Text('Draw the silicon'),
          ),
        ),
        if (_planId != null) PlanCard(key: ValueKey(_planId), planId: _planId!, onEnded: (_) => widget.onChanged?.call()),
      ]),
    );
  }
}
