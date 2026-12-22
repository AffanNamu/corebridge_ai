import 'dart:math' as math;

import 'package:camera/camera.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/ui.dart';
import '../../core/avatar/avatar_life.dart';
import '../../core/di/providers.dart';
import '../../core/services/live_voice.dart';
import '../../core/voice/own_voice.dart';
import '../../core/services/practice_talk.dart';
import '../../core/services/voice_input_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/text_direction.dart';
import '../../domain/entities/practice.dart';
import '../widgets/practice/avatar_view.dart';
import '../widgets/speech_choice_sheet.dart';
import '../widgets/terms_sheet.dart';
import '../widgets/visual/camera_eye.dart';

final practiceEarsProvider = Provider.autoDispose<VoiceInputService>((ref) => VoiceInputService());
final practiceVoiceProvider = Provider.autoDispose<PartnerVoice>((ref) => PartnerVoice(own: ref.read(ownVoiceProvider)));

String _clock(int s) => '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
const _warn = Color(0xFFFFD08A), _dark = Color(0xFF2A2A33), _panel = Color(0xFF17171E);

/// How a practice conversation was left: how long it was, and whether feedback is wanted.
typedef PracticeEnd = ({int seconds, bool feedback});

/// The conversation, like a video call. Always dark.
class PracticeMeetingScreen extends ConsumerStatefulWidget {
  final PracticeSession session;
  const PracticeMeetingScreen({super.key, required this.session});

  @override
  ConsumerState<PracticeMeetingScreen> createState() => _PracticeMeetingScreenState();
}

class _PracticeMeetingScreenState extends ConsumerState<PracticeMeetingScreen> with WidgetsBindingObserver {
  PracticeTalk? _talk;
  final _eye = CameraEye(side: CameraLensDirection.front);
  final _typed = TextEditingController();
  bool _captions = true, _words = false, _typing = false, _leaving = false;

