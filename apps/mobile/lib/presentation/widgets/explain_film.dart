import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../core/di/providers.dart';
import '../../core/l10n/ui.dart';
import '../../core/network/assets_client.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../../domain/entities/aro_job.dart';
import 'plan_card.dart';
import 'terms_sheet.dart';
import 'video_widgets.dart' show videoShapes;

/// An item that plays: a step-by-step explanation, or a tested design with its film (docs/DESIGN_VISUALIZATION.md). The
/// website has the same: apps/web/src/components/ExplainFilm.tsx.
bool hasFilm(AroAsset a) => a.meta['film'] != null || a.meta['has_film'] == true;

/// Ready-made looks: what the button says, and what it asks for (supabase/functions/_shared/explain/look.ts).
const filmLooks = [
  ('Real board', 'make it look like a real board'),
  ('White paper', 'white paper style'),
  ('Blueprint', 'blueprint style'),
  ('Neon', 'neon style'),
  ('Space', 'space background'),
  ('Original', 'original look'),
];

/// Plays a film page. The page is closed: it can't load or send anything.
class FilmPlayer extends StatefulWidget {
  final String html;
  final ValueChanged<int>? onScene;
  const FilmPlayer({super.key, required this.html, this.onScene});

  @override
  State<FilmPlayer> createState() => FilmPlayerState();
}

class FilmPlayerState extends State<FilmPlayer> {
  /// Only one film plays at a time.
  static FilmPlayerState? _playing;
  WebViewController? _web;

  bool get _canShow => !Platform.environment.containsKey('FLUTTER_TEST') && (Platform.isAndroid || Platform.isIOS);

  @override
  void initState() {
    super.initState();
    if (!_canShow) return;
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(AppColors.canvas)
      ..setNavigationDelegate(NavigationDelegate(
        onNavigationRequest: (r) => r.url.startsWith('about:') || r.url.startsWith('data:') ? NavigationDecision.navigate : NavigationDecision.prevent,
      ))
      ..addJavaScriptChannel('AroFilm', onMessageReceived: (m) => _hear(m.message));
    _web!.loadHtmlString(widget.html);
  }

  @override
  void didUpdateWidget(FilmPlayer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.html != widget.html) _web?.loadHtmlString(widget.html);
  }

  @override
  void dispose() {
    if (_playing == this) _playing = null;
    super.dispose();
  }

  void _hear(String message) {
    if (!mounted) return;
    final Object? m;
    try {
      m = jsonDecode(message);
    } on FormatException {
      return;
    }
    if (m is! Map) return;
    if (m['playing'] == true && _playing != this) {
      _playing?._tell({'pause': true});
      _playing = this;
    }
    if (m['scene'] case final int scene) widget.onScene?.call(scene);
  }

  void _tell(Map<String, Object> what) => _web?.runJavaScript('window.aroDo && window.aroDo(${jsonEncode(what)})');

  void jumpTo(int scene) => _tell({'scene': scene});

  @override
  Widget build(BuildContext context) => SizedBox(
        height: MediaQuery.sizeOf(context).width >= 600 ? 540 : 440,
        child: _web == null
            ? ColoredBox(color: AppColors.surfaceRaised, child: Center(child: Icon(Icons.play_circle_outline_rounded, size: 48, color: AppColors.textMuted)))
            // Dragging sideways turns the drawing; up and down scrolls the screen.
            : WebViewWidget(controller: _web!, gestureRecognizers: const {Factory<HorizontalDragGestureRecognizer>(HorizontalDragGestureRecognizer.new)}),
      );
}

/// Loads the film of [asset]; a new version is a new film.
class FilmLoader extends ConsumerStatefulWidget {
  final AroAsset asset;
  final Widget Function(FilmPage page) builder;
  const FilmLoader({super.key, required this.asset, required this.builder});

  @override
  ConsumerState<FilmLoader> createState() => _FilmLoaderState();
}

