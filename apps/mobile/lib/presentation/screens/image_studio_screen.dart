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
import '../widgets/shell_menu_button.dart';
import '../../core/providers/studio_prefill_provider.dart';
import 'ask_aro_screen.dart';

/// What ARO Image is built on and how its pictures are marked (docs/ARO_IMAGE.md).
const aroImageDisclosure = 'ARO Image 1.0 is built on FLUX.2 [klein] 4B by Black Forest Labs, an open model under the '
    'Apache-2.0 licence. Every picture carries an invisible ARO watermark and an "AI-generated" label in the file.';

/// What the best quality is built on.
const aroImageBestDisclosure = 'Best quality is ARO Image 2.0. It also uses HiDream-O1-Image by HiDream.ai, an open model under the MIT licence.';

/// What ARO refuses (the same rules as the engine, aro-jobs/image_engine.ts).
const aroImageRules = 'ARO checks every request and every picture. It does not make sexual images, images of real or '
    'named people, well-known copyrighted characters or logos, or fake documents. A refused request costs nothing.';

/// The picture shapes (same ids and sizes as the engine).
const imageShapes = <(String, String, IconData)>[
  ('square', 'Square', Icons.crop_square_rounded),
  ('portrait', 'Portrait', Icons.crop_portrait_rounded),
  ('landscape', 'Landscape', Icons.crop_landscape_rounded),
  ('wide', 'Wide 16:9', Icons.crop_16_9_rounded),
  ('tall', 'Tall 9:16', Icons.stay_current_portrait_rounded),
];

/// For edits: the photo's own shape.
const photoShape = ('photo', 'Same as photo', Icons.photo_rounded);

/// The shape to ask for: the one [picked], else square for a new picture and the photo's own for an edit.
String imageShapeFor(String? picked, {required bool edit}) =>
    picked != null && (edit || picked != photoShape.$1) ? picked : (edit ? photoShape.$1 : 'square');

const maxImagePhotos = 4;

/// The user's images, newest first.
final imageAssetsProvider = FutureProvider.autoDispose<List<AroAsset>>((ref) async {
  if (ref.watch(firebaseServiceProvider).currentUserId == null) return const [];
  return ref.watch(assetsClientProvider).listAssets(kind: AssetKind.image, limit: 60);
});

/// What one image costs, in credits (from the server, so the screen never shows an old price).
final imagePriceProvider = FutureProvider.autoDispose<int?>((ref) async => imagePriceOf(await ref.watch(imageEnginesProvider.future), 'image.generate'));

/// The same for the best quality; null while the server doesn't offer it.
final imageBestPriceProvider = FutureProvider.autoDispose<int?>((ref) async => imagePriceOf(await ref.watch(imageEnginesProvider.future), 'image.best'));

final imageEnginesProvider = FutureProvider.autoDispose<List<Map<String, dynamic>>>((ref) async => [...await ref.watch(jobsClientProvider).engines()]);

int? imagePriceOf(List<Map<String, dynamic>> engines, String id) =>
    (engines.where((e) => e['id'] == id).firstOrNull?['credits_per_job'] as num?)?.toInt();

/// Image Studio: pictures from a description, or edits of the user's own photos, saved to the Library.
class ImageStudioScreen extends ConsumerStatefulWidget {
  const ImageStudioScreen({super.key});

  @override
  ConsumerState<ImageStudioScreen> createState() => _ImageStudioScreenState();
}

class _ImageStudioScreenState extends ConsumerState<ImageStudioScreen> {
  // What the user already asked for in the chat (docs/STUDIO_HINTS.md).
  late final _prompt = TextEditingController(text: takeStudioPrefill(ref));
  String? _picked;
  String get _shape => imageShapeFor(_picked, edit: _photos.isNotEmpty);
  int _count = 1;
  bool _wantBest = false;
  bool get _best => _wantBest && _photos.isEmpty && ref.read(imageBestPriceProvider).valueOrNull != null;
  final List<(Uint8List, String)> _photos = [];
  final List<String> _planIds = [];
  bool _starting = false;

  @override
  void dispose() {
    _prompt.dispose();
    super.dispose();
  }

