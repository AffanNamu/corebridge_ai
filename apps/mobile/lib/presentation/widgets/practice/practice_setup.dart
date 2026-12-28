import 'dart:convert';
import 'dart:ui' show PlatformDispatcher;

import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/l10n/speech_choice.dart';
import '../../../core/l10n/ui.dart';
import '../../../core/di/providers.dart';
import '../../../core/providers/library_providers.dart';
import '../../../core/services/live_voice.dart' show accentNames;
import '../../../core/theme/app_theme.dart';
import '../../../core/utils/text_direction.dart';
import '../../../core/voice/own_voice.dart';
import '../../../domain/entities/aro_asset.dart';
import '../../../domain/entities/practice.dart';
import '../speech_choice_sheet.dart';
import '../terms_sheet.dart';

/// The choices of last time, while the app is open.
final practiceChoicesProvider = StateProvider<({String language, String partner, String style, String difficulty, bool keep})?>((ref) => null);

String practiceWords(Object e) => e.toString().replaceFirst(RegExp(r'^\w*(Exception|Error): |^Bad state: '), '');

/// What to practise, with whom, and what ARO should know. Everything but the first choice may stay empty.
class PracticeSetUp extends ConsumerStatefulWidget {
  final PracticeOptions options;
  final PracticeFromChat? from;
  final void Function(PracticeSession session) onStart;
  const PracticeSetUp({super.key, required this.options, required this.onStart, this.from});

  @override
  ConsumerState<PracticeSetUp> createState() => _PracticeSetUpState();
}

class _PracticeSetUpState extends ConsumerState<PracticeSetUp> {
  late String _scenario = widget.from?.scenario ?? '';
  late PracticeFromChat? _chat = widget.from;
  final _details = <String, TextEditingController>{};
  final _role = TextEditingController(), _notes = TextEditingController();
  final _documents = <({String name, String text})>[];
  String _mode = 'prepared', _difficulty = 'intermediate', _style = 'professional', _partner = 'lena', _language = 'en';
  int _minutes = 0;
  bool _keep = true;
  AroProject? _project;
  PracticeBrief? _brief;
  String _busy = '', _error = '';

  static const _extensions = ['pdf', 'docx', 'pptx', 'xlsx', 'odt', 'odp', 'rtf', 'epub', 'txt', 'md'];

  @override
  void initState() {
    super.initState();
    final last = ref.read(practiceChoicesProvider), own = PlatformDispatcher.instance.locale.languageCode;
    // Who speaks and in which language was perhaps chosen before, for the whole app.
    final speech = ref.read(speechChoiceProvider);
    _language = last?.language ?? (practiceLanguages.containsKey(speech.answer) ? speech.answer : practiceLanguages.containsKey(own) ? own : 'en');
    if (speech.woman case final woman?) _partner = partners.firstWhere((p) => p.female == woman).id;
    if (last != null) {
      _partner = last.partner;
      _style = last.style;
      _difficulty = last.difficulty;
      _keep = last.keep;
    }
    // A chat that came along is read at once: that is why the user came.
    if (_chat != null) WidgetsBinding.instance.addPostFrameCallback((_) => _run('prepare', _read));
  }

  @override
  void dispose() {
    for (final c in [..._details.values, _role, _notes]) {
      c.dispose();
    }
    super.dispose();
  }

  TextEditingController _detail(String key) => _details[key] ??= TextEditingController();
  bool get _material => _chat != null || _project != null || _notes.text.trim().isNotEmpty || _documents.isNotEmpty;

  Future<void> _run(String what, Future<void> Function() work) async {
    if (!mounted || _busy.isNotEmpty) return;
    setState(() { _busy = what; _error = ''; });
    try {
      await runWithTerms(context, ref, work);
    } catch (e) {
      if (mounted) setState(() => _error = practiceWords(e));
    } finally {
      if (mounted) setState(() => _busy = '');
    }
  }

