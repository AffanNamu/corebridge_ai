import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/practice.dart';
import '../widgets/aro_ui.dart';
import '../widgets/glass.dart';
import '../widgets/practice/practice_setup.dart';
import '../widgets/shell_menu_button.dart';
import '../widgets/terms_sheet.dart';
import '../widgets/visual/visual_memory.dart';
import 'ask_aro_screen.dart';
import 'practice_meeting_screen.dart';

/// The chat that is the preparation, for the Live Practice screen that opens next. Taken once.
final practiceFromChatProvider = StateProvider<PracticeFromChat?>((ref) => null);

/// An earlier practice the chat found, for the Live Practice screen that opens next. Taken once.
final practiceAgainProvider = StateProvider<PracticeAgain?>((ref) => null);

final practiceOptionsProvider = FutureProvider<PracticeOptions>((ref) => ref.watch(practiceClientProvider).options());
final practiceSessionsProvider = FutureProvider.autoDispose<List<PracticeCard>>((ref) => ref.watch(practiceClientProvider).list());

String _when(DateTime? t) {
  if (t == null) return '';
  final days = DateTime.now().difference(t).inDays;
  return days <= 0 ? 'today' : days == 1 ? 'yesterday' : days < 30 ? '$days days ago' : '${t.year}-${'${t.month}'.padLeft(2, '0')}-${'${t.day}'.padLeft(2, '0')}';
}

Widget _face(String partner, double size) =>
    ClipRRect(borderRadius: BorderRadius.circular(size / 4), child: Image.asset('assets/avatars/${partnerOf(partner).id}_small.jpg', width: size, height: size, fit: BoxFit.cover, excludeFromSemantics: true));

/// Live Practice: having the real conversation before it happens, by voice, with an AI character on the screen.
class PracticeScreen extends ConsumerStatefulWidget {
  const PracticeScreen({super.key});

  @override
  ConsumerState<PracticeScreen> createState() => _PracticeScreenState();
}

class _PracticeScreenState extends ConsumerState<PracticeScreen> {
  PracticeFromChat? _from;
  bool _preparing = false;

  @override
  void initState() {
    super.initState();
    _from = ref.read(practiceFromChatProvider);
    _preparing = _from != null;
    if (_from != null) Future.microtask(() { if (mounted) ref.read(practiceFromChatProvider.notifier).state = null; });
    final again = ref.read(practiceAgainProvider);
    if (again != null) {
      Future.microtask(() {
        if (!mounted) return;
        ref.read(practiceAgainProvider.notifier).state = null;
        _do(() async {
          final s = await ref.read(practiceClientProvider).session('get', {'id': again.id});
          if (mounted) await _open(s, talk: false, again: again);
        });
      });
    }
  }

