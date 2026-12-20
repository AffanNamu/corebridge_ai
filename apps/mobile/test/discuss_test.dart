// ARO Discuss (docs/ARO_DISCUSS.md): the discussion entity (versions, accept/reject/restore, the request ai-router gets),
// suggestion parsing, the Discuss sheet, the pinned text bar with approach chips, suggestion cards in an answer and the
// versions sheet. With ARO_SHOTS set, it also saves screenshots in both themes.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/providers/discussion_provider.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/discussion.dart';
import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_message_bubble.dart';
import 'package:corebridge_mobile/presentation/widgets/discuss_widgets.dart';
import 'package:corebridge_mobile/presentation/widgets/glass.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _shots = Platform.environment['ARO_SHOTS'];

Future<void> _font(String family, List<String> files) async {
  var d = File(Platform.resolvedExecutable).parent;
  while (!File('${d.path}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').existsSync() && d.parent.path != d.path) {
    d = d.parent;
  }
  final loader = FontLoader(family);
  for (final f in files) {
    final bytes = File('${d.path}/bin/cache/artifacts/material_fonts/$f').readAsBytesSync();
    loader.addFont(Future.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}

const _text = 'Remote work makes teams more productive. Everyone saves two hours a day on commuting, '
    'and that time goes straight back into work.\n\nOffices still matter for new starters, who learn by watching others.';

const _suggestions = '[{"original":"Everyone saves two hours a day on commuting","suggested":"Many people save an hour or more a day on commuting",'
    '"why":"\\"Everyone\\" and \\"two hours\\" overstate it; the claim is easier to defend this way."},'
    '{"original":"goes straight back into work","suggested":"can go back into focused work","why":"Not all saved time is spent working."},'
    '{"original":"words ARO invented","suggested":"x","why":"not in the text"}]';

const _answer = "Here's how I read it: you argue remote work raises productivity, mostly through time saved on commuting, "
    'and you grant one exception for new starters.\n\nTwo edits would make the argument harder to knock down:\n\n'
    '```aro-suggestions\n$_suggestions\n```';

Future<void> Function(String) _shooter(WidgetTester t, GlobalKey key, String prefix) => (name) async {
      if (_shots == null) return;
      await t.runAsync(() async {
        final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage(pixelRatio: 2);
        final png = await image.toByteData(format: ui.ImageByteFormat.png);
        File('$_shots/$prefix-$name.png').writeAsBytesSync(png!.buffer.asUint8List());
      });
    };

/// A chat page the way ChatScreen lays it out: messages, then the pinned text above the composer.
class _ChatDemo extends ConsumerWidget {
  final List<MessageEntity> messages;
  final List<DiscussApproach> picked;
  const _ChatDemo(this.messages, this.picked);

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final d = ref.watch(activeDiscussionProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Remote work')),
      body: Column(children: [
        Expanded(
          child: ListView(padding: const EdgeInsets.all(12), children: [for (final m in messages) ChatMessageBubble(message: m)]),
        ),
        if (d != null)
          DiscussionBar(
            discussion: d,
            onApproach: (a) {
              picked.add(a);
              saveDiscussion(ref, d.withApproach(a));
            },
            onOpen: () => showDiscussionTextSheet(context),
            onCorrect: () {},
            onEnd: () => saveDiscussion(ref, null),
          ),
        const SizedBox(height: 64, child: Center(child: Text('Message ARO…'))),
      ]),
    );
  }
}

Widget _app(GlobalKey key, ThemeMode mode, Widget home, {Discussion? discussion}) => ProviderScope(
      overrides: [
        discussionStoreProvider.overrideWithValue(DiscussionStore(null)),
        if (discussion != null) activeDiscussionProvider.overrideWith((ref) => discussion),
      ],
      child: RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          themeMode: mode,
          builder: (context, child) => AroThemeScope(child: child!),
          home: home,
        ),
      ),
    );

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(390 * 3, 844 * 3);
  t.view.devicePixelRatio = 3;
  addTearDown(t.view.reset);
}

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    await _font('Inter', roboto);
    await _font('Roboto', roboto);
    await _font('FlutterTest', roboto);
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    Directory(_shots!).createSync(recursive: true);
  });

  group('Discussion', () {
    test('starts from the text, titles it, and asks for a first reading', () {
      final d = Discussion.start('  $_text  ', approach: DiscussApproach.develop);
      expect(d.text, _text);
      expect(d.title, 'Remote work makes teams more productive. Everyone saves two…');
      expect(d.versions.single.by, 'user');
      final r = d.toRequest();
      expect(r['approach'], 'develop');
      expect(r['version'], 1);
      expect(r['firstTurn'], isTrue);
      expect(r.containsKey('check'), isFalse);
      expect(d.copyWith(started: true).toRequest().containsKey('firstTurn'), isFalse);
      expect(Discussion.start('x' * 70000).text.length, Discussion.maxChars);
      expect(Discussion.start('Short', title: ' Mine ').title, 'Mine');
    });

    test('Verify asks for a check once; notes keep the newest six', () {
      var d = Discussion.start(_text, approach: DiscussApproach.verify);
      expect(d.toRequest()['check'], isTrue);
      d = d.copyWith(checkPending: false, started: true);
      expect(d.toRequest().containsKey('check'), isFalse);
      expect(d.withApproach(DiscussApproach.challenge).toRequest().containsKey('check'), isFalse);
      expect(d.withApproach(DiscussApproach.verify).toRequest()['check'], isTrue);
      for (var i = 1; i <= 8; i++) {
        d = d.withNote(' note $i ');
      }
      expect(d.readingNotes, ['note 3', 'note 4', 'note 5', 'note 6', 'note 7', 'note 8']);
      expect(d.toRequest()['readingNotes'], hasLength(6));
    });

    test('accepting makes a new version edited by the user; the original is always kept', () {
      final s = DiscussSuggestion.parse(_answer, texts: [_text]);
      expect(s.map((e) => e.original), ['Everyone saves two hours a day on commuting', 'goes straight back into work'],
          reason: 'an original that is not in the text is dropped');
      var d = Discussion.start(_text).accept(s.first);
      expect(d.current.n, 2);
      expect(d.current.by, 'user-approved');
      expect(d.text, contains('Many people save an hour or more a day'));
      expect(d.original.text, _text);
      expect(d.decisions[s.first.key], 'accepted');

      d = d.reject(s.last);
      expect(d.versions, hasLength(2), reason: 'rejecting changes nothing');
      expect(d.decisions[s.last.key], 'rejected');

      d = d.restore(d.original);
      expect(d.current.n, 3);
      expect(d.text, _text, reason: 'going back adds the old text as the newest version');
      expect(d.versions, hasLength(3));

      for (var i = 0; i < 12; i++) {
        d = d.accept(DiscussSuggestion(original: 'Remote', suggested: 'Remote$i', why: ''));
      }
      expect(d.versions, hasLength(Discussion.maxVersions));
      expect(d.versions.first.text, _text);
      expect(d.versions.first.n, 1);
    });

    test('round-trips through Firestore', () {
      final s = DiscussSuggestion.parse(_answer, texts: [_text]);
      final d = Discussion.start(_text, approach: DiscussApproach.debate).accept(s.first).withNote('I mean office jobs').copyWith(started: true);
      final back = Discussion.fromMap(d.toMap())!;
      expect(back.versions.map((v) => v.text), d.versions.map((v) => v.text));
      expect(back.versions.map((v) => v.by), ['user', 'user-approved']);
      expect(back.approach, DiscussApproach.debate);
      expect(back.readingNotes, ['I mean office jobs']);
      expect(back.started, isTrue);
      expect(back.decisions, d.decisions);
      expect(Discussion.fromMap({'versions': []}), isNull);
      expect(Discussion.fromMap('x'), isNull);
      expect(DiscussApproachInfo.parse('nonsense'), DiscussApproach.discuss);
    });

    test('suggestion blocks: bad JSON, duplicates and no-ops are ignored; strip removes the block', () {
      expect(DiscussSuggestion.parse('```aro-suggestions\nnot json\n```'), isEmpty);
      final dup = DiscussSuggestion.parse('```aro-suggestions\n[{"original":"a","suggested":"b"},{"original":"a","suggested":"c"},'
          '{"original":"d","suggested":"d"}]\n```');
      expect(dup.map((e) => e.suggested), ['b']);
      expect(DiscussSuggestion.strip(_answer), endsWith('harder to knock down:'));
      expect(const DiscussSuggestion(original: 'a', suggested: 'b', why: '').key, const DiscussSuggestion(original: 'a', suggested: 'b', why: 'x').key);
      expect(const DiscussSuggestion(original: 'a', suggested: 'b', why: '').key, isNot(const DiscussSuggestion(original: 'a', suggested: 'c', why: '').key));
    });

    test('word diff marks only what changed', () {
      final d = wordDiff('the cat sat on the mat', 'the dog sat on the mat');
      expect(d.where((p) => p.$2 < 0).map((p) => p.$1.trim()), ['cat']);
      expect(d.where((p) => p.$2 > 0).map((p) => p.$1.trim()), ['dog']);
      expect(wordDiff('same', 'same').every((p) => p.$2 == 0), isTrue);
      final g = wordDiff('Everyone saves two hours a day', 'Many people save an hour or more a day');
      expect(g.where((p) => p.$2 != 0).toList(), [('Everyone saves two hours', -1), ('Many people save an hour or more', 1)]);
      expect(g.map((p) => p.$1).join(), 'Everyone saves two hours Many people save an hour or more a day');
    });
  });

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('Discuss sheet: paste, pick an approach, start (${mode.name})', (t) async {
      _phone(t);
      final key = GlobalKey();
      final shot = _shooter(t, key, 'discuss-${mode.name}');
      DiscussDraft? draft;
      await t.pumpWidget(_app(
        key,
        mode,
        Scaffold(
          body: Builder(
            builder: (context) => Center(
              child: TextButton(onPressed: () async => draft = await showDiscussSheet(context), child: const Text('open')),
            ),
          ),
        ),
      ));
      await t.tap(find.text('open'));
      await t.pumpAndSettle();
      expect(find.text('Discuss your text'), findsOneWidget);
      final start = find.widgetWithText(GradientPillButton, 'Start · Discuss');
      expect(t.widget<GradientPillButton>(start).onPressed, isNull, reason: 'nothing to discuss yet');

      await t.enterText(find.byKey(const ValueKey('discuss-text')), _text);
      await t.tap(find.text('Develop'));
      await t.pump();
      expect(find.text('Suggested edits you accept one by one'), findsOneWidget);
      expect(find.text('${_text.length} characters'), findsOneWidget);
      await shot('1-sheet');

      await t.tap(find.text('Start · Develop'));
      await t.pumpAndSettle();
      expect(draft?.approach, DiscussApproach.develop);
      expect(draft?.text, _text);
    });

    testWidgets('Pinned text, approach chips and suggestion cards (${mode.name})', (t) async {
      _phone(t);
      final key = GlobalKey();
      final shot = _shooter(t, key, 'discuss-${mode.name}');
      final picked = <DiscussApproach>[];
      final messages = [
        MessageEntity(id: 'u1', conversationId: 'c1', role: MessageRole.user, content: DiscussApproach.develop.starter, createdAt: DateTime(2026)),
        MessageEntity(id: 'a1', conversationId: 'c1', role: MessageRole.assistant, content: _answer, createdAt: DateTime(2026)),
      ];
      await t.pumpWidget(_app(key, mode, _ChatDemo(messages, picked),
          discussion: Discussion.start(_text, approach: DiscussApproach.develop).copyWith(started: true)));
      await t.pumpAndSettle();

      expect(find.byKey(const ValueKey('discussion-card')), findsOneWidget);
      expect(find.text('Your text'), findsOneWidget);
      expect(find.text('Suggested edits · you decide'), findsOneWidget);
      expect(find.text('words ARO invented'), findsNothing, reason: 'invented originals never become cards');
      expect(find.textContaining('```aro-suggestions'), findsNothing);
      await shot('2-suggestions');

      final s = DiscussSuggestion.parse(_answer, texts: [_text]);
      await t.ensureVisible(find.byKey(ValueKey('accept-${s.first.key}')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(ValueKey('accept-${s.first.key}')));
      await t.pumpAndSettle();
      expect(find.text('Accepted · now in your text'), findsOneWidget);
      expect(find.text('Your text · version 2, edited by you'), findsOneWidget);

      await t.ensureVisible(find.byKey(ValueKey('reject-${s.last.key}')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(ValueKey('reject-${s.last.key}')));
      await t.pumpAndSettle();
      expect(find.text('Rejected · your words kept'), findsOneWidget);
      await shot('3-decided');

      final container = ProviderScope.containerOf(t.element(find.byType(_ChatDemo)));
      final d = container.read(activeDiscussionProvider)!;
      expect(d.versions, hasLength(2));
      expect(d.original.text, _text);
      expect(d.text, contains('Many people save an hour or more a day'));
      expect(d.text, contains('goes straight back into work'), reason: 'the rejected edit left the words alone');

      final verify = find.descendant(of: find.byType(DiscussionBar), matching: find.text('Verify'));
      await t.ensureVisible(verify);
      await t.pumpAndSettle();
      await t.tap(verify);
      await t.pumpAndSettle();
      expect(picked, [DiscussApproach.verify]);
      expect(container.read(activeDiscussionProvider)!.toRequest()['check'], isTrue);

      await t.tap(find.byKey(const ValueKey('discussion-card')));
      await t.pumpAndSettle();
      expect(find.text('Original'), findsOneWidget);
      expect(find.text('Version 2'), findsWidgets);
      await shot('4-versions');
      await t.tap(find.text('Original'));
      await t.pumpAndSettle();
      await t.tap(find.text('Use this version'));
      await t.pumpAndSettle();
      expect(container.read(activeDiscussionProvider)!.text, _text);
      expect(container.read(activeDiscussionProvider)!.current.n, 3);
      if (find.byType(BottomSheet).evaluate().isNotEmpty) {
        await t.tapAt(const Offset(20, 20));
        await t.pumpAndSettle();
      }

      await t.tap(find.byTooltip('End the discussion'));
      await t.pumpAndSettle();
      expect(container.read(activeDiscussionProvider), isNull);
      expect(find.byKey(const ValueKey('discussion-card')), findsNothing);
    });
  }

  testWidgets('"Discuss this" on an answer hands its text over', (t) async {
    String? got;
    final m = MessageEntity(id: 'a1', conversationId: 'c1', role: MessageRole.assistant, content: 'A point worth arguing about.', createdAt: DateTime(2026));
    await t.pumpWidget(ProviderScope(
      child: MaterialApp(home: Scaffold(body: SingleChildScrollView(child: ChatMessageBubble(message: m, onDiscuss: (s) => got = s)))),
    ));
    await t.tap(find.byTooltip('Discuss this'));
    await t.pump();
    expect(got, 'A point worth arguing about.');
  });
}