  Future<PracticeBrief> _read() async {
    final chat = _chat;
    final r = await ref.read(practiceClientProvider).call('prepare', {
      if (_scenario.isNotEmpty) 'scenario': _scenario,
      if (chat != null) 'messages': [for (final m in chat.messages) {'role': m.user ? 'user' : 'aro', 'text': m.text}],
      if (chat?.chatId case final id?) 'conversation_id': id,
      if (_project case final p?) 'project_id': p.id,
      'notes': _notes.text,
      'documents': [for (final d in _documents) {'name': d.name, 'text': d.text}],
    });
    final setup = PracticeSetup.fromMap(Map<String, dynamic>.from(r['setup'] as Map? ?? const {}));
    final brief = PracticeBrief(Map<String, dynamic>.from(r['brief'] as Map? ?? const {}));
    if (!mounted) return brief;
    setState(() {
      if (setup.scenario.isNotEmpty) _scenario = setup.scenario;
      setup.details.forEach((k, v) { if (_detail(k).text.trim().isEmpty) _detail(k).text = v; });
      if (_role.text.trim().isEmpty) _role.text = setup.role;
      if (practiceLanguages.containsKey(setup.language)) _language = setup.language;
      _brief = brief;
    });
    return brief;
  }

  /// One of the user's projects: its description and its texts become the preparation.
  Future<void> _pickProject(List<AroProject> projects) async {
    final p = await showModalBottomSheet<AroProject>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(sheet).height * 0.7),
          child: ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 12), children: [
            Padding(padding: const EdgeInsets.fromLTRB(20, 0, 20, 8), child: Text('Practise with a project', style: Theme.of(sheet).textTheme.titleLarge)),
            for (final p in projects)
              ListTile(
                key: ValueKey('practice-project-${p.id}'),
                leading: const Icon(Icons.folder_outlined),
                title: Text(p.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                subtitle: p.description.trim().isEmpty ? null : Text(p.description.trim(), maxLines: 1, overflow: TextOverflow.ellipsis),
                onTap: () => Navigator.of(sheet).pop(p),
              ),
          ]),
        ),
      ),
    );
    if (p != null && mounted) setState(() { _project = p; _brief = null; });
  }

  Future<void> _attach() async {
    final picked = await FilePicker.platform.pickFiles(type: FileType.custom, allowedExtensions: _extensions, withData: true, allowMultiple: true);
    if (picked == null || !mounted) return;
    setState(() { _busy = 'attach'; _error = ''; });
    for (final file in picked.files.take(5 - _documents.length)) {
      try {
        final bytes = file.bytes!;
        final text = RegExp(r'\.(txt|md)$', caseSensitive: false).hasMatch(file.name) ? utf8.decode(bytes, allowMalformed: true) : (await ref.read(knowledgeClientProvider).readFile(file.name, bytes))['text'] as String? ?? '';
        if (!mounted) return;
        setState(() {
          if (text.trim().isEmpty) {
            _error = '“${file.name}” has no text ARO can read.';
          } else {
            _documents.add((name: file.name, text: text.length > 40000 ? text.substring(0, 40000) : text));
            _brief = null;
          }
        });
      } catch (e) {
        if (mounted) setState(() => _error = '“${file.name}” could not be read. ${practiceWords(e)}');
      }
    }
    if (mounted) setState(() => _busy = '');
  }

  Future<void> _begin() => _run('start', () async {
        ref.read(practiceChoicesProvider.notifier).state = (language: _language, partner: _partner, style: _style, difficulty: _difficulty, keep: _keep);
        final brief = _brief ?? (_material ? await _read() : PracticeBrief.empty);
        final session = await ref.read(practiceClientProvider).session('start', {
          'setup': {
            'scenario': _scenario, 'mode': _mode, 'difficulty': _difficulty, 'style': _style, 'language': _language, 'partner': _partner,
            'details': {for (final e in _details.entries) if (e.value.text.trim().isNotEmpty) e.key: e.value.text.trim()},
            if (_role.text.trim().isNotEmpty) 'role': _role.text.trim(),
            if (_minutes > 0) 'minutes': _minutes,
          },
          'brief': brief.map, 'keep_transcript': _keep,
          if (_chat?.chatId case final id?) 'chat_id': id,
          if (_project case final p?) 'project_id': p.id,
        });
        if (mounted) widget.onStart(session);
      });

  Widget _title(String text, [String sub = '']) => Padding(
        padding: const EdgeInsets.only(top: 26, bottom: 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(text, style: Theme.of(context).textTheme.titleLarge),
          if (sub.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 3), child: Text(sub, style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
        ]),
      );

  Widget _choice({required Key key, required String name, required String about, required bool on, required VoidCallback onTap}) => Semantics(
        selected: on,
        button: true,
        child: Material(
          color: on ? AppColors.accent.withValues(alpha: 0.15) : AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: on ? AppColors.accentText : AppColors.border)),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            key: key,
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(name, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(about, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ]),
            ),
          ),
        ),
      );

  /// Cards side by side, each row as tall as its tallest card.
  Widget _grid(int across, List<Widget> cards) => Column(children: [
        for (var i = 0; i < cards.length; i += across)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: IntrinsicHeight(
              child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                for (var k = i; k < i + across; k++) ...[
                  if (k > i) const SizedBox(width: 8),
                  Expanded(child: k < cards.length ? cards[k] : const SizedBox.shrink()),
                ],
              ]),
            ),
          ),
      ]);

  Widget _field(TextEditingController c, String label, String hint, {int lines = 1, int max = 400, Key? key}) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: TextField(key: key, controller: c, minLines: lines, maxLines: lines == 1 ? 2 : 8, maxLength: max, decoration: InputDecoration(labelText: label, hintText: hint, counterText: '', alignLabelWithHint: true, floatingLabelBehavior: FloatingLabelBehavior.always)),
      );

  Widget _select<T>(String label, T value, Map<T, String> all, void Function(T) onPick) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: DropdownButtonFormField<T>(
          key: ValueKey('practice-select-$label-$value'),
          initialValue: value,
          isExpanded: true,
          decoration: InputDecoration(labelText: label),
          items: [for (final e in all.entries) DropdownMenuItem(value: e.key, child: Text(e.value, overflow: TextOverflow.ellipsis))],
          onChanged: (v) { if (v != null) setState(() => onPick(v)); },
        ),
      );

  Widget _chip(IconData icon, String text, VoidCallback onRemove) => InputChip(avatar: Icon(icon, size: 16), label: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 200), child: Text(text, overflow: TextOverflow.ellipsis)), onDeleted: onRemove, deleteButtonTooltipMessage: 'Remove $text');

  @override
  Widget build(BuildContext context) {
    final o = widget.options, chosen = o.scenarios.where((s) => s.id == _scenario).firstOrNull, brief = _brief;
    final projects = ref.watch(projectsProvider).valueOrNull ?? const <AroProject>[];
    final length = _minutes > 0 ? _minutes : chosen?.minutes ?? 10;
    return Column(children: [
      Expanded(
        child: LayoutBuilder(builder: (context, box) {
          final wide = box.maxWidth >= 700;
          return ListView(padding: const EdgeInsets.fromLTRB(20, 0, 20, 24), children: [
            Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 860),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  _title('What do you want to practise?'),
                  _grid(wide ? 3 : 2, [for (final s in o.scenarios) _choice(key: ValueKey('practice-scenario-${s.id}'), name: s.name, about: s.about, on: s.id == _scenario, onTap: () => setState(() => _scenario = s.id))]),
                  _title('What should ARO know?', 'Optional: your CV, the job advert, your slides or notes. ARO asks about them; it never says your answers for you.'),
                  if (_chat != null || _project != null || _documents.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Wrap(spacing: 8, runSpacing: 4, children: [
                        if (_chat != null) _chip(Icons.chat_bubble_outline_rounded, 'Your chat', () => setState(() { _chat = null; _brief = null; })),
                        if (_project case final p?) _chip(Icons.folder_outlined, p.name, () => setState(() { _project = null; _brief = null; })),
                        for (final d in _documents) _chip(Icons.description_outlined, d.name, () => setState(() { _documents.remove(d); _brief = null; })),
                      ]),
                    ),
                  TextField(
                    key: const ValueKey('practice-notes'),
                    controller: _notes,
                    minLines: 3,
                    maxLines: 8,
                    maxLength: 20000,
                    textDirection: directionOf(_notes.text),
                    decoration: const InputDecoration(hintText: 'Write or paste notes here', counterText: ''),
                    onChanged: (_) => setState(() => _brief = null),
                  ),
                  const SizedBox(height: 8),
                  Wrap(spacing: 8, runSpacing: 4, children: [
                    OutlinedButton.icon(onPressed: _busy.isNotEmpty || _documents.length >= 5 ? null : _attach, icon: const Icon(Icons.attach_file_rounded, size: 18), label: const Text('Add documents')),
                    // Without projects (or when they can't be read) the choice isn't shown.
                    if (_project == null && projects.isNotEmpty) OutlinedButton.icon(key: const ValueKey('practice-project'), onPressed: _busy.isNotEmpty ? null : () => _pickProject(projects), icon: const Icon(Icons.folder_outlined, size: 18), label: const Text('Use a project')),
                    if (_material && brief == null) OutlinedButton.icon(key: const ValueKey('practice-read'), onPressed: _busy.isNotEmpty ? null : () => _run('prepare', _read), icon: const Icon(Icons.auto_awesome_rounded, size: 18), label: const Text('Show what ARO understands')),
                  ]),
                  if (_busy == 'prepare' || _busy == 'attach') Padding(padding: const EdgeInsets.only(top: 12), child: Text('ARO is reading your preparation. This takes a moment.', style: TextStyle(color: AppColors.textSecondary))),
                  if (brief != null) _understood(brief),
                  if (chosen != null) ...[
                    _title('About this conversation', 'Everything here is optional.'),
                    for (final a in chosen.asks) _field(_detail(a.key), a.label, a.hint),
                    _field(_role, 'Who you talk to', chosen.partner, max: 200),
                  ],
                  _title('Who is on the screen?', 'These people are made by AI. They don’t exist.'),
                  _grid(wide ? 7 : 3, [
                    for (final p in partners)
                      Semantics(
                        selected: _partner == p.id,
                        button: true,
                        label: '${p.name}. ${p.look}',
                        excludeSemantics: true,
                        child: Material(
                          color: AppColors.surface,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(width: 2, color: _partner == p.id ? AppColors.accentText : Colors.transparent)),
                          clipBehavior: Clip.antiAlias,
                          child: InkWell(
                            key: ValueKey('practice-partner-${p.id}'),
                            onTap: () => setState(() => _partner = p.id),
                            child: Column(children: [
                              AspectRatio(aspectRatio: 1, child: Image.asset('assets/avatars/${p.id}_small.jpg', fit: BoxFit.cover)),
                              Padding(padding: const EdgeInsets.symmetric(vertical: 7), child: Text(p.name, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600))),
                            ]),
                          ),
                        ),
                      ),
                  ]),
                  // The licence of the pictures asks for this credit (scripts/avatars/README.md).
                  Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
                    for (final (text, url) in const [
                      ('Pictures: ', ''),
                      ('Synthetic Identity Faces', 'https://huggingface.co/datasets/willalexm/synthetic-identity-faces'),
                      (' by willalexm, ', ''),
                      ('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'),
                      ('Changed by ARO. Auwal: made for ARO with ChatGPT.', ''),
                    ])
                      InkWell(
                        onTap: url.isEmpty ? null : () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 8),
                          child: Text(text, style: TextStyle(color: AppColors.textSecondary, fontSize: 12, decoration: url.isEmpty ? null : TextDecoration.underline)),
                        ),
                      ),
                  ]),
                  _title('How should it be?'),
                  _grid(wide ? 2 : 1, [
                    _choice(key: const ValueKey('practice-prepared'), name: 'With my preparation', about: 'Questions fit what you prepared, in no fixed order.', on: _mode == 'prepared', onTap: () => setState(() => _mode = 'prepared')),
                    _choice(key: const ValueKey('practice-spontaneous'), name: 'Surprise me', about: 'Questions you don’t expect. Nothing is announced.', on: _mode == 'spontaneous', onTap: () => setState(() => _mode = 'spontaneous')),
                  ]),
                  const SizedBox(height: 8),
                  _select('Level', _difficulty, o.difficulties, (v) => _difficulty = v),
                  _select('Manner', _style, o.styles, (v) => _style = v),
                  _select('Language', _language, practiceLanguages, (v) => _language = v),
                  // Phones have English with many accents; Pidgin is spoken by the nearest one.
                  if (_language == 'en' || _language == 'pcm')
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: ListTile(
                        key: const ValueKey('practice-accent'),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: AppColors.border)),
                        leading: Icon(Icons.record_voice_over_outlined, color: AppColors.textSecondary),
                        title: const Text('Accent'),
                        subtitle: Text(accentNames[ref.watch(speechChoiceProvider).accent] ?? (ref.watch(ownVoiceProvider).ready ? 'Automatic' : 'The phone’s own')),
                        trailing: const Icon(Icons.chevron_right_rounded),
                        onTap: () => showSpeechChoice(context, partner: (id: _partner, name: partnerOf(_partner).name, female: partnerOf(_partner).female, lang: _language)),
                      ),
                    ),
                  _select('Length', length, {for (final m in ({5, 10, 15, 20, 30, length}.toList()..sort())) m: 'About $m minutes'}, (v) => _minutes = v),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    value: _keep,
                    onChanged: (v) => setState(() => _keep = v),
                    title: const Text('Keep the words of the conversation'),
                    subtitle: const Text('So you can read them again. Off: the words are deleted after the feedback. Sound and camera are never recorded.'),
                  ),
                ]),
              ),
            ),
          ]);
        }),
      ),
      SafeArea(
        top: false,
        child: Container(
          decoration: BoxDecoration(border: Border(top: BorderSide(color: AppColors.border))),
          padding: const EdgeInsets.fromLTRB(20, 10, 20, 12),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            if (_error.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error, textAlign: TextAlign.center, style: TextStyle(color: AppColors.error))),
            FilledButton(
              key: const ValueKey('practice-start'),
              style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
              onPressed: _scenario.isEmpty || _busy.isNotEmpty ? null : _begin,
              child: Text(_busy == 'start' ? 'One moment…' : _scenario.isEmpty ? 'Choose what to practise' : 'Start the conversation'),
            ),
          ]),
        ),
      ),
    ]);
  }

  Widget _understood(PracticeBrief brief) => Container(
        key: const ValueKey('practice-brief'),
        margin: const EdgeInsets.only(top: 12),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.lg), border: Border.all(color: AppColors.border)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('ARO understands this', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w700, fontSize: 16)),
          Text('Remove what is wrong or should not be used.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          if (brief.background.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(brief.background, style: TextStyle(color: AppColors.textPrimary))),
          for (final MapEntry(:key, value: name) in PracticeBrief.parts.entries)
            if (brief.part(key).isNotEmpty) ...[
              Padding(padding: const EdgeInsets.only(top: 12, bottom: 2), child: Text(name, style: TextStyle(color: AppColors.textSecondary, fontWeight: FontWeight.w600, fontSize: 13))),
              for (final x in brief.part(key))
                Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Expanded(child: Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(x, style: TextStyle(color: AppColors.textPrimary, fontSize: 14)))),
                  IconButton(tooltip: tr('Remove: $x'), visualDensity: VisualDensity.compact, icon: Icon(Icons.close_rounded, size: 16, color: AppColors.textMuted), onPressed: () => setState(() => _brief = brief.without(key, x))),
                ]),
            ],
        ]),
      );
}
