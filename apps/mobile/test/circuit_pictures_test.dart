import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
// ignore: depend_on_referenced_packages
import 'package:image_picker_platform_interface/image_picker_platform_interface.dart';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/visual_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/domain/entities/circuit_reading.dart';
import 'package:corebridge_mobile/presentation/widgets/electronics/circuit_pictures.dart';

Map<String, dynamic> _part(String ref, String what, String value, String sure, [String basis = 'read']) => {'ref': ref, 'type': 'x', 'what': what, 'value': value, 'sure': sure, 'basis': basis};
final _seen = <String, dynamic>{
  'kind': 'schematic',
  'title': 'Low-pass filter with buffer',
  'parts': [_part('R1', 'series resistor at the input', '1k', 'sure'), _part('C1', 'filter capacitor to ground', '160n', 'likely'), _part('U1', 'buffer amplifier', '', 'likely'), _part('R10', 'load resistor', '10 kΩ', 'likely', 'worked_out')],
  'nets': [{'name': 'N1', 'pins': ['R1.2', 'C1.1', 'U1.+'], 'sure': 'sure'}, {'name': 'OUT', 'pins': ['U1.OUT', 'R10.1'], 'sure': 'likely'}],
  'links': <String>[],
  'figures': [{'name': 'input signal', 'value': '5 V', 'sure': 'sure', 'basis': 'read'}],
  'unclear': ['What is the value of U1?', 'What supply voltage does U1 get?', 'What is the value of R10?'],
};

class _Client extends VisualClient {
  _Client() : super('https://test');
  final asked = <({int pictures, String message})>[];
  PictureReading next = PictureReading(seen: CircuitSeen(_seen), design: 'circuit', brief: 'Rebuild this low-pass filter.', cautions: const ['Mind the mains.']);
  @override
  Future<PictureReading> readCircuit(List<VisualPicture> pictures, {String message = '', void Function(String text)? onStatus, CancelToken? cancel}) async {
    asked.add((pictures: pictures.length, message: message));
    onStatus?.call('Sorting the parts and connections…');
    await Future<void>.delayed(const Duration(milliseconds: 50));
    return next;
  }
}

class _Photos extends ImagePickerPlatform {
  final Uint8List bytes;
  final int count;
  _Photos(this.bytes, [this.count = 1]);
  @override
  Future<List<XFile>> getMultiImageWithOptions({MultiImagePickerOptions options = const MultiImagePickerOptions()}) async => [for (var i = 0; i < count; i++) XFile.fromData(bytes, mimeType: 'image/png', name: 'c.png')];
}

class _Host extends StatefulWidget {
  const _Host();
  @override
  State<_Host> createState() => _HostState();
}

class _HostState extends State<_Host> {
  CircuitSeen? seen;
  String brief = '';
  bool busy = false;
  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: AppColors.surface,
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: CircuitPictures(
            words: () => brief, seen: seen, onSeen: (s) => setState(() => seen = s), onBusy: (b) => busy = b, onWords: (w) => brief = '$brief$w',
            onRead: (r) => brief = brief.isEmpty ? r.brief : brief,
          ),
        ),
      );
}

void main() {
  test('a correction answers the question about that part only, and survives a new reading', () {
    final fixed = CircuitSeen(_seen).corrected('U1', 'LM358');
    expect(fixed.unclear, ['What supply voltage does U1 get?', 'What is the value of R10?']);
    final u1 = fixed.parts.firstWhere((p) => p.ref == 'U1');
    expect((u1.value, u1.basis, u1.sure), ('LM358', 'Yours', 'sure'));
    expect(CircuitSeen(_seen).keeping(fixed).parts.firstWhere((p) => p.ref == 'U1').value, 'LM358');
    expect(CircuitSeen(_seen).corrected('R1', '2k').unclear.length, 3, reason: 'R1 is not R10');
    expect(CircuitSeen(_seen).parts[3].basis, 'From its marking');
  });

  testWidgets('a picture is read at once, and the user checks and corrects what ARO read', (t) async {
    final shots = Platform.environment['ARO_SHOTS'];
    var bytes = Uint8List.fromList([0x89, 0x50, 1, 2]);
    if (shots != null) {
      for (final (family, files) in const [('Inter', ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf']), ('MaterialIcons', ['MaterialIcons-Regular.otf'])]) {
        final loader = FontLoader(family);
        for (final f in files) {
          loader.addFont(Future.value(ByteData.sublistView(File('/root/flutter/bin/cache/artifacts/material_fonts/$f').readAsBytesSync())));
        }
        await loader.load();
      }
      final drawn = File('$shots/../sch.png');
      if (drawn.existsSync()) bytes = drawn.readAsBytesSync();
    }
    t.view.devicePixelRatio = 2;
    t.view.physicalSize = const Size(780, 1900);
    addTearDown(t.view.reset);
    AppColors.use(AroPalette.light);
    addTearDown(() => AppColors.use(AroPalette.dark));
    final client = _Client(), key = GlobalKey();
    ImagePickerPlatform.instance = _Photos(bytes);
    await t.pumpWidget(ProviderScope(overrides: [visualClientProvider.overrideWithValue(client)], child: RepaintBoundary(key: key, child: MaterialApp(debugShowCheckedModeBanner: false, theme: AppTheme.light(), home: const _Host()))));
    final host = t.state<_HostState>(find.byType(_Host));
    await t.runAsync(() async { await t.tap(find.byKey(const ValueKey('circuit-gallery'))); await Future<void>.delayed(const Duration(milliseconds: 100)); });
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    expect(client.asked, [(pictures: 1, message: '')]);
    expect((host.brief, host.busy), ('Rebuild this low-pass filter.', false));
    expect(find.text('What ARO read'), findsOneWidget);
    expect(find.text('Mind the mains.'), findsOneWidget);
    if (shots != null) {
      await t.runAsync(() async {
        await precacheImage(MemoryImage(bytes), key.currentContext!);
        await Future<void>.delayed(const Duration(milliseconds: 200));
      });
      await t.pump();
      await t.runAsync(() async {
        final image = await (key.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage(pixelRatio: 2);
        File('$shots/app_pictures.png').writeAsBytesSync((await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List());
      });
    }
    await t.enterText(find.descendant(of: find.byKey(const ValueKey('value-U1')), matching: find.byType(TextField)), 'LM358');
    await t.pump();
    expect(find.text('• What is the value of U1?'), findsNothing);
    expect(find.text('Yours'), findsOneWidget);
    expect((host.seen!.toMap()['parts'] as List)[2], {'ref': 'U1', 'type': 'x', 'what': 'buffer amplifier', 'value': 'LM358', 'sure': 'sure', 'basis': 'user'});

    // Too many pictures, then a picture of something else.
    ImagePickerPlatform.instance = _Photos(bytes, 5);
    await t.runAsync(() async { await t.tap(find.byKey(const ValueKey('circuit-gallery'))); await Future<void>.delayed(const Duration(milliseconds: 100)); });
    await t.pump(const Duration(milliseconds: 100));
    expect((client.asked.last.pictures, host.seen!.parts[2].value), (4, 'LM358'));
    expect(find.textContaining('up to four pictures'), findsOneWidget);
    client.next = const PictureReading(summary: 'A cat on a chair.');
    await t.runAsync(() async { await t.tap(find.byTooltip('Remove picture').first); await Future<void>.delayed(const Duration(milliseconds: 100)); });
    await t.pump(const Duration(milliseconds: 100));
    expect(host.seen, isNull);
    expect(find.textContaining("can't see a circuit or a chip here. A cat on a chair."), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
