import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/speech_choice.dart';
import '../../core/l10n/ui.dart';
import '../../core/services/live_voice.dart';
import '../../core/theme/app_theme.dart';

/// The voice that says the example. Tests put a silent one here.
final previewVoiceProvider = Provider.autoDispose<LiveVoice>((ref) {
  final voice = LiveVoice();
  ref.onDispose(voice.stop);
  return voice;
});

/// Somebody who speaks in Live Practice: whether it is a woman's or a man's voice is decided by who is on the screen.
typedef SpeechPartner = ({String name, bool female, String lang});

/// Language and voice, from ARO Live. For a [partner] in Live Practice only the accent.
Future<void> showSpeechChoice(BuildContext context, {SpeechPartner? partner}) => showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (_) => SafeArea(child: SingleChildScrollView(padding: const EdgeInsets.all(20), child: SpeechChoicePanel(title: true, partner: partner))),
    );

/// Which language ARO uses, who speaks, and with which accent.
class SpeechChoicePanel extends ConsumerStatefulWidget {
  final bool title;
  final SpeechPartner? partner;
  const SpeechChoicePanel({super.key, this.title = false, this.partner});

  @override
  ConsumerState<SpeechChoicePanel> createState() => _SpeechChoicePanelState();
}

class _SpeechChoicePanelState extends ConsumerState<SpeechChoicePanel> {
  List<Map<String, String>>? _voices;
  bool _speaking = false;
  PartnerVoice? _partnerVoice;

  @override
  void dispose() {
    _partnerVoice?.release();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    ref.read(previewVoiceProvider).voices().then((v) {
      if (mounted) setState(() => _voices = v);
    });
  }

  Future<void> _choose(SpeechChoice c) async {
    if (widget.partner == null) await ref.read(previewVoiceProvider).stop();
    await _partnerVoice?.stop();
    await ref.read(speechChoiceProvider.notifier).choose(c);
  }

  Future<void> _hear() async {
    final messenger = ScaffoldMessenger.maybeOf(context), p = widget.partner;
    final voice = p == null ? ref.read(previewVoiceProvider) : null, partner = p == null ? null : _partnerVoice ??= PartnerVoice();
    if (_speaking) return voice == null ? partner!.stop() : voice.stop();
    setState(() => _speaking = true);
    final pidgin = p == null ? ref.read(speechChoiceProvider).pidgin : p.lang == 'pcm';
    final said = p != null
        ? await partner!.speak(pidgin ? 'How far! I be ${p.name}. Oya, tell me about yourself.' : 'Good morning, I am ${p.name}. Please tell me about yourself.', lang: p.lang, female: p.female)
        : await voice!.say(pidgin ? 'How far! I be ARO. Wetin you want make we do today?' : 'Hello! I am ARO. What would you like to do today?', lang: pidgin ? 'pcm' : 'en');
    if (!mounted) return;
    setState(() => _speaking = false);
    if (!said) messenger?.showSnackBar(const SnackBar(content: Text('Your phone could not speak. Check the text-to-speech settings of your phone.')));
  }

  /// Said plainly when the phone can't do what was chosen.
  String? _limits(SpeechChoice c, List<Map<String, String>> voices) {
    final pidgin = widget.partner == null ? c.pidgin : widget.partner!.lang == 'pcm';
    final english = [for (final v in voices) if ((v['locale'] ?? '').toLowerCase().startsWith('en')) v];
    if (english.isEmpty) return null;
    final lang = pidgin ? 'pcm' : 'en', woman = widget.partner?.female ?? c.woman;
    final used = pickVoice(voices, lang, female: woman, accents: c.accentsFor(lang));
    if (used == null) return null;
    final country = accentNames[voiceCountry(used)], accent = accentNames[c.accent];
    return [
      if (!pidgin && accent != null && !c.accentsFor('en').contains(voiceCountry(used)))
        country == null ? 'Your phone has no ${tr(accent)} voice.' : 'Your phone has no ${tr(accent)} voice, so ARO speaks with one that is ${tr(country)}.',
      if (pidgin && voiceCountry(used) != 'NG' && country != null) 'Your phone has no Nigerian voice, so ARO speaks Pidgin with a voice that is ${tr(country)}.',
      if (woman != null && voiceIsFemale(used) != null && voiceIsFemale(used) != woman)
        woman ? 'Your phone has no woman’s voice with this accent, so ARO makes the voice higher.' : 'Your phone has no man’s voice with this accent, so ARO makes the voice lower.',
    ].map(tr).join(' ');
  }

  @override
  Widget build(BuildContext context) {
    final c = ref.watch(speechChoiceProvider);
    final voices = _voices ?? const [];
    final own = englishAccents(voices), accents = {'XF', 'XS', ...own, if (c.accent.isNotEmpty) c.accent};
    final limits = _limits(c, voices) ?? '';
    Widget heading(String text) => Padding(
          padding: const EdgeInsets.only(top: 14, bottom: 8),
          child: Text(text, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 14)),
        );
    Widget small(String text) => Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Text(text, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
        );
    return Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      if (widget.title) Text(widget.partner == null ? 'Language and voice' : 'Voice', style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w700)),
      if (widget.partner == null) ...[
      heading('Language'),
      SizedBox(
        width: double.infinity,
        child: SegmentedButton<bool>(
          key: const ValueKey('speech-language'),
          showSelectedIcon: false,
          segments: const [ButtonSegment(value: false, label: Text('Automatic')), ButtonSegment(value: true, label: PlainText('Naijá (Pidgin)'))],
          selected: {c.pidgin},
          onSelectionChanged: (s) => _choose(SpeechChoice(woman: c.woman, accent: c.accent, pidgin: s.first)),
        ),
      ),
      small(c.pidgin
          ? 'ARO answers, speaks and shows the app in Nigerian Pidgin. Letters, CVs and other documents stay in standard English unless you ask for Pidgin. This is new: tell us when a word is wrong.'
          : 'The app is in English, and ARO answers in the language you write or speak.'),
      heading('Who speaks'),
      SizedBox(
        width: double.infinity,
        child: SegmentedButton<int>(
          key: const ValueKey('speech-who'),
          showSelectedIcon: false,
          segments: const [ButtonSegment(value: 0, label: Text('Automatic')), ButtonSegment(value: 1, label: Text('Woman')), ButtonSegment(value: 2, label: Text('Man'))],
          selected: {c.woman == null ? 0 : c.woman! ? 1 : 2},
          onSelectionChanged: (s) => _choose(SpeechChoice(woman: s.first == 0 ? null : s.first == 1, accent: c.accent, pidgin: c.pidgin)),
        ),
      ),
      ],
      if (own.isNotEmpty) ...[
        heading('Accent in English'),
        Wrap(spacing: 8, runSpacing: 4, children: [
          for (final a in ['', ...accents])
            ChoiceChip(
              key: ValueKey('speech-accent-$a'),
              label: Text(a.isEmpty ? 'Automatic' : accentNames[a] ?? a),
              selected: c.accent == a,
              onSelected: (_) => _choose(SpeechChoice(woman: c.woman, accent: a, pidgin: c.pidgin)),
            ),
        ]),
        small('These are the voices on your phone. You can add more in your phone’s text-to-speech settings.'),
      ],
      if (limits.isNotEmpty) small(limits),
      const SizedBox(height: 12),
      OutlinedButton.icon(
        key: const ValueKey('speech-hear'),
        onPressed: _hear,
        icon: Icon(_speaking ? Icons.stop_rounded : Icons.volume_up_outlined, size: 18),
        label: Text(_speaking ? 'Stop' : 'Hear it'),
      ),
    ]);
  }
}
