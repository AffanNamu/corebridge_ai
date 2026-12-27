import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/library_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import 'aro_ui.dart';
import 'explain_film.dart';
import 'chat_result.dart' show electronicsSummary;
import 'draw_silicon.dart';
import 'plan_card.dart';
import 'read_aloud.dart';
import 'report_text.dart';
import 'video_widgets.dart';
import '../screens/model3d_viewer_screen.dart' show modelLabel;
import 'glass.dart' show GlassMenuItem, GlassMoreButton;

IconData assetIcon(AssetKind kind) => switch (kind) {
      AssetKind.text => Icons.notes_rounded,
      AssetKind.code => Icons.code_rounded,
      AssetKind.image => Icons.image_rounded,
      AssetKind.audio => Icons.graphic_eq_rounded,
      AssetKind.video => Icons.movie_rounded,
      AssetKind.model3d => Icons.view_in_ar_rounded,
      AssetKind.document => Icons.description_rounded,
      AssetKind.dataset => Icons.table_chart_rounded,
      AssetKind.other => Icons.insert_drive_file_rounded,
    };

/// The icon for one asset: slides and spreadsheets by their file type, everything else by kind.
IconData assetIconOf(AroAsset a) {
  final mime = a.mime;
  if (mime.contains('presentationml')) return Icons.slideshow_rounded;
  if (mime.contains('spreadsheetml')) return Icons.table_chart_rounded;
  return assetIcon(a.kind);
}

List<Color> assetColors(AssetKind kind) => switch (kind) {
      AssetKind.image => [AppColors.category(0), AppColors.category(1)],
      AssetKind.audio => [AppColors.category(2), AppColors.category(1)],
      AssetKind.video => [AppColors.category(1), AppColors.category(4)],
      AssetKind.model3d => [AppColors.category(3), AppColors.category(1)],
      AssetKind.code => [AppColors.category(4), AppColors.category(1)],
      _ => [AppColors.textMuted, AppColors.border],
    };

/// "Code · v2 · 4 KB · Nov 29".
String assetSubtitle(AroAsset a) => [
      a.kind.label.replaceAll(RegExp(r's$'), ''),
      if (a.currentVersion > 1) 'v${a.currentVersion}',
      if (a.bytes > 0) AroAsset.formatBytes(a.bytes),
      DateFormat.MMMd().format(a.updatedAt),
    ].join(' · ');

class AssetTile extends StatelessWidget {
  final AroAsset asset;
  final VoidCallback onTap;
  /// A signed poster frame (videos): shown as the thumbnail instead of the kind's icon.
  final String? posterUrl;
  const AssetTile({super.key, required this.asset, required this.onTap, this.posterUrl});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.all(12),
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            clipBehavior: Clip.antiAlias,
            decoration: BoxDecoration(gradient: LinearGradient(colors: assetColors(asset.kind)), borderRadius: BorderRadius.circular(AppRadii.md)),
            child: posterUrl == null
                ? Icon(assetIcon(asset.kind), color: AppColors.onAccent)
                : Stack(
                    fit: StackFit.expand,
                    children: [
                      Image.network(posterUrl!, fit: BoxFit.cover, errorBuilder: (_, __, ___) => Icon(assetIcon(asset.kind), color: AppColors.onAccent)),
                      const Center(child: Icon(Icons.play_circle_fill_rounded, color: Colors.white70, size: 22)),
                    ],
                  ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                PlainText(asset.title, maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w600)),
                const SizedBox(height: 3),
                Text(assetSubtitle(asset), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
              ],
            ),
          ),
          Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
        ],
      ),
    );
  }
}

/// Opens an asset: its text (copyable), or its file through a short-lived link;
/// rename, move to a project, delete.
Future<void> showAssetSheet(BuildContext context, WidgetRef ref, AroAsset asset, {VoidCallback? onChanged}) {
  return showModalBottomSheet(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surfaceRaised,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
    builder: (_) => _AssetSheet(asset: asset, onChanged: onChanged),
  );
}

class _AssetSheet extends ConsumerStatefulWidget {
  final AroAsset asset;
  final VoidCallback? onChanged;
  const _AssetSheet({required this.asset, this.onChanged});

  @override
  ConsumerState<_AssetSheet> createState() => _AssetSheetState();
}

