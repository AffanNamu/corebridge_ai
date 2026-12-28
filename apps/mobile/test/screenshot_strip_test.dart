import 'dart:convert';

import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/presentation/widgets/screenshot_strip.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'pictures.dart';

void main() {
  final items = [
    {'path': '/', 'view': 'desktop', 'url': 'https://storage.example/a.jpg?token=t'},
    {'path': '/', 'view': 'phone', 'url': 'https://storage.example/b.jpg?token=t'},
    {'path': '/x', 'view': 'desktop', 'url': 'javascript:alert(1)'},
  ];

  test('parses screenshot items and ignores bad links', () {
    final shots = AgentScreenshot.listFrom(jsonEncode(items));
    expect(shots.map((s) => s.label), ['Desktop · /', 'Phone · /']);
    expect(AgentScreenshot.listFrom('not json'), isEmpty);
    expect(AgentScreenshot.listFrom(null), isEmpty);
    // Saved sessions keep the links.
    final item = AgentTimelineItem(kind: 'screenshots', text: '2 screenshots', detail: jsonEncode(items), at: DateTime(2026, 12, 1));
    expect(AgentTimelineItem.fromMap(item.toMap()).detail, item.detail);
  });

  testWidgets('thumbnails in the timeline open a full-screen viewer', (tester) async {
    final item = AgentTimelineItem(kind: 'screenshots', text: '2 screenshots from the browser check', detail: jsonEncode(items), at: DateTime(2026, 12, 1));
    await tester.pumpWidget(MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: ScreenshotStrip(item: item))));
    await tester.pump();
    expect(find.text('2 screenshots from the browser check'), findsOneWidget);
    expect(find.text('Desktop · /'), findsOneWidget);
    expect(find.text('Phone · /'), findsOneWidget);
    expect(pictures, findsNWidgets(2));

    await tester.tap(find.byKey(const Key('screenshot-1')));
    await tester.pumpAndSettle();
    expect(find.text('2 / 2'), findsOneWidget);
    expect(find.byType(InteractiveViewer), findsOneWidget);
    expect(find.widgetWithText(AppBar, 'Phone · /'), findsOneWidget);
  });
}
