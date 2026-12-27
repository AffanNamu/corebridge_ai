import 'package:corebridge_mobile/core/studios/studio_catalog.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/presentation/screens/image_studio_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _app(Widget child, {int? price = 10, int? best, List<AroAsset> images = const []}) => ProviderScope(
      overrides: [
        imagePriceProvider.overrideWith((ref) async => price),
        imageBestPriceProvider.overrideWith((ref) async => best),
        imageAssetsProvider.overrideWith((ref) async => images),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: child),
    );

void main() {
  test('the Image Studio is a preview with its own screen and names its open model', () {
    final s = studioById('image')!;
    expect(s.status, StudioStatus.preview);
    expect(s.route, '/image-studio');
    expect(s.engineNote, contains('FLUX.2 [klein] 4B'));
    expect(s.engineNote, contains('Apache-2.0'));
    expect(s.engineNote, isNot(contains('FLUX.1')));
    expect(aroImageDisclosure, contains('AI-generated'));
    expect(imageShapes.map((s) => s.$1), ['square', 'portrait', 'landscape', 'wide', 'tall']);
  });

  test('an edit keeps the shape of the photo until another one is picked', () {
    expect(imageShapeFor(null, edit: false), 'square');
    expect(imageShapeFor(null, edit: true), 'photo');
    expect(imageShapeFor('wide', edit: true), 'wide');
    expect(imageShapeFor('photo', edit: false), 'square');
  });

  testWidgets('Image Studio: price follows the count, rules are shown, and a description is asked for first', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app(const ImageStudioScreen()));
    await tester.pumpAndSettle();
    expect(find.textContaining('10 credits (10 per image)'), findsOneWidget);
    expect(find.text(aroImageRules), findsOneWidget);
    expect(find.text('Quality'), findsNothing, reason: 'offered only where the server has it');
    expect(find.text(aroImageDisclosure), findsOneWidget);
    expect(find.textContaining('No images yet'), findsOneWidget);
    await tester.tap(find.text('3'));
    await tester.pumpAndSettle();
    expect(find.textContaining('30 credits (10 per image)'), findsOneWidget);
    expect(find.text('Make 3 images'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('shape-wide')));
    await tester.tap(find.byKey(const ValueKey('make-image')));
    await tester.pump();
    expect(find.text('Describe the picture you want.'), findsOneWidget);
  });

  testWidgets('Image Studio: the best quality is offered with its own price and time', (tester) async {
    tester.view.physicalSize = const Size(400, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app(const ImageStudioScreen(), best: 20));
    await tester.pumpAndSettle();
    expect(find.textContaining('10 credits (10 per image)'), findsOneWidget);
    await tester.tap(find.text('Best'));
    await tester.pumpAndSettle();
    expect(find.textContaining('20 credits (20 per image). Usually one to two minutes'), findsOneWidget);
    expect(find.text(aroImageBestDisclosure), findsOneWidget);
    await tester.tap(find.text('Standard'));
    await tester.pumpAndSettle();
    expect(find.textContaining('10 credits (10 per image). Usually under a minute'), findsOneWidget);
  });

  test('the price of an engine comes from the list of the server', () {
    final engines = [{'id': 'image.generate', 'credits_per_job': 10}];
    expect(imagePriceOf(engines, 'image.generate'), 10);
    expect(imagePriceOf(engines, 'image.best'), isNull);
  });
}
