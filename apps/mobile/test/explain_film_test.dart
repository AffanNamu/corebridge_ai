import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/assets_client.dart';
import 'package:corebridge_mobile/core/network/jobs_client.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/screens/electronics_studio_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/explain_film.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

AroPlan _plan(String engine, String state) => AroPlan.fromMap({
      'id': 'p1', 'title': 'Draw it', 'state': 'approved',
      'jobs': [
        {'id': 'j1', 'plan_id': 'p1', 'engine': engine, 'title': 'Draw it', 'state': state, 'error_message': state == 'failed' ? 'It did not work.' : null},
      ],
    });

class _Jobs implements JobsClient {
  final Set<String> on;
  final sent = <(String, Map<String, dynamic>)>[];
  String state = 'running';
  _Jobs(this.on);
  @override
  Future<List<Map<String, dynamic>>> engines() async => [for (final id in on) {'id': id}];
  @override
  Future<AroPlan> submit({required String engine, required Map<String, dynamic> input, String? title, String? projectId, String? conversationId}) async {
    sent.add((engine, input));
    return _plan(engine, 'running');
  }

  @override
  Future<AroPlan> getPlan(String planId) async => _plan(sent.last.$1, state);
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

class _Assets implements AssetsClient {
  String basis = 'concept';
  int films = 0;
  bool? light;
  @override
  Future<FilmPage> filmPage(String id, {bool light = false, bool play = false}) async {
    films++;
    this.light = light;
    return FilmPage(html: '<html></html>', steps: [
      (title: 'Fetch', say: 'The counter names the next instruction.', basis: 'concept'),
      (title: 'Execute', say: 'The ALU adds two numbers.', basis: basis),
    ]);
  }

  @override
  Future<List<AroAsset>> listAssets({String? projectId, AssetKind? kind, String? query, int limit = 100}) async => [_film()];
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

class _Firebase implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

AroAsset _film({int version = 1, Map<String, dynamic>? meta}) => AroAsset(
      id: 'a1', kind: AssetKind.text, title: 'How an 8-bit processor works', currentVersion: version, updatedAt: DateTime(2026), meta: meta ?? const {'has_film': true, 'film_made': 'lesson'},
    );

Future<void> _pump(WidgetTester tester, Widget child, _Jobs jobs, _Assets assets, {bool dark = true}) async {
  tester.view.physicalSize = const Size(390, 1500);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  AppColors.use(dark ? AroPalette.dark : AroPalette.light);
  await tester.pumpWidget(ProviderScope(
    overrides: [firebaseServiceProvider.overrideWithValue(_Firebase()), jobsClientProvider.overrideWithValue(jobs), assetsClientProvider.overrideWithValue(assets)],
    child: MaterialApp(theme: dark ? AppTheme.dark() : AppTheme.light(), home: child),
  ));
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 400));
}

Widget _sheet(AroAsset a, {VoidCallback? onChanged}) => Scaffold(body: SingleChildScrollView(child: ExplainFilm(asset: a, onChanged: onChanged)));

