import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../widgets/aro_ui.dart';
import '../widgets/asset_widgets.dart';
import '../widgets/plan_card.dart';
import '../widgets/terms_sheet.dart';
import '../widgets/shell_menu_button.dart';

/// The same limits as the engine (supabase/functions/_shared/clips.ts).
const maxShortsSourceBytes = 50 * 1024 * 1024;
const shortLengths = [15, 30, 45, 60];
const clipsLabel = 'ARO Clips 1.0';

bool isShort(AroAsset a) => a.source == 'job' && a.meta['engine'] == clipsLabel;
bool isShortsSource(AroAsset a) => a.kind == AssetKind.video && a.hasFile && a.source != 'job' && a.mime.startsWith('video/');

/// The user's videos, newest first (the ones they uploaded and the shorts made from them).
final shortsVideosProvider = FutureProvider.autoDispose<List<AroAsset>>((ref) async {
  if (ref.watch(firebaseServiceProvider).currentUserId == null) return const [];
  return ref.watch(assetsClientProvider).listAssets(kind: AssetKind.video, limit: 100);
});

/// What finding the moments and each short cost, in credits (from the server).
final shortsPriceProvider = FutureProvider.autoDispose<(int, int)?>((ref) async {
  final engines = await ref.watch(jobsClientProvider).engines();
  int? price(String id) => (engines.where((e) => e['id'] == id).firstOrNull?['credits_per_job'] as num?)?.toInt();
  final scan = price('video.clips'), clip = price('video.clip');
  return scan == null || clip == null ? null : (scan, clip);
});

/// ARO Clips: a long video the user uploaded becomes vertical 9:16 shorts with captions (docs/ARO_CLIPS.md).
class ShortsScreen extends ConsumerStatefulWidget {
  /// A Library video to start with (from its sheet's "Make shorts").
  final String? videoId;
  const ShortsScreen({super.key, this.videoId});

  @override
  ConsumerState<ShortsScreen> createState() => _ShortsScreenState();
}

class _ShortsScreenState extends ConsumerState<ShortsScreen> {
  final _brief = TextEditingController();
  String? _chosen;
  int _count = 3;
  int _seconds = 30;
  bool _captions = true;
  bool _uploading = false;
  bool _starting = false;
  final List<String> _planIds = [];

  @override
  void initState() {
    super.initState();
    _chosen = widget.videoId;
  }

  @override
  void dispose() {
    _brief.dispose();
    super.dispose();
  }

  void _snack(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  String _clean(Object e) => e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '');

