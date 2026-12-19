// Files and Prompt Library on a phone: Files lists, filters and deletes real uploads; prompts open, go to the chat box
// (not sent) and the user's own prompts are saved.
import 'dart:async';
import 'dart:typed_data';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/error/failures.dart';
import 'package:corebridge_mobile/core/providers/draft_message_provider.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/domain/entities/app_file_entity.dart';
import 'package:corebridge_mobile/domain/repositories/file_repository.dart';
import 'package:corebridge_mobile/presentation/screens/files_screen.dart';
import 'package:corebridge_mobile/presentation/screens/prompt_library_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

class _Firebase implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class _Files implements FileRepository {
  final _out = StreamController<List<AppFileEntity>>.broadcast();
  List<AppFileEntity> items;
  final deleted = <String>[];
  _Files(this.items);

  @override
  Stream<List<AppFileEntity>> watchFiles(String ownerId, {String? projectId}) async* {
    yield items;
    yield* _out.stream;
  }

  @override
  Future<Result<void>> deleteFile(String fileId, String storagePath) async {
    deleted.add(fileId);
    items = items.where((f) => f.id != fileId).toList();
    _out.add(items);
    return Result.success(null);
  }

  @override
  Future<Result<String>> getSignedUrl(String storagePath) async => Result.success('https://example.com/$storagePath');

  @override
  Future<Result<AppFileEntity>> uploadFile({required String ownerId, String? projectId, required String fileName, required Uint8List bytes, List<String> tags = const []}) =>
      throw UnimplementedError();
}

class _Prompts implements PromptStore {
  List<PromptTemplate> saved = [];
  @override
  Future<List<PromptTemplate>> load(String uid) async => saved;
  @override
  Future<void> save(String uid, List<PromptTemplate> prompts) async => saved = prompts;
}

AppFileEntity _f(String id, String name, int size) =>
    AppFileEntity(id: id, ownerId: 'u1', name: name, storagePath: 'u1/$name', sizeBytes: size, createdAt: DateTime(2026, 12, 10));

void main() {
  test('file kinds, sizes and dates', () {
    expect(FileKinds.kind('Report.PDF'), FileFilter.docs);
    expect(FileKinds.kind('photo.heic'), FileFilter.images);
    expect(FileKinds.kind('sales.csv'), FileFilter.data);
    expect(FileKinds.kind('main.dart'), FileFilter.code);
    expect(FileKinds.size(1536), '1.5 KB');
    expect(FileKinds.size(3 * 1024 * 1024), '3.0 MB');
    expect(FileKinds.date(DateTime(2025, 1, 5), now: DateTime(2026, 12, 19)), 'Jan 5, 2025');
    expect(builtInPrompts.map((p) => p.id).toSet().length, builtInPrompts.length);
    expect(builtInPrompts.every((p) => promptCategories.contains(p.category)), isTrue);
  });

  testWidgets('Files: list, filter, delete', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final repo = _Files([_f('a', 'Business plan.pdf', 240000), _f('b', 'logo.png', 52000), _f('c', 'sales.csv', 9000)]);
    await t.pumpWidget(ProviderScope(
      overrides: [firebaseServiceProvider.overrideWithValue(_Firebase()), fileRepositoryProvider.overrideWithValue(repo)],
      child: MaterialApp(theme: AppTheme.dark(), home: const FilesScreen()),
    ));
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Business plan.pdf'), findsOneWidget);
    expect(find.text('3 items'), findsOneWidget);
    expect(find.textContaining('PDF · 234 KB'), findsOneWidget);

    await t.ensureVisible(find.text('Images'));
    await t.pumpAndSettle();
    await t.tap(find.text('Images'));
    await t.pumpAndSettle();
    expect(find.text('logo.png'), findsOneWidget);
    expect(find.text('Business plan.pdf'), findsNothing);
    await t.drag(find.text('Images'), const Offset(600, 0)); // scroll the chips back to the start
    await t.pumpAndSettle();
    await t.tap(find.text('All'));
    await t.pumpAndSettle();

    await t.tap(find.byTooltip('More').first);
    await t.pumpAndSettle();
    expect(find.text('Copy link'), findsOneWidget);
    await t.tap(find.text('Delete'));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(TextButton, 'Delete'));
    await t.pumpAndSettle();
    expect(repo.deleted, ['a']);
    expect(find.text('Business plan.pdf'), findsNothing);
  });

  testWidgets('Prompts: Use in chat fills the box; my prompts are saved', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final store = _Prompts();
    final container = ProviderContainer(overrides: [
      firebaseServiceProvider.overrideWithValue(_Firebase()),
      promptStoreProvider.overrideWithValue(store),
    ]);
    addTearDown(container.dispose);
    final router = GoRouter(initialLocation: '/prompt-library', routes: [
      GoRoute(path: '/prompt-library', builder: (_, __) => const PromptLibraryScreen()),
      GoRoute(path: '/chat', builder: (_, __) => const Scaffold(body: Text('chat screen'))),
    ]);
    await t.pumpWidget(UncontrolledProviderScope(container: container, child: MaterialApp.router(theme: AppTheme.dark(), routerConfig: router)));
    await t.pumpAndSettle();
    expect(find.text('Blog post'), findsOneWidget);

    // Search, then open a prompt and use it: it goes to the chat box, unsent.
    await t.enterText(find.byType(TextField).first, 'email');
    await t.pumpAndSettle();
    expect(find.text('Professional email'), findsOneWidget);
    expect(find.text('Blog post'), findsNothing);
    await t.tap(find.text('Professional email'));
    await t.pumpAndSettle();
    expect(find.textContaining('Write an email to [recipient]'), findsOneWidget);
    await t.tap(find.widgetWithText(FilledButton, 'Use in chat'));
    await t.pumpAndSettle();
    expect(find.text('chat screen'), findsOneWidget);
    expect(container.read(composerPrefillProvider), startsWith('Write an email to [recipient]'));

    // New prompt: saved to the user's prompts and shown under "My prompts".
    router.go('/prompt-library');
    await t.pumpAndSettle();
    await t.tap(find.text('New'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField).at(1), 'Weekly report');
    await t.enterText(find.byType(TextField).at(2), 'Write my weekly report from these notes: [notes]');
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(FilledButton, 'Save'));
    await t.pumpAndSettle();
    expect(store.saved.single.title, 'Weekly report');
    expect(find.text('Weekly report'), findsOneWidget);
    expect(find.text('My prompts'), findsWidgets);
  });
}
