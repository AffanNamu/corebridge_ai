import '../../core/utils/cancel_token.dart';
import '../entities/ai_stream_event.dart';
import '../entities/chat_attachment.dart';
import '../entities/message_entity.dart';
import '../entities/user_api_keys.dart';
import '../entities/work_step.dart';
import '../repositories/conversation_repository.dart';
import '../repositories/user_settings_repository.dart';

/// A wait shorter than this before the answer starts gets no "Thought for…" step (unless the model showed its reasoning).
const thinkStepMinMs = 3000;

class SendMessageUseCase {
  final ConversationRepository _conversationRepository;
  final UserSettingsRepository _userSettingsRepository;

  SendMessageUseCase(this._conversationRepository, this._userSettingsRepository);

  Stream<AiStreamEvent> call({
    required String uid,
    required String conversationId,
    required String userMessage,
    required List<MessageEntity> history,
    required String provider,
    // For provider 'aro': which ARO capability ('auto', 'aro-code', ...).
    String? aroModel,
    List<ChatAttachment> attachments = const [],
    bool thinkingEnabled = false,
    bool webSearch = false,
    String? mode,
    bool knowledgeOnly = false,
    bool verify = false,
    bool orchestrate = true,
    Map<String, dynamic>? discussion,
    CancelToken? cancelToken,
  }) async* {
    if (provider == 'aro' && attachments.isNotEmpty && aroModel != 'auto' && aroModel != 'aro-vision') {
      throw StateError('ARO 1.5 reads text only. To send images, pick ARO 1.5 (Auto), or Claude, ChatGPT, Gemini or Qwen.');
    }

    final apiKeys = await _userSettingsRepository.getApiKeys(uid);
    // ARO 1.5 runs on ARO AI's own server — no user key involved.
    // A key saved on the server isn't sent: the server uses it when the request has none.
    final apiKey = UserApiKeys.requiresKey(provider) ? (apiKeys.forProvider(provider) ?? '') : '';

    if (UserApiKeys.requiresKey(provider) && !apiKeys.hasKeyFor(provider)) {
      throw StateError('No API key set for $provider. Add one in Settings → AI Providers.');
    }

    final model = provider == 'aro'
        ? (aroModel ?? 'auto')
        : apiKeys.modelFor(provider, hasImages: attachments.isNotEmpty);

    await _conversationRepository.appendMessage(
      conversationId: conversationId,
      role: MessageRole.user,
      content: userMessage,
    );

    final historyMaps = history.map((m) => {'role': m.role.name, 'content': m.content}).toList();
    final contentBuffer = StringBuffer();
    final thinkingBuffer = StringBuffer();
    String servedBy = provider;
    String servedModel = model;
    var steps = <WorkStep>[];
    // "Thought for 8s": from the last step (or the send) to the first word of the answer.
    var waitingSince = DateTime.now();
    var answerStarted = false;

    await for (final event in _conversationRepository.streamAssistantReply(
      conversationId: conversationId,
      provider: provider,
      model: model,
      history: historyMaps,
      userMessage: userMessage,
      attachments: attachments,
      apiKey: apiKey,
      thinkingEnabled: thinkingEnabled,
      webSearch: webSearch,
      mode: mode,
      knowledgeOnly: knowledgeOnly,
      verify: verify,
      orchestrate: orchestrate,
      discussion: discussion,
      cancelToken: cancelToken,
    )) {
      if (event.type == AiStreamEventType.content && !answerStarted) {
        answerStarted = true;
        final ms = DateTime.now().difference(waitingSince).inMilliseconds;
        if (thinkingBuffer.isNotEmpty || ms >= thinkStepMinMs) {
          final step = WorkStep(id: 'think', kind: 'think', title: 'Thought for ${stepDuration(ms)}', ms: ms);
          steps = WorkStep.upsert(steps, step);
          yield AiStreamEvent(type: AiStreamEventType.step, step: step);
        }
      }
      switch (event.type) {
        case AiStreamEventType.content:
          contentBuffer.write(event.text);
        case AiStreamEventType.thinking:
          thinkingBuffer.write(event.text);
        case AiStreamEventType.meta:
          servedBy = event.servedBy ?? servedBy;
          servedModel = event.model ?? servedModel;
        case AiStreamEventType.step:
          steps = WorkStep.upsert(steps, event.step!);
          waitingSince = DateTime.now();
        case AiStreamEventType.saved:
        case AiStreamEventType.memory:
          break;
      }
      yield event;
    }

    if (contentBuffer.isNotEmpty) {
      final saved = await _conversationRepository.appendMessage(
        conversationId: conversationId,
        role: MessageRole.assistant,
        content: contentBuffer.toString(),
        thinking: thinkingBuffer.isEmpty ? null : thinkingBuffer.toString(),
        provider: provider,
        model: servedModel,
        servedBy: servedBy,
        steps: WorkStep.settle(steps),
      );
      final savedId = saved.when(success: (message) => message.id, error: (_) => null);
      if (savedId != null && savedId.isNotEmpty) {
        yield AiStreamEvent(type: AiStreamEventType.saved, messageId: savedId, servedBy: servedBy, model: servedModel);
      }
    }
  }
}
