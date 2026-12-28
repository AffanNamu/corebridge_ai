import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/l10n/ui.dart';
import '../../core/network/aro_keys_client.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/discussion_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/cancel_token.dart';
import '../../domain/entities/ai_stream_event.dart';
import '../../domain/entities/chat_attachment.dart';
import '../../domain/entities/discussion.dart';
import '../../domain/entities/message_entity.dart';
import '../../domain/entities/practice.dart';
import '../../domain/entities/work_step.dart';
import '../widgets/chat_home.dart';
import '../widgets/repo_picker.dart' show openRepoFromChat;
import '../widgets/chat_composer.dart';
import '../widgets/model_selector_bar.dart';
import '../widgets/chat_message_bubble.dart';
import '../widgets/discuss_widgets.dart';
import '../widgets/glass.dart';
import 'connected_tools_screen.dart';
import 'practice_screen.dart';
import '../widgets/message_queue.dart';
import '../widgets/studio_card.dart';

class ChatScreen extends ConsumerStatefulWidget {
  /// The Studio this chat was opened from with "Ask ARO" (screens/ask_aro_screen.dart), which draws its own top bar.
  final String? place;
  const ChatScreen({super.key, this.place});

  @override
  ConsumerState<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends ConsumerState<ChatScreen> {
  final List<MessageEntity> _messages = [];
  final Set<String> _errorMessageIds = {};
  final ScrollController _scrollController = ScrollController();
  bool _isSending = false;
  bool _isLoadingHistory = false;
  bool _showScrollToBottom = false;
  String? _conversationId;
  Future<void>? _conversationCreation;
  CancelToken? _activeCancelToken;

  /// Messages sent while ARO was still answering, in order (docs/MESSAGE_QUEUE.md).
  final List<({String text, List<ChatAttachment> attachments})> _queue = [];

  /// The Studio made for the newest message, shown under its answer, and those the user closed in this chat.
  StudioHint? _studio;
  final Set<String> _closedStudios = {};

  static const double _scrollButtonThreshold = 200;

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_handleScroll);

    _conversationId = ref.read(activeConversationIdProvider);

    if (_conversationId != null) {
      _loadExistingConversation(_conversationId!);
    } else {
      // A new chat starts without a text under discussion.
      Future.microtask(() => ref.read(activeDiscussionProvider.notifier).state = null);
    }

