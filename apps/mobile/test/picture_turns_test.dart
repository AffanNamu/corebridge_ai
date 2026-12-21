import 'package:corebridge_mobile/domain/entities/chat_attachment.dart';
import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/domain/entities/picture_turns.dart';
import 'package:flutter_test/flutter_test.dart';

MessageEntity _m(MessageRole role, String text, [List<ChatAttachment> pictures = const []]) => MessageEntity(
    id: text, conversationId: 'c', role: role, content: text, attachments: pictures, createdAt: DateTime(2027));

void main() {
  const a = ChatAttachment(mimeType: 'image/png', base64Data: 'QUFB', fileName: 'a.png');
  const b = ChatAttachment(mimeType: 'image/jpeg', base64Data: 'QkJC', fileName: 'b.jpg');

  test('the last picture goes along with a follow-up; older ones stay text', () {
    final turns = historyTurns([
      _m(MessageRole.user, 'first', const [a]),
      _m(MessageRole.assistant, 'A cat.'),
      _m(MessageRole.user, 'second', const [b]),
      _m(MessageRole.assistant, 'A dog.'),
    ], keepPictures: true);
    expect(turns[0], {'role': 'user', 'content': 'first'});
    expect(turns[2], {
      'role': 'user',
      'content': [
        {'type': 'text', 'text': 'second'},
        {'type': 'image', 'mimeType': 'image/jpeg', 'data': 'QkJC'},
      ],
    });
  });

  test('a new picture replaces the earlier one, and after $pictureTurns more messages it is no longer sent', () {
    final first = _m(MessageRole.user, 'look', const [a]);
    expect(historyTurns([first], keepPictures: false).single['content'], 'look');
    List<Map<String, dynamic>> after(int n) => historyTurns([first, for (var i = 1; i <= n; i++) _m(MessageRole.user, 'q$i')], keepPictures: true);
    expect(after(pictureTurns - 1).first['content'], isA<List<Object?>>());
    expect(after(pictureTurns).first['content'], 'look');
  });

  test('a message that is only a picture has no empty text part', () {
    expect(userContent('', const [a]), [
      {'type': 'image', 'mimeType': 'image/png', 'data': 'QUFB'},
    ]);
    expect(userContent('hi', const []), 'hi');
  });
}
