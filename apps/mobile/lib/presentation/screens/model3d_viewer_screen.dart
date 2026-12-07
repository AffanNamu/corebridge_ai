import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../core/di/providers.dart';
import '../../core/network/assets_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';

/// The label every ARO 3D model carries (docs/ARO_3D.md, licence duties).
const aro3dLabel = 'Made with ARO 3D · ARO 3D 1.0 is built on open models (TripoSG by VAST-AI)';

/// Shows only what a person should see of an ARO 3D GLB: the full-detail mesh. The file also holds lower detail levels and a
/// collision hull for game engines; a plain glTF viewer would draw them all, and the untextured hull hides the model.
/// The file is fetched, its scene list filtered (nothing else changes), and shown from memory. Same code as the website's
/// `viewableGlb` (apps/web/src/lib/model3d.ts).
const viewableGlbJs = r"""
async function viewable(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546C67 || dv.getUint32(16, true) !== 0x4E4F534A) return url;
  const len = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len)));
  const shown = (i) => { const e = (json.nodes[i] || {}).extras || {}; return !e.aro_collision_group && !e.aro_collider && !((e.aro_lod || {}).level > 0); };
  for (const n of json.nodes || []) if (n.children) n.children = n.children.filter(shown);
  for (const s of json.scenes || []) if (s.nodes) s.nodes = s.nodes.filter(shown);
  const text = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (text.length % 4)) % 4;
  const rest = new Uint8Array(buf, 20 + len);
  const out = new Uint8Array(20 + text.length + pad + rest.length);
  const o = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 8));
  o.setUint32(8, out.length, true); o.setUint32(12, text.length + pad, true); o.setUint32(16, 0x4E4F534A, true);
  out.set(text, 20); out.fill(0x20, 20 + text.length, 20 + text.length + pad); out.set(rest, 20 + text.length + pad);
  return URL.createObjectURL(new Blob([out], { type: 'model/gltf-binary' }));
}""";

/// The page that shows a GLB: Google's <model-viewer> (Apache-2.0), pinned, from jsDelivr. Text is escaped.
/// [background] and [text] are CSS colours from the active theme.
String modelViewerHtml(String glbUrl, String title, {String background = '#101A12', String text = '#A5B5A5'}) {
  const esc = HtmlEscape(HtmlEscapeMode.attribute);
  return '''<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<script type="module" src="https://cdn.jsdelivr.net/npm/@google/model-viewer@3.5.0/dist/model-viewer.min.js"></script>
<style>html,body{margin:0;height:100%;background:${esc.convert(background)};color:${esc.convert(text)};font-family:sans-serif}
model-viewer{width:100%;height:100%;--poster-color:transparent}
#hint{position:fixed;bottom:8px;width:100%;text-align:center;font-size:12px;opacity:.7}</style></head>
<body><model-viewer id="mv" data-glb="${esc.convert(glbUrl)}" alt="${esc.convert(title)}" camera-controls auto-rotate auto-rotate-delay="1500"
 shadow-intensity="1" exposure="1.05" interaction-prompt="auto" touch-action="pan-y"></model-viewer>
<div id="hint">Drag to turn · pinch to zoom</div>
<script>$viewableGlbJs
const mv = document.getElementById('mv');
viewable(mv.dataset.glb).catch(() => mv.dataset.glb).then((u) => { mv.src = u; });</script></body></html>''';
}

/// 3D models in the app (ARO 3D's photo models and ARO Code's Cloud Blender builds): turn, zoom, check what ARO
/// measured, download the GLB or the other formats (FBX for Unity and game engines, OBJ, STL for printing), or make them.
/// '#RRGGBB' for a colour.
String _css(Color c) => '#${(c.toARGB32() & 0xFFFFFF).toRadixString(16).padLeft(6, '0')}';

class Model3dViewerScreen extends ConsumerStatefulWidget {
  final AroAsset asset;
  const Model3dViewerScreen({super.key, required this.asset});

  @override
  ConsumerState<Model3dViewerScreen> createState() => _Model3dViewerScreenState();
}

class _Model3dViewerScreenState extends ConsumerState<Model3dViewerScreen> {
  WebViewController? _web;
  String? _url;
  String? _error;
  ModelFiles _files = const ModelFiles();
  String? _making;
  String? _convertError;
  Timer? _poll;

  bool get _canShow => !Platform.environment.containsKey('FLUTTER_TEST') && (Platform.isAndroid || Platform.isIOS);

