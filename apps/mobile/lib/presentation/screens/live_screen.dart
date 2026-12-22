import 'dart:async';
import 'dart:math' as math;

import 'package:camera/camera.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/network/visual_client.dart';
import '../../core/services/live_talk.dart';
import '../../core/services/live_voice.dart';
import '../../core/services/voice_input_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/scene_watch.dart';
import '../../core/utils/text_direction.dart';
import '../widgets/speech_choice_sheet.dart';
import '../widgets/terms_sheet.dart';
import '../widgets/visual/camera_eye.dart';

final liveEarsProvider = Provider.autoDispose<VoiceInputService>((ref) => VoiceInputService());
final liveVoiceProvider = Provider.autoDispose<LiveVoice>((ref) => LiveVoice(call: true));

/// The fields of work of ARO Vision, as people call them.
const visualFields = {
  'electronics': 'Electronics', 'electrical': 'Electrical', 'mechanical': 'Mechanical', 'laboratory': 'Laboratory', 'education': 'Education',
  'research': 'Research', 'industrial': 'Industrial', 'medical_equipment': 'Medical equipment',
};

/// Opens ARO Live. When the talk moved into an ARO Vision project, that project opens afterwards, with everything said and seen.
Future<void> openLive(BuildContext context, {bool video = false}) async {
  final project = await Navigator.of(context, rootNavigator: true).push<String>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => LiveScreen(video: video)));
  if (project != null && context.mounted) context.push('/vision?id=$project');
}

/// A studio that takes over what was shown and said.
class LiveUse {
  final String studio, label, hint;
  const LiveUse({required this.studio, required this.label, required this.hint});
}

/// Opens ARO Live for a studio: the picture and the user's words, or null when they only closed it.
Future<({VisualPicture? picture, String words})?> openLiveFor(BuildContext context, LiveUse use) =>
    Navigator.of(context, rootNavigator: true).push<({VisualPicture? picture, String words})>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => LiveScreen(video: true, use: use)));

/// Talking with ARO: the microphone, the camera, and a way out. Always dark, like a call.
class LiveScreen extends ConsumerStatefulWidget {
  /// Goes on in this ARO Vision project.
  final String? projectId;

  /// The camera is on from the start.
  final bool video;

  /// The talk belongs to this studio, which takes the picture and the user's words over.
  final LiveUse? use;
  const LiveScreen({super.key, this.projectId, this.video = false, this.use});

  @override
  ConsumerState<LiveScreen> createState() => _LiveScreenState();
}