class _FilmLoaderState extends ConsumerState<FilmLoader> {
  FilmPage? _page;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(FilmLoader oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.asset.id != widget.asset.id || oldWidget.asset.currentVersion != widget.asset.currentVersion) _load();
  }

  Future<void> _load() async {
    try {
      final a = widget.asset;
      // Just made: it starts by itself. Older ones wait, so a long chat stays quiet.
      final fresh = DateTime.now().difference(a.updatedAt) < const Duration(minutes: 2);
      final page = await ref.read(assetsClientProvider).filmPage(a.id, light: !AppColors.isDark, play: fresh);
      if (mounted) {
        setState(() {
          _page = page;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst(RegExp(r'^\w+(Exception|Error): '), ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_page case final page?) return widget.builder(page);
    if (_error != null) {
      return Padding(padding: const EdgeInsets.all(12), child: Text("Couldn't play it: $_error", style: TextStyle(color: AppColors.textMuted, fontSize: 13)));
    }
    return const SizedBox(height: 200, child: Center(child: CircularProgressIndicator()));
  }
}

/// The opened explanation: player, steps to jump to, one step changed, and a video of it.
class ExplainFilm extends ConsumerStatefulWidget {
  final AroAsset asset;
  final VoidCallback? onChanged;
  const ExplainFilm({super.key, required this.asset, this.onChanged});

  @override
  ConsumerState<ExplainFilm> createState() => _ExplainFilmState();
}

class _ExplainFilmState extends ConsumerState<ExplainFilm> {
  final _player = GlobalKey<FilmPlayerState>();
  final _change = TextEditingController();
  final _wish = TextEditingController();
  int _scene = 0;
  int? _editing;
  bool _busy = false;
  String? _planId;
  bool _planEnded = false;
  bool _planIsStep = false;
  bool _canFilm = false;

  @override
  void initState() {
    super.initState();
    ref.read(jobsClientProvider).engines().then((list) {
      if (mounted) setState(() => _canFilm = list.any((e) => e['id'] == 'explain.video'));
    }, onError: (_) {});
  }

  @override
  void dispose() {
    _change.dispose();
    _wish.dispose();
    super.dispose();
  }

  /// The whole film: its look, its words, its parts. A tested design keeps its own film and report: the changed film is a new item.
  Future<void> _changeAll(String words, {required bool mine}) =>
      _submit('explain.film', 'Change the film', {if (mine) 'target_asset_id': widget.asset.id else 'from_assets': [widget.asset.id], 'change': words});

  Future<void> _submit(String engine, String title, Map<String, dynamic> input) async {
    FocusScope.of(context).unfocus();
    setState(() => _busy = true);
    try {
      final plan = await runWithTerms(context, ref, () => ref.read(jobsClientProvider).submit(engine: engine, title: title, input: input, projectId: widget.asset.projectId));
      if (!mounted) return;
      setState(() {
        _planId = plan.id;
        _planEnded = false;
        _planIsStep = engine == 'explain.film' && input['target_asset_id'] != null;
        _editing = null;
        _change.clear();
        if (engine == 'explain.film') _wish.clear();
      });
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst(RegExp(r'^\w+(Exception|Error): '), ''))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _ended(AroPlan plan) {
    if (!mounted) return;
    final ok = plan.jobs.every((j) => j.state == JobState.completed);
    // The changed film is its own result; a video, or what went wrong, stays in sight.
    setState(() {
      _planEnded = true;
      if (_planIsStep && ok) _planId = null;
    });
    if (ok) widget.onChanged?.call();
  }

  @override
  Widget build(BuildContext context) => FilmLoader(asset: widget.asset, builder: _film);

  Widget _film(FilmPage page) {
    final working = _busy || (_planId != null && !_planEnded);
    final own = page.steps.every((s) => s.basis == 'concept');
    final mine = own || widget.asset.meta['film_made'] != null;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.border)),
        child: FilmPlayer(key: _player, html: page.html, onScene: (i) => setState(() => _scene = i)),
      ),
      const SizedBox(height: 6),
      for (final (i, s) in page.steps.indexed) ...[
        if (i > 0) Divider(height: 1, color: AppColors.border),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            child: Semantics(
              selected: _scene == i,
              child: InkWell(
                borderRadius: BorderRadius.circular(AppRadii.md),
                onTap: () => _player.currentState?.jumpTo(i),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 11, horizontal: 4),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Container(
                      width: 24,
                      height: 24,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(shape: BoxShape.circle, color: _scene == i ? AppColors.accent : AppColors.surfaceRaised),
                      child: Text('${i + 1}', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: _scene == i ? AppColors.onAccent : AppColors.textSecondary)),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        PlainText(s.title, style: TextStyle(color: AppColors.textPrimary, fontSize: 14.5, fontWeight: FontWeight.w600, height: 1.5)),
                        PlainText(s.say, style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.4)),
                      ]),
                    ),
                  ]),
                ),
              ),
            ),
          ),
          if (own)
            IconButton(
              key: ValueKey('change-step-$i'),
              tooltip: tr('Change this step'),
              onPressed: working ? null : () => setState(() {
                      _editing = _editing == i ? null : i;
                      _change.clear();
                    }),
              icon: Icon(Icons.edit_outlined, size: 19, color: AppColors.textSecondary),
            ),
        ]),
        if (_editing == i)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 12),
            child: Row(children: [
              Expanded(child: TextField(controller: _change, autofocus: true, maxLength: 1000, minLines: 1, maxLines: 4, onChanged: (_) => setState(() {}), decoration: InputDecoration(hintText: tr('What should be different?'), counterText: '', isDense: true))),
              const SizedBox(width: 8),
              FilledButton(
                onPressed: working || _change.text.trim().length < 3 ? null : () => _submit('explain.film', 'Change step ${i + 1}', {'target_asset_id': widget.asset.id, 'scene': i, 'change': _change.text.trim()}),
                child: const Text('Change'),
              ),
            ]),
          ),
      ],
      Divider(height: 20, color: AppColors.border),
      Text('Change the film', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
      const SizedBox(height: 8),
      Wrap(spacing: 8, runSpacing: 8, children: [
        for (final (name, words) in filmLooks) ActionChip(label: Text(name), onPressed: working ? null : () => _changeAll(words, mine: mine)),
      ]),
      const SizedBox(height: 8),
      Row(children: [
        Expanded(
          child: TextField(
            key: const ValueKey('change-film'),
            controller: _wish,
            maxLength: 1000,
            minLines: 1,
            maxLines: 4,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(hintText: tr(own ? 'Blue board, white background, slower, add a fuse…' : 'Blue board, white background, black chips, slower…'), counterText: '', isDense: true),
          ),
        ),
        const SizedBox(width: 8),
        FilledButton(onPressed: working || _wish.text.trim().length < 3 ? null : () => _changeAll(_wish.text.trim(), mine: mine), child: const Text('Change')),
      ]),
      if (_canFilm) ...[
        Divider(height: 20, color: AppColors.border),
        Text('Make a video', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final (aspect, name, icon) in videoShapes)
            OutlinedButton.icon(
              onPressed: working ? null : () => _submit('explain.video', 'Make the video', {'from_assets': [widget.asset.id], 'aspect': aspect}),
              icon: Icon(icon, size: 18),
              label: Text(name),
            ),
        ]),
      ],
      if (_planId != null) PlanCard(key: ValueKey(_planId), planId: _planId!, onEnded: _ended),
      const SizedBox(height: 14),
    ]);
  }
}