  @override
  void initState() {
    super.initState();
    _load();
    _loadFiles();
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  Future<void> _loadFiles() async {
    try {
      final files = await ref.read(assetsClientProvider).modelFiles(widget.asset.id);
      if (!mounted) return;
      setState(() => _files = files);
      if (files.converting && _poll == null) _checkLater();
    } catch (_) {
      // Older servers have no model_files: the GLB download still works.
    }
  }

  Future<void> _convert(String format) async {
    setState(() {
      _making = format;
      _convertError = null;
    });
    await _handle(() => ref.read(assetsClientProvider).convertModel(widget.asset.id, formats: [format]));
  }

  /// Checks a running conversion every few seconds (up to about 5 minutes).
  void _checkLater([int tries = 0]) {
    _poll?.cancel();
    if (tries > 60) {
      setState(() {
        _making = null;
        _convertError = 'This is taking longer than usual. Open the model again in a few minutes.';
      });
      return;
    }
    _poll = Timer(const Duration(seconds: 5), () => _handle(() => ref.read(assetsClientProvider).convertModel(widget.asset.id), tries + 1));
  }

  Future<void> _handle(Future<ModelConversion> Function() run, [int tries = 0]) async {
    try {
      final r = await run();
      if (!mounted) return;
      if (r.status == 'converting') {
        setState(() => _files = ModelFiles(files: _files.files, converting: true, canConvert: _files.canConvert));
        _checkLater(tries);
        return;
      }
      setState(() {
        _making = null;
        _poll = null;
        if (r.status == 'done') {
          _files = ModelFiles(files: r.files, canConvert: _files.canConvert);
        } else {
          _convertError = r.error ?? "The conversion didn't work.";
          _files = ModelFiles(files: _files.files, canConvert: _files.canConvert);
        }
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _making = null;
          _poll = null;
          _convertError = e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '');
        });
      }
    }
  }

  Future<void> _load() async {
    try {
      final url = await ref.read(assetsClientProvider).fileUrl(widget.asset.id);
      if (!mounted) return;
      setState(() => _url = url);
      if (!_canShow) return;
      final controller = WebViewController()
        ..setJavaScriptMode(JavaScriptMode.unrestricted)
        ..setBackgroundColor(AppColors.canvas)
        ..setNavigationDelegate(NavigationDelegate(
          onNavigationRequest: (r) => r.url.startsWith('about:') || r.url.startsWith('data:') ? NavigationDecision.navigate : NavigationDecision.prevent,
        ));
      await controller.loadHtmlString(modelViewerHtml(url, widget.asset.title, background: _css(AppColors.surface), text: _css(AppColors.textSecondary)));
      if (mounted) setState(() => _web = controller);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final meta = widget.asset.meta;
    final checks = meta['checks'] is Map ? Map<String, dynamic>.from(meta['checks'] as Map) : const <String, dynamic>{};
    final extents = meta['extents_m'] is List ? (meta['extents_m'] as List).whereType<num>().toList() : const <num>[];
    final needsHuman = meta['needs_human'] is List ? (meta['needs_human'] as List).map((e) => '$e').toList() : const <String>[];
    return Scaffold(
      appBar: AppBar(backgroundColor: Colors.transparent, title: Text(widget.asset.title, overflow: TextOverflow.ellipsis)),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
        children: [
          AspectRatio(
            aspectRatio: 1,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(16),
              child: ColoredBox(
                color: AppColors.surfaceRaised,
                child: _error != null
                    ? Center(child: Padding(padding: const EdgeInsets.all(16), child: Text("Couldn't open the model: $_error", textAlign: TextAlign.center)))
                    : _web != null
                        ? WebViewWidget(controller: _web!)
                        : _url != null && !_canShow
                            ? const Center(child: Text('Open the GLB file to view it on this device.', textAlign: TextAlign.center))
                            : const Center(child: CircularProgressIndicator()),
              ),
            ),
          ),
          const SizedBox(height: 12),
          ModelDownloads(
            glbUrl: _url,
            files: _files.files,
            canConvert: _files.canConvert,
            making: _making ?? (_files.converting ? '' : null),
            error: _convertError,
            onConvert: _convert,
            onOpen: (url) => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
          ),
          const SizedBox(height: 16),
          if (meta['category'] != null) _Fact('Category', '${meta['category']}'.replaceAll('_', ' ')),
          if (extents.length == 3) _Fact('Size (m)', extents.map((e) => e.toStringAsFixed(2)).join(' × ')),
          if (photoPrepSummary(meta) case final prep?) _Fact('Photo', prep),
          if (reviewSummary(meta) case final review?) _Fact('ARO review', review),
          if (checks['status'] != null) _Fact('ARO checks', '${checks['status']}${checks['overall'] != null ? ' (${checks['overall']}/100)' : ''}'),
          if (needsHuman.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text('Worth a look before you use it', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
            for (final n in needsHuman.take(6)) Padding(padding: const EdgeInsets.only(top: 4), child: Text('• $n', style: TextStyle(color: AppColors.textSecondary))),
          ],
          const SizedBox(height: 16),
          Text(modelLabel(meta), style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ],
      ),
    );
  }
}