class _AssetSheetState extends ConsumerState<_AssetSheet> {
  late Future<AroAsset> _full = ref.read(assetsClientProvider).getAsset(widget.asset.id);
  bool _busy = false;
  String? _updatePlanId;
  String? _remakePlanId;

  /// The same video laid out in another shape (no new storyboard; it links back to this one).
  Future<void> _remake(String aspect) => _run(() async {
        final plan = await ref.read(jobsClientProvider).remakeVideo(widget.asset.id, aspect);
        if (mounted) setState(() => _remakePlanId = plan.id);
      });

  void _reload() => setState(() => _full = ref.read(assetsClientProvider).getAsset(widget.asset.id));

  /// Edits the text: saved as a new version (the old one stays in the history).
  Future<void> _edit(AroAsset full) async {
    final controller = TextEditingController(text: full.text);
    final text = await showDialog<String>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Edit'),
        content: SizedBox(
          width: 600,
          child: TextField(controller: controller, maxLines: 18, minLines: 8, autofocus: true, style: const TextStyle(fontSize: 14, height: 1.4)),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, controller.text), child: const Text('Save new version')),
        ],
      ),
    );
    if (text == null || text.trim().isEmpty || text == full.text) return;
    await _run(() async {
      await ref.read(assetsClientProvider).saveText(assetId: full.id, kind: full.kind, text: text, mime: full.mime);
      _reload();
      if (mounted) _snack('Saved as version ${full.currentVersion + 1}.');
    });
  }

  /// Re-makes what was made from this item with its current version.
  Future<void> _updateDerived(AroAsset full) => _run(() async {
        final plan = await ref.read(jobsClientProvider).refreshDerived(full.id);
        if (mounted) setState(() => _updatePlanId = plan.id);
      });

  /// Lyrics → Video Studio: cleaned lyrics on the clipboard, ready to paste into the editor's Lyrics panel.
  Future<void> _makeLyricVideo(AroAsset full) async {
    await Clipboard.setData(ClipboardData(text: lyricsForVideo(full.text ?? '')));
    if (!mounted) return;
    Navigator.pop(context);
    GoRouter.of(context).push('/video-studio', extra: {'lyricsTitle': full.title});
  }

  void _enlarge(String url) => showDialog<void>(
        context: context,
        builder: (c) => Dialog.fullscreen(
          backgroundColor: Colors.white,
          child: Stack(children: [
            Positioned.fill(child: InteractiveViewer(maxScale: 8, child: Image.network(url, fit: BoxFit.contain))),
            PositionedDirectional(top: MediaQuery.paddingOf(c).top + 8, end: 8, child: IconButton.filledTonal(tooltip: 'Close', onPressed: () => Navigator.pop(c), icon: const Icon(Icons.close_rounded))),
          ]),
        ),
      );

  void _snack(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _run(Future<void> Function() step, {bool close = false}) async {
    setState(() => _busy = true);
    try {
      await step();
      widget.onChanged?.call();
      if (close && mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) _snack(e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _openFile({bool pdf = false}) => _run(() async {
        final url = await ref.read(assetsClientProvider).fileUrl(widget.asset.id, pdf: pdf);
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
      });

  Future<void> _export(AroAsset full, String format) => _run(() async {
        final url = await ref.read(assetsClientProvider).exportText(id: full.id, title: full.title, text: full.text!, format: format);
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
      });

  Future<void> _rename() async {
    final controller = TextEditingController(text: widget.asset.title);
    final name = await showDialog<String>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Rename'),
        content: TextField(controller: controller, autofocus: true),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, controller.text.trim()), child: const Text('Save')),
        ],
      ),
    );
    if (name == null || name.isEmpty) return;
    await _run(() async {
      await ref.read(assetsClientProvider).updateAsset(widget.asset.id, title: name);
      setState(() => _full = ref.read(assetsClientProvider).getAsset(widget.asset.id));
    });
  }

  Future<void> _move() async {
    final projects = await ref.read(projectsProvider.future).catchError((_) => <AroProject>[]);
    if (!mounted) return;
    final choice = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      builder: (c) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            const ListTile(title: Text('Move to project', style: TextStyle(fontWeight: FontWeight.w700))),
            ListTile(leading: const Icon(Icons.inbox_rounded), title: const Text('No project'), onTap: () => Navigator.pop(c, '')),
            for (final p in projects)
              ListTile(leading: const Icon(Icons.folder_rounded), title: PlainText(p.name), onTap: () => Navigator.pop(c, p.id)),
          ],
        ),
      ),
    );
    if (choice == null) return;
    await _run(() async {
      await ref.read(assetsClientProvider).updateAsset(widget.asset.id, projectId: choice.isEmpty ? null : choice, clearProject: choice.isEmpty);
      if (mounted) _snack(choice.isEmpty ? 'Removed from its project.' : 'Moved.');
    });
  }

  Future<void> _delete() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Delete from Library?'),
        content: Text('"${widget.asset.title}" and all its versions will be deleted.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(c, true), child: Text('Delete', style: TextStyle(color: AppColors.error))),
        ],
      ),
    );
    if (ok == true) await _run(() => ref.read(assetsClientProvider).deleteAsset(widget.asset.id), close: true);
  }

  @override
  Widget build(BuildContext context) {
    final a = widget.asset;
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (context, scroll) => FutureBuilder<AroAsset>(
        future: _full,
        builder: (context, snap) {
          final full = snap.data;
          return ListView(
            controller: scroll,
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
            children: [
              Center(child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2)))),
              const SizedBox(height: 16),
              Row(
                children: [
                  Icon(assetIcon(a.kind), color: AppColors.accentText),
                  const SizedBox(width: 10),
                  Expanded(child: Text(full?.title ?? a.title, style: Theme.of(context).textTheme.titleLarge)),
                  if (_busy) const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                ],
              ),
              const SizedBox(height: 4),
              Text(assetSubtitle(full ?? a), style: TextStyle(color: AppColors.textMuted)),
              const SizedBox(height: 16),
              if (a.kind == AssetKind.model3d && a.hasFile) ...[
                FilledButton.icon(
                  onPressed: () {
                    Navigator.pop(context);
                    GoRouter.of(context).push('/model-viewer', extra: full ?? a);
                  },
                  icon: const Icon(Icons.view_in_ar_rounded, size: 18),
                  label: const Text('Open in 3D · downloads'),
                ),
                const SizedBox(height: 6),
                Text(modelLabel((full ?? a).meta), style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                const SizedBox(height: 12),
              ],
              if (a.kind == AssetKind.video && a.hasFile) ...[
                AroVideoPlayer(assetId: a.id, aspect: (full ?? a).meta['aspect']),
                const SizedBox(height: 12),
                if (voiceoverLabel((full ?? a).meta) case final vo?) ...[
                  Row(children: [
                    Icon(Icons.record_voice_over_outlined, size: 16, color: AppColors.textMuted),
                    const SizedBox(width: 6),
                    Expanded(child: Text(vo, style: TextStyle(color: AppColors.textMuted, fontSize: 12))),
                  ]),
                  const SizedBox(height: 12),
                ],
              ],
              if (full != null && hasFilm(full)) ExplainFilm(asset: full, onChanged: () { widget.onChanged?.call(); _reload(); }),
              if (full != null && canBeDrawn(full)) DrawSilicon(asset: full, onChanged: widget.onChanged),
              if (a.kind == AssetKind.text && hasThumbnail(full ?? a))
                if (ref.watch(posterUrlsProvider(a.id)).valueOrNull?[a.id] case final sheet?)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 14),
                    child: Semantics(
                      button: true,
                      label: 'Result sheet, tap to enlarge',
                      child: InkWell(
                        onTap: () => _enlarge(sheet),
                        child: ClipRRect(borderRadius: BorderRadius.circular(AppRadii.md), child: ColoredBox(color: AppColors.surfaceRaised, child: Image.network(sheet, fit: BoxFit.contain, errorBuilder: (_, __, ___) => const SizedBox.shrink()))),
                      ),
                    ),
                  ),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  if (a.hasFile && a.kind == AssetKind.video)
                    OutlinedButton.icon(
                      onPressed: _busy ? null : _openFile,
                      icon: const Icon(Icons.open_in_new_rounded, size: 18),
                      label: const Text('Open in another app'),
                    )
                  else if (a.hasFile)
                    FilledButton.icon(onPressed: _busy ? null : _openFile, icon: const Icon(Icons.open_in_new_rounded, size: 18), label: const Text('Open')),
                  if (a.kind == AssetKind.image && a.source == 'job' && full?.meta['pdf_path'] != null)
                    OutlinedButton.icon(onPressed: _busy ? null : () => _openFile(pdf: true), icon: const Icon(Icons.picture_as_pdf_rounded, size: 18), label: const Text('PDF')),
                  if (full?.text != null)
                    OutlinedButton.icon(
                      onPressed: () {
                        Clipboard.setData(ClipboardData(text: full!.text!));
                        _snack('Copied.');
                      },
                      icon: const Icon(Icons.copy_rounded, size: 18),
                      label: const Text('Copy'),
                    ),
                  if (full?.text != null && (a.kind == AssetKind.document || a.kind == AssetKind.text)) ...[
                    ReadAloudButton(text: full?.text ?? '', compact: false),
                    if (electronicsSummary(full!) != null)
                      OutlinedButton.icon(onPressed: _busy ? null : () => _export(full, 'zip'), icon: const Icon(Icons.folder_zip_rounded, size: 18), label: const Text('Design files')),
                    OutlinedButton.icon(onPressed: _busy ? null : () => _export(full, 'pdf'), icon: const Icon(Icons.picture_as_pdf_rounded, size: 18), label: const Text('PDF')),
                    OutlinedButton.icon(onPressed: _busy ? null : () => _export(full, 'docx'), icon: const Icon(Icons.description_rounded, size: 18), label: const Text('Word')),
                  ],
                  if (a.hasFile && a.kind == AssetKind.video && a.source != 'job')
                    FilledButton.tonalIcon(
                      onPressed: _busy
                          ? null
                          : () {
                              Navigator.of(context).pop();
                              GoRouter.of(context).push('/video-studio/shorts?video=${a.id}');
                            },
                      icon: const Icon(Icons.content_cut_rounded, size: 18),
                      label: const Text('Make shorts'),
                    ),
                  if (full != null && full.isLyrics)
                    FilledButton.tonalIcon(
                      onPressed: _busy ? null : () => _makeLyricVideo(full),
                      icon: const Icon(Icons.movie_creation_rounded, size: 18),
                      label: const Text('Make lyric video'),
                    ),
                  GlassMoreButton(enabled: !_busy, items: [
                    if (full?.text != null && !a.hasFile && !hasFilm(full!)) GlassMenuItem('Edit', Icons.edit_note_rounded, () => _edit(full)),
                    GlassMenuItem('Rename', Icons.drive_file_rename_outline_rounded, _rename),
                    GlassMenuItem('Move', Icons.drive_file_move_rounded, _move),
                    GlassMenuItem('Delete', Icons.delete_outline_rounded, _delete, danger: true),
                  ]),
                ],
              ),
              if (a.kind == AssetKind.video && (full ?? a).meta['storyboard'] is Map) ...[
                const SizedBox(height: 16),
                Text('Make it in another shape', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                const SizedBox(height: 4),
                Text('Same words, look and timing, laid out again for the new shape.', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final (aspect, name, icon) in videoShapes)
                      if (aspect != (full ?? a).meta['aspect'])
                        FilledButton.tonalIcon(
                          onPressed: _busy || _remakePlanId != null ? null : () => _remake(aspect),
                          icon: Icon(icon, size: 18),
                          label: Text('$name $aspect'),
                        ),
                  ],
                ),
                if (_remakePlanId != null) PlanCard(key: ValueKey(_remakePlanId), planId: _remakePlanId!),
              ],
              const SizedBox(height: 16),
              if (snap.hasError)
                Text("Couldn't load it: ${snap.error}", style: TextStyle(color: AppColors.error))
              else if (full == null)
                const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))
              else ...[
                // The steps of an explanation already hold its text.
                if (full.meta['film_made'] != null)
                  const SizedBox.shrink()
                else if (full.text != null && full.mime == 'text/markdown' && !full.isLyrics)
                  ReportText(full.text!.length > 60000 ? '${full.text!.substring(0, 60000)}\n…' : full.text!)
                else if (full.text != null)
                  Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(color: AppColors.canvas, borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.border)),
                    child: SelectableText(
                      full.text!.length > 20000 ? '${full.text!.substring(0, 20000)}\n…' : full.text!,
                      style: TextStyle(color: AppColors.textSecondary, fontFamily: a.kind == AssetKind.code ? 'monospace' : null, fontSize: 13.5, height: 1.45),
                    ),
                  ),
                if (full.usedBy.isNotEmpty) ...[
                  const SizedBox(height: 16),
                  Text('Made into', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                  for (final u in full.usedBy)
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(assetIcon(AssetKind.parse(u['kind'] as String?)), color: AppColors.textMuted),
                      title: Text('${u['title']}'),
                      subtitle: u['stale'] == true ? Text('Made from version ${u['made_from_version']}', style: TextStyle(color: AppColors.warning)) : null,
                    ),
                  if (full.staleCount > 0 && _updatePlanId == null)
                    Container(
                      margin: const EdgeInsets.only(top: 4),
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.warning.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(AppRadii.md),
                        border: Border.all(color: AppColors.warning.withValues(alpha: 0.4)),
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              '${full.staleCount} item${full.staleCount == 1 ? ' was' : 's were'} made from an older version. Update them to match this one?',
                              style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
                            ),
                          ),
                          const SizedBox(width: 8),
                          FilledButton(onPressed: _busy ? null : () => _updateDerived(full), child: const Text('Update')),
                        ],
                      ),
                    ),
                  if (_updatePlanId != null) PlanCard(key: ValueKey(_updatePlanId), planId: _updatePlanId!),
                ],
                if (full.links.isNotEmpty) ...[
                  const SizedBox(height: 16),
                  Text('Made from', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                  for (final l in full.links)
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: Icon(assetIcon(AssetKind.parse(l['kind'] as String?)), color: AppColors.textMuted),
                      title: Text('${l['title']} (v${l['to_version']})'),
                    ),
                ],
                if (full.versions.length > 1) ...[
                  const SizedBox(height: 16),
                  Text('${full.versions.length} versions', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                  for (final v in full.versions.take(10))
                    Text('v${v['version']} · ${DateFormat.yMMMd().add_jm().format(DateTime.parse(v['created_at'] as String).toLocal())}',
                        style: TextStyle(color: AppColors.textMuted, height: 1.6)),
                ],
              ],
            ],
          );
        },
      ),
    );
  }
}

