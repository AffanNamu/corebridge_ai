import '../../core/error/failures.dart';
import '../../core/utils/cancel_token.dart';
import '../entities/ai_stream_event.dart';
import '../entities/chat_attachment.dart';
import '../entities/conversation_entity.dart';
import '../entities/message_entity.dart';
import '../entities/work_step.dart';

abstract class ConversationRepository {
  Stream<List<ConversationEntity>> watchConversations(String ownerId, {String? projectId});
  Stream<List<MessageEntity>> watchMessages(String conversationId, {int limit});
  Future<Result<ConversationEntity>> createConversation({
    required String ownerId,
    String? projectId,
    required String title,
  });
  Future<Result<void>> deleteConversation(String conversationId);

  /// Renames, pins or archives a conversation (only the fields given change; its place by date is kept).
  Future<Result<void>> updateConversation(String conversationId, {String? title, bool? pinned, bool? archived});
  Future<Result<MessageEntity>> appendMessage({
    required String conversationId,
    required MessageRole role,
    required String content,
    String? thinking,
    String? provider,
    String? model,
    String? servedBy,
    List<WorkStep> steps = const [],
  });

  /// Saves the user's 👍 (1) / 👎 (-1) and optional better answer.
  Future<Result<void>> rateMessage({
    required String conversationId,
    required String messageId,
    required int rating,
    String? correction,
  });
  Stream<AiStreamEvent> streamAssistantReply({
    required String conversationId,
    required String provider,
    required String model,
    required List<Map<String, dynamic>> history,
    required String userMessage,
    required List<ChatAttachment> attachments,
    required String apiKey,
    bool thinkingEnabled,
    bool webSearch,
    String? mode,
    bool knowledgeOnly,
    bool verify,
    bool orchestrate,
    Map<String, dynamic>? discussion,

    /// The Studio the user asked from ("Ask ARO").
    String? place,
    CancelToken? cancelToken,
  });
}
