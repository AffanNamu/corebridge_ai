import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/speech_choice.dart';
import '../../core/l10n/ui.dart';
import '../../core/services/live_voice.dart';
import '../../core/theme/app_theme.dart';
import '../../core/voice/own_voice.dart';

/// The voice that says the example. Tests put a silent one here.
final previewVoiceProvider = Provider.autoDispose<LiveVoice>((ref) {
  final voice = LiveVoice();
  ref.onDispose(voice.stop);
  return voice;
});

/// Somebody who speaks in Live Practice: whether it is a woman's or a man's voice is decided by who is on the screen.
typedef SpeechPartner = ({String id, String name, bool female, String lang});

/// Language and voice, from ARO Live. For a [partner] in Live Practice only the accent.
Future<void> showSpeechChoice(BuildContext context, {SpeechPartner? partner}) => showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (_) => SafeArea(child: SingleChildScrollView(padding: const EdgeInsets.all(20), child: SpeechChoicePanel(title: true, partner: partner))),
    );

/// The same greeting in every language ARO can be set to.
const _hello = {
  'en': 'Hello! I am ARO. What would you like to do today?',
  'pcm': 'How far! I be ARO. Wetin you want make we do today?',
  'fr': 'Bonjour ! Je suis ARO. Que voulez-vous faire aujourd’hui ?',
  'es': '¡Hola! Soy ARO. ¿Qué quieres hacer hoy?',
  'pt': 'Olá! Eu sou o ARO. O que você quer fazer hoje?',
  'de': 'Hallo! Ich bin ARO. Was möchtest du heute machen?',
  'ar': 'مرحبًا! أنا ARO. ماذا تريد أن تفعل اليوم؟',
  'hi': 'नमस्ते! मैं ARO हूँ। आज आप क्या करना चाहेंगे?',
  'zh': '你好！我是 ARO。今天你想做什么？',
};

/// The languages' names in English, to find them by.
const _inEnglish = {'fr': 'French', 'es': 'Spanish', 'pt': 'Portuguese', 'de': 'German', 'ar': 'Arabic', 'hi': 'Hindi', 'zh': 'Chinese'};

