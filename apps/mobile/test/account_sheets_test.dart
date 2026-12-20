import 'package:corebridge_mobile/core/network/account_client.dart';
import 'package:corebridge_mobile/core/network/jobs_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/screens/admin_screen.dart';
import 'package:corebridge_mobile/presentation/screens/auth_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/account_sheets.dart';
import 'package:corebridge_mobile/presentation/widgets/terms_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _host(Widget child) => MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: child));

void main() {
  testWidgets('contact us: needs a message, sends topic, message and reply email', (tester) async {
    final sent = <List<String>>[];
    var done = 0;
    await tester.pumpWidget(_host(ContactForm(
      email: 'ada@example.com',
      onSend: (t, m, e) async => sent.add([t, m, e]),
      onDone: () => done++,
    )));
    await tester.tap(find.byKey(const ValueKey('contact-send')));
    await tester.pump();
    expect(find.text('Please write a little more.'), findsOneWidget);
    expect(sent, isEmpty);

    await tester.enterText(find.byKey(const ValueKey('contact-message')), 'Please send me a copy of my data.');
    await tester.tap(find.byKey(const ValueKey('contact-send')));
    await tester.pumpAndSettle();
    expect(sent, [
      ['privacy', 'Please send me a copy of my data.', 'ada@example.com'],
    ]);
    expect(done, 1);
  });

  testWidgets('contact us: a server refusal is shown, not swallowed', (tester) async {
    await tester.pumpWidget(_host(ContactForm(
      email: '',
      onSend: (t, m, e) async => throw Exception('You have sent 5 messages today.'),
      onDone: () => fail('should not close'),
    )));
    await tester.enterText(find.byKey(const ValueKey('contact-message')), 'Hello there');
    await tester.tap(find.byKey(const ValueKey('contact-send')));
    await tester.pumpAndSettle();
    expect(find.text('You have sent 5 messages today.'), findsOneWidget);
  });

  testWidgets('delete my account: only after DELETE is typed', (tester) async {
    bool? result;
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.dark(),
      home: Builder(
        builder: (context) => TextButton(
          onPressed: () async => result = await showDialog<bool>(context: context, builder: (_) => const DeleteAccountDialog()),
          child: const Text('open'),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.textContaining('cannot be undone'), findsOneWidget);
    final confirm = find.byKey(const ValueKey('delete-account-confirm'));
    expect(tester.widget<TextButton>(confirm).onPressed, isNull);
    await tester.enterText(find.byKey(const ValueKey('delete-confirm')), 'delete it');
    await tester.pump();
    expect(tester.widget<TextButton>(confirm).onPressed, isNull);
    await tester.enterText(find.byKey(const ValueKey('delete-confirm')), 'DELETE');
    await tester.pump();
    await tester.tap(confirm);
    await tester.pumpAndSettle();
    expect(result, isTrue);
  });

  testWidgets('the log-in screen links to the terms and the privacy policy', (tester) async {
    var terms = 0, privacy = 0;
    await tester.pumpWidget(_host(LegalLinks(lead: 'By continuing you agree to the', onTerms: () => terms++, onPrivacy: () => privacy++)));
    await tester.tap(find.byKey(const ValueKey('legal-terms')));
    await tester.tap(find.byKey(const ValueKey('legal-privacy')));
    expect([terms, privacy], [1, 1]);
    expect(find.text('ARO AI is for people 18 and older.'), findsOneWidget);
  });

  testWidgets('required terms: no close button, the other choice is "Sign out"', (tester) async {
    var closed = 0;
    await tester.pumpWidget(_host(TermsSheetView(
      doc: const LegalDoc(id: 'aro-ai-terms', title: 'ARO AI terms of service', version: '2026-12-07', isMarkdown: true, body: 'Hello'),
      readOnly: false,
      canClose: false,
      declineLabel: 'Sign out',
      onAccept: () async {},
      onClose: () => closed++,
    )));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Close'), findsNothing);
    await tester.tap(find.text('Sign out'));
    expect(closed, 1);
  });

  testWidgets('ARO AI terms: "I agree" stays off until "I am 18 or older" is ticked', (tester) async {
    var accepted = 0;
    await tester.pumpWidget(_host(TermsSheetView(
      doc: const LegalDoc(id: 'aro-ai-terms', title: 'ARO AI terms of service', version: '2026-12-20', isMarkdown: true, body: 'Adults only'),
      readOnly: false,
      canClose: false,
      declineLabel: 'Sign out',
      onAccept: () async => accepted++,
      onClose: () {},
    )));
    await tester.pumpAndSettle();
    expect(find.text('I am 18 or older'), findsOneWidget);
    final agree = find.byKey(const ValueKey('accept-terms'));
    expect(tester.widget<FilledButton>(agree).onPressed, isNull);
    await tester.tap(agree);
    expect(accepted, 0);
    await tester.tap(find.byKey(const ValueKey('adult-check')));
    await tester.pump();
    expect(tester.widget<FilledButton>(agree).onPressed, isNotNull);
    await tester.tap(agree);
    await tester.pumpAndSettle();
    expect(accepted, 1);
    // Other documents (ARO 3D) and read-only views don't ask for the age.
    await tester.pumpWidget(_host(TermsSheetView(
      doc: const LegalDoc(id: 'aro-ai-terms', title: 'T', version: '2026-12-20', isMarkdown: true, body: 'x', accepted: true),
      readOnly: true,
      onAccept: () async {},
      onClose: () {},
    )));
    await tester.pumpAndSettle();
    expect(find.text('I am 18 or older'), findsNothing);
  });

  test('account deletion covers every Firestore collection the rules give users', () {
    expect(ownedCollections.keys, containsAll(['conversations', 'artifacts', 'files', 'projects', 'agentSessions']));
    expect(ownedCollections['conversations'], ['items']);
    expect(ownedCollections['artifacts'], ['versions']);
  });

  testWidgets('admin: the RunPod balance card says when the key cannot read billing, and when alerts are off', (tester) async {
    await tester.pumpWidget(_host(const GpuBalanceCard(balance: {'has_key': true, 'usd': null, 'floor_usd': 0.3, 'alerts_set_up': false})));
    expect(find.textContaining("can't read it"), findsOneWidget);
    expect(find.textContaining('ARO_ALERT_WEBHOOK_URL'), findsOneWidget);
    await tester.pumpWidget(_host(const GpuBalanceCard(balance: {'has_key': true, 'usd': 0.12, 'floor_usd': 0.3, 'alerts_set_up': true})));
    expect(find.text(r'RunPod balance: $0.12'), findsOneWidget);
    expect(find.textContaining('Top up RunPod'), findsOneWidget);
  });
}

