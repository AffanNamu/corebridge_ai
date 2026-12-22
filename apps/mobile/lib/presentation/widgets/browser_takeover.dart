import 'dart:async';
import 'dart:io' show HttpException;
import 'dart:typed_data';


import '../../core/l10n/ui.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';

/// Sends the user's own input to the page they control and returns a fresh picture of it.
typedef BrowserInputFn = Future<BrowserFrame> Function(List<Map<String, dynamic>> actions);

/// The buttons under a running browser task: take control, hand back, pause, carry on and stop. Code on the server
/// keeps the lock: while the user has control or has paused, ARO does nothing on the page.
class BrowserControlBar extends StatelessWidget {
  /// 'aro', 'user' or 'paused'.
  final String owner;

  /// The browser can be used from the app (ARO Bridge 1.7.0 or newer, or ARO's cloud browser).
  final bool takeover;
  final bool busy;
  final void Function(String op) onControl;
  const BrowserControlBar({super.key, required this.owner, required this.takeover, this.busy = false, required this.onControl});

  @override
  Widget build(BuildContext context) {
    final take = FilledButton.icon(
      key: const ValueKey('browser-take'),
      onPressed: busy ? null : () => onControl('take'),
      icon: const Icon(Icons.touch_app_rounded, size: 18),
      label: const Text('Take control'),
    );
    final stop = TextButton.icon(
      key: const ValueKey('browser-stop'),
      onPressed: busy ? null : () => onControl('cancel'),
      icon: Icon(Icons.stop_circle_outlined, size: 18, color: AppColors.error),
      label: Text('Stop', style: TextStyle(color: AppColors.error)),
    );
    return Padding(
      key: const ValueKey('browser-control-bar'),
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      child: Wrap(spacing: 8, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
        if (owner == 'user')
          FilledButton.icon(
            key: const ValueKey('browser-give-back'),
            onPressed: busy ? null : () => onControl('give_back'),
            icon: const Icon(Icons.assistant_rounded, size: 18),
            label: const Text('Hand back to ARO'),
          )
        else if (owner == 'paused') ...[
          FilledButton.icon(
            key: const ValueKey('browser-carry-on'),
            onPressed: busy ? null : () => onControl('give_back'),
            icon: const Icon(Icons.play_arrow_rounded, size: 18),
            label: const Text('Carry on'),
          ),
          if (takeover) OutlinedButton.icon(
            key: const ValueKey('browser-take'),
            onPressed: busy ? null : () => onControl('take'),
            icon: const Icon(Icons.touch_app_rounded, size: 18),
            label: const Text('Take control'),
          ),
        ] else ...[
          if (takeover) take,
          OutlinedButton.icon(
            key: const ValueKey('browser-pause'),
            onPressed: busy ? null : () => onControl('pause'),
            icon: const Icon(Icons.pause_rounded, size: 18),
            label: const Text('Pause'),
          ),
        ],
        stop,
      ]),
    );
  }
}

/// The page while the user controls it: tap the picture to tap the page, pinch to zoom in on a phone, type into the
/// field that has the cursor, and use the key row. Each input comes back with a fresh picture; the picture also refreshes every few
/// seconds. Nothing typed here is kept: it goes to the page and the server forgets it.
class BrowserTakeoverPanel extends StatefulWidget {
  final BrowserInputFn onInput;

  /// How often the picture refreshes while nothing is being sent.
  final Duration refresh;
  const BrowserTakeoverPanel({super.key, required this.onInput, this.refresh = const Duration(seconds: 4)});

  @override
  State<BrowserTakeoverPanel> createState() => _BrowserTakeoverPanelState();
}

class _BrowserTakeoverPanelState extends State<BrowserTakeoverPanel> {
  final _text = TextEditingController();
  Timer? _timer;
  BrowserFrame? _frame;
  Size _size = const Size(1280, 720);
  String? _note;
  bool _sending = false;
  Offset? _tapAt;
  final _zoom = TransformationController();

  @override
  void initState() {
    super.initState();
    _send(const []);
  }

  @override
  void dispose() {
    _timer?.cancel();
    _text.dispose();
    _zoom.dispose();
    super.dispose();
  }

  void _later([Duration? after]) {
    _timer?.cancel();
    _timer = Timer(after ?? widget.refresh, () => _send(const []));
  }