  Future<void> _open(PracticeSession session, {required bool talk, PracticeAgain? again}) async {
    await Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(builder: (_) => PracticeSessionScreen(session: session, talk: talk, again: again)));
    if (!mounted) return;
    setState(() { _preparing = false; _from = null; });
    ref.invalidate(practiceSessionsProvider);
  }

  Future<void> _do(Future<void> Function() work) async {
    try {
      await work();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(practiceWords(e))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final studio = studioById('practice')!;
    final options = ref.watch(practiceOptionsProvider), sessions = ref.watch(practiceSessionsProvider);
    final cards = sessions.valueOrNull, setUp = _preparing || (cards != null && cards.isEmpty);
    final Object? problem = options.error ?? sessions.error;
    return PopScope(
      canPop: !(_preparing && (cards?.isNotEmpty ?? false)),
      onPopInvokedWithResult: (did, _) { if (!did) setState(() { _preparing = false; _from = null; }); },
      child: Scaffold(
        appBar: AppBar(
          leading: _preparing && (cards?.isNotEmpty ?? false) ? BackButton(onPressed: () => setState(() { _preparing = false; _from = null; })) : shellMenuButton(context),
          backgroundColor: Colors.transparent,
          title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), const Flexible(child: Text('Live Practice', overflow: TextOverflow.ellipsis))]),
          actions: const [AskAroButton(place: 'practice')],
        ),
        body: problem != null && !(setUp && options.hasValue)
            ? Center(
                child: Padding(
                  padding: const EdgeInsets.all(28),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    Text(practiceWords(problem), textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary)),
                    TextButton(onPressed: () { ref.invalidate(practiceOptionsProvider); ref.invalidate(practiceSessionsProvider); }, child: const Text('Try again')),
                  ]),
                ),
              )
            : !options.hasValue || (cards == null && !_preparing)
                ? const Center(child: CircularProgressIndicator())
                : setUp
                    ? PracticeSetUp(options: options.requireValue, from: _from, onStart: (s) => _open(s, talk: true))
                    : _history(cards!),
      ),
    );
  }

  Widget _history(List<PracticeCard> cards) => RefreshIndicator(
        onRefresh: () => ref.refresh(practiceSessionsProvider.future),
        child: ListView(padding: const EdgeInsets.fromLTRB(20, 4, 20, 32), children: [
          Text('Have the real conversation before it happens: an interview, a meeting, your defence. By voice, with an AI character who listens and asks further.', style: Theme.of(context).textTheme.bodyMedium),
          const SizedBox(height: 16),
          FilledButton.icon(key: const ValueKey('practice-new'), style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)), onPressed: () => setState(() => _preparing = true), icon: const Icon(Icons.add_rounded), label: const Text('New conversation')),
          const SizedBox(height: 24),
          Text('Your conversations', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 10),
          for (final c in cards) _card(c),
        ]),
      );

  Widget _card(PracticeCard c) {
    final client = ref.read(practiceClientProvider);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Material(
        color: AppColors.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: AppColors.border)),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => _do(() async { final s = await client.session('get', {'id': c.id}); if (mounted) await _open(s, talk: false); }),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 12, 4, 12),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              _face(c.partner, 46),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  PlainText(c.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w700)),
                  if (c.summary.isNotEmpty) PlainText(c.summary, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                  const SizedBox(height: 3),
                  Text([if (!c.finished) 'Still open', _when(c.lastActivity), practiceMinutes(c.seconds), if (c.hard > 0) '${c.hard} to practise again'].join(' · '), style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                ]),
              ),
              GlassMoreButton(tooltip: tr('More for ${c.title}'), items: [
                GlassMenuItem('Rename', Icons.drive_file_rename_outline_rounded, () async {
                  final title = await showRenameDialog(context, title: 'Rename conversation', initial: c.title);
                  if (title != null) await _do(() async { await client.call('update', {'id': c.id, 'title': title}); ref.invalidate(practiceSessionsProvider); });
                }),
                GlassMenuItem('Delete', Icons.delete_outline_rounded, () async {
                  if (await confirmVisual(context, 'Delete “${c.title}”?', 'Its feedback goes too. This can’t be undone.')) await _do(() async { await client.call('delete', {'id': c.id}); ref.invalidate(practiceSessionsProvider); });
                }, danger: true),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}

/// One conversation: going on with it, or what was strong, what to improve, the words, and ways to go on.
class PracticeSessionScreen extends ConsumerStatefulWidget {
  final PracticeSession session;

  /// Starts talking at once.
  final bool talk;

  /// How the chat opened it.
  final PracticeAgain? again;
  const PracticeSessionScreen({super.key, required this.session, this.talk = false, this.again});

  @override
  ConsumerState<PracticeSessionScreen> createState() => _PracticeSessionScreenState();
}

class _PracticeSessionScreenState extends ConsumerState<PracticeSessionScreen> {
  late PracticeSession _s = widget.session;
  bool _writing = false;
  String _problem = '';

  @override
  void initState() {
    super.initState();
    if (widget.talk) WidgetsBinding.instance.addPostFrameCallback((_) => _talk());
    if (widget.again?.difficult == true && _s.finished) WidgetsBinding.instance.addPostFrameCallback((_) => _again('difficult'));
  }

  Future<void> _talk() async {
    if (!mounted) return;
    final end = await Navigator.of(context).push<PracticeEnd>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => PracticeMeetingScreen(session: _s)));
    if (!mounted) return;
    if (end?.feedback == true) return _feedback(end!.seconds);
    Navigator.of(context).pop();
  }

  Future<void> _run(Future<void> Function() work) async {
    setState(() => _problem = '');
    try {
      await runWithTerms(context, ref, work);
    } catch (e) {
      if (mounted) setState(() => _problem = practiceWords(e));
    }
  }

  Future<void> _feedback(int seconds) async {
    setState(() => _writing = true);
    await _run(() async {
      final s = await ref.read(practiceClientProvider).session('finish', {'id': _s.id, 'seconds': seconds});
      if (mounted) setState(() => _s = s);
    });
    if (mounted) setState(() => _writing = false);
  }

  /// same, difficult, harder, or someone else.
  Future<void> _again(String how) => _run(() async {
        final styles = ref.read(practiceOptionsProvider).valueOrNull?.styles.keys.toList() ?? const [];
        final next = partners[(partners.indexOf(partnerOf(_s.setup.partner)) + 1) % partners.length];
        final s = await ref.read(practiceClientProvider).session('start', {
          'from': {'id': _s.id, 'again': how == 'other' ? 'same' : how}, 'keep_transcript': _s.keepsWords,
          if (widget.again?.chatId case final id?) 'chat_id': id,
          if (how == 'other') 'setup': {'partner': next.id, 'style': styles.isEmpty ? _s.setup.style : styles[(styles.indexOf(_s.setup.style) + 1) % styles.length]},
        });
        if (!mounted) return;
        setState(() => _s = s);
        await _talk();
      });

  Widget _h(String t) => Padding(padding: const EdgeInsets.only(top: 24, bottom: 8), child: Text(t, style: Theme.of(context).textTheme.titleLarge));
  Widget _p(String t, {Color? color, double size = 15}) => Text(t, style: TextStyle(color: color ?? AppColors.textPrimary, fontSize: size, height: 1.45));
  Widget _box(Widget child) => Container(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.lg), border: Border.all(color: AppColors.border)),
        child: child,
      );
  List<Widget> _bullets(String title, List<String> items) => items.isEmpty ? const [] : [_h(title), for (final x in items) Padding(padding: const EdgeInsets.only(bottom: 5), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [_p('•  ', color: AppColors.accentText), Expanded(child: _p(x))]))];

  @override
  Widget build(BuildContext context) {
    final partner = partnerOf(_s.setup.partner), f = _s.feedback, client = ref.read(practiceClientProvider);
    final open = !_s.finished && !_writing && _problem.isEmpty;
    final hard = f?.answers.where((a) => a.hard).length ?? 0;
    return Scaffold(
      key: const ValueKey('practice-session'),
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        title: const Text('Live Practice'),
        actions: [
          GlassMoreButton(tooltip: tr('More for this conversation'), items: [
            GlassMenuItem('Download', Icons.download_rounded, () => _run(() async {
              final r = await client.call('export', {'id': _s.id});
              await FilePicker.platform.saveFile(fileName: '${'${r['title']}'.replaceAll(RegExp(r'[^\w\- ]'), '').trim()}.md', bytes: utf8.encode('${r['markdown']}'));
            })),
            if (_s.keepsWords && _s.turns.isNotEmpty)
              GlassMenuItem('Delete the words', Icons.speaker_notes_off_outlined, () async {
                if (await confirmVisual(context, 'Delete what was said?', 'The feedback stays, without quotes.')) await _run(() async { final s = await client.session('update', {'id': _s.id, 'keep_transcript': false}); if (mounted) setState(() => _s = s); });
              }),
            GlassMenuItem('Delete', Icons.delete_outline_rounded, () async {
              if (await confirmVisual(context, 'Delete this conversation?', 'Its feedback goes too. This can’t be undone.')) await _run(() async { await client.call('delete', {'id': _s.id}); if (context.mounted) Navigator.of(context).pop(); });
            }, danger: true),
          ]),
          const SizedBox(width: 6),
        ],
      ),
      body: ListView(padding: const EdgeInsets.fromLTRB(20, 4, 20, 40), children: [
        Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _face(partner.id, 56),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(_s.title, style: Theme.of(context).textTheme.titleLarge),
                    _p(['With ${partner.name} (AI character)', if (!_writing) ...[practiceMinutes(_s.seconds), '${_s.answers} ${_s.answers == 1 ? 'answer' : 'answers'}']].join(' · '), color: AppColors.textMuted, size: 13),
                  ]),
                ),
              ]),
              const SizedBox(height: 16),
              if (_problem.isNotEmpty) _box(Column(crossAxisAlignment: CrossAxisAlignment.start, children: [_p(_problem, color: AppColors.error), if (f == null) TextButton(onPressed: _writing ? null : () => _feedback(_s.seconds), child: const Text('Try again'))])),
              if (_writing) _box(Row(children: [const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.5)), const SizedBox(width: 14), Expanded(child: _p('ARO is going through your answers. This takes up to a minute.'))])),
              if (open) ...[
                _box(_p('This conversation is still open: ${_s.answers} ${_s.answers == 1 ? 'answer' : 'answers'} so far.')),
                FilledButton.icon(key: const ValueKey('practice-go-on'), style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50)), onPressed: _talk, icon: const Icon(Icons.play_arrow_rounded), label: Text('Continue with ${partner.name}')),
                if (_s.answers > 0) TextButton(onPressed: () => _feedback(_s.seconds), child: const Text('End and get feedback')),
              ],
              if (_s.finished && f == null && !_writing && _problem.isEmpty) _box(Column(crossAxisAlignment: CrossAxisAlignment.start, children: [_p('There is no feedback for this conversation yet.'), TextButton(onPressed: () => _feedback(_s.seconds), child: const Text('Get feedback'))])),
              if (f != null && f.short) _box(_p('That was too short for feedback. Answer at least two questions, and ARO tells you what was strong and what to improve.')),
              if (f != null && !f.short) ...[
                _p(f.summary, size: 17),
                const SizedBox(height: 14),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  FilledButton.icon(key: const ValueKey('practice-again'), onPressed: () => _again('same'), icon: const Icon(Icons.replay_rounded, size: 18), label: const Text('Practise again')),
                  if (hard > 0) OutlinedButton.icon(key: const ValueKey('practice-difficult'), onPressed: () => _again('difficult'), icon: const Icon(Icons.adjust_rounded, size: 18), label: Text(hard == 1 ? 'Repeat the difficult question' : 'Repeat the $hard difficult questions')),
                  if (_s.setup.difficulty != 'advanced') OutlinedButton.icon(onPressed: () => _again('harder'), icon: const Icon(Icons.trending_up_rounded, size: 18), label: const Text('Make it harder')),
                  OutlinedButton.icon(onPressed: () => _again('other'), icon: const Icon(Icons.person_outline_rounded, size: 18), label: const Text('Someone else')),
                  if (_s.chatId != null)
                    TextButton.icon(
                      key: const ValueKey('practice-chat'),
                      onPressed: () {
                        ref.read(activeConversationIdProvider.notifier).state = _s.chatId;
                        final router = GoRouter.of(context);
                        Navigator.of(context).popUntil((r) => r.isFirst);
                        router.go('/chat');
                      },
                      icon: const Icon(Icons.chat_bubble_outline_rounded, size: 18),
                      label: const Text('Back to your chat'),
                    ),
                ]),
                if (_s.progress case final p? when p.practices.length > 1) ..._since(p),
                if (f.answers.isNotEmpty) _h('Your answers'),
                for (final a in f.answers) _answer(a),
                if (f.scores.isNotEmpty) _h('How it came across'),
                for (final s in f.scores)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text.rich(TextSpan(children: [
                        TextSpan(text: s.name.isEmpty ? '' : '${s.name[0].toUpperCase()}${s.name.substring(1)}  ', style: const TextStyle(fontWeight: FontWeight.w700)),
                        TextSpan(text: s.level == 'needs work' ? 'Needs work' : s.level == 'strong' ? 'Strong' : 'Fair', style: TextStyle(fontWeight: FontWeight.w600, color: s.level == 'strong' ? AppColors.success : s.level == 'fair' ? AppColors.textSecondary : AppColors.error)),
                      ]), style: TextStyle(color: AppColors.textPrimary, fontSize: 15)),
                      _p(s.why, color: AppColors.textSecondary, size: 14),
                    ]),
                  ),
                ..._bullets('Improve next', f.improve),
                ..._bullets('Look into', f.study),
                if (f.next.isNotEmpty) ...[_h('Next practice'), _p(f.next)],
                const SizedBox(height: 18),
                _p('Counted: ${f.wordsPerAnswer} words an answer${f.wordsPerMinute > 0 ? ', about ${f.wordsPerMinute} words a minute' : ''}. ARO looks at what you said, not at your accent, your face or your voice. It is advice from an AI and can be wrong.', color: AppColors.textMuted, size: 13),
              ],
              if (_s.turns.isNotEmpty && !open)
                Padding(
                  padding: const EdgeInsets.only(top: 18),
                  child: Material(
                    color: AppColors.surface,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: AppColors.border)),
                    clipBehavior: Clip.antiAlias,
                    child: ExpansionTile(
                      shape: const Border(),
                      title: const Text('What was said', style: TextStyle(fontWeight: FontWeight.w600)),
                      expandedCrossAxisAlignment: CrossAxisAlignment.start,
                      childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                      children: [for (final t in _s.turns) PracticeLine(line: t, partner: partner.name)],
                    ),
                  ),
                ),
            ]),
          ),
        ),
      ]),
    );
  }

  static (String, Color) _rating(String r) =>
      switch (r) { 'good' => ('Strong', AppColors.success), 'fair' => ('Fair', AppColors.textSecondary), 'unanswered' => ('Not answered', AppColors.error), _ => ('Needs work', AppColors.error) };

  /// What changed since the last practice of the same conversation.
  List<Widget> _since(PracticeProgress p) {
    final levels = ref.watch(practiceOptionsProvider).valueOrNull?.difficulties ?? const <String, String>{};
    final small = TextStyle(color: AppColors.textSecondary, fontSize: 13);
    return [
      _h('Since your last practice'),
      KeyedSubtree(
        key: const ValueKey('practice-progress'),
        child: _box(Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (final (name, items, color) in [('Better', p.better, AppColors.success), ('Still needs work', p.still, AppColors.error), ('Less strong this time', p.worse, AppColors.textSecondary)])
            if (items.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text.rich(TextSpan(children: [TextSpan(text: '$name: ', style: TextStyle(color: color, fontWeight: FontWeight.w700)), TextSpan(text: items.join(', '))]), style: TextStyle(color: AppColors.textPrimary, fontSize: 14, height: 1.4)),
              ),
          for (final q in p.questions)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _p(q.question, size: 14),
                Text.rich(TextSpan(children: [
                  TextSpan(text: '${_rating(q.before).$1}  '),
                  WidgetSpan(alignment: PlaceholderAlignment.middle, child: Icon(Icons.arrow_forward_rounded, size: 14, color: AppColors.textMuted)),
                  const TextSpan(text: '  '),
                  TextSpan(text: _rating(q.now).$1, style: TextStyle(color: _rating(q.now).$2, fontWeight: FontWeight.w700)),
                ]), semanticsLabel: 'Before: ${_rating(q.before).$1}. Now: ${_rating(q.now).$1}.', style: small),
              ]),
            ),
          Divider(height: 18, color: AppColors.border),
          for (final (i, x) in p.practices.indexed)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Expanded(flex: 4, child: Text(i == p.practices.length - 1 ? 'This time' : _when(x.at), style: small)),
                Expanded(flex: 4, child: Text(levels[x.difficulty] ?? x.difficulty, style: small)),
                Expanded(flex: 5, child: Text('${x.strong} of ${x.answers} strong', textAlign: TextAlign.end, style: TextStyle(color: AppColors.textPrimary, fontSize: 13, fontWeight: FontWeight.w600))),
              ]),
            ),
          if (p.practices.last.difficulty != p.practices[p.practices.length - 2].difficulty)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text('The level was different, so the two are not exactly the same test.', style: TextStyle(color: AppColors.textMuted, fontSize: 12))),
        ])),
      ),
    ];
  }

  Widget _answer(PracticeAnswer a) {
    final (label, color) = _rating(a.rating);
    return _box(Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(child: PlainText(a.question, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, height: 1.35))),
        const SizedBox(width: 10),
        Text(label, style: TextStyle(color: color, fontWeight: FontWeight.w700, fontSize: 13)),
      ]),
      if (a.quote.isNotEmpty)
        Container(
          margin: const EdgeInsets.only(top: 8),
          padding: const EdgeInsetsDirectional.only(start: 10),
          decoration: BoxDecoration(border: BorderDirectional(start: BorderSide(color: AppColors.accent, width: 2))),
          child: _p('“${a.quote}”', color: AppColors.textSecondary, size: 14),
        ),
      if (a.why.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: _p(a.why, size: 14)),
      if (a.better.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Icon(Icons.arrow_forward_rounded, size: 16, color: AppColors.accentText), const SizedBox(width: 6), Expanded(child: _p(a.better, size: 14))])),
    ]));
  }
}
