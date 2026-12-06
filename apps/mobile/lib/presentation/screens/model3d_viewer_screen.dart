import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';

/// The label every ARO 3D model carries (docs/ARO_3D.md, licence duties).
const aro3dLabel = 'Made with ARO 3D · ARO 3D 1.0 is built on open models (TripoSG by VAST-AI)';

/// The page that shows a GLB: Google's <model-viewer> (Apache-2.0), pinned, from jsDelivr. Text is escaped.
/// [background] and [text] are CSS colours from the active theme.
String modelViewerHtml(String glbUrl, String title, {String background = '#101A12', String text = '#A5B5A5'}) {
  const esc = HtmlEscape(HtmlEscapeMode.attribute);
  return '''<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<script type="module" src="https://cdn.jsdelivr.net/npm/@google/model-viewer@3.5.0/dist/model-viewer.min.js"></script>
<style>html,body{margin:0;height:100%;background:${esc.convert(background)};color:${esc.convert(text)};font-family:sans-serif}
model-viewer{width:100%;height:100%;--poster-color:transparent}
#hint{position:fixed;bottom:8px;width:100%;text-align:center;font-size:12px;opacity:.7}</style></head>
<body><model-viewer src="${esc.convert(glbUrl)}" alt="${esc.convert(title)}" camera-controls auto-rotate auto-rotate-delay="1500"
 shadow-intensity="1" exposure="1.05" interaction-prompt="auto" touch-action="pan-y"></model-viewer>
<div id="hint">Drag to turn · pinch to zoom</div></body></html>''';
}

/// ARO 3D models in the app: turn, zoom, check what ARO measured, download the GLB.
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

  bool get _canShow => !Platform.environment.containsKey('FLUTTER_TEST') && (Platform.isAndroid || Platform.isIOS);

  @override
  void initState() {
    super.initState();
    _load();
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
          Wrap(spacing: 8, runSpacing: 8, children: [
            FilledButton.icon(
              onPressed: _url == null ? null : () => launchUrl(Uri.parse(_url!), mode: LaunchMode.externalApplication),
              icon: const Icon(Icons.download_rounded, size: 18),
              label: const Text('Download GLB'),
            ),
          ]),
          const SizedBox(height: 16),
          _Fact('Category', '${meta['category'] ?? 'other'}'.replaceAll('_', ' ')),
          if (extents.length == 3) _Fact('Size (m)', extents.map((e) => e.toStringAsFixed(2)).join(' × ')),
          if (checks['status'] != null) _Fact('ARO checks', '${checks['status']}${checks['overall'] != null ? ' (${checks['overall']}/100)' : ''}'),
          if (needsHuman.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text('Worth a look before you use it', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
            for (final n in needsHuman.take(6)) Padding(padding: const EdgeInsets.only(top: 4), child: Text('• $n', style: TextStyle(color: AppColors.textSecondary))),
          ],
          const SizedBox(height: 16),
          Text(aro3dLabel, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ],
      ),
    );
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