/// The label a model carries: ARO 3D's (photo models) or ARO Code's (Cloud Blender builds).
String modelLabel(Map<String, dynamic> meta) =>
    meta['engine'] == 'cloud-blender' ? '${meta['label'] ?? 'Made with ARO Code (Blender)'}' : aro3dLabel;

/// What each format is for, for the buttons that make one.
const modelFormatUses = {
  'fbx': ('FBX', 'Unity, Unreal and games'),
  'obj': ('OBJ', 'other 3D apps'),
  'stl': ('STL', '3D printing'),
};

/// Download buttons for the GLB and every other format the model has, and buttons that make the missing ones.
class ModelDownloads extends StatelessWidget {
  final String? glbUrl;
  final List<ModelFile> files;
  final bool canConvert;
  /// The format being made ('' when a conversion started earlier is still running), or null.
  final String? making;
  final String? error;
  final void Function(String format) onConvert;
  final void Function(String url) onOpen;

  const ModelDownloads({
    super.key,
    required this.glbUrl,
    required this.files,
    required this.canConvert,
    required this.making,
    required this.error,
    required this.onConvert,
    required this.onOpen,
  });

  @override
  Widget build(BuildContext context) {
    final missing = modelFormatUses.keys.where((f) => !files.any((x) => x.format == f)).toList();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Wrap(spacing: 8, runSpacing: 8, children: [
        FilledButton.icon(
          onPressed: glbUrl == null ? null : () => onOpen(glbUrl!),
          icon: const Icon(Icons.download_rounded, size: 18),
          label: const Text('Download GLB'),
        ),
        for (final f in files)
          OutlinedButton.icon(
            onPressed: () => onOpen(f.url),
            icon: const Icon(Icons.download_rounded, size: 18),
            label: Text('Download ${f.label}'),
          ),
      ]),
      if (files.isNotEmpty) ...[
        const SizedBox(height: 6),
        for (final f in files) Text('${f.label}: ${f.use}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
      ],
      if (making != null) ...[
        const SizedBox(height: 10),
        const LinearProgressIndicator(),
        const SizedBox(height: 6),
        Text(making!.isEmpty ? 'Making the other formats…' : 'Making ${modelFormatUses[making]?.$1 ?? making}… this takes a few seconds.',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
      ] else if (missing.isNotEmpty && canConvert) ...[
        const SizedBox(height: 10),
        Text('Get it as', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        const SizedBox(height: 6),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final f in missing)
            ActionChip(
              avatar: const Icon(Icons.add_rounded, size: 16),
              label: Text('${modelFormatUses[f]!.$1} · ${modelFormatUses[f]!.$2}'),
              onPressed: () => onConvert(f),
            ),
        ]),
      ],
      if (error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(error!, style: TextStyle(color: AppColors.error, fontSize: 13))),
    ]);
  }
}

class _Fact extends StatelessWidget {
  final String label;
  final String value;
  const _Fact(this.label, this.value);

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Row(children: [
          SizedBox(width: 110, child: Text(label, style: TextStyle(color: AppColors.textMuted))),
          Expanded(child: Text(value, style: TextStyle(color: AppColors.textPrimary))),
        ]),
      );
}

/// How ARO prepared the photo, e.g. "Cleaned by ARO: 2 people and the background removed" (meta.photo_check).
String? photoPrepSummary(Map<String, dynamic> meta) {
  final p = meta['photo_check'];
  if (p is! Map) return null;
  final people = (p['people_removed'] as num?)?.toInt() ?? 0;
  final removed = [
    if (people > 0) people == 1 ? '1 person' : '$people people',
    if (p['background_removed'] == true) 'the background',
  ];
  return removed.isEmpty ? 'Used as taken (checked by ARO)' : 'Cleaned by ARO: ${removed.join(' and ')} removed';
}

/// ARO's look at the finished model next to the photo, e.g. "8/10, great" (meta.review).
String? reviewSummary(Map<String, dynamic> meta) {
  final r = meta['review'];
  if (r is! Map || r['score'] is! num) return null;
  final score = (r['score'] as num);
  final runs = (meta['runs'] as num?)?.toInt() ?? 1;
  return '${score == score.roundToDouble() ? score.toInt() : score}/10, ${r['verdict'] ?? 'checked'}${runs > 1 ? ' (made twice; the better one kept)' : ''}';
}