  Future<void> _send(List<Map<String, dynamic>> actions) async {
    if (_sending) return;
    _timer?.cancel();
    setState(() => _sending = true);
    try {
      final f = await widget.onInput(actions);
      if (!mounted) return;
      setState(() {
        _frame = f;
        _size = jpegSize(Uint8List.fromList(f.bytes)) ?? _size;
        _note = null;
      });
      _later();
    } catch (e) {
      if (!mounted) return;
      final msg = e is HttpException ? e.message : e.toString().replaceFirst(RegExp(r'^\w+(Exception|Error): '), '');
      // ARO is finishing the step it was on when control was taken: try again shortly.
      final finishing = msg.contains('finishing its step');
      setState(() => _note = finishing ? 'ARO is finishing its step. The page opens for you in a moment…' : msg);
      _later(finishing ? const Duration(milliseconds: 1500) : null);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  void _tap(TapUpDetails d, Size box) {
    final x = d.localPosition.dx / box.width * _size.width;
    final y = d.localPosition.dy / box.height * _size.height;
    setState(() => _tapAt = d.localPosition);
    _send([{'type': 'tap', 'x': x.round(), 'y': y.round()}]);
  }

  void _typeText() {
    final t = _text.text;
    if (t.isEmpty) return;
    _text.clear();
    _send([{'type': 'text', 'text': t.length > 500 ? t.substring(0, 500) : t}]);
  }

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final f = _frame;
    return Column(
      key: const ValueKey('browser-takeover'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 10, 10, 0),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: AspectRatio(
              aspectRatio: _size.width / _size.height,
              child: LayoutBuilder(builder: (context, box) => Stack(fit: StackFit.expand, children: [
                InteractiveViewer(
                  transformationController: _zoom,
                  minScale: 1,
                  maxScale: 5,
                  child: GestureDetector(
                key: const ValueKey('browser-takeover-page'),
                behavior: HitTestBehavior.opaque,
                onTapUp: f == null ? null : (d) => _tap(d, box.biggest),
                child: Stack(fit: StackFit.expand, children: [
                  Container(color: dark ? const Color(0xFF0D1220) : const Color(0xFFEEF0FF)),
                  if (f != null) Image.memory(Uint8List.fromList(f.bytes), fit: BoxFit.fill, gaplessPlayback: true),
                  if (f == null)
                    Center(child: Text(_note ?? 'Opening the page for you…', textAlign: TextAlign.center,
                        style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
                  if (_tapAt != null && _sending)
                    Positioned(
                      left: _tapAt!.dx - 14,
                      top: _tapAt!.dy - 14,
                      child: IgnorePointer(
                        child: Container(width: 28, height: 28, decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: AppColors.accent.withValues(alpha: 0.25),
                          border: Border.all(color: AppColors.accent, width: 2),
                        )),
                      ),
                    ),
                ]),
                  ),
                ),
                  Positioned(
                    right: 8,
                    bottom: 8,
                    child: IgnorePointer(child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                      decoration: BoxDecoration(
                        color: (dark ? Colors.black : Colors.white).withValues(alpha: 0.7),
                        borderRadius: BorderRadius.circular(AppRadii.pill),
                      ),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.touch_app_rounded, size: 13, color: AppColors.accentText),
                        const SizedBox(width: 5),
                        Text(_sending ? 'Sending…' : 'Tap the page · pinch to zoom',
                            style: TextStyle(color: AppColors.textPrimary, fontSize: 11, fontWeight: FontWeight.w600)),
                      ]),
                    )),
                  ),
              ])),
            ),
          ),
        ),
        if (_note != null && f != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 8, 14, 0),
            child: Text(_note!, key: const ValueKey('browser-takeover-note'), style: TextStyle(color: AppColors.warning, fontSize: 12.5)),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
          child: Row(children: [
            Expanded(
              child: TextField(
                key: const ValueKey('browser-takeover-text'),
                controller: _text,
                enabled: f != null,
                autocorrect: false,
                enableSuggestions: false,
                maxLength: 500,
                decoration: const InputDecoration(isDense: true, counterText: '', hintText: 'Type into the tapped field'),
                onSubmitted: (_) => _typeText(),
              ),
            ),
            const SizedBox(width: 8),
            IconButton.filled(
              key: const ValueKey('browser-takeover-send'),
              onPressed: f == null || _sending ? null : _typeText,
              icon: const Icon(Icons.keyboard_return_rounded, size: 18),
              tooltip: tr('Type it'),
            ),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(children: [
              for (final (id, label, icon, action) in <(String, String, IconData?, Map<String, dynamic>)>[
                ('tab', 'Tab', Icons.keyboard_tab_rounded, {'type': 'key', 'key': 'Tab'}),
                ('enter', 'Enter', Icons.keyboard_return_rounded, {'type': 'key', 'key': 'Enter'}),
                ('backspace', 'Delete', Icons.backspace_outlined, {'type': 'key', 'key': 'Backspace'}),
                ('space', 'Space', Icons.space_bar_rounded, {'type': 'key', 'key': 'Space'}),
                ('up', 'Up', Icons.arrow_upward_rounded, {'type': 'scroll', 'dy': -400}),
                ('down', 'Down', Icons.arrow_downward_rounded, {'type': 'scroll', 'dy': 400}),
                ('back', 'Back', Icons.arrow_back_rounded, {'type': 'back'}),
                ('esc', 'Esc', null, {'type': 'key', 'key': 'Escape'}),
              ])
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ActionChip(
                    key: ValueKey('browser-key-$id'),
                    visualDensity: VisualDensity.compact,
                    avatar: icon == null ? null : Icon(icon, size: 16),
                    label: Text(label, style: const TextStyle(fontSize: 12.5)),
                    tooltip: id == 'up' || id == 'down' ? tr('Scroll ${label.toLowerCase()}') : null,
                    onPressed: f == null || _sending ? null : () => _send([action]),
                  ),
                ),
            ]),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 6, 14, 2),
          child: Text('You have control. ARO waits and does nothing on the page. What you type goes to the page and is not saved.',
              style: TextStyle(color: AppColors.textMuted, fontSize: 11.5, height: 1.3)),
        ),
      ],
    );
  }
}

/// A JPEG's width and height, read from its header (start-of-frame marker). Null when it isn't a JPEG.
Size? jpegSize(Uint8List b) {
  if (b.length < 4 || b[0] != 0xFF || b[1] != 0xD8) return null;
  var i = 2;
  while (i + 9 < b.length) {
    if (b[i] != 0xFF) return null;
    final marker = b[i + 1];
    final len = (b[i + 2] << 8) | b[i + 3];
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC) {
      final h = (b[i + 5] << 8) | b[i + 6];
      final w = (b[i + 7] << 8) | b[i + 8];
      return w > 0 && h > 0 ? Size(w.toDouble(), h.toDouble()) : null;
    }
    i += 2 + len;
  }
  return null;
}