  void _snack(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _pick(ImageSource source) async {
    if (_photos.length >= maxImagePhotos) return _snack('Up to $maxImagePhotos photos.');
    final file = await ImagePicker().pickImage(source: source, maxWidth: 2048, maxHeight: 2048, imageQuality: 92);
    if (file == null) return;
    final bytes = await file.readAsBytes();
    if (bytes.length > 6000000) return _snack('That photo is larger than 6 MB. Pick a smaller one.');
    setState(() => _photos.add((bytes, file.name.contains('.') ? file.name : '${file.name}.jpg')));
  }

  Future<void> _start() async {
    final prompt = _prompt.text.trim();
    if (prompt.isEmpty) return _snack(_photos.isEmpty ? 'Describe the picture you want.' : 'Say what to change in the photo.');
    setState(() => _starting = true);
    try {
      final assets = ref.read(assetsClientProvider);
      final paths = <String>[for (final (bytes, name) in _photos) await assets.uploadForJob(fileName: name, bytes: bytes)];
      final jobs = ref.read(jobsClientProvider);
      final ids = <String>[];
      for (var i = 0; i < _count; i++) {
        if (!mounted) return;
        final plan = await runWithTerms(context, ref, () => jobs.submit(
          engine: _best ? 'image.best' : 'image.generate',
          title: _count > 1 ? '${_photos.isEmpty ? 'Image' : 'Edit'} ${i + 1} of $_count' : (_photos.isEmpty ? 'Make the image' : 'Edit the photo'),
          input: {'prompt': prompt, 'shape': _shape, if (paths.isNotEmpty) 'reference_paths': paths},
        ));
        ids.add(plan.id);
      }
      if (mounted) setState(() => _planIds.insertAll(0, ids));
    } catch (e) {
      if (mounted) _snack(e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final studio = studioById('image')!;
    final bestPrice = ref.watch(imageBestPriceProvider).valueOrNull;
    final usualPrice = ref.watch(imagePriceProvider).valueOrNull;
    final price = _best ? bestPrice : usualPrice;
    final images = ref.watch(imageAssetsProvider);
    final edit = _photos.isNotEmpty;
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), 
        backgroundColor: Colors.transparent,
        title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), const Flexible(child: Text('Image Studio', overflow: TextOverflow.ellipsis))]),
        actions: const [AskAroButton(place: 'image')],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
        children: [
          Text('Describe a picture in any language, or add your photos and say what to change. ARO saves every image to your Library.',
              style: Theme.of(context).textTheme.bodyMedium),
          const SizedBox(height: 16),
          GlassCard(
            tint: studio.colors,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                TextField(
                  key: const ValueKey('image-prompt'),
                  controller: _prompt,
                  minLines: 3,
                  maxLines: 8,
                  maxLength: 4000,
                  decoration: InputDecoration(
                    labelText: edit ? 'What to change' : 'Describe the picture',
                    hintText: edit ? 'Remove the background and make it a clean white studio shot' : 'A lion reading a newspaper at sunrise, oil painting',
                    alignLabelWithHint: true,
                  ),
                ),
                const SizedBox(height: 4),
                Text('Photos to edit (optional, up to $maxImagePhotos)',
                    style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
                const SizedBox(height: 8),
                if (_photos.isNotEmpty)
                  SizedBox(
                    height: 84,
                    child: ListView.separated(
                      scrollDirection: Axis.horizontal,
                      itemCount: _photos.length,
                      separatorBuilder: (_, __) => const SizedBox(width: 8),
                      itemBuilder: (_, i) => Stack(children: [
                        ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(_photos[i].$1, width: 84, height: 84, fit: BoxFit.cover)),
                        Positioned(
                          top: 0,
                          right: 0,
                          child: IconButton.filledTonal(
                            visualDensity: VisualDensity.compact,
                            iconSize: 16,
                            tooltip: tr('Remove photo'),
                            onPressed: () => setState(() => _photos.removeAt(i)),
                            icon: const Icon(Icons.close_rounded),
                          ),
                        ),
                      ]),
                    ),
                  ),
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  OutlinedButton.icon(onPressed: () => _pick(ImageSource.gallery), icon: const Icon(Icons.photo_library_rounded, size: 18), label: const Text('Add photo')),
                  OutlinedButton.icon(onPressed: () => _pick(ImageSource.camera), icon: const Icon(Icons.photo_camera_rounded, size: 18), label: const Text('Take photo')),
                ]),
                const SizedBox(height: 16),
                Text('Shape', style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final (id, name, icon) in [if (edit) photoShape, ...imageShapes])
                    ChoiceChip(
                      key: ValueKey('shape-$id'),
                      avatar: Icon(icon, size: 18),
                      label: Text(name),
                      selected: _shape == id,
                      onSelected: (_) => setState(() => _picked = id),
                    ),
                ]),
                if (bestPrice != null && !edit) ...[
                  const SizedBox(height: 16),
                  Text('Quality', style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 8),
                  SegmentedButton<bool>(
                    showSelectedIcon: false,
                    segments: const [ButtonSegment(value: false, label: Text('Standard')), ButtonSegment(value: true, label: Text('Best'))],
                    selected: {_best},
                    onSelectionChanged: (s) => setState(() => _wantBest = s.first),
                  ),
                  const SizedBox(height: 8),
                  Text('Best is larger and more detailed, and puts many things in their right places. It takes longer.',
                      style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
                ],
                const SizedBox(height: 16),
                Text('How many', style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
                const SizedBox(height: 8),
                SegmentedButton<int>(
                  showSelectedIcon: false,
                  segments: [for (final n in [1, 2, 3, 4]) ButtonSegment(value: n, label: Text('$n'))],
                  selected: {_count},
                  onSelectionChanged: (s) => setState(() => _count = s.first),
                ),
                const SizedBox(height: 12),
                Text(
                  '${price != null ? '${price * _count} credits ($price per image). ' : ''}${_best ? 'Usually one to two minutes an image; the first one '
                      'after a quiet spell can take several minutes.' : 'Usually under a minute an image; the first one after a quiet spell can take a few '
                      'minutes.'} If it fails or is refused, your credits come back.',
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35),
                ),
                const SizedBox(height: 8),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton.icon(
                    key: const ValueKey('make-image'),
                    onPressed: _starting ? null : _start,
                    icon: _starting
                        ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : Icon(edit ? Icons.auto_fix_high_rounded : Icons.brush_rounded),
                    label: Text(edit ? 'Edit photo' : (_count > 1 ? 'Make $_count images' : 'Make image')),
                  ),
                ),
                for (final id in _planIds) PlanCard(key: ValueKey(id), planId: id),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Text(aroImageRules, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
          const SizedBox(height: 6),
          Text(aroImageDisclosure, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
          if (bestPrice != null) ...[
            const SizedBox(height: 6),
            Text(aroImageBestDisclosure, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
          ],
          const SizedBox(height: 16),
          Text('Your images', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          SizedBox(
            height: 360,
            child: AssetList(
              assets: images,
              emptyText: 'No images yet. Make one above, or ask ARO in the chat ("draw…"); they are saved here and in your Library.',
              onChanged: () => ref.invalidate(imageAssetsProvider),
              padding: EdgeInsets.zero,
            ),
          ),
        ],
      ),
    );
  }
}
