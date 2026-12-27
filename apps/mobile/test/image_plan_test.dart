import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_message_bubble.dart';
import 'package:corebridge_mobile/presentation/widgets/image_plan.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> _job(String id, String state, {String? asset, String? error, String engine = 'image.generate'}) => {
      'id': id, 'plan_id': 'p1', 'engine': engine, 'title': 'Make the image', 'state': state,
      'stage': '', 'progress': 0, 'asset_id': asset, 'error_message': error, 'quote_credits': 10,
    };

AroPlan _plan(String state, List<Map<String, dynamic>> jobs) => AroPlan.fromMap({
      'id': 'p1', 'title': 'Image: a lion', 'summary': 'ARO Image 1.0 makes the picture', 'state': state,
      'total_credits': 10 * jobs.length, 'notes': ['Images of real, named people are refused'], 'jobs': jobs,
    });

Future<void> _pump(WidgetTester tester, Widget child, {bool dark = true}) async {
  AppColors.use(dark ? AroPalette.dark : AroPalette.light);
  await tester.pumpWidget(MaterialApp(theme: dark ? AppTheme.dark() : AppTheme.light(), home: Scaffold(body: SingleChildScrollView(child: child))));
  await tester.pump(const Duration(milliseconds: 300));
}

Widget _shot(AroJob job) => ImageShotView(key: ValueKey('shot-${job.assetId}'), url: 'about:blank', onDownload: () {}, onOpen: () {});

void main() {
  tearDown(() => AppColors.use(AroPalette.dark));

  test('only plans made of ARO Image jobs show as pictures; the plan block can say it is an image', () {
    expect(isImagePlan(_plan('approved', [_job('j1', 'running')])), isTrue);
    expect(isImagePlan(_plan('approved', [_job('j1', 'running'), _job('j2', 'running', engine: 'video.motion')])), isFalse);
    expect(isImagePlan(_plan('approved', [])), isFalse);
    expect(isImagePlan(_plan('approved', [_job('j1', 'running', engine: 'poster.make')])), isTrue);
    expect(planKindFrom('{"plan_id":"0b6f4f3e-1b2c-4d5e-8f90-123456789abc","kind":"image"}'), 'image');
    expect(planKindFrom('{"plan_id":"0b6f4f3e-1b2c-4d5e-8f90-123456789abc"}'), isNull);
    expect(planKindFrom('{"kind":"<script>"}'), isNull);
  });

  testWidgets('while the image is made: only the ring placeholder, no plan card, steps or notes', (tester) async {
    await _pump(tester, ImagePlanView(plan: _plan('approved', [_job('j1', 'running')]), shotBuilder: _shot));
    expect(find.bySemanticsLabel('Making your image'), findsOneWidget);
    expect(find.byType(ImageMaking), findsOneWidget);
    for (final hidden in ['Image: a lion', 'ARO Image 1.0 makes the picture', 'Make the image', 'Images of real, named people are refused', 'Plan', '10 credits']) {
      expect(find.textContaining(hidden), findsNothing, reason: hidden);
    }
    // Before the plan has loaded (a block marked as an image): the same placeholder.
    await _pump(tester, ImagePlanView(plan: null, shotBuilder: _shot));
    expect(find.byType(ImageMaking), findsOneWidget);
  });

  testWidgets('the placeholder works in the light theme too (white rings on ARO green)', (tester) async {
    await _pump(tester, ImagePlanView(plan: _plan('approved', [_job('j1', 'queued')]), shotBuilder: _shot), dark: false);
    final box = tester.widget<DecoratedBox>(find.descendant(of: find.byType(ImageMaking), matching: find.byType(DecoratedBox)).first);
    expect((box.decoration as BoxDecoration).gradient, isA<LinearGradient>());
  });

  testWidgets('finished: just the picture with Download; a failure shows its message; several pictures each get a space', (tester) async {
    var downloads = 0;
    await _pump(
      tester,
      ImagePlanView(
        plan: _plan('approved', [_job('j1', 'completed', asset: 'a1'), _job('j2', 'failed', error: 'This picture could not be shown. Your credits were returned.'), _job('j3', 'running')]),
        shotBuilder: (job) => ImageShotView(url: 'about:blank', onDownload: () => downloads++, onOpen: () {}),
      ),
    );
    expect(find.byType(ImageShotView), findsOneWidget);
    expect(find.byTooltip('Download'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('image-download')));
    expect(downloads, 1);
    expect(find.textContaining('Your credits were returned'), findsOneWidget);
    expect(find.byType(ImageMaking), findsNWidgets(2), reason: 'the failed one (still) and the one being made');
    expect(find.text('Make the image'), findsNothing);
  });

  testWidgets('a poster: also a PDF for printing, and a line about what was left out', (tester) async {
    var pdfs = 0;
    await _pump(tester, SizedBox(width: 320, child: ImageShotView(url: 'about:blank', onDownload: () {}, onOpen: () {}, onPdf: () => pdfs++, notes: const ['Left out because you did not say it: "9 May".'])));
    await tester.tap(find.byKey(const ValueKey('poster-pdf')));
    expect(pdfs, 1);
    expect(find.textContaining('Left out because'), findsOneWidget);
    await _pump(tester, ImageShotView(url: 'about:blank', onDownload: () {}, onOpen: () {}));
    expect(find.byKey(const ValueKey('poster-pdf')), findsNothing);
  });

  testWidgets('an older plan that was never started: one button with the price, and Cancel', (tester) async {
    var approved = false;
    await _pump(tester, ImagePlanView(plan: _plan('proposed', [_job('j1', 'waiting_for_user_approval')]), onApprove: () => approved = true, onCancel: () {}, shotBuilder: _shot));
    expect(find.text('Make the image · 10 credits'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('image-make')));
    expect(approved, isTrue);
    expect(find.text('Cancel'), findsOneWidget);
  });
}
