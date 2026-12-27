import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import 'asset_widgets.dart';
import 'explain_film.dart';

/// Where a finished result is kept, by kind: the Studio it belongs to, or the Library.
String resultHome(AssetKind kind) => switch (kind) {
      AssetKind.image => 'Image Studio',
      AssetKind.video => 'Video Studio',
      AssetKind.audio => 'Music Studio',
      AssetKind.model3d => '3D Studio',
      AssetKind.code => 'Code Studio',
      _ => 'Library',
    };

/// A finished result inside the chat: a preview (picture, video poster, 3D render or the first lines of text),
/// a Download button and Open. The result is already saved in its Studio and the Library.
class ChatResultCard extends ConsumerStatefulWidget {
  final String assetId;
  const ChatResultCard({super.key, required this.assetId});

  @override
  ConsumerState<ChatResultCard> createState() => _ChatResultCardState();
}

class _ChatResultCardState extends ConsumerState<ChatResultCard> {
  AroAsset? _asset;
  String? _picture; // a signed link to show: the image itself, or a video poster / 3D render
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final client = ref.read(assetsClientProvider);
    try {
      final asset = await client.getAsset(widget.assetId);
      String? picture;
      if (asset.kind == AssetKind.image && asset.hasFile) {
        picture = await client.fileUrl(asset.id, small: true);
      } else if (hasThumbnail(asset)) {
        picture = (await client.posterUrls([asset.id]))[asset.id];
      }
      if (mounted) setState(() => (_asset = asset, _picture = picture));
    } catch (e) {
      if (mounted) setState(() => _error = _clean(e));
    }
  }

  static String _clean(Object e) => e.toString().replaceFirst(RegExp(r'^\w+(Exception|Error): '), '');

  Future<void> _download(AroAsset a) async {
    setState(() => _busy = true);
    try {
      final client = ref.read(assetsClientProvider);
      final String url;
      if (a.hasFile) {
        url = await client.fileUrl(a.id);
      } else {
        // Text results have no file yet: download them as a Word document, a tested design as its files.
        final full = a.text == null ? await client.getAsset(a.id) : a;
        url = await client.exportText(id: full.id, title: full.title, text: full.text ?? full.preview ?? '', format: electronicsSummary(a) != null ? 'zip' : 'docx');
      }
      await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't download: ${_clean(e)}")));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final a = _asset;
    if (a == null) {
      return Padding(
        padding: const EdgeInsets.only(top: 6),
        child: _error == null
            ? const LinearProgressIndicator(minHeight: 2)
            : Text("Couldn't show the result: $_error", style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
      );
    }
    return ChatResultView(
      asset: a,
      pictureUrl: _picture,
      busy: _busy,
      onDownload: () => _download(a),
      onOpen: () => showAssetSheet(context, ref, a),
    );
  }
}

String _count(int n, String one) => n == 1 ? '1 $one' : '$n ${one}s';

/// What the tools found in a circuit or chip ARO designed ("Tested in software: 24 of 24 checks passed · rules proven").
String? electronicsSummary(AroAsset a) {
  final checks = a.meta['checks'];
  if (checks is! Map || !const {'logic', 'circuit', 'board', 'chip'}.contains(checks['kind'])) return null;
  return [
    '${checks['passed'] == true ? (checks['kind'] == 'board' || checks['kind'] == 'chip' ? 'Checked in software' : 'Tested in software') : 'Not finished'}: ${checks['met']}',
    if (checks['proven'] == true) 'rules proven',
    if (checks['mhz'] != null) '${checks['mhz']} MHz',
  ].join(' · ');
}

/// What was checked in a workbook or deck ARO made ("2 sheets · 14 formulas checked · 1 chart"), from its saved details.
String? officeSummary(AroAsset a) {
  final checks = a.meta['checks'];
  if (checks is! Map) return null;
  final charts = (checks['charts'] as num?)?.toInt() ?? 0;
  final c = charts > 0 ? _count(charts, 'chart') : null;
  if (a.mime.contains('spreadsheetml')) {
    final sheets = (a.meta['sheets'] as List?)?.length ?? 0;
    final formulas = (checks['formulas'] as num?)?.toInt() ?? 0;
    final bad = (checks['formula_problems'] as List?)?.length ?? 0;
    final f = formulas == 0 ? null : bad == 0 ? '${_count(formulas, 'formula')} checked' : '${_count(bad, 'formula')} ${bad == 1 ? 'shows' : 'show'} an error';
    return [_count(sheets, 'sheet'), if (f != null) f, if (c != null) c].join(' · ');
  }
  if (a.mime.contains('presentationml')) {
    final slides = (checks['slides'] as num?)?.toInt() ?? 0;
    final fit = (checks['slides_fit'] as num?)?.toInt() ?? slides;
    return [_count(slides, 'slide'), if (c != null) c, fit == slides ? 'every slide fits' : 'text may overflow on ${_count(slides - fit, 'slide')}'].join(' · ');
  }
  return null;
}

/// The result card itself (no network), so it can be tested.
class ChatResultView extends StatelessWidget {
  final AroAsset asset;
  final String? pictureUrl;
  final bool busy;
  final VoidCallback onDownload;
  final VoidCallback onOpen;

  const ChatResultView({super.key, required this.asset, this.pictureUrl, this.busy = false, required this.onDownload, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    final a = asset;
    final preview = (a.preview ?? officeSummary(a) ?? '').trim();
    Widget? media;
    if (pictureUrl != null) {
      media = Stack(alignment: Alignment.center, children: [
        AspectRatio(
          // The sheet of an electronics design is 2400 wide and about 1500 to 1750 high.
          aspectRatio: a.kind == AssetKind.image ? 1 : a.kind == AssetKind.text ? 3 / 2 : 16 / 9,
          child: Image.network(pictureUrl!, fit: a.kind == AssetKind.image || a.kind == AssetKind.text ? BoxFit.contain : BoxFit.cover,
              errorBuilder: (_, __, ___) => Center(child: Icon(assetIconOf(a), color: AppColors.textMuted, size: 40))),
        ),
        if (a.kind == AssetKind.video) Icon(Icons.play_circle_fill_rounded, size: 52, color: Colors.white.withValues(alpha: 0.9)),
      ]);
    }
    return Container(
      margin: const EdgeInsets.only(top: 8),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: AppColors.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (media != null) InkWell(onTap: onOpen, child: ColoredBox(color: a.kind == AssetKind.text ? Colors.white : AppColors.canvas, child: media)),
        if (media == null && hasFilm(a)) FilmLoader(asset: a, builder: (page) => FilmPlayer(html: page.html)),
        if (media == null && !hasFilm(a) && preview.isNotEmpty)
          InkWell(
            onTap: onOpen,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
              child: Text(preview, maxLines: 5, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4)),
            ),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 6, 6),
          child: Row(children: [
            Icon(assetIconOf(a), size: 16, color: AppColors.textMuted),
            const SizedBox(width: 6),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                PlainText(a.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 13)),
                Text(electronicsSummary(a) ?? 'Saved in ${resultHome(a.kind)}', style: TextStyle(color: AppColors.textMuted, fontSize: 11.5)),
              ]),
            ),
            IconButton(
              key: const ValueKey('result-download'),
              tooltip: tr('Download'),
              onPressed: busy ? null : onDownload,
              icon: busy
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : Icon(Icons.download_rounded, color: AppColors.accentText),
            ),
            IconButton(tooltip: tr('Open'), onPressed: onOpen, icon: Icon(Icons.open_in_full_rounded, color: AppColors.textSecondary, size: 20)),
          ]),
        ),
      ]),
    );
  }
}
