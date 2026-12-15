import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_message_bubble.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _app(Widget child) => ProviderScope(child: MaterialApp(home: Scaffold(body: SingleChildScrollView(child: child))));

void main() {
  testWidgets('an attached document shows as a card named after the file, even when it is short', (tester) async {
    final message = MessageEntity(
      id: 'u1',
      conversationId: 'c1',
      role: MessageRole.user,
      content: 'Summarise this\n\n```document\nInvoice 2041.pdf\nInvoice 2041 for Kora\nTotal due: \$49.00\n```',
      createdAt: DateTime(2026),
    );
    await tester.pumpWidget(_app(ChatMessageBubble(message: message)));
    expect(find.text('Summarise this'), findsOneWidget);
    expect(find.text('Invoice 2041.pdf'), findsOneWidget);
    expect(find.textContaining('Total due'), findsNothing, reason: 'the text is in the card, not spread in the bubble');
  });
}
