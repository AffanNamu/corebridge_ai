import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/presentation/screens/music_studio_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('lyrics for a lyric video: no title, no section labels, single blank lines between verses', () {
    const text = '# Dawn Over Kano\n\n[Verse 1]\nSun spills gold on Kano\nRiver whispers\n\n\n[Chorus]\nKano wakes  \n(Bridge)\nWe rise\n\n';
    expect(lyricsForVideo(text), 'Sun spills gold on Kano\nRiver whispers\n\nKano wakes\nWe rise');
  });

  test('an item knows what was made from it and what is out of date', () {
    final a = AroAsset.fromMap(const {
      'id': 'l1', 'kind': 'text', 'title': 'Dawn Over Kano', 'current_version': 2, 'updated_at': '2026-11-29T10:00:00Z',
      'meta': {'document_kind': 'lyrics'},
      'used_by': [
        {'id': 'c1', 'title': 'Release copy', 'kind': 'document', 'made_from_version': 1, 'stale': true},
        {'id': 'v1', 'title': 'Video plan', 'kind': 'document', 'made_from_version': 2, 'stale': false},
      ],
    });
    expect(a.isLyrics, isTrue);
    expect(a.usedBy, hasLength(2));
    expect(a.staleCount, 1);
    expect(AroAsset.fromMap(const {'id': 'x', 'kind': 'text', 'title': 't', 'updated_at': null}).staleCount, 0);
  });

  testWidgets('Music Studio offers the free Release Kit and says what is coming later', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(child: MaterialApp(theme: AppTheme.dark(), home: const MusicStudioScreen())));
    expect(find.text('Release Kit'), findsOneWidget);
    expect(find.text('Free'), findsOneWidget);
    expect(find.text('Make my Release Kit'), findsOneWidget);
    expect(find.text('1. English'), findsOneWidget);
    await tester.ensureVisible(find.text('Hausa'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Hausa'));
    await tester.pumpAndSettle();
    expect(find.text('2. Hausa'), findsOneWidget);
    await tester.ensureVisible(find.text('Make my Release Kit'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Make my Release Kit'));
    await tester.pump();
    expect(find.text('Describe the song in a few words.'), findsOneWidget);
    expect(find.textContaining('coming soon'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
