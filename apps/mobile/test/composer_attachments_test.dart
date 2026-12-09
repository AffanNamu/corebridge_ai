import 'package:corebridge_mobile/domain/entities/chat_attachment.dart';
import 'package:corebridge_mobile/presentation/screens/repo_agent_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/composer_attachments.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const png = ChatAttachment(mimeType: 'image/png', base64Data: 'iVBORw0KGgo=', fileName: 'shot.png');

  test('files are folded into the message in fenced blocks; the bubble gets a short summary', () {
    final out = composeOutgoing(
      '  Fix the login bug  ',
      const [TextAttachment(name: 'auth.dart', text: 'void login() {}'), TextAttachment(name: pastedName, text: 'a\nb\nc')],
      const [png],
    );
    expect(out.typed, 'Fix the login bug');
    expect(out.text, startsWith('Fix the login bug\n\nAttached file: auth.dart\n```dart\nvoid login() {}\n```'));
    expect(out.text, contains('Attached file: Pasted text\n```text\na\nb\nc\n```'));
    expect(out.summary, 'auth.dart · Pasted text (3 lines) · 1 picture');
    expect(out.imagePayload, [
      {'mimeType': 'image/png', 'data': 'iVBORw0KGgo='},
    ]);
  });

  test('a picture alone still sends a message, and backticks in files cannot break the fence', () {
    expect(composeOutgoing('', const [], const [png, png]).text, 'Look at the attached pictures.');
    final out = composeOutgoing('', const [TextAttachment(name: 'README.md', text: '```sh\nrun\n```')], const []);
    expect('```'.allMatches(out.text).length, 2);
    expect(out.summary, 'README.md');
    expect(composeOutgoing('hi', const [], const []).summary, isNull);
  });

  test('a long paste becomes a "Pasted text" chip instead of filling the box', () {
    final input = TextEditingController();
    final attachments = ComposerAttachments()..watch(input);
    input.text = List.filled(12, 'line').join('\n');
    expect(input.text, isEmpty);
    expect(attachments.files.single.name, pastedName);
    expect(attachments.files.single.lines, 12);

    input.text = 'short';
    expect(input.text, 'short');
    final out = attachments.take(input.text);
    expect(out.summary, 'Pasted text (12 lines)');
    expect(attachments.isEmpty, isTrue);
  });

  test('a refused save says why in plain words', () {
    expect(saveFailureMessage(Exception('[cloud_firestore/permission-denied] Missing or insufficient permissions.')),
        contains("the app's database refused it"));
    expect(saveFailureMessage(StateError('offline')), "This task couldn't be saved to your history: offline");
  });

  testWidgets('the attachments view shows file chips and removes them', (tester) async {
    final attachments = ComposerAttachments();
    attachments.files.add(const TextAttachment(name: 'main.dart', text: 'void main() {}'));
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ComposerAttachmentsView(attachments: attachments))));
    expect(find.text('main.dart'), findsOneWidget);
    expect(find.text('1 line · sent with your message'), findsOneWidget);
    await tester.tap(find.byTooltip('Remove'));
    await tester.pump();
    expect(find.text('main.dart'), findsNothing);
  });
}
