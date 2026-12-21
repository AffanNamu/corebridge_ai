// Admin → Free access: add a tester by email, see the list, remove them.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/screens/admin_free_access.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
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

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    for (final family in ['Inter', 'Roboto', 'FlutterTest']) {
      await _font(family, roboto);
    }
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    Directory(_shots!).createSync(recursive: true);
  });

  testWidgets('adds a tester by email, lists them, removes them', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final people = <Map<String, dynamic>>[
      {'email': 'owner@example.com', 'kind': 'admin', 'active': true, 'linked': true},
    ];
    final calls = <String>[];
    Future<dynamic> call(String action, [Map<String, dynamic> params = const {}]) async {
      calls.add('$action ${params['email'] ?? ''} ${params['on'] ?? ''}'.trim());
      if (action == 'freeAccessSet') {
        if (params['on'] == false) {
          people.removeWhere((p) => p['email'] == params['email']);
        } else {
          people.add({'email': (params['email'] as String).toLowerCase(), 'kind': 'tester', 'note': params['note'], 'active': true, 'linked': false});
        }
      }
      return {'people': [...people]};
    }

    final shot = GlobalKey();
    await t.pumpWidget(RepaintBoundary(
      key: shot,
      child: MaterialApp(theme: AppTheme.dark(), home: Scaffold(appBar: AppBar(title: const Text('Admin')), body: FreeAccessTab(call: call))),
    ));
    await t.pumpAndSettle();
    expect(find.text('owner@example.com'), findsOneWidget);
    expect(find.byTooltip('Remove'), findsNothing); // the admin can't be removed here

    await t.enterText(find.byKey(const Key('free-email')), 'Tester@Example.com');
    await t.enterText(find.widgetWithText(TextField, 'Note (optional), e.g. QA team'), 'QA team');
    await t.tap(find.byKey(const Key('free-add')));
    await t.pumpAndSettle();
    expect(find.text('tester@example.com'), findsOneWidget);
    expect(find.text('QA team · No end date · Not signed in yet'), findsOneWidget);
    expect(find.textContaining('can now use everything for free'), findsOneWidget);

    if (_shots != null) {
      await t.runAsync(() async {
        final boundary = shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage(pixelRatio: 2);
        final png = await image.toByteData(format: ui.ImageByteFormat.png);
        File('$_shots/admin-free-access.png').writeAsBytesSync(png!.buffer.asUint8List());
      });
    }

    await t.tap(find.byTooltip('Remove'));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(FilledButton, 'Remove'));
    await t.pumpAndSettle();
    expect(find.text('tester@example.com'), findsNothing);
    expect(calls, ['freeAccessList', 'freeAccessSet Tester@Example.com true', 'freeAccessSet tester@example.com false']);
  });
}
