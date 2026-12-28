import 'dart:convert';


import '../../core/l10n/ui.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/agent_session.dart';

/// One screenshot from a browser check: the page, desktop or phone, and a link to the image.
class AgentScreenshot {
  final String path;
  final String view;
  final String url;

  /// The commit it shows (a background build's picture), or null.
  final String? commit;
  const AgentScreenshot({required this.path, required this.view, required this.url, this.commit});

  String get label => '${view == 'phone' ? 'Phone' : 'Desktop'} · $path${commit == null || commit!.length < 7 ? '' : ' · ${commit!.substring(0, 7)}'}';

  static List<AgentScreenshot> listFrom(String? json) {
    if (json == null || json.isEmpty) return const [];
    try {
      return fromList(jsonDecode(json));
    } catch (_) {
      return const [];
    }
  }

  static List<AgentScreenshot> fromList(Object? items) => [
        if (items is List)
          for (final m in items.whereType<Map>())
            if ('${m['url'] ?? ''}'.startsWith('https://'))
              AgentScreenshot(path: '${m['path'] ?? '/'}', view: '${m['view'] ?? 'desktop'}', url: '${m['url']}', commit: m['commit'] as String?),
      ];
}

/// The screenshots ARO took while checking pages in a browser: a row of thumbnails; tap to see one full screen.
class ScreenshotStrip extends StatelessWidget {
  final List<AgentScreenshot> shots;
  final String title;
  ScreenshotStrip({super.key, required AgentTimelineItem item})
      : shots = AgentScreenshot.listFrom(item.detail),
        title = item.text;
  const ScreenshotStrip.of(this.shots, {super.key, required this.title});

  @override
  Widget build(BuildContext context) {
    if (shots.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(Icons.photo_library_outlined, size: 16, color: AppColors.accentText),
            const SizedBox(width: 8),
            Expanded(child: Text(title, style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
          ]),
          const SizedBox(height: 6),
          SizedBox(
            height: 150,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: shots.length,
              separatorBuilder: (_, __) => const SizedBox(width: 8),
              itemBuilder: (context, i) {
                final s = shots[i];
                return InkWell(
                  key: Key('screenshot-$i'),
                  borderRadius: BorderRadius.circular(AppRadii.sm),
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(fullscreenDialog: true, builder: (_) => ScreenshotViewer(shots: shots, initial: i))),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Container(
                      width: s.view == 'phone' ? 62 : 200,
                      height: 125,
                      decoration: BoxDecoration(borderRadius: BorderRadius.circular(AppRadii.sm), border: Border.all(color: AppColors.border)),
                      clipBehavior: Clip.antiAlias,
                      child: Image.network(
                        s.url,
                        fit: BoxFit.cover,
                        alignment: Alignment.topCenter,
                        errorBuilder: (_, __, ___) => const _Expired(compact: true),
                        loadingBuilder: (_, child, progress) => progress == null ? child : const Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))),
                      ),
                    ),
                    const SizedBox(height: 3),
                    SizedBox(
                      width: s.view == 'phone' ? 62 : 200,
                      child: Text(s.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
                    ),
                  ]),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

/// Full-screen screenshots: swipe between them, pinch to zoom.
class ScreenshotViewer extends StatefulWidget {
  final List<AgentScreenshot> shots;
  final int initial;
  const ScreenshotViewer({super.key, required this.shots, this.initial = 0});

  @override
  State<ScreenshotViewer> createState() => _ScreenshotViewerState();
}

class _ScreenshotViewerState extends State<ScreenshotViewer> {
  late final _pages = PageController(initialPage: widget.initial);
  late int _index = widget.initial;

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        title: Text(widget.shots[_index].label),
        actions: [Center(child: Padding(padding: const EdgeInsets.only(right: 16), child: Text('${_index + 1} / ${widget.shots.length}')))],
      ),
      body: PageView.builder(
        controller: _pages,
        itemCount: widget.shots.length,
        onPageChanged: (i) => setState(() => _index = i),
        itemBuilder: (_, i) => InteractiveViewer(
          maxScale: 5,
          child: Center(
            child: Image.network(widget.shots[i].url, fit: BoxFit.contain, errorBuilder: (_, __, ___) => const _Expired(compact: false)),
          ),
        ),
      ),
    );
  }
}

class _Expired extends StatelessWidget {
  final bool compact;
  const _Expired({required this.compact});

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(8),
          child: Text(
            compact ? 'Expired' : 'This screenshot is no longer available (screenshots are kept for 7 days).',
            textAlign: TextAlign.center,
            style: TextStyle(color: AppColors.textMuted, fontSize: 12),
          ),
        ),
      );
}
