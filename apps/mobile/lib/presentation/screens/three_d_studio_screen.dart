import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../widgets/aro_ui.dart';
import '../widgets/asset_widgets.dart';
import '../widgets/plan_card.dart';
import '../widgets/terms_sheet.dart';
import 'ask_aro_screen.dart';
import 'model3d_viewer_screen.dart' show aro3dLabel;
import '../widgets/shell_menu_button.dart';

/// The company that provides ARO 3D (the Tencent licence asks for the provider's legal name).
const aro3dProvider = 'Nassara CoreTech Ventures';

/// The disclosure ARO 3D shows before every model (docs/ARO_3D.md, licence duties).
const aro3dDisclosure = 'ARO 3D 1.0 is provided by $aro3dProvider. It is built on open models: ARO\'s game-ready pipeline runs TripoSG '
    '(by VAST-AI), parts of which are under Tencent community licences. Tencent is not affiliated with, and does not sponsor or '
    'endorse, ARO or this service. Not available in the European Union, the United Kingdom or South Korea.';

/// ARO 3D's categories, in the order people look for them (same ids as the engine).
const model3dCategories = <(String, String)>[
  ('car', 'Car'), ('suv', 'SUV'), ('pickup', 'Pickup'), ('bus', 'Bus'), ('light_truck', 'Light truck'),
  ('medium_truck', 'Medium truck'), ('heavy_truck', 'Heavy truck'), ('special_vehicle', 'Special vehicle (tractor, tricycle…)'),
  ('emergency_vehicle', 'Emergency vehicle'), ('service_vehicle', 'Service vehicle'), ('building', 'Building'), ('bridge', 'Bridge'),
  ('road', 'Road piece'), ('sign', 'Sign'), ('street_furniture', 'Street furniture'), ('prop', 'Prop'), ('furniture', 'Furniture'),
  ('household_object', 'Household object'), ('equipment', 'Equipment'), ('other', 'Something else'),
];

/// The user's 3D models, newest first.
final model3dAssetsProvider = FutureProvider.autoDispose<List<AroAsset>>((ref) async {
  if (ref.watch(firebaseServiceProvider).currentUserId == null) return const [];
  return ref.watch(assetsClientProvider).listAssets(kind: AssetKind.model3d, limit: 50);
});

/// What one ARO 3D model costs, in credits (from the server, so the screen never shows an old price).
final model3dPriceProvider = FutureProvider.autoDispose<int?>((ref) async {
  final engines = await ref.watch(jobsClientProvider).engines();
  final row = engines.where((e) => e['id'] == '3d.from_image').firstOrNull;
  return (row?['credits_per_job'] as num?)?.toInt();
});

/// What ARO does to the photo before the 3D engine sees it (aro-jobs/model3d_photo.ts).
const photoPrepNote = 'ARO checks your photo first. People in or around the object and busy backgrounds are removed '
    'automatically; ARO 3D never models people. If a photo cannot make a good model, you are told why and not charged.';

/// 3D Studio: one photo becomes a game-ready 3D model (GLB with detail levels and collision) in the Library.
class ThreeDStudioScreen extends ConsumerStatefulWidget {
  const ThreeDStudioScreen({super.key});

  @override
  ConsumerState<ThreeDStudioScreen> createState() => _ThreeDStudioScreenState();
}

class _ThreeDStudioScreenState extends ConsumerState<ThreeDStudioScreen> {
  final _length = TextEditingController();
  final _width = TextEditingController();
  final _height = TextEditingController();
  final _title = TextEditingController();
  String _category = 'car';
  String _preset = 'STANDARD';
  Uint8List? _photo;
  String _photoName = 'photo.jpg';
  String? _planId;
  bool _starting = false;

  @override
  void dispose() {
    for (final c in [_length, _width, _height, _title]) {
      c.dispose();
    }
    super.dispose();
  }

