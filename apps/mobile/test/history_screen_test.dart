// History in the glass design: date sections with counts, kind icons, and the ••• menu (rename, archive, pin,
// delete) that saves to the conversation. With ARO_SHOTS set, it also saves screenshots in both themes.
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/error/failures.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/domain/entities/conversation_entity.dart';
import 'package:corebridge_mobile/domain/repositories/conversation_repository.dart';
import 'package:corebridge_mobile/presentation/screens/history_screen.dart';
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

class _Firebase implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class _Conversations implements ConversationRepository {
  final _out = StreamController<List<ConversationEntity>>.broadcast();
  List<ConversationEntity> items;
  final updates = <Map<String, Object?>>[];
  _Conversations(this.items);

  @override
  Stream<List<ConversationEntity>> watchConversations(String ownerId, {String? projectId}) async* {
    yield items;
    yield* _out.stream;
  }

  @override
  Future<Result<void>> updateConversation(String id, {String? title, bool? pinned, bool? archived}) async {
    updates.add({'id': id, 'title': title, 'pinned': pinned, 'archived': archived});
    items = [
      for (final c in items)
        c.id != id
            ? c
            : ConversationEntity(
                id: c.id,
                ownerId: c.ownerId,
                title: title ?? c.title,
                pinned: pinned ?? c.pinned,
                archived: archived ?? c.archived,
                createdAt: c.createdAt,
                updatedAt: c.updatedAt,
              ),
    ];
    _out.add(items);
    return Result.success(null);
  }

  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

ConversationEntity _c(String id, String title, DateTime at) => ConversationEntity(id: id, ownerId: 'u1', title: title, createdAt: at, updatedAt: at);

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

  test('sections and time labels read like the design', () {
    final now = DateTime(2026, 12, 19, 15);
    expect(HistoryScreenSections.sectionFor(DateTime(2026, 12, 19, 9), now: now), 'Today');
    expect(HistoryScreenSections.sectionFor(DateTime(2026, 12, 15), now: now), 'Previous 7 Days');
    expect(HistoryScreenSections.sectionFor(DateTime(2026, 12, 1), now: now), 'Previous 30 Days');
    String label(DateTime d) => HistoryScreenSections.timeLabel(d, now: now).replaceAll('\u202f', ' '); // intl uses a narrow space before PM
    expect(label(DateTime(2026, 12, 19, 14, 16)), '2:16 PM');
    expect(label(DateTime(2026, 12, 10, 13, 24)), 'Dec 10 • 1:24 PM');
    expect(conversationIcon('Make a logo for my shop'), Icons.image_outlined);
    expect(conversationIcon('3D model of a chair'), Icons.view_in_ar_outlined);
    expect(conversationIcon('Hello there'), Icons.chat_bubble_outline_rounded);
  });

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('History: sections with counts and the ••• menu (${mode.name})', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(390, 844);
      addTearDown(t.view.reset);
      addTearDown(() => AppColors.use(AroPalette.dark));
      final now = DateTime.now();
      final today = DateTime(now.year, now.month, now.day, 9, 5);
      final repo = _Conversations([
        _c('a', 'Explain quantum computing simply', today.add(const Duration(hours: 5))),
        _c('b', 'Design a logo for a coffee shop', today.add(const Duration(hours: 2))),
        _c('c', 'Write a short story about a robot', today.subtract(const Duration(days: 3))),
        _c('d', 'Build a 3D model of a modern chair', today.subtract(const Duration(days: 4))),
        _c('e', 'Plan a 5-day trip to Kano', today.subtract(const Duration(days: 12))),
      ]);
      final key = GlobalKey();
      await t.pumpWidget(ProviderScope(
        overrides: [
          firebaseServiceProvider.overrideWithValue(_Firebase()),
          conversationRepositoryProvider.overrideWithValue(repo),
        ],
        child: RepaintBoundary(
          key: key,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            darkTheme: AppTheme.dark(),
            themeMode: mode,
            builder: (context, child) => AroThemeScope(child: child!),
            home: const HistoryScreen(),
          ),
        ),
      ));
      await t.pump(const Duration(milliseconds: 300));

      Future<void> shot(String name) async {
        if (_shots == null) return;
        await t.runAsync(() async {
          final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final image = await boundary.toImage(pixelRatio: 2);
          final png = await image.toByteData(format: ui.ImageByteFormat.png);
          File('$_shots/history-$name-${mode.name}.png').writeAsBytesSync(png!.buffer.asUint8List());
        });
      }

      expect(find.text('History'), findsOneWidget);
      expect(find.text('New Chat'), findsOneWidget);
      expect(find.text('Today'), findsOneWidget);
      expect(find.text('Previous 7 Days'), findsOneWidget);
      expect(find.text('2 items'), findsNWidgets(2));
      expect(find.byIcon(Icons.image_outlined), findsOneWidget);
      await shot('list');

      // The ••• menu on the first card: Rename, Archive, Pin to top, Delete.
      await t.tap(find.byTooltip('More').first);
      await t.pumpAndSettle();
      for (final label in ['Rename', 'Archive', 'Pin to top', 'Delete']) {
        expect(find.text(label), findsOneWidget);
      }
      await shot('menu');

      // Pin to top saves and moves the chat into "Pinned".
      await t.tap(find.text('Pin to top'));
      await t.pumpAndSettle();
      expect(repo.updates.single, {'id': 'a', 'title': null, 'pinned': true, 'archived': null});
      expect(find.text('Pinned'), findsOneWidget);

      // Archive hides it from the list, under "Archived (1)".
      await t.tap(find.byTooltip('More').at(1));
      await t.pumpAndSettle();
      await t.tap(find.text('Archive'));
      await t.pumpAndSettle();
      expect(repo.updates.last, {'id': 'b', 'title': null, 'pinned': null, 'archived': true});
      expect(find.text('Design a logo for a coffee shop'), findsNothing);
      await t.scrollUntilVisible(find.text('Archived (1)'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('Archived (1)'), findsOneWidget);
    });
  }
}
