import 'package:corebridge_mobile/core/network/jobs_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/widgets/terms_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const _doc = LegalDoc(
  id: 'aro-3d',
  title: 'ARO 3D terms of use',
  version: '2026-12-06',
  isMarkdown: true,
  body: '## 1. Who provides the service\n\nARO 3D is provided by **Nassara CoreTech Ventures**.\n\n## 2. Where ARO 3D is offered\n\nNot in the EU.',
);

Widget _host(Widget child) => MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: child));

void main() {
  test('a 428 terms_required answer becomes a TermsRequiredException with the document and version', () {
    final e = TermsRequiredException.fromMap(const {
      'error': 'Please read and accept the ARO 3D terms of use first.', 'code': 'terms_required', 'doc': 'aro-3d', 'version': '2026-12-06',
      'title': 'ARO 3D terms of use',
    });
    expect(e.doc, 'aro-3d');
    expect(e.version, '2026-12-06');
    expect(e.toString(), contains('accept the ARO 3D terms'));
    final d = LegalDoc.fromMap(const {'id': 'tencent-flashvdm-license', 'format': 'text', 'body': 'X', 'version': '2025-03-19', 'title': 'L'});
    expect(d.isMarkdown, isFalse);
    expect(d.accepted, isNull);
  });

  testWidgets('the terms sheet shows the text and records "I agree"', (tester) async {
    var accepted = 0;
    var licence = 0;
    await tester.pumpWidget(_host(TermsSheetView(
      doc: _doc,
      readOnly: false,
      onAccept: () async => accepted++,
      onClose: () {},
      onOpenLicence: () => licence++,
    )));
    await tester.pumpAndSettle();
    expect(find.text('ARO 3D terms of use'), findsOneWidget);
    expect(find.text('Version 2026-12-06'), findsOneWidget);
    expect(find.textContaining('Nassara CoreTech Ventures'), findsOneWidget);
    await tester.tap(find.text('Read the Tencent licence'));
    expect(licence, 1);
    await tester.tap(find.byKey(const ValueKey('accept-terms')));
    await tester.pumpAndSettle();
    expect(accepted, 1);
  });

  testWidgets('read-only (already accepted) has no "I agree" button; a failed accept shows why', (tester) async {
    await tester.pumpWidget(_host(TermsSheetView(
      doc: const LegalDoc(id: 'aro-3d', title: 'T', version: '2026-12-06', isMarkdown: true, body: 'x', accepted: true),
      readOnly: true,
      onAccept: () async {},
      onClose: () {},
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('accept-terms')), findsNothing);
    expect(find.textContaining('you accepted these terms'), findsOneWidget);

    await tester.pumpWidget(_host(TermsSheetView(
      doc: _doc,
      readOnly: false,
      onAccept: () async => throw Exception('These terms have changed. Read the new version.'),
      onClose: () {},
    )));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('accept-terms')));
    await tester.pumpAndSettle();
    expect(find.text('These terms have changed. Read the new version.'), findsOneWidget);
  });
}