class _LiveScreenState extends ConsumerState<LiveScreen> with WidgetsBindingObserver {
  late final LiveTalk _talk;
  // A look costs about as much as a question, so not more often than this.
  final _eye = CameraEye(newWatch: () => SceneWatch(limit: 20, gap: const Duration(seconds: 12)));
  double _zoomFrom = 1;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _talk = LiveTalk(
      client: ref.read(visualClientProvider), ears: ref.read(liveEarsProvider), voice: ref.read(liveVoiceProvider), projectId: widget.projectId,
      run: (request) => runWithTerms(context, ref, request),
    )
      ..picture = _picture
      ..studio = widget.use?.studio
      ..addListener(_changed);
    _eye.addListener(_changed);
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (widget.video) await _camera();
      if (mounted) await _talk.listen();
      if (mounted) await _firstLook();
    });
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _eye
      ..removeListener(_changed)
      ..dispose();
    _talk
      ..removeListener(_changed)
      ..dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) _talk.rest();
  }

  Future<VisualPicture?> _picture() async {
    final jpeg = _eye.on ? await _eye.take() : null;
    return jpeg == null ? null : VisualPicture(jpeg, 'image/jpeg');
  }

  Future<void> _video() async {
    if (_eye.on) return _eye.off();
    await _camera();
    await _firstLook();
  }

  Future<void> _camera() async {
    await _eye.start();
    await _watch();
  }

  /// As in a call: the camera goes on, and ARO says what it sees without being asked.
  Future<void> _firstLook() async {
    if (!_eye.on) return;
    await Future<void>.delayed(const Duration(milliseconds: 700)); // the camera needs a moment to get the light right
    if (mounted && _eye.on) await _talk.look(first: true);
  }

  void _focus(Offset at) {
    final screen = MediaQuery.sizeOf(context), tall = _tall(context);
    // The picture fills the screen, so its edges are cut off.
    final w = math.max(screen.width, screen.height / tall), h = w * tall;
    _eye.focus(Offset(((at.dx + (w - screen.width) / 2) / w).clamp(0, 1), ((at.dy + (h - screen.height) / 2) / h).clamp(0, 1)));
  }

  Future<void> _voice() async {
    if (_talk.busy) await _talk.interrupt();
    _talk.rest();
    if (!mounted) return;
    await showSpeechChoice(context);
    if (mounted) await _talk.listen();
  }

  Future<void> _type() async {
    final text = await showModalBottomSheet<String>(context: context, isScrollControlled: true, backgroundColor: const Color(0xFF17171D), builder: (_) => const _TypeSheet());
    if (text == null || !mounted) return;
    if (_talk.busy) await _talk.interrupt();
    if (mounted) await _talk.ask(text);
  }

  Future<void> _watch() async {
    if (_eye.on) await _eye.watch(() => unawaited(_talk.look()), may: () => _talk.mayLook);
  }

  void _close() => widget.use != null ? Navigator.of(context).pop() : Navigator.of(context).pop(_talk.projectId);

  bool _using = false;
  Future<void> _use() async {
    setState(() => _using = true);
    final picture = await _picture();
    if (mounted) Navigator.of(context).pop((picture: picture, words: _talk.userWords));
  }

  @override
  Widget build(BuildContext context) {
    final video = _eye.on;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (did, _) { if (!did) _close(); },
      child: Theme(
        data: ThemeData.dark(useMaterial3: true).copyWith(textTheme: Theme.of(context).textTheme.apply(bodyColor: Colors.white, displayColor: Colors.white)),
        child: Scaffold(
          key: const ValueKey('live-screen'),
          backgroundColor: const Color(0xFF0B0B0F),
          body: Stack(fit: StackFit.expand, children: [
            if (video) ...[
              FittedBox(
                fit: BoxFit.cover,
                clipBehavior: Clip.hardEdge,
                child: SizedBox(width: 100, height: 100 * _tall(context), child: CameraPreview(_eye.controller!)),
              ),
              const DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0x99000000), Color(0x00000000), Color(0x00000000), Color(0xC7000000), Color(0xE6000000)], stops: [0, 0.18, 0.42, 0.58, 1]))),
            ],
            SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
                child: Column(children: [
                  _top(video),
                  Expanded(
                    child: video
                        ? GestureDetector(
                            key: const ValueKey('live-picture'),
                            behavior: HitTestBehavior.opaque,
                            onTapUp: (d) => _focus(d.globalPosition),
                            onScaleStart: (_) => _zoomFrom = _eye.zoom,
                            onScaleUpdate: (d) { if (d.pointerCount > 1) _eye.setZoom((_zoomFrom * d.scale).clamp(_eye.minZoom, _eye.maxZoom)); },
                          )
                        : Center(child: _Orb(state: _talk.state, onTap: _tap)),
                  ),
                  _words(video),
                  const SizedBox(height: 20),
                  _buttons(video),
                ]),
              ),
            ),
          ]),
        ),
      ),
    );
  }

  /// The camera's picture is wide; on an upright phone it is shown upright.
  double _tall(BuildContext context) {
    final r = _eye.controller!.value.aspectRatio;
    return MediaQuery.orientationOf(context) == Orientation.portrait ? r : 1 / r;
  }

  void _tap() => _talk.state == LiveState.quiet ? _talk.listen() : _talk.interrupt();

  Widget _top(bool video) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Expanded(child: Text('ARO Live', style: TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w700))),
          if (video) _small(const ValueKey('live-light'), _eye.torch ? Icons.flashlight_off_rounded : Icons.flashlight_on_rounded, _eye.torch ? 'Turn off the light' : 'Turn on the light', _eye.toggleTorch, on: _eye.torch),
          if (video && _eye.canSwitch) _small(const ValueKey('live-switch'), Icons.cameraswitch_rounded, 'Switch camera', () async { await _eye.switchSide(); await _watch(); }),
          _small(const ValueKey('live-voice'), Icons.record_voice_over_rounded, 'Language and voice', _voice),
          _small(const ValueKey('live-type'), Icons.keyboard_rounded, 'Type instead', _type),
        ]),
        if (_talk.projectId != null)
          ActionChip(
            key: const ValueKey('live-project'),
            backgroundColor: Colors.black.withValues(alpha: 0.55),
            side: BorderSide(color: AppColors.accent),
            avatar: const Icon(Icons.center_focus_strong_rounded, size: 18, color: Colors.white),
            label: Text(['ARO Vision', if (visualFields[_talk.category] case final field?) field, 'Open'].join(' · '), style: const TextStyle(color: Colors.white)),
            onPressed: _close,
          ),
      ]);

  Widget _small(Key key, IconData icon, String label, VoidCallback onTap, {bool on = false}) => Padding(
        padding: const EdgeInsets.only(left: 8),
        child: IconButton.filled(
          key: key,
          style: IconButton.styleFrom(backgroundColor: on ? Colors.white : Colors.black54, foregroundColor: on ? Colors.black : Colors.white),
          tooltip: tr(label),
          onPressed: onTap,
          icon: Icon(icon),
        ),
      );

  Widget _words(bool video) {
    final t = _talk;
    final (label, text) = switch (t.state) {
      // ARO's last words stay until the user answers.
      LiveState.listening => (t.heard.isNotEmpty ? 'You' : t.firstLook ? 'Looking' : 'Listening', t.heard.isNotEmpty ? t.heard : t.firstLook ? '' : t.answer),
      LiveState.thinking => (video ? 'Looking' : 'Thinking', t.answer.isNotEmpty ? t.answer : t.heard),
      LiveState.speaking => ('ARO', t.answer),
      LiveState.quiet => ('Microphone off', ''),
    };
    final notice = t.notice.isNotEmpty ? t.notice : _eye.error.isNotEmpty ? _eye.error.replaceFirst(', or upload a photo', '').replaceFirst(' Upload a photo instead.', '') : '';
    final hint = text.isNotEmpty || notice.isNotEmpty
        ? ''
        : video
            ? t.firstLook ? 'ARO is looking. You can already talk.' : widget.use != null ? widget.use!.hint : 'Just talk. ARO sees what your camera shows, and speaks when you show it something new.'
            : t.projectId != null
                ? 'Say what you measured, what you see, or ask for the next step.'
                : 'Talk about anything, or turn on the video and show ARO something.';
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.34, maxWidth: 560),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Semantics(
          liveRegion: true,
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            if (video) ...[GestureDetector(onTap: _tap, child: _Orb(state: t.state, small: true)), const SizedBox(width: 8)],
            Text(label, style: const TextStyle(color: Colors.white70, fontWeight: FontWeight.w600)),
          ]),
        ),
        const SizedBox(height: 8),
        if (text.isNotEmpty)
          Flexible(
            child: SingleChildScrollView(
              reverse: true,
              child: Text(text.replaceAll('**', ''), textAlign: TextAlign.center, textDirection: directionOf(text), style: TextStyle(color: t.state == LiveState.listening && t.heard.isEmpty ? Colors.white70 : Colors.white, fontSize: 19, height: 1.4)),
            ),
          ),
        if (hint.isNotEmpty) Text(hint, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70, fontSize: 15)),
        if (notice.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(notice, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFFFFD08A), fontSize: 14))),
        if (t.busy)
          TextButton(key: const ValueKey('live-stop'), onPressed: t.interrupt, child: Text(t.hearsYou ? 'Just talk, or tap to stop' : t.state == LiveState.speaking ? 'Tap to speak' : 'Stop', style: const TextStyle(color: Colors.white))),
      ]),
    );
  }

  Widget _buttons(bool video) => Column(children: [
        if (widget.use case final use?)
          Padding(
            padding: const EdgeInsets.only(bottom: 16),
            child: FilledButton.icon(key: const ValueKey('live-use'), onPressed: _using || (!video && _talk.userWords.isEmpty) ? null : _use, icon: const Icon(Icons.check_rounded), label: Text(use.label)),
          ),
        Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
          _round(const ValueKey('live-mic'), _talk.micOn ? Icons.mic_rounded : Icons.mic_off_rounded, _talk.micOn ? 'Turn off the microphone' : 'Turn on the microphone', _talk.micOn, _talk.toggleMic),
          _round(const ValueKey('live-video'), video ? Icons.videocam_rounded : Icons.videocam_off_rounded, video ? 'Turn off the video' : 'Turn on the video', video, _eye.starting ? null : _video),
          _round(const ValueKey('live-close'), Icons.close_rounded, 'End', false, _close, color: AppColors.error),
        ]),
        const SizedBox(height: 14),
        Text(
          video && _talk.projectId != null ? 'ARO gets still pictures, not the video. Those you talk about are saved in your ARO Vision project, and you can delete them there.' : video ? 'ARO gets still pictures, not the video. Nothing is recorded. Don’t show patient names, passwords or private papers.' : 'Your phone turns speech into text. ARO gets the text; no sound is recorded.',
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.white60, fontSize: 12),
        ),
      ]);

  Widget _round(Key key, IconData icon, String label, bool on, VoidCallback? onTap, {Color? color}) => Semantics(
        toggled: color == null ? on : null,
        child: IconButton.filled(
          key: key,
          tooltip: tr(label),
          onPressed: onTap,
          iconSize: 28,
          style: IconButton.styleFrom(
            fixedSize: const Size(64, 64),
            backgroundColor: color ?? (on ? Colors.white : const Color(0xFF2A2A33)),
            foregroundColor: color == null && on ? Colors.black : Colors.white,
            disabledBackgroundColor: const Color(0xFF2A2A33),
          ),
          icon: Icon(icon),
        ),
      );
}

