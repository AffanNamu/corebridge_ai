import 'chat_attachment.dart';
import 'message_entity.dart';

/// Messages after a picture for which it is still sent along, so ARO can look at it again ("zoom in on the left").
const pictureTurns = 5;

/// The content of a user turn: plain text, or text and picture parts.
Object userContent(String text, List<ChatAttachment> attachments) => attachments.isEmpty
    ? text
    : [
        if (text.trim().isNotEmpty) {'type': 'text', 'text': text},
        for (final a in attachments) {'type': 'image', 'mimeType': a.mimeType, 'data': a.base64Data},
      ];

/// Earlier messages as the router takes them. With [keepPictures], the last pictures of the last [pictureTurns]
/// messages from the user go along; older ones, and those of a chat opened again, are text only.
List<Map<String, dynamic>> historyTurns(List<MessageEntity> history, {required bool keepPictures}) {
  MessageEntity? pictured;
  if (keepPictures) {
    var asked = 0;
    for (final m in history.reversed) {
      if (m.role != MessageRole.user) continue;
      if (++asked > pictureTurns) break;
      if (m.attachments.isNotEmpty) {
        pictured = m;
        break;
      }
    }
  }
  return [
    for (final m in history) {'role': m.role.name, 'content': identical(m, pictured) ? userContent(m.content, m.attachments) : m.content},
  ];
}