  Future<void> _upload() async {
    final picked = await FilePicker.platform.pickFiles(type: FileType.video);
    final file = picked?.files.single;
    if (file == null || file.path == null) return;
    if (file.size > maxShortsSourceBytes) {
      return _snack('${file.name} is ${(file.size / 1048576).toStringAsFixed(0)} MB. Videos can be up to 50 MB for now: trim it or export it at a lower quality.');
    }
    setState(() => _uploading = true);
    try {
      final bytes = await File(file.path!).readAsBytes();
      final asset = await ref.read(assetsClientProvider).uploadFile(fileName: file.name, bytes: bytes);
      if (!mounted) return;
      setState(() => _chosen = asset.id);
      ref.invalidate(shortsVideosProvider);
    } catch (e) {
      if (mounted) _snack(_clean(e));
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  Future<void> _start(String videoId) async {
    setState(() => _starting = true);
    try {
      final plan = await runWithTerms(context, ref, () => ref.read(jobsClientProvider).submitClips(
            assetId: videoId,
            count: _count,
            seconds: _seconds,
            captions: _captions,
            brief: _brief.text.trim(),
          ));
      if (mounted) setState(() => _planIds.insert(0, plan.id));
    } catch (e) {
      if (mounted) _snack(_clean(e));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  Widget _heading(String text) => Padding(
        padding: const EdgeInsets.only(top: 16, bottom: 8),
        child: Text(text, style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
      );

  @override
  Widget build(BuildContext context) {
    final videos = ref.watch(shortsVideosProvider);
    final price = ref.watch(shortsPriceProvider).valueOrNull;
    final all = videos.valueOrNull ?? const <AroAsset>[];
    final sources = all.where(isShortsSource).toList();
    final chosen = _chosen ?? sources.firstOrNull?.id;
    final shorts = videos.whenData((list) => list.where(isShort).toList());
    final busy = _uploading || _starting;
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), backgroundColor: Colors.transparent, title: const Text('Make shorts')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
        children: [
          Text(
            'Give ARO a long video (a podcast, a talk, a stream, a lesson). It listens to all of it, picks the best moments and '
            'turns each into a vertical 9:16 short with word-by-word captions, framed on the speaker.',
            style: Theme.of(context).textTheme.bodyMedium,
          ),
          const SizedBox(height: 16),
          GlassCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('1. Your video', style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
                const SizedBox(height: 8),
                if (videos.isLoading && all.isEmpty)
                  const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator()))
                else if (sources.isEmpty)
                  Text('No videos in your Library yet. Upload one below.', style: TextStyle(color: AppColors.textMuted, fontSize: 13))
                else
                  RadioGroup<String>(
                    groupValue: chosen,
                    onChanged: (id) => busy ? null : setState(() => _chosen = id),
                    child: Column(children: [
                      for (final v in sources.take(8))
                        RadioListTile<String>(
                          key: ValueKey('source-${v.id}'),
                          contentPadding: EdgeInsets.zero,
                          value: v.id,
                          enabled: !busy,
                          title: Text(v.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                          subtitle: Text('${(v.bytes / 1048576).toStringAsFixed(1)} MB · ${MaterialLocalizations.of(context).formatShortDate(v.updatedAt)}'),
                        ),
                    ]),
                  ),
                const SizedBox(height: 4),
                OutlinedButton.icon(
                  key: const ValueKey('upload-video'),
                  onPressed: busy ? null : _upload,
                  icon: _uploading
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.upload_rounded, size: 18),
                  label: Text(_uploading ? 'Uploading…' : 'Upload a video'),
                ),
                const SizedBox(height: 4),
                Text('Up to 50 MB and 60 minutes. Only use videos you made or have the right to edit.',
                    style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                _heading('2. How many shorts'),
                SegmentedButton<int>(
                  showSelectedIcon: false,
                  segments: [for (final n in [1, 2, 3, 4]) ButtonSegment(value: n, label: Text('$n'))],
                  selected: {_count},
                  onSelectionChanged: (s) => setState(() => _count = s.first),
                ),
                _heading('Length of each'),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final s in shortLengths)
                    ChoiceChip(label: Text('About $s s'), selected: _seconds == s, onSelected: (_) => setState(() => _seconds = s)),
                ]),
                const SizedBox(height: 8),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  value: _captions,
                  onChanged: (v) => setState(() => _captions = v),
                  title: const Text('Captions'),
                  subtitle: const Text('The spoken words, highlighted as they are said'),
                ),
                TextField(
                  controller: _brief,
                  maxLength: 500,
                  decoration: const InputDecoration(labelText: 'What to look for (optional)', hintText: 'The funniest parts, or tips about saving money'),
                ),
                Text(
                  '${price != null ? '${price.$1 + price.$2 * _count} credits: ${price.$1} to find the moments and ${price.$2} for each short. ' : ''}'
                  "A 10-minute video takes about 5 minutes. A short that can't be made costs nothing.",
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35),
                ),
                const SizedBox(height: 8),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton.icon(
                    key: const ValueKey('make-shorts'),
                    onPressed: busy || chosen == null ? null : () => _start(chosen),
                    icon: _starting
                        ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.content_cut_rounded),
                    label: Text(_count > 1 ? 'Make $_count shorts' : 'Make the short'),
                  ),
                ),
                for (final id in _planIds) PlanCard(key: ValueKey(id), planId: id),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Text(
            'Speech is recognised in about 99 languages; it is most accurate in widely spoken ones, so check the captions before '
            'you post. You can also ask in the chat: "make 3 shorts from my podcast".',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35),
          ),
          const SizedBox(height: 16),
          Text('Your shorts', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          SizedBox(
            height: 360,
            child: AssetList(
              assets: shorts,
              emptyText: 'No shorts yet. They are saved here and in your Library.',
              onChanged: () => ref.invalidate(shortsVideosProvider),
              padding: EdgeInsets.zero,
            ),
          ),
        ],
      ),
    );
  }
}