/// For a loud place, or when talking isn't possible: write, and ARO still answers aloud.
class _TypeSheet extends StatefulWidget {
  const _TypeSheet();

  @override
  State<_TypeSheet> createState() => _TypeSheetState();
}

class _TypeSheetState extends State<_TypeSheet> {
  final _text = TextEditingController();

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _send() {
    final t = _text.text.trim();
    if (t.isNotEmpty) Navigator.of(context).pop(t);
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.viewInsetsOf(context).bottom),
        child: SafeArea(
          top: false,
          child: Row(children: [
            Expanded(
              child: TextField(
                key: const ValueKey('live-typed'),
                controller: _text,
                autofocus: true,
                minLines: 1,
                maxLines: 4,
                style: const TextStyle(color: Colors.white),
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => _send(),
                decoration: InputDecoration(hintText: 'Write to ARO', hintStyle: const TextStyle(color: Colors.white60), filled: true, fillColor: Colors.white.withValues(alpha: 0.12)),
              ),
            ),
            const SizedBox(width: 8),
            IconButton.filled(key: const ValueKey('live-typed-send'), tooltip: tr('Send'), onPressed: _send, icon: const Icon(Icons.send_rounded)),
          ]),
        ),
      );
}

/// What ARO is doing, at a glance: calm while it listens, turning while it thinks, moving while it speaks.
class _Orb extends StatefulWidget {
  final LiveState state;
  final bool small;
  final VoidCallback? onTap;
  const _Orb({required this.state, this.small = false, this.onTap});