/// The app's language, the language ARO answers in, the one it listens for, who speaks, and with which accent: each on its own.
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
    final voice = p == null ? ref.read(previewVoiceProvider) : null, partner = p == null ? null : _partnerVoice ??= PartnerVoice(own: ref.read(ownVoiceProvider));
    if (_speaking) return voice == null ? partner!.stop() : voice.stop();
    setState(() => _speaking = true);
    final pidgin = p?.lang == 'pcm', answer = ref.read(speechChoiceProvider).answer, lang = _hello.containsKey(answer) ? answer : 'en';
    final said = p != null
        ? await partner!.speak(pidgin ? 'How far! I be ${p.name}. Oya, tell me about yourself.' : 'Good morning, I am ${p.name}. Please tell me about yourself.', lang: p.lang, female: p.female, person: p.id)
        : await voice!.say(_hello[lang]!, lang: lang);
    if (!mounted) return;
    setState(() => _speaking = false);
    if (!said) messenger?.showSnackBar(const SnackBar(content: Text('Your phone could not speak. Check the text-to-speech settings of your phone.')));
  }

  /// Said plainly when the phone can't do what was chosen.
  String? _limits(SpeechChoice c, List<Map<String, String>> voices) {
    final pidgin = widget.partner == null ? c.answer == 'pcm' : widget.partner!.lang == 'pcm';
    // The accents are those of English voices.
    if (widget.partner == null && !const {'', 'en', 'pcm'}.contains(c.answer)) return null;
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
    final phone = englishAccents(voices);
    // Somebody in Live Practice can have one of ARO's own voices.
    final own = widget.partner == null || !const {'en', 'pcm'}.contains(widget.partner!.lang) ? null : ref.watch(ownVoiceProvider), mine = own?.ready == true;
    final accents = mine ? OwnVoice.accents : {'XF', 'XS', ...phone, if (c.accent.isNotEmpty) c.accent};
    final limits = mine ? '' : _limits(c, voices) ?? '';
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
        const SizedBox(height: 8),
        LanguageRow(
          key: const ValueKey('speech-app'), icon: Icons.phone_iphone_rounded, title: 'App language', about: 'Menus, buttons and messages.',
          names: appNames, value: c.app, onPick: (v) => _choose(c.but(app: v)),
        ),
        LanguageRow(
          key: const ValueKey('speech-answer'), icon: Icons.chat_bubble_outline_rounded, title: 'ARO answers in', about: 'What ARO writes and says.',
          names: answerNames, automatic: 'The language of your message', value: c.answer, onPick: (v) => _choose(c.but(answer: v)),
        ),
        LanguageRow(
          key: const ValueKey('speech-hear'), icon: Icons.hearing_rounded, title: 'ARO listens for', about: 'The language you speak to ARO.',
          names: answerNames, automatic: c.answer.isEmpty ? 'The language of your phone' : 'The language ARO answers in', value: c.hear, onPick: (v) => _choose(c.but(hear: v)),
        ),
        small('Each choice stands on its own: a voice or an accent never changes a language.'),
        if (c.answer == 'pcm') small('Letters, CVs and other documents stay in standard English unless you ask for Pidgin. ARO’s Pidgin is new: tell us when a word is wrong.'),
      heading('Who speaks'),
      SizedBox(
        width: double.infinity,
        child: SegmentedButton<int>(
          key: const ValueKey('speech-who'),
          showSelectedIcon: false,
          segments: const [ButtonSegment(value: 0, label: Text('Automatic')), ButtonSegment(value: 1, label: Text('Woman')), ButtonSegment(value: 2, label: Text('Man'))],
          selected: {c.woman == null ? 0 : c.woman! ? 1 : 2},
          onSelectionChanged: (s) => _choose(c.but(woman: () => s.first == 0 ? null : s.first == 1)),
        ),
      ),
      ],
      if (own != null) OwnVoiceCard(own),
      if (mine || phone.isNotEmpty) ...[
        heading('Accent in English'),
        Wrap(spacing: 8, runSpacing: 4, children: [
          for (final a in ['', ...accents])
            ChoiceChip(
              key: ValueKey('speech-accent-$a'),
              label: Text(a.isEmpty ? 'Automatic' : accentNames[a] ?? a),
              selected: mine ? a == (c.accent.isEmpty ? '' : OwnVoice.nearest(c.accent)) : c.accent == a,
              onSelected: (_) => _choose(c.but(accent: a)),
            ),
        ]),
        small(mine ? 'The Nigerian and Indian accents are new: tell us how they sound to you.' : 'These are the voices on your phone. You can add more in your phone’s text-to-speech settings.'),
      ],
      if (limits.isNotEmpty) small(limits),
      const SizedBox(height: 12),
      OutlinedButton.icon(
        key: const ValueKey('speech-example'),
        onPressed: _hear,
        icon: Icon(_speaking ? Icons.stop_rounded : Icons.volume_up_outlined, size: 18),
        label: Text(_speaking ? 'Stop' : 'Hear it'),
      ),
    ]);
  }
}

/// One language setting: what it is for, and what is chosen. A tap opens the list.
class LanguageRow extends StatelessWidget {
  final IconData icon;
  final String title, about, value;
  final Map<String, String> names;

  /// What happens without a choice; null when one language is always chosen.
  final String? automatic;
  final ValueChanged<String> onPick;
  const LanguageRow({super.key, required this.icon, required this.title, required this.about, required this.names, required this.value, required this.onPick, this.automatic});

  @override
  Widget build(BuildContext context) => InkWell(
        borderRadius: BorderRadius.circular(AppRadii.md),
        onTap: () async {
          final picked = await showModalBottomSheet<String>(
            context: context,
            isScrollControlled: true,
            backgroundColor: AppColors.surfaceRaised,
            shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
            builder: (_) => _LanguageList(title: title, names: names, automatic: automatic, value: value),
          );
          if (picked != null && picked != value) onPick(picked);
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Row(children: [
            Icon(icon, size: 20, color: AppColors.textSecondary),
            const SizedBox(width: 14),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 14)),
                const SizedBox(height: 2),
                Text(about, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
              ]),
            ),
            const SizedBox(width: 10),
            if (value.isEmpty)
              Text('Automatic', style: TextStyle(color: AppColors.textSecondary, fontSize: 14))
            else
              PlainText(names[value] ?? value, style: TextStyle(color: AppColors.accentText, fontWeight: FontWeight.w600, fontSize: 14)),
            Icon(Icons.chevron_right_rounded, size: 20, color: AppColors.textMuted),
          ]),
        ),
      );
}

class _LanguageList extends StatefulWidget {
  final String title, value;
  final Map<String, String> names;
  final String? automatic;
  const _LanguageList({required this.title, required this.names, required this.automatic, required this.value});