  PracticePartner get _partner => partnerOf(widget.session.setup.partner);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _eye.addListener(_changed);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_talk != null) return;
    final talk = _talk = PracticeTalk(
      session: widget.session, client: ref.read(practiceClientProvider), ears: ref.read(practiceEarsProvider), voice: ref.read(practiceVoiceProvider),
      life: AvatarLife(style: widget.session.setup.style, calm: MediaQuery.disableAnimationsOf(context)), now: avatarNow, run: (request) => runWithTerms(context, ref, request),
    )..addListener(_changed);
    WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) talk.begin(); });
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
      ?..removeListener(_changed)
      ..dispose();
    _typed.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) _talk?.pause();
  }

  void _end(bool feedback) => Navigator.of(context).pop<PracticeEnd>((seconds: _talk!.seconds, feedback: feedback));

  void _leave() {
    _talk!.pause();
    setState(() => _leaving = true);
  }

  /// The accent, during the conversation: it is heard from the next sentence on.
  Future<void> _voice() async {
    final t = _talk!, open = t.state != TalkState.paused && t.state != TalkState.ended;
    if (open) t.pause();
    await showSpeechChoice(context, partner: (id: _partner.id, name: _partner.name, female: _partner.female, lang: widget.session.setup.language));
    if (mounted && open) await t.resume();
  }

  void _send() {
    if (!_talk!.mayType || _typed.text.trim().isEmpty) return;
    _talk!.type(_typed.text);
    _typed.clear();
  }

  @override
  Widget build(BuildContext context) {
    final t = _talk!, media = MediaQuery.of(context);
    final wide = media.size.width >= 900;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (did, _) { if (!did) _words && !wide ? setState(() => _words = false) : _leave(); },
      child: Theme(
        data: ThemeData.dark(useMaterial3: true).copyWith(textTheme: Theme.of(context).textTheme.apply(bodyColor: Colors.white, displayColor: Colors.white)),
        child: Scaffold(
          key: const ValueKey('practice-meeting'),
          backgroundColor: const Color(0xFF0B0B0F),
          body: SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(10, 6, 10, 10),
              child: Column(children: [
                _top(t),
                const SizedBox(height: 6),
                Expanded(
                  child: Row(children: [
                    Expanded(child: _words && !wide ? _transcript(t) : _stage(t)),
                    if (_words && wide) SizedBox(width: 380, child: Padding(padding: const EdgeInsets.only(left: 10), child: _transcript(t))),
                  ]),
                ),
                _status(t),
                if (_typing) _box(t),
                const SizedBox(height: 10),
                _buttons(t),
                if (media.viewInsets.bottom == 0 && media.size.height > 560)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(8, 10, 8, 0),
                    child: Text(
                      '${_partner.name} is made by AI, not a real person. Nothing is recorded: your phone turns speech into text, and your camera picture stays on this phone.',
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: Colors.white60, fontSize: 11.5),
                    ),
                  ),
              ]),
            ),
          ),
        ),
      ),
    );
  }

  Widget _top(PracticeTalk t) => Row(children: [
        const SizedBox(width: 6),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            PlainText(widget.session.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w700)),
            Text('${_clock(t.seconds)} of about ${_clock(widget.session.setup.minutes * 60)}${widget.session.setup.mode == 'spontaneous' ? ' · Surprise questions' : ''}', style: const TextStyle(color: Colors.white70, fontSize: 12)),
          ]),
        ),
        IconButton(key: const ValueKey('practice-voice'), tooltip: tr('Accent'), onPressed: t.state == TalkState.ended ? null : _voice, style: IconButton.styleFrom(foregroundColor: Colors.white), icon: const Icon(Icons.record_voice_over_outlined)),
        _toggle(const ValueKey('practice-captions'), 'Captions', _captions ? Icons.closed_caption_rounded : Icons.closed_caption_disabled_rounded, _captions, () => setState(() => _captions = !_captions)),
        _toggle(const ValueKey('practice-words'), 'Transcript', Icons.chat_outlined, _words, () => setState(() => _words = !_words)),
      ]);

  Widget _toggle(Key key, String label, IconData icon, bool on, VoidCallback onTap) => Semantics(
        toggled: on,
        child: IconButton(key: key, tooltip: tr(label), onPressed: onTap, style: IconButton.styleFrom(backgroundColor: on ? Colors.white24 : Colors.transparent, foregroundColor: Colors.white), icon: Icon(icon)),
      );

  Widget _stage(PracticeTalk t) {
    final asking = t.state == TalkState.ended || _leaving;
    return AnimatedContainer(
      duration: const Duration(milliseconds: 200),
      foregroundDecoration: BoxDecoration(borderRadius: BorderRadius.circular(24), border: Border.all(width: 2, color: t.state == TalkState.speaking ? AppColors.accent : Colors.transparent)),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(24),
        child: LayoutBuilder(builder: (context, box) {
          final self = _eye.controller, small = box.maxWidth < 600;
          final width = small ? 92.0 : 200.0, height = small ? 124.0 : 118.0;
          return Stack(fit: StackFit.expand, children: [
            Opacity(opacity: t.state == TalkState.paused ? 0.4 : 1, child: AvatarView(id: _partner.id, name: _partner.name, life: t.life)),
            Positioned(left: 12, top: 12, child: Row(children: [_tag(_partner.name, true), const SizedBox(width: 6), _tag('AI character', false)])),
            if (self != null)
              Positioned(
                right: 12, bottom: 12, width: width, height: height,
                child: ClipRRect(
                  key: const ValueKey('practice-self'),
                  borderRadius: BorderRadius.circular(14),
                  child: Stack(fit: StackFit.expand, children: [
                    FittedBox(fit: BoxFit.cover, clipBehavior: Clip.hardEdge, child: SizedBox(width: 100, height: 100 * _tall(self), child: CameraPreview(self))),
                    const Align(alignment: Alignment.bottomCenter, child: ColoredBox(color: Colors.black54, child: SizedBox(width: double.infinity, child: Text('Only for you', textAlign: TextAlign.center, style: TextStyle(color: Colors.white, fontSize: 11))))),
                  ]),
                ),
              ),
            if (_captions && !asking) _caption(t, self == null ? 12 : width + 24, box.maxHeight),
            if (t.state == TalkState.paused && !asking) Center(child: FilledButton(key: const ValueKey('practice-continue'), style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: Colors.black, padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 14)), onPressed: t.resume, child: const Text('Continue'))),
            if (asking) _farewell(t),
          ]);
        }),
      ),
    );
  }

  double _tall(CameraController c) {
    final r = c.value.aspectRatio;
    return MediaQuery.orientationOf(context) == Orientation.portrait ? r : 1 / r;
  }

  Widget _tag(String text, bool strong) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
        decoration: BoxDecoration(color: const Color(0xA6000000), borderRadius: BorderRadius.circular(20)),
        child: Text(text, style: TextStyle(color: Colors.white, fontSize: strong ? 14 : 12, fontWeight: strong ? FontWeight.w700 : FontWeight.w400)),
      );

  Widget _caption(PracticeTalk t, double right, double height) {
    final (who, text) = switch (t.state) {
      // The question stays until the user begins to answer.
      TalkState.listening || TalkState.speaking || TalkState.paused || TalkState.quiet => t.heard.isNotEmpty ? ('You', t.heard) : (_partner.name, t.caption),
      _ => ('', ''),
    };
    if (text.isEmpty) return const SizedBox.shrink();
    return Positioned(
      left: 12, right: right, bottom: 12,
      child: Align(
        alignment: Alignment.bottomLeft,
        child: Container(
          key: const ValueKey('practice-caption'),
          constraints: BoxConstraints(maxHeight: math.max(60, height * 0.38), maxWidth: 720),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
          decoration: BoxDecoration(color: const Color(0xB3000000), borderRadius: BorderRadius.circular(16)),
          child: SingleChildScrollView(
            reverse: true,
            child: Text.rich(
              TextSpan(children: [TextSpan(text: '$who  ', style: TextStyle(color: AppColors.accent, fontSize: 14, fontWeight: FontWeight.w700)), TextSpan(text: text)]),
              textDirection: directionOf(text),
              style: const TextStyle(color: Colors.white, fontSize: 17, height: 1.35),
            ),
          ),
        ),
      ),
    );
  }

  Widget _farewell(PracticeTalk t) {
    final over = t.state == TalkState.ended, said = t.lines.any((l) => l.user);
    return ColoredBox(
      color: Colors.black54,
      child: Center(
        child: SingleChildScrollView(
          child: Container(
            margin: const EdgeInsets.all(18),
            padding: const EdgeInsets.all(22),
            constraints: const BoxConstraints(maxWidth: 360),
            decoration: BoxDecoration(color: _panel, borderRadius: BorderRadius.circular(24)),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(over ? 'That was the conversation' : 'End the conversation?', textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 6),
              Text(said ? 'ARO can tell you what was strong and what to improve.' : 'You haven’t said anything yet.', textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
              const SizedBox(height: 18),
              if (said) FilledButton(key: const ValueKey('practice-feedback'), style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)), onPressed: () => _end(true), child: const Text('End and get feedback')),
              const SizedBox(height: 8),
              TextButton(key: const ValueKey('practice-leave'), style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48), backgroundColor: Colors.white10, foregroundColor: Colors.white), onPressed: () => _end(false), child: Text(said ? 'End without feedback' : 'Leave')),
              if (!over) TextButton(style: TextButton.styleFrom(foregroundColor: Colors.white), onPressed: () { setState(() => _leaving = false); t.resume(); }, child: const Text('Go on talking')),
            ]),
          ),
        ),
      ),
    );
  }

  Widget _transcript(PracticeTalk t) => Container(
        key: const ValueKey('practice-transcript'),
        decoration: BoxDecoration(color: _panel, borderRadius: BorderRadius.circular(24)),
        child: Align(alignment: Alignment.topCenter, child: ListView(reverse: true, shrinkWrap: true, padding: const EdgeInsets.all(18), children: [for (final l in t.lines.reversed) PracticeLine(line: l, partner: _partner.name, dark: true)])),
      );

  Widget _status(PracticeTalk t) {
    final label = switch (t.state) {
      TalkState.ready => 'Joining…',
      TalkState.listening => t.heard.isEmpty ? 'Listening to you' : 'You are speaking',
      TalkState.thinking => t.lines.isEmpty ? 'Joining…' : 'Thinking',
      TalkState.speaking => '${_partner.name} is speaking',
      TalkState.paused => 'Paused',
      TalkState.quiet => t.canRetry ? 'Not connected' : 'Microphone off',
      TalkState.ended => 'The conversation is over',
    };
    final dot = switch (t.state) { TalkState.listening || TalkState.speaking => AppColors.accent, TalkState.thinking => _warn, _ => Colors.white38 };
    Widget small(String text, VoidCallback onTap, {bool strong = false}) => Padding(
          padding: const EdgeInsets.only(left: 10),
          child: TextButton(style: TextButton.styleFrom(backgroundColor: strong ? Colors.white : Colors.white12, foregroundColor: strong ? Colors.black : Colors.white), onPressed: onTap, child: Text(text)),
        );
    final notes = [
      if (t.notice.isNotEmpty) t.notice else if (_eye.error.isNotEmpty) _eye.error.replaceFirst(', or upload a photo', '').replaceFirst(' Upload a photo instead.', ''),
      if (t.silent) 'This phone has no voice for this language, so read ${_partner.name}’s words.',
      if (t.mayMishear && !_typing) 'This phone may not understand spoken ${practiceLanguages[widget.session.setup.language] ?? 'words in this language'}. You can type your answers.',
    ];
    return Column(children: [
      SizedBox(
        height: 52,
        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Container(width: 10, height: 10, decoration: BoxDecoration(color: dot, shape: BoxShape.circle)),
          const SizedBox(width: 8),
          Flexible(child: Semantics(liveRegion: true, child: Text(label, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600)))),
          if (t.state == TalkState.speaking) small(t.hearsYou ? 'Just talk, or tap to stop' : 'Interrupt', t.interrupt),
          if (t.state == TalkState.thinking && t.lines.isNotEmpty && t.lines.last.user) small('I wasn’t finished', t.interrupt),
          if (t.state == TalkState.listening && t.heard.isNotEmpty) small('Done', t.finishAnswer),
          if (t.canRetry) small('Try again', t.retry, strong: true),
        ]),
      ),
      for (final n in notes) Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(n, textAlign: TextAlign.center, style: const TextStyle(color: _warn, fontSize: 13))),
    ]);
  }

  Widget _box(PracticeTalk t) => Row(children: [
        Expanded(
          child: TextField(
            key: const ValueKey('practice-type'),
            controller: _typed,
            minLines: 1,
            maxLines: 3,
            textInputAction: TextInputAction.send,
            onSubmitted: (_) => _send(),
            onChanged: (_) => setState(() {}),
            style: const TextStyle(color: Colors.white),
            decoration: InputDecoration(
              hintText: 'Type your answer',
              hintStyle: const TextStyle(color: Colors.white60),
              filled: true,
              fillColor: _dark,
              contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(26), borderSide: BorderSide.none),
            ),
          ),
        ),
        const SizedBox(width: 8),
        IconButton.filled(tooltip: tr('Send'), onPressed: t.mayType && _typed.text.trim().isNotEmpty ? _send : null, icon: const Icon(Icons.send_rounded)),
      ]);

  Widget _buttons(PracticeTalk t) {
    final over = t.state == TalkState.ended, paused = t.state == TalkState.paused;
    return LayoutBuilder(builder: (context, box) {
      final gap = box.maxWidth < 340 ? 2.0 : 4.0, size = math.min(58.0, (box.maxWidth - 12 * gap) / 6);
      Widget round(String key, IconData icon, String label, VoidCallback? onTap, {bool? on, Color? color}) => Padding(
            padding: EdgeInsets.symmetric(horizontal: gap),
            child: Semantics(
              toggled: on,
              child: IconButton.filled(
                key: ValueKey('practice-$key'),
                tooltip: tr(label),
                onPressed: onTap,
                padding: EdgeInsets.zero,
                style: IconButton.styleFrom(
                  fixedSize: Size.square(size), minimumSize: Size.square(size), tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  backgroundColor: color ?? (on == true ? Colors.white : _dark), foregroundColor: on == true ? Colors.black : Colors.white,
                  disabledBackgroundColor: _dark.withValues(alpha: 0.5), disabledForegroundColor: Colors.white30,
                ),
                icon: Icon(icon),
              ),
            ),
          );
      return Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        round('mic', t.mic ? Icons.mic_rounded : Icons.mic_off_rounded, t.mic ? 'Turn off the microphone' : 'Turn on the microphone', over || paused ? null : t.toggleMic, on: t.mic),
        round('camera', _eye.on ? Icons.videocam_rounded : Icons.videocam_off_rounded, _eye.on ? 'Turn off your camera' : 'See yourself', _eye.starting ? null : (_eye.on ? _eye.off : _eye.start), on: _eye.on),
        round('repeat', Icons.replay_rounded, 'Say it again', t.mayType && t.lines.any((l) => !l.user) ? t.repeat : null),
        round('keyboard', Icons.keyboard_rounded, 'Type instead', () => setState(() => _typing = !_typing), on: _typing),
        round('pause', paused ? Icons.play_arrow_rounded : Icons.pause_rounded, paused ? 'Continue' : 'Pause', over || _leaving ? null : (paused ? t.resume : t.pause)),
        round('end', Icons.call_end_rounded, 'End', over ? null : _leave, color: const Color(0xFFD92D20)),
      ]);
    });
  }
}

/// One thing that was said.
class PracticeLine extends StatelessWidget {
  final PracticeTurn line;
  final String partner;
  final bool dark;
  const PracticeLine({super.key, required this.line, required this.partner, this.dark = false});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text.rich(
          TextSpan(children: [
            TextSpan(text: '${line.user ? 'You' : partner}  ', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: line.user ? (dark ? Colors.white70 : AppColors.textSecondary) : (dark ? AppColors.accent : AppColors.accentText))),
            TextSpan(text: '${line.text}${line.cut ? ' …' : ''}'),
          ]),
          textDirection: directionOf(line.text),
          style: TextStyle(color: dark ? Colors.white : AppColors.textPrimary, fontSize: 15, height: 1.45),
        ),
      );
}