  @override
  State<_Orb> createState() => _OrbState();
}

class _OrbState extends State<_Orb> with SingleTickerProviderStateMixin {
  late final _move = AnimationController(vsync: this, duration: const Duration(seconds: 3));

  void _run() {
    final still = MediaQuery.disableAnimationsOf(context) || widget.state == LiveState.quiet;
    still ? _move.stop() : (_move.isAnimating ? null : _move.repeat());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _run();
  }

  @override
  void didUpdateWidget(_Orb old) {
    super.didUpdateWidget(old);
    _run();
  }

  @override
  void dispose() {
    _move.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final size = widget.small ? 18.0 : math.min(220.0, MediaQuery.sizeOf(context).height * 0.26);
    final orb = AnimatedBuilder(animation: _move, builder: (_, __) => CustomPaint(size: Size.square(size), painter: _OrbPainter(widget.state, _move.value)));
    if (widget.onTap == null) return orb;
    return Semantics(
      button: true,
      label: switch (widget.state) { LiveState.quiet => 'Talk', LiveState.listening => 'Send now', _ => 'Stop and talk' },
      child: GestureDetector(key: const ValueKey('live-orb'), behavior: HitTestBehavior.opaque, onTap: widget.onTap, child: orb),
    );
  }
}

class _OrbPainter extends CustomPainter {
  final LiveState state;
  final double t;
  const _OrbPainter(this.state, this.t);

  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero), r = size.width / 2;
    final a = t * 2 * math.pi;
    final beat = switch (state) {
      LiveState.quiet => 0.0,
      LiveState.listening => 0.03 * math.sin(a),
      LiveState.thinking => 0.015 * math.sin(a * 2),
      LiveState.speaking => 0.06 * math.sin(a * 4) + 0.03 * math.sin(a * 7),
    };
    final colors = state == LiveState.quiet ? const [Color(0xFF4A4A55), Color(0xFF2A2A33)] : AppColors.brandGradient.colors;
    for (final (scale, alpha) in const [(1.0, 0.12), (0.86, 0.22)]) {
      canvas.drawCircle(c, r * (scale + beat).clamp(0, 1.1), Paint()..color = colors.first.withValues(alpha: alpha));
    }
    canvas.drawCircle(
      c,
      r * (0.7 + beat),
      Paint()..shader = SweepGradient(colors: [...colors, colors.first], transform: GradientRotation(state == LiveState.thinking ? a : a / 4)).createShader(Rect.fromCircle(center: c, radius: r)),
    );
  }

  @override
  bool shouldRepaint(_OrbPainter old) => old.t != t || old.state != state;
}