  void _snack(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _pick(ImageSource source) async {
    final file = await ImagePicker().pickImage(source: source, maxWidth: 2048, maxHeight: 2048, imageQuality: 92);
    if (file == null) return;
    final bytes = await file.readAsBytes();
    if (bytes.length > 6000000) {
      _snack('That photo is larger than 6 MB. Pick a smaller one.');
      return;
    }
    setState(() {
      _photo = bytes;
      _photoName = file.name.contains('.') ? file.name : '${file.name}.jpg';
    });
  }

  /// A size field: empty, or metres between 0 and 60.
  double? _metres(TextEditingController c) {
    final t = c.text.trim().replaceAll(',', '.');
    if (t.isEmpty) return null;
    final v = double.tryParse(t);
    return v != null && v > 0 && v <= 60 ? v : double.nan;
  }

  Future<void> _start() async {
    if (_photo == null) return _snack('Pick a photo of the object first.');
    final sizes = {'length_m': _metres(_length), 'width_m': _metres(_width), 'height_m': _metres(_height)};
    if (sizes.values.any((v) => v != null && v.isNaN)) return _snack('Sizes are in metres, between 0 and 60.');
    setState(() => _starting = true);
    try {
      final path = await ref.read(assetsClientProvider).uploadForJob(fileName: _photoName, bytes: _photo!);
      final title = _title.text.trim();
      if (!mounted) return;
      final plan = await runWithTerms(context, ref, () => ref.read(jobsClientProvider).submit(
        engine: '3d.from_image',
        title: title.isEmpty ? 'Build the 3D model' : title,
        input: {
          'image_storage_path': path,
          'category': _category,
          'preset': _preset,
          for (final e in sizes.entries) if (e.value != null) e.key: e.value,
          if (title.isNotEmpty) 'title': title,
        },
      ));
      if (mounted) setState(() => _planId = plan.id);
    } catch (e) {
      if (mounted) _snack(e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  Widget _size(TextEditingController c, String label) => Expanded(
        child: TextField(
          controller: c,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: InputDecoration(labelText: label, suffixText: 'm', isDense: true),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final studio = studioById('3d')!;
    final price = ref.watch(model3dPriceProvider).valueOrNull;
    final models = ref.watch(model3dAssetsProvider);
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), 
        backgroundColor: Colors.transparent,
        title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), const Flexible(child: Text('3D Studio', overflow: TextOverflow.ellipsis))]),
        actions: const [AskAroButton(place: '3d')],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
        children: [
          Text('One photo becomes a game-ready 3D model: a GLB with detail levels and collision, checked by ARO and saved to your Library.',
              style: Theme.of(context).textTheme.bodyMedium),
          const SizedBox(height: 16),
          GlassCard(
            tint: studio.colors,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('1. The photo', style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700)),
                const SizedBox(height: 4),
                Text('The whole object in view, from a front corner if you can, in good light. One object per photo.',
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
                const SizedBox(height: 6),
                Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(Icons.auto_fix_high_rounded, size: 16, color: AppColors.accentText),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(photoPrepNote, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
                  ),
                ]),
                const SizedBox(height: 10),
                if (_photo != null)
                  ClipRRect(borderRadius: BorderRadius.circular(12), child: Image.memory(_photo!, height: 180, width: double.infinity, fit: BoxFit.cover)),
                const SizedBox(height: 8),
                Wrap(spacing: 8, children: [
                  OutlinedButton.icon(onPressed: () => _pick(ImageSource.gallery), icon: const Icon(Icons.photo_library_rounded, size: 18), label: const Text('Choose photo')),
                  OutlinedButton.icon(onPressed: () => _pick(ImageSource.camera), icon: const Icon(Icons.photo_camera_rounded, size: 18), label: const Text('Take photo')),
                ]),
                const SizedBox(height: 16),
                Text('2. What it is', style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700)),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  key: const ValueKey('category'),
                  initialValue: _category,
                  isExpanded: true,
                  decoration: const InputDecoration(isDense: true),
                  items: [for (final (id, name) in model3dCategories) DropdownMenuItem(value: id, child: Text(name))],
                  onChanged: (v) => setState(() => _category = v ?? 'other'),
                ),
                const SizedBox(height: 8),
                TextField(controller: _title, maxLength: 120, decoration: const InputDecoration(labelText: 'Name (optional)', isDense: true)),
                const SizedBox(height: 8),
                Text('3. Real size (optional, but it fixes the proportions)',
                    style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
                const SizedBox(height: 8),
                Row(children: [_size(_length, 'Length'), const SizedBox(width: 8), _size(_width, 'Width'), const SizedBox(width: 8), _size(_height, 'Height')]),
                const SizedBox(height: 12),
                SegmentedButton<String>(
                  showSelectedIcon: false,
                  segments: const [
                    ButtonSegment(value: 'DRAFT', label: Text('Draft')),
                    ButtonSegment(value: 'STANDARD', label: Text('Standard')),
                    ButtonSegment(value: 'HIGH', label: Text('High')),
                  ],
                  selected: {_preset},
                  onSelectionChanged: (s) => setState(() => _preset = s.first),
                ),
                const SizedBox(height: 12),
                Text(
                  '${price != null ? '$price credits per model. ' : ''}About 3 minutes; the first model after a quiet spell can take up to about 8. '
                  'If it fails, your credits come back.',
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35),
                ),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton.icon(
                    key: const ValueKey('build3d'),
                    onPressed: _starting ? null : _start,
                    icon: _starting
                        ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.view_in_ar_rounded),
                    label: const Text('Build 3D model'),
                  ),
                ),
                if (_planId != null) PlanCard(key: ValueKey(_planId), planId: _planId!),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Text(
            'Good to know: the texture comes from one photo, so sides it does not show are filled in; wheels are part of the body for now.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35),
          ),
          const SizedBox(height: 6),
          Text(aro3dDisclosure, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              key: const ValueKey('aro3d-terms'),
              style: TextButton.styleFrom(padding: EdgeInsets.zero, visualDensity: VisualDensity.compact),
              onPressed: () => showTermsSheet(context, ref, 'aro-3d', readOnly: true),
              child: const Text('ARO 3D terms of use'),
            ),
          ),
          const SizedBox(height: 6),
          Text(aro3dLabel, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          const SizedBox(height: 16),
          Text('Your 3D models', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          SizedBox(
            height: 360,
            child: AssetList(
              assets: models,
              emptyText: 'No 3D models yet. Build one above; it will be saved here and in your Library.',
              onChanged: () => ref.invalidate(model3dAssetsProvider),
              padding: EdgeInsets.zero,
            ),
          ),
        ],
      ),
    );
  }
}
