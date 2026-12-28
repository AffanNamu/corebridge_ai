import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../core/video_studio/video_studio_server.dart';
import '../../domain/entities/aro_asset.dart';
import '../widgets/asset_widgets.dart';
import '../widgets/shell_menu_button.dart';
import 'ask_aro_screen.dart';

/// Video Studio editor (docs/ARO_PLATFORM_PLAN.md step 4.3): the LYRICS Studio
/// editor running on this phone. Editing and export happen on the device (no
/// upload, no cost); imports come from the phone or the ARO Library, and an
/// exported video can be saved to the Library, to the phone, or both.
class VideoStudioScreen extends ConsumerStatefulWidget {
  /// Set when lyrics were handed over from the Library (they are on the clipboard).
  final String? lyricsTitle;
  const VideoStudioScreen({super.key, this.lyricsTitle});

  @override
  ConsumerState<VideoStudioScreen> createState() => _VideoStudioScreenState();
}

class _VideoStudioScreenState extends ConsumerState<VideoStudioScreen> {
  late final VideoStudioServer _server;
  late bool _showLyricsHint = widget.lyricsTitle != null;
  WebViewController? _web;
  String? _error;

  /// The editor shows only once it has drawn, behind ARO's own loading screen, so it never looks like a web page loading.
  bool _ready = false;

  /// The theme the editor was last given ('dark' / 'light'); it follows the app's theme while open.
  String? _theme;
  final _exportsDir = Directory('${Directory.systemTemp.path}/aro_video_studio');

  @override
  void initState() {
    super.initState();
    _server = VideoStudioServer(loadAsset: rootBundle.load, saveDir: _exportsDir, onSaved: _onSaved);
    _start();
  }

  @override
  void dispose() {
    _server.stop();
    _cleanUp();
    super.dispose();
  }

  /// Exported and imported copies are temporary: they go when the editor closes.
  Future<void> _cleanUp() async {
    try {
      if (await _exportsDir.exists()) await _exportsDir.delete(recursive: true);
    } catch (_) {
      // The phone clears its cache folder by itself anyway.
    }
  }

