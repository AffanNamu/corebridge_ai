// Artifacts in the glass design: the list, type filters, search, open (loads the saved version), the ••• menu
// (copy, edit, rename, delete) and New, plus "Save to Artifacts" in the chat's code viewer. With ARO_SHOTS set, it also
// saves screenshots in both themes.
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/error/failures.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/domain/entities/artifact_entity.dart';
import 'package:corebridge_mobile/domain/repositories/artifact_repository.dart';
import 'package:corebridge_mobile/presentation/screens/artifacts_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/artifact_viewer_sheet.dart';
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

class _Artifacts implements ArtifactRepository {
  final _out = StreamController<List<ArtifactEntity>>.broadcast();
  List<ArtifactEntity> items;
  final contents = <String, String>{};
  final calls = <String>[];
  _Artifacts(this.items);

  void _push() => _out.add(items);

  @override
  Stream<List<ArtifactEntity>> watchArtifacts(String ownerId, {String? projectId}) async* {
    yield items;
    yield* _out.stream;
  }

  @override
  Future<Result<ArtifactEntity>> createArtifact(
      {required String ownerId, required String conversationId, String? projectId, required String title, required ArtifactType type, required String initialContent}) async {
    calls.add('create:$title:${type.name}:$conversationId');
    final a = ArtifactEntity(
        id: 'n${items.length}', ownerId: ownerId, conversationId: conversationId, title: title, type: type, currentVersionId: 'v', createdAt: DateTime.now(), updatedAt: DateTime.now());
    contents[a.id] = initialContent;
    items = [a, ...items];
    _push();
    return Result.success(a);
  }

  @override
  Future<Result<void>> saveVersion({required String artifactId, required String content}) async {
    calls.add('version:$artifactId');
    contents[artifactId] = content;
    return Result.success(null);
  }

  @override
  Future<Result<String>> getVersionContent({required String artifactId, required String versionId}) async => Result.success(contents[artifactId] ?? '');

  @override
  Future<Result<void>> renameArtifact({required String artifactId, required String title}) async {
    calls.add('rename:$artifactId:$title');
    items = [
      for (final a in items)
        a.id != artifactId
            ? a
            : ArtifactEntity(
                id: a.id, ownerId: a.ownerId, conversationId: a.conversationId, title: title, type: a.type, currentVersionId: a.currentVersionId, createdAt: a.createdAt, updatedAt: a.updatedAt),
    ];
    _push();
    return Result.success(null);
  }

  @override
  Future<Result<void>> deleteArtifact(String artifactId) async {
    calls.add('delete:$artifactId');
    items = items.where((a) => a.id != artifactId).toList();
    _push();
    return Result.success(null);
  }
}

ArtifactEntity _a(String id, String title, ArtifactType type, DateTime at) =>
    ArtifactEntity(id: id, ownerId: 'u1', conversationId: 'c1', title: title, type: type, currentVersionId: 'v1', createdAt: at, updatedAt: at);

Future<void> Function(String) _shooter(WidgetTester t, GlobalKey key, String prefix) => (name) async {
      if (_shots == null) return;
      await t.runAsync(() async {
        final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage(pixelRatio: 2);
        final png = await image.toByteData(format: ui.ImageByteFormat.png);
        File('$_shots/$prefix-$name.png').writeAsBytesSync(png!.buffer.asUint8List());
      });
    };

