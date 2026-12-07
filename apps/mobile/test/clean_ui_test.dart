import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_result.dart';
import 'package:corebridge_mobile/presentation/widgets/plan_card.dart';
import 'package:corebridge_mobile/presentation/widgets/repo_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Future<void> _pump(WidgetTester tester, Widget child) => tester.pumpWidget(
    ProviderScope(child: MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: SingleChildScrollView(child: child)))));

void main() {
  testWidgets('the code chat shows its repository at the top, or "No repository"', (tester) async {
    await _pump(tester, const RepoPickerChip());
    expect(find.text('No repository'), findsOneWidget);
    await _pump(tester, const RepoPickerChip(repo: GitHubRepo(owner: 'AffanNamu', name: 'lyrics', defaultBranch: 'main', isPrivate: false, canPush: true)));
    expect(find.text('AffanNamu/lyrics'), findsOneWidget);
  });

  test('results are kept in the Studio of their kind', () {
    expect(resultHome(AssetKind.image), 'Image Studio');
    expect(resultHome(AssetKind.model3d), '3D Studio');
    expect(resultHome(AssetKind.audio), 'Music Studio');
    expect(resultHome(AssetKind.video), 'Video Studio');
    expect(resultHome(AssetKind.document), 'Library');
  });

  testWidgets('a finished result shows in the chat with Download', (tester) async {
    var downloaded = false, opened = false;
    await _pump(
      tester,
      ChatResultView(
        asset: AroAsset(id: 'a1', kind: AssetKind.document, title: 'Solar in Kano', preview: 'Kano gets about 6 sun hours a day.', updatedAt: DateTime(2026, 12, 7)),
        onDownload: () => downloaded = true,
        onOpen: () => opened = true,
      ),
    );
    expect(find.text('Solar in Kano'), findsOneWidget);
    expect(find.text('Saved in Library'), findsOneWidget);
    expect(find.textContaining('6 sun hours'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('result-download')));
    expect(downloaded, isTrue);
    await tester.tap(find.byTooltip('Open'));
    expect(opened, isTrue);
  });

  testWidgets('a finished plan shows the result card instead of an "Open result" button', (tester) async {
    final plan = AroPlan.fromMap({
      'id': 'p1', 'title': 'Picture of a red car', 'summary': '', 'state': 'approved', 'total_credits': 0, 'notes': const [],
      'jobs': [
        {'id': 'j1', 'plan_id': 'p1', 'engine': 'image.generate', 'title': 'Make the picture', 'state': 'completed', 'stage': '', 'progress': 1, 'asset_id': 'a9', 'quote_credits': 0},
      ],
    });
    await _pump(
      tester,
      PlanCardView(
        plan: plan,
        onApprove: () {},
        onCancel: () {},
        onOpenResult: (_) {},
        resultBuilder: (job) => Text('result ${job.assetId}'),
      ),
    );
    expect(find.text('result a9'), findsOneWidget);
    expect(find.text('Open result'), findsNothing);
  });
}
