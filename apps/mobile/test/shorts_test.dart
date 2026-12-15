import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/presentation/screens/shorts_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

AroAsset _video(String id, String title, {String source = 'upload', Map<String, dynamic> meta = const {}}) => AroAsset.fromMap({
      'id': id,
      'kind': 'video',
      'title': title,
      'source': source,
      'current_version': 1,
      'mime': 'video/mp4',
      'bytes': 20 * 1048576,
      'has_file': true,
      'updated_at': '2026-12-01T10:00:00Z',
      'meta': meta,
    });

Widget _app(List<AroAsset> videos) => ProviderScope(
      overrides: [
        shortsVideosProvider.overrideWith((ref) async => videos),
        shortsPriceProvider.overrideWith((ref) async => (20, 5)),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: const ShortsScreen()),
    );

void main() {
  test('only uploaded videos can be cut; shorts are the ones ARO Clips made', () {
    final upload = _video('a', 'Talk');
    final film = _video('b', 'ARO film', source: 'job', meta: {'engine': 'ARO Video 1.0'});
    final short = _video('c', 'Short 1', source: 'job', meta: {'engine': clipsLabel});
    expect([upload, film, short].where(isShortsSource).map((a) => a.id), ['a']);
    expect([upload, film, short].where(isShort).map((a) => a.id), ['c']);
  });

  testWidgets('Make shorts: picks the newest upload, price follows the count, shorts listed apart', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app([
      _video('a', 'Podcast episode 12'),
      _video('b', 'Older talk'),
      _video('c', 'Short 1', source: 'job', meta: {'engine': clipsLabel, 'aspect': '9:16'}),
    ]));
    await tester.pumpAndSettle();
    expect(find.text('Podcast episode 12'), findsOneWidget);
    expect(find.text('Older talk'), findsOneWidget);
    expect(find.text('Short 1'), findsOneWidget);
    expect(find.textContaining('35 credits: 20 to find the moments and 5 for each short'), findsOneWidget);
    await tester.tap(find.text('1'));
    await tester.pumpAndSettle();
    expect(find.textContaining('25 credits'), findsOneWidget);
    expect(find.text('Make the short'), findsOneWidget);
    final button = tester.widget<ButtonStyleButton>(find.byKey(const ValueKey('make-shorts')));
    expect(button.onPressed, isNotNull);
  });

  testWidgets('Make shorts: with no video, the button waits for an upload', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app(const []));
    await tester.pumpAndSettle();
    expect(find.textContaining('No videos in your Library yet'), findsOneWidget);
    expect(find.text('Upload a video'), findsOneWidget);
  });
}