    // "Discuss this" from Library or Artifacts: open the Discuss sheet with that text.
    final toDiscuss = ref.read(discussPrefillProvider);
    if (toDiscuss != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        ref.read(discussPrefillProvider.notifier).state = null;
        if (mounted) _startDiscussion(toDiscuss);
      });
    }

    if (!ref.read(defaultProviderAppliedProvider)) {
      _applyDefaultProviderIfSet();
    }

    final draft = ref.read(draftMessageProvider);
    if (draft.trim().isNotEmpty) {
      ref.read(draftMessageProvider.notifier).state = '';
      WidgetsBinding.instance.addPostFrameCallback((_) => _send(draft, []));
    }
  }

  void _handleScroll() {
    if (!_scrollController.hasClients) return;
    final distanceFromBottom = _scrollController.position.maxScrollExtent - _scrollController.offset;
    final shouldShow = distanceFromBottom > _scrollButtonThreshold;
    if (shouldShow != _showScrollToBottom) {
      setState(() => _showScrollToBottom = shouldShow);
    }
  }

  void _scrollToBottom({bool animate = true}) {
    if (!_scrollController.hasClients) return;
    final target = _scrollController.position.maxScrollExtent;
    if (animate) {
      _scrollController.animateTo(target, duration: const Duration(milliseconds: 300), curve: Curves.easeOut);
    } else {
      _scrollController.jumpTo(target);
    }
  }

  /// If the user set a default provider in API Providers, switch the
  /// picker to it once per app session. Runs regardless of whether a
  /// default is found, so we don't keep re-fetching on every ChatScreen
  /// visit — see defaultProviderAppliedProvider's doc comment.
  Future<void> _applyDefaultProviderIfSet() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;

    try {
      final apiKeys = await ref.read(userSettingsRepositoryProvider).getApiKeys(uid);
      // Keys from before they were kept on the server move there once (and leave Firestore).
      unawaited(moveProviderKeysToServer(
        client: ref.read(aroKeysClientProvider),
        save: (k) => ref.read(userSettingsRepositoryProvider).saveApiKeys(uid, k),
        keys: apiKeys,
      ).then((_) {}, onError: (_) {}));
      ref.read(connectedProvidersProvider.notifier).state = apiKeys.connectedHub;
      final defaultProvider = apiKeys.defaultProvider;
      if (defaultProvider != null && defaultProvider.isNotEmpty) {
        final match = availableModels.where((m) => m.provider == defaultProvider);
        if (match.isNotEmpty) {
          ref.read(selectedModelProvider.notifier).state = match.first;
        }
      }
    } finally {
      ref.read(defaultProviderAppliedProvider.notifier).state = true;
    }
  }

  Future<void> _loadExistingConversation(String conversationId) async {
    setState(() => _isLoadingHistory = true);
    try {
      final messages = await ref.read(conversationRepositoryProvider).watchMessages(conversationId).first;
      Discussion? discussion;
      try {
        discussion = await ref.read(discussionStoreProvider).load(conversationId);
      } catch (_) {
        discussion = null;
      }
      if (mounted) ref.read(activeDiscussionProvider.notifier).state = discussion;
      if (mounted) {
        setState(() {
          _messages.clear();
          _messages.addAll(messages);
        });
        // Resuming from History should land on the last message, not
        // the top of a long conversation — jump (no animation) since
        // this is an initial load, not a live update.
        WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom(animate: false));
      }
    } finally {
      if (mounted) setState(() => _isLoadingHistory = false);
    }
  }

  String _titleFrom(String firstMessage) {
    final oneLine = firstMessage.replaceAll('\n', ' ').trim();
    if (oneLine.length <= 48) return oneLine;
    return '${oneLine.substring(0, 48).trim()}…';
  }

  /// The plan card at [index] was declined: ask the same question again, answered in chat.
  void _answerInChat(int index) {
    final question = _messages.take(index).lastWhere((m) => m.role == MessageRole.user, orElse: () => _messages[index]);
    if (question.role == MessageRole.user && question.content.trim().isNotEmpty) {
      _send(question.content, const [], orchestrate: false);
    }
  }

  /// Sends a message, or lets it wait its turn while ARO is still answering.
  void _sendOrQueue(String text, List<ChatAttachment> attachments) {
    if (text.trim().isEmpty && attachments.isEmpty) return;
    if (_isSending) {
      setState(() => _queue.add((text: text, attachments: attachments)));
    } else {
      _send(text, attachments);
    }
  }

  void _sendNextWaiting() {
    if (_isSending || _queue.isEmpty) return;
    final next = _queue.removeAt(0);
    unawaited(_send(next.text, next.attachments));
  }

  /// [orchestrate] false: answer in chat even when the request could be a background plan.
  Future<void> _send(String text, List<ChatAttachment> attachments, {bool orchestrate = true}) async {
    if (text.trim().isEmpty && attachments.isEmpty) return;
    if (_isSending) return;

    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;

    final selectedModel = ref.read(selectedModelProvider);
    final thinkingEnabled = selectedModel.supportsThinking && ref.read(thinkingModeEnabledProvider);
    final webSearch = ref.read(webSearchEnabledProvider);
    final chatMode = ref.read(chatModeProvider);
    final knowledgeOnly = ref.read(knowledgeOnlyProvider);
    final verify = ref.read(verifyAnswersProvider);
    final discussion = ref.read(activeDiscussionProvider);

    final userMessageId = DateTime.now().millisecondsSinceEpoch.toString();

    setState(() {
      _isSending = true;
      _studio = null;
      _messages.add(MessageEntity(
        id: userMessageId,
        conversationId: _conversationId ?? '',
        role: MessageRole.user,
        content: text,
        attachments: attachments,
        createdAt: DateTime.now(),
      ));
    });
    // Sending is a deliberate user action — always follow to the bottom
    // for it, regardless of where they'd scrolled to.
    WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom());

    // The reply's id switches to its Firestore id once it's saved, so the
    // 👍/👎 buttons can update the stored message.
    var placeholderId = '${DateTime.now().millisecondsSinceEpoch}-assistant';
    setState(() {
      _messages.add(MessageEntity(
        id: placeholderId,
        conversationId: _conversationId ?? '',
        role: MessageRole.assistant,
        content: '',
        isStreaming: true,
        createdAt: DateTime.now(),
      ));
    });

    // The message is already on screen; a new conversation is saved now (that waits for the server).
    if (_conversationId == null) {
      if (_conversationCreation != null) {
        await _conversationCreation;
      } else {
        _conversationCreation = ref.read(conversationRepositoryProvider).createConversation(
              ownerId: uid,
              title: _titleFrom(text.isEmpty ? 'Image' : text),
            ).then((result) {
          result.when(
            success: (conversation) {
              _conversationId = conversation.id;
              ref.read(activeConversationIdProvider.notifier).state = conversation.id;
              // The text under discussion is saved with the new conversation, so History brings it back.
              if (discussion != null) ref.read(discussionStoreProvider).save(conversation.id, discussion).catchError((Object _) {});
            },
            error: (failure) {
              _conversationId = 'local-${DateTime.now().millisecondsSinceEpoch}';
            },
          );
        }).catchError((Object _) {
          _conversationId ??= 'local-${DateTime.now().millisecondsSinceEpoch}';
        });
        await _conversationCreation;
      }
    }
    if (!mounted) return;

    final cleanHistory = _messages
        .where((m) => m.id != placeholderId && m.id != userMessageId && !_errorMessageIds.contains(m.id))
        .toList();

    final cancelToken = CancelToken();
    _activeCancelToken = cancelToken;

    final sendMessageUseCase = ref.read(sendMessageUseCaseProvider);

    try {
      await for (final AiStreamEvent event in sendMessageUseCase(
        uid: uid,
        conversationId: _conversationId!,
        userMessage: text,
        history: cleanHistory,
        provider: selectedModel.provider,
        aroModel: selectedModel.aroModel,
        attachments: attachments,
        thinkingEnabled: thinkingEnabled,
        webSearch: webSearch,
        mode: chatMode,
        knowledgeOnly: knowledgeOnly,
        verify: verify,
        orchestrate: orchestrate,
        discussion: discussion?.toRequest(),
        place: widget.place,
        cancelToken: cancelToken,
      )) {
        final index = _messages.indexWhere((m) => m.id == placeholderId);
        if (index == -1) continue;

        switch (event.type) {
          case AiStreamEventType.thinking:
            setState(() {
              _messages[index] = _messages[index].copyWith(
                thinking: _messages[index].thinking + event.text,
                isThinkingStreaming: true,
              );
            });
          case AiStreamEventType.content:
            setState(() {
              _messages[index] = _messages[index].copyWith(
                content: _messages[index].content + event.text,
                isThinkingStreaming: false,
              );
            });
          case AiStreamEventType.meta:
            setState(() {
              _messages[index] = _messages[index].copyWith(
                provider: selectedModel.provider,
                servedBy: event.servedBy,
                model: event.model,
              );
            });
            _showRouterNotice(event);
            _offerConnect(event);
            _offerOpenRepo(event, placeholderId);
            final hint = StudioHint.fromMap(event.studio);
            if (hint != null && !_closedStudios.contains(hint.studio)) _studio = hint;
            continue;
          case AiStreamEventType.step:
            setState(() {
              _messages[index] = _messages[index].copyWith(steps: WorkStep.upsert(_messages[index].steps, event.step!));
            });
          case AiStreamEventType.memory:
            if (mounted) {
              ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                content: Text(event.text),
                action: SnackBarAction(label: 'Manage', onPressed: () => context.push('/memory')),
              ));
            }
            continue;
          case AiStreamEventType.saved:
            final savedId = event.messageId;
            if (savedId != null) {
              setState(() => _messages[index] = _messages[index].copyWith(id: savedId));
              placeholderId = savedId;
            }
            continue;
        }

        // Only auto-follow the streaming reply if the user is already
        // near the bottom — if they've scrolled up to reread something
        // earlier, we shouldn't yank them back down mid-response.
        if (!_showScrollToBottom) {
          WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom(animate: false));
        }
      }
      // ARO has now replied about the text: it won't restate its reading, and a Verify check isn't repeated.
      final now = ref.read(activeDiscussionProvider);
      if (discussion != null && now != null && !cancelToken.isCancelled && (!now.started || now.checkPending)) {
        saveDiscussion(ref, now.copyWith(started: true, checkPending: false));
      }
    } catch (e) {
      final index = _messages.indexWhere((m) => m.id == placeholderId);
      final errorText = _friendlyError(e);
      if (index != -1 && mounted) {
        setState(() {
          _messages[index] = _messages[index].copyWith(content: errorText, isStreaming: false, isThinkingStreaming: false);
          _errorMessageIds.add(placeholderId);
        });
      }
    } finally {
      final index = _messages.indexWhere((m) => m.id == placeholderId);
      if (index != -1 && mounted) {
        setState(() {
          _messages[index] = _messages[index].copyWith(
            isStreaming: false,
            isThinkingStreaming: false,
            wasStopped: cancelToken.isCancelled && !_errorMessageIds.contains(placeholderId),
            steps: WorkStep.settle(_messages[index].steps),
          );
        });
      }
      _activeCancelToken = null;
      if (mounted) {
        setState(() => _isSending = false);
        // Answered: the first waiting message is next. After Stop or an error they keep waiting.
        if (!cancelToken.isCancelled && !_errorMessageIds.contains(placeholderId)) _sendNextWaiting();
        if (_studio != null && !_showScrollToBottom) WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom());
      }
    }
  }

  /// Tells the user when the ARO router had to change models, or when
  /// they're about to run out of today's requests.
  /// The message named a popular tool server that isn't connected: one tap to connect it.
  void _offerConnect(AiStreamEvent event) {
    if (event.connect.isEmpty || !mounted) return;
    final c = event.connect.first;
    final label = c['label'] as String? ?? 'it';
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text('$label isn\'t connected to ARO yet.'),
        duration: const Duration(seconds: 10),
        action: SnackBarAction(label: 'Connect $label', onPressed: () => connectCatalogById(context, ref, c['catalog'] as String? ?? '')),
      ),
    );
  }

  /// This chat's last messages, for the ARO Code chat that opens from here.
  String _carried() {
    final recent = _messages.where((m) => m.content.trim().isNotEmpty && !_errorMessageIds.contains(m.id)).toList();
    final lines = [
      for (final m in recent.length > 8 ? recent.sublist(recent.length - 8) : recent) '${m.role == MessageRole.user ? 'User' : 'ARO'}: ${m.content.trim()}',
    ].join('\n');
    return lines.length > 6000 ? lines.substring(lines.length - 6000) : lines;
  }

  /// Rehearses the conversation this chat prepared: the chat goes along, so nothing has to be said again.
  /// Opens the practice this chat remembered.
  void _openPractice(StudioHint hint) {
    final id = _conversationId;
    ref.read(practiceAgainProvider.notifier).state = PracticeAgain(hint.session!, difficult: hint.difficult, chatId: id == null || id.startsWith('local-') ? null : id);
    context.push('/practice');
  }

  void _practiseLive([String? scenario]) {
    final said = _messages.where((m) => m.content.trim().isNotEmpty && !_errorMessageIds.contains(m.id)).toList();
    final id = _conversationId;
    ref.read(practiceFromChatProvider.notifier).state = PracticeFromChat(
      chatId: id == null || id.startsWith('local-') ? null : id, scenario: scenario,
      messages: [for (final m in said.length > 60 ? said.sublist(said.length - 60) : said) (user: m.role == MessageRole.user, text: m.content.trim().length > 6000 ? m.content.trim().substring(0, 6000) : m.content.trim())],
    );
    context.push('/practice');
  }

  /// The answer the open-repository button was offered for (meta can come more than once per answer).
  String? _openOfferedFor;

  /// "Open corebridge ai and fix the login": code work happens in ARO Code, so one tap opens the repository there
  /// with the request (and this chat's last messages).
  void _offerOpenRepo(AiStreamEvent event, String answerId) {
    final data = event.openRepo;
    if (data == null || !mounted || _openOfferedFor == answerId) return;
    _openOfferedFor = answerId;
    final repo = data['repo'];
    final label = repo is Map ? '${repo['owner']}/${repo['name']}' : 'the repository';
    final carried = _carried();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(repo is Map ? 'Open $label in ARO Code?' : 'More than one repository has that name.'),
        duration: const Duration(seconds: 20),
        action: SnackBarAction(
          label: repo is Map ? 'Open in ARO Code' : 'Choose',
          onPressed: () => openRepoFromChat(context, data, carried: carried, carriedFrom: 'chat', replace: false),
        ),
      ),
    );
  }

  void _showRouterNotice(AiStreamEvent event) {
    final remaining = event.remaining;
    final message = event.notice ??
        (remaining != null && remaining <= 3
            ? (remaining == 0 ? 'That was your last request for today on this model.' : '$remaining requests left today on this model.')
            : null);
    if (message == null || !mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        duration: const Duration(seconds: 5),
        action: SnackBarAction(label: 'Plans', onPressed: () => context.push('/plan')),
      ),
    );
  }

  /// 👍 (1) or 👎 (-1). A 👎 asks for an optional better answer — those
  /// corrections are the most valuable training data for ARO.
  Future<void> _rate(MessageEntity message, int rating) async {
    final conversationId = _conversationId;
    if (conversationId == null || conversationId.startsWith('local-')) return;

    String? correction;
    if (rating == -1) {
      correction = await _askForCorrection();
      if (!mounted) return;
    }
    final newRating = message.rating == rating && correction == null ? 0 : rating;

    final index = _messages.indexWhere((m) => m.id == message.id);
    if (index != -1) {
      setState(() => _messages[index] = _messages[index].copyWith(rating: newRating, correction: correction));
    }
    final result = await ref.read(conversationRepositoryProvider).rateMessage(
          conversationId: conversationId,
          messageId: message.id,
          rating: newRating,
          correction: correction,
        );
    if (!mounted) return;
    result.when(
      success: (_) {
        if (newRating != 0) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Thanks for the feedback!'), duration: Duration(seconds: 1)),
          );
        }
      },
      error: (_) => ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text("Couldn't save your feedback. Try again.")),
      ),
    );
  }

  Future<String?> _askForCorrection() {
    final controller = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('What would a better answer be?'),
        content: TextField(
          controller: controller,
          autofocus: true,
          minLines: 3,
          maxLines: 8,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: const InputDecoration(hintText: 'Optional — write the answer you expected'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Skip')),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, controller.text.trim().isEmpty ? null : controller.text.trim()),
            child: const Text('Send'),
          ),
        ],
      ),
    );
  }

  /// ARO Discuss: the user brings a text (typed, pasted, imported or from a message) and picks an approach.
  Future<void> _startDiscussion([String initial = '']) async {
    final draft = await showDiscussSheet(context, initialText: initial);
    if (draft == null || !mounted || _isSending) return;
    await saveDiscussion(ref, Discussion.start(draft.text, approach: draft.approach));
    _send(draft.approach.starter, const []);
  }

  /// One tap on an approach chip: switch and ask for it at once.
  void _changeApproach(DiscussApproach a) {
    final d = ref.read(activeDiscussionProvider);
    if (d == null || _isSending) return;
    saveDiscussion(ref, d.withApproach(a));
    _send(a.starter, const []);
  }

  /// The user corrects how ARO read the text; the correction is kept for the rest of the discussion.
  Future<void> _correctReading() async {
    final note = await showRenameDialog(context,
        title: 'Correct how ARO read it',
        initial: '',
        hint: 'For example: I meant people who work at desks, not everyone.',
        action: 'Tell ARO',
        maxLength: 600,
        maxLines: 4);
    final d = ref.read(activeDiscussionProvider);
    if (note == null || d == null || !mounted) return;
    await saveDiscussion(ref, d.withNote(note));
    if (!_isSending) _send('You misread part of my text. What I mean: $note', const []);
  }

  Future<void> _endDiscussion() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('End the discussion?'),
        content: const Text('The text is unpinned from this chat. The conversation stays in History.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(dialog, true), child: const Text('End')),
        ],
      ),
    );
    if (ok == true && mounted) await saveDiscussion(ref, null);
  }

  void _stopGenerating() {
    _activeCancelToken?.cancel();
  }

  void _rewrite(MessageEntity assistantMessage) {
    if (_isSending) return;
    final index = _messages.indexWhere((m) => m.id == assistantMessage.id);
    if (index <= 0) return;

    final userMessage = _messages[index - 1];
    if (userMessage.role != MessageRole.user) return;

    setState(() {
      _messages.removeRange(index - 1, _messages.length);
    });

    _send(userMessage.content, userMessage.attachments);
  }

  String _friendlyError(Object e) {
    final msg = e.toString();
    if (msg.contains('No API key set') || msg.contains('No API key provided')) {
      return 'No API key set for this provider. Open the menu → API Providers to add one.';
    }
    return msg.replaceFirst(RegExp(r'^(HttpException|StateError|Bad state|Exception): '), '');
  }

  @override
  void dispose() {
    _activeCancelToken?.cancel();
    _scrollController.removeListener(_handleScroll);
    _scrollController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final discussion = ref.watch(activeDiscussionProvider);
    // "New chat" while this screen stays open: the old discussion goes with the old conversation.
    ref.listen<String?>(activeConversationIdProvider, (previous, next) {
      if (next == null && previous != null) ref.read(activeDiscussionProvider.notifier).state = null;
    });
    return Scaffold(
      body: Stack(
        children: [
          Column(
            children: [
              if (widget.place == null) const ModelSelectorBar(),
              Expanded(
                child: Stack(
                  children: [
                    _isLoadingHistory
                        ? Center(child: CircularProgressIndicator(color: AppColors.accentText))
                        : _messages.isEmpty
                            ? (widget.place == null ? const ChatHome() : const _AskHome())
                            : ListView.builder(
                                controller: _scrollController,
                                padding: const EdgeInsets.all(16),
                                itemCount: _messages.length + (_studio != null && !_isSending ? 1 : 0),
                                itemBuilder: (context, index) {
                                  if (index == _messages.length) {
                                    final hint = _studio!;
                                    return StudioCard(
                                      hint: hint,
                                      onOpen: () => hint.session != null ? _openPractice(hint) : hint.studio == 'practice' ? _practiseLive(hint.scenario) : openStudioFromChat(context, ref, hint, carried: _carried()),
                                      onDismiss: () => setState(() {
                                        _closedStudios.add(hint.studio);
                                        _studio = null;
                                      }),
                                    );
                                  }
                                  final message = _messages[index];
                                  final isError = _errorMessageIds.contains(message.id);

                                  return ChatMessageBubble(
                                    message: message,
                                    isError: isError,
                                    onAnswerInChat: message.role == MessageRole.assistant && message.content.contains('```aro-plan')
                                        ? () => _answerInChat(index)
                                        : null,
                                    onRewrite: (!isError && message.role == MessageRole.assistant && !message.isStreaming)
                                        ? () => _rewrite(message)
                                        : null,
                                    onRate: (!isError && message.role == MessageRole.assistant && !message.isStreaming && message.servedBy != null && !message.id.endsWith('-assistant'))
                                        ? (rating) => _rate(message, rating)
                                        : null,
                                    onDiscuss: (!isError && !message.isStreaming) ? (text) => _startDiscussion(text) : null,
                                    onSendMessage: (text) => _sendOrQueue(text, const []),
                                  );
                                },
                              ),
                    if (_showScrollToBottom)
                      Positioned(
                        right: 16,
                        bottom: 16,
                        child: _ScrollToBottomButton(onTap: () => _scrollToBottom()),
                      ),
                  ],
                ),
              ),
              if (discussion != null)
                DiscussionBar(
                  discussion: discussion,
                  busy: _isSending,
                  onApproach: _changeApproach,
                  onOpen: () => showDiscussionTextSheet(context),
                  onCorrect: _correctReading,
                  onEnd: _endDiscussion,
                ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: MessageQueueView(
                  messages: [for (final m in _queue) m.text.trim().isNotEmpty ? m.text.trim() : 'Picture'],
                  onRemove: (i) => setState(() => _queue.removeAt(i)),
                  onSendNext: _isSending ? null : _sendNextWaiting,
                ),
              ),
              ChatComposer(
                onSend: _sendOrQueue,
                isSending: _isSending,
                onStop: _stopGenerating,
                onDiscuss: () => _startDiscussion(),
                onPractise: _messages.length >= 2 && !_isSending ? _practiseLive : null,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// An empty chat opened from inside a Studio.
class _AskHome extends StatelessWidget {
  const _AskHome();

  @override
  Widget build(BuildContext context) => Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(28),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('Ask anything', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineMedium),
            const SizedBox(height: 8),
            Text('About this Studio or any other subject. Your work stays open behind this page.',
                textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodyLarge?.copyWith(color: AppColors.textSecondary)),
          ]),
        ),
      );
}

class _ScrollToBottomButton extends StatelessWidget {
  final VoidCallback onTap;
  const _ScrollToBottomButton({required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surfaceRaised,
      shape: const CircleBorder(),
      elevation: 4,
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onTap,
        child: Container(
          width: 40,
          height: 40,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            border: Border.all(color: AppColors.border),
          ),
          alignment: Alignment.center,
          child: Icon(Icons.keyboard_arrow_down_rounded, color: AppColors.accentText, size: 24),
        ),
      ),
    );
  }
}