Widget _app(GlobalKey key, ThemeMode mode, _Artifacts repo, Widget home) => ProviderScope(
      overrides: [
        firebaseServiceProvider.overrideWithValue(_Firebase()),
        artifactRepositoryProvider.overrideWithValue(repo),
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

  test('filters, labels and code-block types', () {
    expect(ArtifactKinds.matches(ArtifactFilter.docs, ArtifactType.markdown), isTrue);
    expect(ArtifactKinds.matches(ArtifactFilter.docs, ArtifactType.code), isFalse);
    expect(ArtifactKinds.matches(ArtifactFilter.visuals, ArtifactType.diagram), isTrue);
    final now = DateTime(2026, 12, 19, 15);
    expect(ArtifactKinds.updated(DateTime(2026, 12, 10), now: now), 'Updated Dec 10');
    expect(ArtifactKinds.updated(DateTime(2025, 3, 2), now: now), 'Updated Mar 2, 2025');
    expect(artifactTypeForLanguage('Markdown'), ArtifactType.markdown);
    expect(artifactTypeForLanguage('mermaid'), ArtifactType.diagram);
    expect(artifactTypeForLanguage('dart'), ArtifactType.code);
  });

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('Artifacts: list, filter, search, open, menu and New (${mode.name})', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(390, 844);
      addTearDown(t.view.reset);
      addTearDown(() => AppColors.use(AroPalette.dark));
      final now = DateTime.now();
      final repo = _Artifacts([
        _a('a', 'Login form with validation', ArtifactType.code, now.subtract(const Duration(hours: 1))),
        _a('b', 'Product launch plan', ArtifactType.markdown, now.subtract(const Duration(days: 2))),
        _a('c', 'Checkout flow', ArtifactType.diagram, now.subtract(const Duration(days: 9))),
        _a('d', 'Monthly sales', ArtifactType.chart, now.subtract(const Duration(days: 40))),
      ])
        ..contents.addAll({'a': 'final form = GlobalKey<FormState>();', 'b': '# Launch plan', 'c': 'graph TD; A-->B', 'd': '{}'});
      final key = GlobalKey();
      final shot = _shooter(t, key, 'artifacts');
      await t.pumpWidget(_app(key, mode, repo, const ArtifactsScreen()));
      await t.pump(const Duration(milliseconds: 300));

      expect(find.text('Artifacts'), findsOneWidget);
      expect(find.text('4 items'), findsOneWidget);
      expect(find.textContaining('Code · Updated'), findsOneWidget);
      expect(find.byTooltip('Menu'), findsOneWidget);
      await shot('list-${mode.name}');

      // Filters by the real types.
      await t.tap(find.text('Docs'));
      await t.pumpAndSettle();
      expect(find.text('Product launch plan'), findsOneWidget);
      expect(find.text('Login form with validation'), findsNothing);
      await t.tap(find.text('Visuals'));
      await t.pumpAndSettle();
      expect(find.text('2 items'), findsOneWidget);
      await t.tap(find.text('All'));
      await t.pumpAndSettle();

      // Search by name.
      await t.enterText(find.byType(TextField).first, 'login');
      await t.pumpAndSettle();
      expect(find.text('1 item'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, '');
      await t.pumpAndSettle();

      // Tap opens the saved version.
      await t.tap(find.text('Login form with validation'));
      await t.pumpAndSettle();
      expect(find.text('final form = GlobalKey<FormState>();'), findsOneWidget);
      expect(find.byTooltip('Save to Artifacts'), findsNothing);
      await shot('open-${mode.name}');
      await t.tap(find.byTooltip('Close'));
      await t.pumpAndSettle();

      // ••• menu: Open, Copy, Edit, Rename, Delete.
      await t.tap(find.byTooltip('More').at(1));
      await t.pumpAndSettle();
      for (final label in ['Open', 'Copy', 'Edit', 'Rename', 'Delete']) {
        expect(find.text(label), findsOneWidget);
      }
      await shot('menu-${mode.name}');
      await t.tap(find.text('Rename'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).last, 'Launch plan v2');
      await t.tap(find.text('Save'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'rename:b:Launch plan v2');
      expect(find.text('Launch plan v2'), findsOneWidget);

      await t.tap(find.byTooltip('More').at(3));
      await t.pumpAndSettle();
      await t.tap(find.text('Delete'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(TextButton, 'Delete'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'delete:d');
      expect(find.text('Monthly sales'), findsNothing);

      // New: name, kind and content.
      await t.tap(find.text('New'));
      await t.pumpAndSettle();
      expect(find.text('New artifact'), findsOneWidget);
      await t.enterText(find.byType(TextField).at(1), 'Retry helper');
      await t.enterText(find.byType(TextField).at(2), 'Future<T> retry<T>(Future<T> Function() f) async => f();');
      await t.pumpAndSettle();
      await shot('new-${mode.name}');
      await t.tap(find.widgetWithText(FilledButton, 'Save'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'create:Retry helper:code:');
      expect(find.text('Retry helper'), findsOneWidget);
    });
  }

  testWidgets('Artifacts: empty state offers New', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final key = GlobalKey();
    await t.pumpWidget(_app(key, ThemeMode.dark, _Artifacts([]), const ArtifactsScreen()));
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('No artifacts yet'), findsOneWidget);
    expect(find.text('New artifact'), findsOneWidget);
    await _shooter(t, key, 'artifacts')('empty-dark');
  });

  testWidgets('A code block from chat can be saved to Artifacts', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final repo = _Artifacts([]);
    final key = GlobalKey();
    await t.pumpWidget(_app(
        key,
        ThemeMode.dark,
        repo,
        const Scaffold(
            body: ArtifactViewerSheet(title: 'Login form', content: 'void main() {}', language: 'dart', conversationId: 'chat9'))));
    await t.pump(const Duration(milliseconds: 300));
    await t.tap(find.byTooltip('Save to Artifacts'));
    await t.pumpAndSettle();
    expect(repo.calls.single, 'create:Login form:code:chat9');
    expect(find.byTooltip('Saved to Artifacts'), findsOneWidget);
    expect(repo.contents.values.single, 'void main() {}');
  });
}