  String get _appTheme => AppColors.canvas.computeLuminance() > 0.5 ? 'light' : 'dark';

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    Theme.of(context); // rebuilt (and told here) when the app switches theme
    final theme = _appTheme;
    if (_web != null && _theme != null && theme != _theme) {
      _theme = theme;
      _web!.setBackgroundColor(AppColors.canvas);
      _web!.runJavaScript("window.AroStudio && AroStudio.setTheme('$theme')");
    }
  }

  Future<void> _start() async {
    try {
      final base = await _server.start();
      _theme = _appTheme;
      final url = base.replace(queryParameters: {'theme': _theme!, 'host': 'app'});
      final controller = WebViewController()
        ..setJavaScriptMode(JavaScriptMode.unrestricted)
        ..setBackgroundColor(AppColors.canvas)
        ..enableZoom(false)
        ..setNavigationDelegate(NavigationDelegate(
          onPageFinished: (_) async {
            // One frame for the editor to draw its first screen, then fade it in.
            await Future<void>.delayed(const Duration(milliseconds: 120));
            if (mounted) setState(() => _ready = true);
          },
          onNavigationRequest: (request) {
            final uri = Uri.tryParse(request.url);
            if (uri != null && uri.host == '127.0.0.1') return NavigationDecision.navigate;
            // Links out of the editor open in the phone's browser.
            if (uri != null && (uri.scheme == 'https' || uri.scheme == 'http')) launchUrl(uri, mode: LaunchMode.externalApplication);
            return NavigationDecision.prevent;
          },
        ));
      final platform = controller.platform;
      if (platform is AndroidWebViewController) {
        await platform.setMediaPlaybackRequiresUserGesture(false);
        await platform.setOnShowFileSelector(_pickFiles);
      }
      await controller.loadRequest(url);
      if (mounted) setState(() => _web = controller);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  // ---------------------------------------------------------------- imports

  Future<List<String>> _pickFiles(FileSelectorParams params) async {
    final multiple = params.mode == FileSelectorMode.openMultiple;
    final source = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      builder: (c) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const ListTile(title: Text('Add to your video', style: TextStyle(fontWeight: FontWeight.w700))),
            ListTile(leading: const Icon(Icons.phone_android_rounded), title: const Text('From this phone'), onTap: () => Navigator.pop(c, 'device')),
            ListTile(
              leading: const Icon(Icons.photo_library_rounded),
              title: const Text('From your ARO Library'),
              subtitle: const Text('Images, audio and videos you saved'),
              onTap: () => Navigator.pop(c, 'library'),
            ),
          ],
        ),
      ),
    );
    if (source == 'device') {
      final picked = await FilePicker.platform.pickFiles(allowMultiple: multiple);
      return [for (final f in picked?.files ?? const <PlatformFile>[]) if (f.path != null) Uri.file(f.path!).toString()];
    }
    if (source == 'library') {
      final file = await _pickFromLibrary();
      return file == null ? const [] : [Uri.file(file.path).toString()];
    }
    return const [];
  }

  static const _extensions = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
    'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  };

  Future<File?> _pickFromLibrary() async {
    final client = ref.read(assetsClientProvider);
    List<AroAsset> media;
    try {
      final lists = await Future.wait([AssetKind.video, AssetKind.audio, AssetKind.image].map((k) => client.listAssets(kind: k, limit: 100)));
      media = lists.expand((l) => l).where((a) => a.hasFile).toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    } catch (e) {
      _snack("Couldn't load your Library: $e");
      return null;
    }
    if (!mounted) return null;
    final chosen = await showModalBottomSheet<AroAsset>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surfaceRaised,
      builder: (c) => SafeArea(
        child: SizedBox(
          height: MediaQuery.of(c).size.height * 0.6,
          child: media.isEmpty
              ? const Center(child: Padding(padding: EdgeInsets.all(32), child: Text('No images, audio or videos in your Library yet.', textAlign: TextAlign.center)))
              : ListView(
                  children: [
                    for (final a in media)
                      ListTile(leading: Icon(assetIcon(a.kind)), title: PlainText(a.title), subtitle: Text(assetSubtitle(a)), onTap: () => Navigator.pop(c, a)),
                  ],
                ),
        ),
      ),
    );
    if (chosen == null) return null;
    try {
      final url = await client.fileUrl(chosen.id);
      final http = HttpClient();
      try {
        final res = await (await http.getUrl(Uri.parse(url))).close();
        if (res.statusCode != 200) throw HttpException('download failed (${res.statusCode})');
        await _exportsDir.create(recursive: true);
        final ext = _extensions[chosen.mime];
        final base = chosen.title.replaceAll(RegExp(r'[^\w .()\-]+'), '_');
        final name = ext == null || base.toLowerCase().endsWith('.$ext') ? base : '$base.$ext';
        final file = File('${_exportsDir.path}/import-${DateTime.now().millisecondsSinceEpoch}-$name');
        await res.pipe(file.openWrite());
        return file;
      } finally {
        http.close(force: true);
      }
    } catch (e) {
      _snack("Couldn't get that file: $e");
      return null;
    }
  }

  // ---------------------------------------------------------------- exports

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  void _onSaved(File file, String name, String mime) {
    if (!mounted) return;
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      isDismissible: true,
      builder: (_) => _ExportSheet(file: file, name: name),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), 
        title: const Text('Video Studio'),
        actions: [
          const AskAroButton(place: 'video'),
          TextButton.icon(
            key: const ValueKey('open-shorts'),
            onPressed: () => GoRouter.of(context).push('/video-studio/shorts'),
            icon: const Icon(Icons.content_cut_rounded, size: 18),
            label: const Text('Make shorts'),
          ),
          IconButton(
            tooltip: tr('About the editor'),
            icon: const Icon(Icons.info_outline_rounded),
            onPressed: () => showDialog(
              context: context,
              builder: (c) => AlertDialog(
                title: const Text('Video Studio editor'),
                content: const Text(
                  'Edit clips, photos and music, add synced lyrics and animated templates, and export an MP4. '
                  'Everything runs on this phone: nothing is uploaded unless you choose "Save to Library".\n\n'
                  'Making video from a prompt is not available yet.',
                ),
                actions: [TextButton(onPressed: () => Navigator.pop(c), child: const Text('OK'))],
              ),
            ),
          ),
        ],
      ),
      body: Column(
        children: [
          if (_showLyricsHint)
            MaterialBanner(
              backgroundColor: AppColors.surfaceRaised,
              leading: Icon(Icons.lyrics_rounded, color: AppColors.accentText),
              content: Text(
                'The lyrics of "${widget.lyricsTitle}" are copied. In the editor: open or create a project, '
                'add your song, then open Lyrics and paste them.',
              ),
              actions: [TextButton(onPressed: () => setState(() => _showLyricsHint = false), child: const Text('Got it'))],
            ),
          Expanded(
            child: _error != null
                ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)))
                : Stack(children: [
                    if (_web != null)
                      AnimatedOpacity(opacity: _ready ? 1 : 0, duration: const Duration(milliseconds: 180), child: WebViewWidget(controller: _web!)),
                    if (!_ready) const Positioned.fill(child: _OpeningStudio()),
                  ]),
          ),
        ],
      ),
    );
  }
}

