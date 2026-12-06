import 'package:corebridge_mobile/core/studios/studio_catalog.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/presentation/screens/model3d_viewer_screen.dart';
import 'package:corebridge_mobile/presentation/screens/three_d_studio_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/asset_widgets.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _app(Widget child, {int? price = 80, List<AroAsset> models = const []}) => ProviderScope(
      overrides: [
        model3dPriceProvider.overrideWith((ref) async => price),
        model3dAssetsProvider.overrideWith((ref) async => models),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: child),
    );

void main() {
  test('the 3D Studio is a preview with its own screen and says what it is built on', () {
    final s = studioById('3d')!;
    expect(s.status, StudioStatus.preview);
    expect(s.route, '/3d-studio');
    expect(s.engineNote, contains('ARO 3D 1.0: built on open models (TripoSG)'));
    expect(s.engineNote, contains('Not available in the EU, the UK or South Korea'));
  });

  test('the licence disclosure names the provider and says Tencent is not affiliated', () {
    expect(aro3dDisclosure, contains(aro3dProvider));
    expect(aro3dDisclosure, contains('Tencent is not affiliated with'));
    expect(aro3dLabel, startsWith('Made with ARO 3D'));
    expect(model3dCategories.map((c) => c.$1), isNot(contains('character')));
  });

  test('the viewer page escapes the link and the title', () {
    final html = modelViewerHtml('https://s.example/m.glb?token=a&b="x"', 'Truck <script>');
    expect(html, contains('data-glb="https://s.example/m.glb?token=a&amp;b=&quot;x&quot;"'));
    // Only the full-detail mesh is shown: lower detail levels and the collision hull are filtered out of the scene.
    expect(html, contains('aro_collision_group'));
    expect(html, contains('aro_lod'));
    expect(html, contains('alt="Truck &lt;script&gt;"'));
    expect(html, contains('@google/model-viewer@3.5.0'));
  });

  test('3D models with a render get a picture thumbnail', () {
    final withThumb = AroAsset(id: 'm', kind: AssetKind.model3d, title: 'Truck', meta: const {'thumbnail_path': 'u/3d/j/thumbnail.png'}, updatedAt: DateTime(2026));
    expect(hasThumbnail(withThumb), isTrue);
    expect(hasThumbnail(AroAsset(id: 'n', kind: AssetKind.model3d, title: 'Old', updatedAt: DateTime(2026))), isFalse);
  });

  testWidgets('3D Studio: shows the price and the disclosure, and asks for a photo first', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app(const ThreeDStudioScreen()));
    await tester.pumpAndSettle();
    expect(find.textContaining('80 credits per model'), findsOneWidget);
    expect(find.textContaining('your credits come back'), findsOneWidget);
    expect(find.text(aro3dDisclosure), findsOneWidget);
    expect(find.byKey(const ValueKey('aro3d-terms')), findsOneWidget);
    expect(find.textContaining('No 3D models yet'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('build3d')));
    await tester.pump();
    expect(find.text('Pick a photo of the object first.'), findsOneWidget);
  });
}