  @override
  State<_LanguageList> createState() => _LanguageListState();
}

class _LanguageListState extends State<_LanguageList> {
  String _find = '';

  @override
  Widget build(BuildContext context) {
    final want = _find.trim().toLowerCase();
    final found = [
      for (final e in widget.names.entries)
        if (want.isEmpty || [e.value, _inEnglish[e.key] ?? '', e.key].any((n) => n.toLowerCase().contains(want))) e,
    ];
    Widget row(String code, Widget name, String under) => ListTile(
          key: ValueKey('language-$code'),
          contentPadding: const EdgeInsets.symmetric(horizontal: 20),
          title: name,
          subtitle: under.isEmpty ? null : Text(under, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          trailing: widget.value == code ? Icon(Icons.check_rounded, color: AppColors.accentText) : null,
          selected: widget.value == code,
          onTap: () => Navigator.pop(context, code),
        );
    final name = TextStyle(color: AppColors.textPrimary, fontSize: 16);
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(top: 20, bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.symmetric(horizontal: 20), child: Text(widget.title, style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w700))),
          if (widget.names.length > 5)
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 14, 20, 4),
              child: TextField(
                key: const ValueKey('language-search'),
                onChanged: (v) => setState(() => _find = v),
                decoration: const InputDecoration(hintText: 'Search languages', prefixIcon: Icon(Icons.search_rounded, size: 20)),
              ),
            ),
          Flexible(
            child: ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 12), children: [
              if (widget.automatic != null && want.isEmpty) row('', Text('Automatic', style: name), widget.automatic!),
              for (final e in found) row(e.key, PlainText(e.value, style: name), _inEnglish[e.key] ?? ''),
              if (found.isEmpty) Padding(padding: const EdgeInsets.all(20), child: Text('ARO can’t be set to that language yet.', style: TextStyle(color: AppColors.textMuted, fontSize: 14))),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// ARO's own voices: get them, see the download, take them off the phone.
class OwnVoiceCard extends StatelessWidget {
  final OwnVoice own;
  const OwnVoiceCard(this.own, {super.key});

  @override
  Widget build(BuildContext context) {
    final s = own.state, percent = (own.progress * 100).floor();
    if (s == OwnVoiceState.unknown) return const SizedBox.shrink();
    return Container(
      margin: const EdgeInsets.only(top: 14),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(border: Border.all(color: AppColors.border), borderRadius: BorderRadius.circular(AppRadii.lg)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(s == OwnVoiceState.ready ? Icons.check_circle_outline_rounded : Icons.graphic_eq_rounded, size: 20, color: AppColors.textSecondary),
          const SizedBox(width: 10),
          Expanded(child: Text('ARO’s own voices', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 15))),
          if (s == OwnVoiceState.ready || s == OwnVoiceState.slow)
            IconButton(key: const ValueKey('own-voice-remove'), tooltip: 'Remove from this phone', onPressed: own.remove, icon: Icon(Icons.delete_outline_rounded, size: 20, color: AppColors.textMuted)),
        ]),
        const SizedBox(height: 6),
        Text(
          switch (s) {
            OwnVoiceState.ready => 'They are on this phone and are used now. The lips follow every sound.',
            OwnVoiceState.slow => 'This phone is too slow for them, so the phone’s own voice is used.',
            _ => 'Different accents, a voice of its own for everybody, and lips that follow every sound.',
          },
          style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4),
        ),
        if (own.error.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(own.error, style: TextStyle(color: AppColors.error, fontSize: 13, height: 1.4))),
        if (s == OwnVoiceState.loading) ...[
          const SizedBox(height: 12),
          LinearProgressIndicator(value: own.progress, minHeight: 6, borderRadius: BorderRadius.circular(3)),
          const SizedBox(height: 4),
          Row(children: [
            Expanded(child: PlainText('$percent%', style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
            TextButton(key: const ValueKey('own-voice-cancel'), onPressed: own.cancelDownload, child: const Text('Stop')),
          ]),
        ],
        if (s == OwnVoiceState.missing) ...[
          const SizedBox(height: 10),
          FilledButton.icon(key: const ValueKey('own-voice-get'), onPressed: own.download, icon: const Icon(Icons.download_rounded, size: 18), label: const Text('Download (92 MB)')),
          const SizedBox(height: 4),
          Text('Only once, from Hugging Face. Better with Wi-Fi.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ],
      ]),
    );
  }
}