/// ARO's own screen while the editor starts (instead of a web page loading).
class _OpeningStudio extends StatelessWidget {
  const _OpeningStudio();

  @override
  Widget build(BuildContext context) => ColoredBox(
        color: AppColors.canvas,
        child: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(Icons.movie_creation_outlined, size: 40, color: AppColors.accentText),
            const SizedBox(height: 14),
            SizedBox(width: 120, child: LinearProgressIndicator(minHeight: 3, borderRadius: BorderRadius.circular(2))),
          ]),
        ),
      );
}

/// What to do with an exported video: Library, phone, or both.
class _ExportSheet extends ConsumerStatefulWidget {
  final File file;
  final String name;
  const _ExportSheet({required this.file, required this.name});

  @override
  ConsumerState<_ExportSheet> createState() => _ExportSheetState();
}

class _ExportSheetState extends ConsumerState<_ExportSheet> {
  bool _busy = false;
  final _done = <String>{};
  static const _maxLibraryBytes = 50 * 1024 * 1024;

  Future<void> _run(String key, Future<String?> Function() step) async {
    setState(() => _busy = true);
    try {
      final message = await step();
      if (message != null) {
        _done.add(key);
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
      }
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Failed: ${e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '')}')));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final size = widget.file.lengthSync();
    final tooBig = size > _maxLibraryBytes;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Your video is ready', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text('${widget.name} · ${AroAsset.formatBytes(size)}', style: TextStyle(color: AppColors.textMuted)),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _busy || tooBig || _done.contains('library')
                  ? null
                  : () => _run('library', () async {
                        await ref.read(assetsClientProvider).uploadFile(fileName: widget.name, bytes: await widget.file.readAsBytes());
                        return 'Saved to your Library.';
                      }),
              icon: Icon(_done.contains('library') ? Icons.check_rounded : Icons.cloud_upload_rounded),
              label: Text(_done.contains('library') ? 'Saved to Library' : 'Save to Library'),
            ),
            if (tooBig)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text('Library files can be up to 50 MB. Export at a lower resolution, or save it to the phone.',
                    style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: _busy || _done.contains('phone')
                  ? null
                  : () => _run('phone', () async {
                        final path = await FilePicker.platform.saveFile(fileName: widget.name, bytes: await widget.file.readAsBytes());
                        return path == null ? null : 'Saved to your phone.';
                      }),
              icon: Icon(_done.contains('phone') ? Icons.check_rounded : Icons.save_alt_rounded),
              label: Text(_done.contains('phone') ? 'Saved to phone' : 'Save to phone'),
            ),
            if (_busy) const Padding(padding: EdgeInsets.only(top: 12), child: LinearProgressIndicator()),
          ],
        ),
      ),
    );
  }
}