/// Videos with a poster, ARO 3D models with a render, and electronics reports with their result sheet have a picture
/// (signed by aro-assets).
bool hasThumbnail(AroAsset a) =>
    ((a.kind == AssetKind.video || a.kind == AssetKind.text) && a.meta['poster_path'] != null) || (a.kind == AssetKind.model3d && a.meta['thumbnail_path'] != null);

/// A list of assets with loading, error and empty states.
class AssetList extends ConsumerWidget {
  final AsyncValue<List<AroAsset>> assets;
  final String emptyText;
  final VoidCallback onChanged;
  final EdgeInsets padding;
  const AssetList({super.key, required this.assets, required this.emptyText, required this.onChanged, this.padding = const EdgeInsets.fromLTRB(20, 8, 20, 96)});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final videoIds = [for (final a in assets.valueOrNull ?? const <AroAsset>[]) if (hasThumbnail(a)) a.id];
    final posters = videoIds.isEmpty ? const <String, String>{} : ref.watch(posterUrlsProvider(videoIds.join(','))).valueOrNull ?? const <String, String>{};
    return assets.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text("Couldn't load your Library: ${e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '')}", textAlign: TextAlign.center),
              const SizedBox(height: 12),
              OutlinedButton(onPressed: onChanged, child: const Text('Try again')),
            ],
          ),
        ),
      ),
      data: (list) => list.isEmpty
          ? Center(child: Padding(padding: const EdgeInsets.all(32), child: Text(emptyText, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textMuted))))
          : RefreshIndicator(
              onRefresh: () async => onChanged(),
              child: ListView.separated(
                padding: padding,
                itemCount: list.length,
                separatorBuilder: (_, __) => const SizedBox(height: 10),
                itemBuilder: (context, i) => AssetTile(
                  asset: list[i],
                  posterUrl: posters[list[i].id],
                  onTap: () => showAssetSheet(context, ref, list[i], onChanged: onChanged),
                ),
              ),
            ),
    );
  }
}

/// "Voice-over: Heart, English (US) · watermarked as AI-made" for a video with an ARO Voice voice-over, else null.
String? voiceoverLabel(Map<String, dynamic> meta) {
  final vo = meta['voiceover'];
  if (vo is! Map || vo['error'] != null) return null;
  final id = vo['voice'] as String?;
  if (id == null) return null;
  final name = id.contains('_') ? id.split('_').last : id;
  final pretty = name.isEmpty ? id : name[0].toUpperCase() + name.substring(1);
  final lang = vo['language'] as String?;
  return 'Voice-over: $pretty${lang != null ? ', $lang' : ''} · watermarked as AI-made';
}