void main() {
  tearDown(() => AppColors.use(AroPalette.dark));

  test('which items play', () {
    expect(hasFilm(_film()), isTrue);
    expect(hasFilm(_film(meta: const {'film': {'title': 'x'}})), isTrue);
    expect(hasFilm(_film(meta: const {})), isFalse);
  });

  testWidgets('steps are listed; one step can be changed, and the new version is loaded when it is done', (tester) async {
    final jobs = _Jobs({'explain.film', 'explain.video'}), assets = _Assets();
    var changed = 0;
    await _pump(tester, _sheet(_film(), onChanged: () => changed++), jobs, assets, dark: false);
    expect(assets.light, isTrue);
    expect(find.text('Fetch'), findsOneWidget);
    expect(find.text('The ALU adds two numbers.'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('change-step-1')));
    await tester.pump();
    // Nothing is sent without words.
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Change').first).onPressed, isNull);
    await tester.enterText(find.byType(TextField).first, 'Say it in fewer words');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, 'Change').first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(jobs.sent.single.$1, 'explain.film');
    expect(jobs.sent.single.$2, {'target_asset_id': 'a1', 'scene': 1, 'change': 'Say it in fewer words'});
    // While it runs, no second paid or parallel run can be started.
    expect(tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Vertical')).onPressed, isNull);
    expect(changed, 0);
    jobs.state = 'completed';
    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 100));
    expect(changed, 1);
    await _pump(tester, _sheet(_film(version: 2)), jobs, assets);
    expect(assets.films, 2);
  });

  testWidgets('the whole film is changed with a ready look or in own words; a tested design gives a copy', (tester) async {
    Future<Map<String, dynamic>> go(_Assets assets, AroAsset film, Future<void> Function() act) async {
      final jobs = _Jobs({'explain.film'});
      await _pump(tester, _sheet(film), jobs, assets);
      await act();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(jobs.sent.single.$1, 'explain.film');
      await tester.pumpWidget(const SizedBox());
      return jobs.sent.single.$2;
    }

    Future<void> look() async {
      await tester.ensureVisible(find.text('Blueprint'));
      await tester.tap(find.text('Blueprint'));
    }

    Future<void> words() async {
      await tester.ensureVisible(find.byKey(const ValueKey('change-film')));
      await tester.enterText(find.byKey(const ValueKey('change-film')), 'Blue board, slower');
      await tester.pump();
      await tester.tap(find.widgetWithText(FilledButton, 'Change'));
    }

    expect(await go(_Assets(), _film(), look), {'target_asset_id': 'a1', 'change': 'blueprint style'});
    expect(await go(_Assets(), _film(), words), {'target_asset_id': 'a1', 'change': 'Blue board, slower'});
    expect(await go(_Assets()..basis = 'verified', _film(meta: const {'has_film': true}), look), {'from_assets': ['a1'], 'change': 'blueprint style'});
  });

  testWidgets('a video is made in the chosen shape, from the item; a failure stays in sight', (tester) async {
    final jobs = _Jobs({'explain.film', 'explain.video'}), assets = _Assets();
    var changed = 0;
    await _pump(tester, _sheet(_film(), onChanged: () => changed++), jobs, assets);
    await tester.ensureVisible(find.widgetWithText(OutlinedButton, 'Vertical'));
    await tester.tap(find.widgetWithText(OutlinedButton, 'Vertical'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(jobs.sent.single.$1, 'explain.video');
    expect(jobs.sent.single.$2['from_assets'], ['a1']);
    expect(jobs.sent.single.$2['aspect'], '9:16');
    jobs.state = 'failed';
    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.textContaining('It did not work.'), findsOneWidget);
    expect(changed, 0);
  });

  testWidgets('a film drawn from a design or from results has no step to rewrite; no video button while that is off', (tester) async {
    final assets = _Assets()..basis = 'verified';
    await _pump(tester, _sheet(_film()), _Jobs({'explain.film'}), assets);
    expect(find.text('Execute'), findsOneWidget);
    expect(find.byKey(const ValueKey('change-step-0')), findsNothing);
    expect(find.text('Make a video'), findsNothing);
  });

  testWidgets('the studio offers "How it works" only when it is switched on, and sends the question', (tester) async {
    await _pump(tester, const ElectronicsStudioScreen(), _Jobs({'electronics.design'}), _Assets());
    expect(find.text('How it works'), findsNothing);
    final jobs = _Jobs({'explain.film'});
    await _pump(tester, ElectronicsStudioScreen(key: UniqueKey()), jobs, _Assets());
    await tester.tap(find.text('How it works'));
    await tester.pump();
    await tester.tap(find.text('8-bit processor'));
    await tester.pump();
    await tester.tap(find.text('Show me'));
    await tester.pump();
    expect(jobs.sent.single.$1, 'explain.film');
    expect(jobs.sent.single.$2, {'brief': 'Show me how an 8-bit processor works.'});
    // The user's own designs stand under the look-up of parts.
    await tester.dragUntilVisible(find.text('How an 8-bit processor works'), find.byType(ListView).first, const Offset(0, -200));
    await tester.pump();
    expect(find.text('How an 8-bit processor works'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the studio sends a circuit board to its own engine, and says so while that is off', (tester) async {
    final off = _Jobs({'electronics.design'});
    await _pump(tester, const ElectronicsStudioScreen(), off, _Assets());
    await tester.tap(find.text('Circuit board'));
    await tester.pump();
    await tester.tap(find.text('5 V supply'));
    await tester.pump();
    expect(find.textContaining('Not switched on yet.'), findsOneWidget);
    final jobs = _Jobs({'electronics.board'});
    await _pump(tester, ElectronicsStudioScreen(key: UniqueKey()), jobs, _Assets());
    await tester.tap(find.text('Circuit board'));
    await tester.pump();
    await tester.tap(find.text('5 V supply'));
    await tester.pump();
    await tester.tap(find.text('Design the board'));
    await tester.pump();
    expect(jobs.sent.single.$1, 'electronics.board');
    expect(jobs.sent.single.$2['brief'], startsWith('A supply board that turns 24 V into 5 V'));
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpWidget(const SizedBox());
  });
}
