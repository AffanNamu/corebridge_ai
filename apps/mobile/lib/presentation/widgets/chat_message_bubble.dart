import 'dart:convert';
import 'package:flutter/services.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../core/l10n/ui.dart';
import '../../core/constants/free_models.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/message_entity.dart';
import 'artifact_viewer_sheet.dart';
import 'discuss_widgets.dart';
import 'plan_card.dart';
import 'read_aloud.dart';
import 'work_steps.dart';
import '../../core/utils/text_direction.dart';

/// What an ```aro-plan block says it is ('image'), or null.
String? planKindFrom(String code) {
  try {
    final kind = (jsonDecode(code.trim()) as Map)['kind'];
    return kind == 'image' ? 'image' : null;
  } catch (_) {
    return null;
  }
}

/// The plan id in an ```aro-plan block, or null.
String? planIdFrom(String code) {
  try {
    final id = (jsonDecode(code.trim()) as Map)['plan_id'];
    return id is String && RegExp(r'^[0-9a-f-]{36}$').hasMatch(id) ? id : null;
  } catch (_) {
    return null;
  }
}

/// A message as text to discuss: ARO's own blocks (plans, suggestions) and verification notes left out.
String discussableText(String content) => content
    .replaceAll(RegExp(r'```aro-[\w-]*\s*\n[\s\S]*?```'), '')
    .replaceAll(RegExp(r'\n---\n\*\*ARO Verified[\s\S]*$'), '')
    .trim();

class ChatMessageBubble extends StatefulWidget {
  final MessageEntity message;

  /// For an assistant message holding a plan card: answer the request in chat instead.
  final VoidCallback? onAnswerInChat;
  final bool isError;
  final VoidCallback? onRewrite;

  /// Called with 1 (👍) or -1 (👎). Null hides the feedback buttons.
  final void Function(int rating)? onRate;

  /// "Discuss this": talk through this message's text with ARO (docs/ARO_DISCUSS.md). Null hides it.
  final void Function(String text)? onDiscuss;

  /// Sends a new chat message (Apply on an opportunity a plan found). Null hides those buttons.
  final void Function(String text)? onSendMessage;

  const ChatMessageBubble({
    super.key,
    required this.message,
    this.isError = false,
    this.onRewrite,
    this.onRate,
    this.onAnswerInChat,
    this.onDiscuss,
    this.onSendMessage,
  });

  @override
  State<ChatMessageBubble> createState() => _ChatMessageBubbleState();
}

class _ChatMessageBubbleState extends State<ChatMessageBubble> {
  static final RegExp _codeBlockRegex = RegExp(r'```([\w-]*)\n([\s\S]*?)```', multiLine: true);

  static const int _rawLengthThreshold = 600;
  static const int _rawLineThreshold = 15;

  bool _thinkingExpanded = false;

  @override
  void didUpdateWidget(covariant ChatMessageBubble oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.message.isThinkingStreaming && !oldWidget.message.isThinkingStreaming) {
      _thinkingExpanded = true;
    } else if (!widget.message.isThinkingStreaming && widget.message.content.isNotEmpty && oldWidget.message.content.isEmpty) {
      _thinkingExpanded = false;
    }
  }

  void _openArtifact(String title, String code, String language) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (context) => ArtifactViewerSheet(
          title: title, content: code, language: language, conversationId: widget.message.conversationId),
    );
  }

  void _openImageViewer(String base64Data) {
    showDialog(
      context: context,
      builder: (dialogContext) => Dialog(
        backgroundColor: Colors.transparent,
        insetPadding: const EdgeInsets.all(12),
        child: Stack(
          children: [
            InteractiveViewer(
              child: Image.memory(base64Decode(base64Data)),
            ),
            Positioned(
              top: 8,
              right: 8,
              child: InkWell(
                onTap: () => Navigator.of(dialogContext).pop(),
                child: Container(
                  decoration: const BoxDecoration(color: Colors.black54, shape: BoxShape.circle),
                  padding: const EdgeInsets.all(6),
                  child: const Icon(Icons.close_rounded, color: Colors.white),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// Long-press on a message: copy it, or discuss it.
  void _showMessageActions(String content) {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheet) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
            leading: Icon(Icons.copy_rounded, color: AppColors.accentText),
            title: const Text('Copy'),
            onTap: () {
              Navigator.pop(sheet);
              Clipboard.setData(ClipboardData(text: content));
            },
          ),
          ListTile(
            leading: Icon(Icons.forum_outlined, color: AppColors.accentText),
            title: const Text('Discuss this'),
            subtitle: const Text('Challenge, debate, develop or check it with ARO'),
            onTap: () {
              Navigator.pop(sheet);
              widget.onDiscuss!(discussableText(content));
            },
          ),
        ]),
      ),
    );
  }

  void _copyCode(String code) {
    Clipboard.setData(ClipboardData(text: code));
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Code copied'), duration: Duration(seconds: 1)),
    );
  }

  Widget _buildImageRow() {
    if (widget.message.attachments.isEmpty) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Wrap(
        spacing: 6,
        runSpacing: 6,
        children: widget.message.attachments.map((image) {
          return InkWell(
            borderRadius: BorderRadius.circular(AppRadii.sm),
            onTap: () => _openImageViewer(image.base64Data),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(AppRadii.sm),
              child: Image.memory(
                base64Decode(image.base64Data),
                width: 96,
                height: 96,
                fit: BoxFit.cover,
              ),
            ),
          );
        }).toList(),
      ),
    );
  }

  Widget _buildThinkingSection() {
    final thinking = widget.message.thinking;
    if (thinking.isEmpty) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: 0.25),
          borderRadius: BorderRadius.circular(AppRadii.md),
          border: Border.all(color: AppColors.border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              borderRadius: BorderRadius.circular(AppRadii.md),
              onTap: () => setState(() => _thinkingExpanded = !_thinkingExpanded),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                child: Row(
                  children: [
                    if (widget.message.isThinkingStreaming)
                      SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.accentText))
                    else
                      Icon(Icons.psychology_outlined, size: 16, color: AppColors.accentText),
                    const SizedBox(width: 8),
                    Text(
                      widget.message.isThinkingStreaming ? 'Thinking…' : 'Thought process',
                      style: TextStyle(color: AppColors.textSecondary, fontSize: 13, fontWeight: FontWeight.w500),
                    ),
                    const Spacer(),
                    Icon(_thinkingExpanded ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 18, color: AppColors.textMuted),
                  ],
                ),
              ),
            ),
            if (_thinkingExpanded)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
                child: PlainText(thinking, style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4, fontStyle: FontStyle.italic)),
              ),
          ],
        ),
      ),
    );
  }

  List<Widget> _buildMessageContent(String text, BuildContext context, bool isUser) {
    final List<Widget> widgets = [];
    int lastEnd = 0;
    int codeBlockIndex = 0;
    bool foundAnyFence = false;

    for (final match in _codeBlockRegex.allMatches(text)) {
      foundAnyFence = true;

      if (match.start > lastEnd) {
        final plain = text.substring(lastEnd, match.start).trim();
        if (plain.isNotEmpty) widgets.add(_buildMarkdownText(plain, isUser));
      }

      final language = match.group(1)?.trim().isNotEmpty == true ? match.group(1)!.trim() : 'text';
      final code = match.group(2) ?? '';
      // A plan ARO proposed: shown as a live plan card, not as code.
      final planId = language == 'aro-plan' ? planIdFrom(code) : null;
      if (planId != null) {
        widgets.add(PlanCard(planId: planId, onAnswerInChat: widget.onAnswerInChat, inChat: true, kind: planKindFrom(code), onSendMessage: widget.onSendMessage));
        lastEnd = match.end;
        continue;
      }
      // ARO Discuss, Develop: suggested edits to the user's text, as cards with Accept and Reject.
      if (language == 'aro-suggestions') {
        widgets.add(SuggestionCards(block: code));
        lastEnd = match.end;
        continue;
      }
      final lineCount = code.trim().isEmpty ? 0 : code.trim().split('\n').length;

      // An attached document (chat_composer.dart): its first line is the file name; it is always shown as a card.
      if (language == 'document') {
        final body = code.trim();
        final cut = body.indexOf('\n');
        final name = cut < 0 ? body : body.substring(0, cut).trim();
        final content = cut < 0 ? '' : body.substring(cut + 1).trim();
        widgets.add(_buildArtifactCard(
          title: name.isEmpty ? 'Document' : name,
          language: 'text',
          code: content,
          lineCount: content.isEmpty ? 0 : content.split('\n').length,
        ));
        lastEnd = match.end;
        continue;
      }

      if (lineCount <= 8) {
        widgets.add(_buildInlineCode(code.trim(), language, isUser));
      } else {
        codeBlockIndex++;
        widgets.add(_buildArtifactCard(
          title: '$language snippet ${codeBlockIndex > 1 ? '#$codeBlockIndex' : ''}'.trim(),
          language: language,
          code: code.trim(),
          lineCount: lineCount,
        ));
      }

      lastEnd = match.end;
    }

    if (lastEnd < text.length) {
      final plain = text.substring(lastEnd).trim();
      if (plain.isNotEmpty) widgets.add(_buildMarkdownText(plain, isUser));
    }

    if (!foundAnyFence && isUser) {
      final trimmed = text.trim();
      final lineCount = trimmed.isEmpty ? 0 : trimmed.split('\n').length;
      if (trimmed.length > _rawLengthThreshold || lineCount > _rawLineThreshold) {
        return [_buildArtifactCard(title: 'Attachment', language: 'text', code: trimmed, lineCount: lineCount)];
      }
    }

    if (widgets.isEmpty && text.isNotEmpty) widgets.add(_buildMarkdownText(text, isUser));

    return widgets;
  }

  Widget _buildMarkdownText(String text, bool isUser) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Directionality(textDirection: directionOf(text), child: MarkdownBody(
        data: text,
        selectable: true,
        // Web-search sources and other links open in the browser (http/https only).
        onTapLink: (_, href, __) {
          final uri = href == null ? null : Uri.tryParse(href);
          if (uri != null && (uri.scheme == 'https' || uri.scheme == 'http')) {
            launchUrl(uri, mode: LaunchMode.externalApplication);
          }
        },
        styleSheet: MarkdownStyleSheet(
          p: TextStyle(color: isUser ? AppColors.onAccent : AppColors.textPrimary, fontSize: 15, height: 1.4),
          a: TextStyle(color: AppColors.accentText, decoration: TextDecoration.underline),
          strong: TextStyle(color: isUser ? AppColors.onAccent : AppColors.textPrimary, fontWeight: FontWeight.w700),
          code: TextStyle(backgroundColor: isUser ? Colors.black26 : AppColors.surfaceRaised, color: isUser ? AppColors.onAccent : AppColors.textPrimary, fontFamily: 'monospace', fontSize: 13),
        ),
      )),
    );
  }

  /// Short code blocks (≤8 lines) — rendered inline with their own copy
  /// button in the top-right corner, so a user can grab just the
  /// commands (e.g. git add / commit / push) without selecting or
  /// copying the surrounding explanation text.
  Widget _buildInlineCode(String code, String language, bool isUser) {
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 4),
      width: double.infinity,
      decoration: BoxDecoration(color: AppColors.isDark ? Colors.black.withValues(alpha: 0.3) : AppColors.surfaceRaised, borderRadius: BorderRadius.circular(AppRadii.sm), border: Border.all(color: AppColors.border)),
      child: Stack(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 10, 40, 10),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: PlainText(code, style: TextStyle(fontFamily: 'monospace', fontSize: 13, color: AppColors.textPrimary)),
            ),
          ),
          Positioned(
            top: 2,
            right: 2,
            child: InkWell(
              borderRadius: BorderRadius.circular(8),
              onTap: () => _copyCode(code),
              child: Padding(
                padding: const EdgeInsets.all(6),
                child: Icon(Icons.copy_rounded, size: 15, color: AppColors.textMuted),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildArtifactCard({required String title, required String language, required String code, required int lineCount}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Container(
        width: double.infinity,
        decoration: BoxDecoration(color: AppColors.surfaceRaised, borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.border)),
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadii.md),
          onTap: () => _openArtifact(title.isEmpty ? 'Untitled snippet' : title, code, language),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.sm)),
                  alignment: Alignment.center,
                  child: Icon(Icons.code_rounded, color: AppColors.onAccent, size: 18),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title.isEmpty ? 'Code artifact' : title, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 14), maxLines: 1, overflow: TextOverflow.ellipsis),
                      const SizedBox(height: 2),
                      Text('$language · $lineCount lines', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                    ],
                  ),
                ),
                InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: () => _copyCode(code),
                  child: Padding(
                    padding: const EdgeInsets.all(6),
                    child: Icon(Icons.copy_rounded, size: 16, color: AppColors.textMuted),
                  ),
                ),
                const SizedBox(width: 2),
                Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isUser = widget.message.role == MessageRole.user;
    final content = widget.message.content;
    final hasThinking = widget.message.thinking.isNotEmpty;
    final hasImages = widget.message.attachments.isNotEmpty;

    final steps = widget.message.steps;
    final workSteps = WorkSteps(
      steps: steps,
      working: widget.message.isStreaming,
      waiting: content.isEmpty,
      startedAt: widget.message.createdAt,
    );

    // Nothing written yet: the live steps ("Searching the web", "Thinking… 4s") stand in for the answer.
    if (content.isEmpty && !hasThinking && widget.message.isStreaming) {
      return Align(alignment: Alignment.centerLeft, child: workSteps);
    }

    return Align(
      alignment: isUser ? Alignment.centerRight : Alignment.centerLeft,
      child: Column(
        crossAxisAlignment: isUser ? CrossAxisAlignment.end : CrossAxisAlignment.start,
        children: [
          if (!isUser && steps.isNotEmpty) workSteps,
          if (!isUser && hasThinking) _buildThinkingSection(),
          if (content.isNotEmpty || isUser || hasImages)
            GestureDetector(
             onLongPress: widget.onDiscuss == null || content.trim().isEmpty ? null : () => _showMessageActions(content),
             child: Container(
              margin: const EdgeInsets.symmetric(vertical: 6),
              padding: const EdgeInsets.all(14),
              constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.82),
              decoration: BoxDecoration(
                gradient: isUser ? AppColors.brandGradient : null,
                color: isUser ? null : (widget.isError ? AppColors.error.withValues(alpha: 0.12) : AppColors.surface),
                borderRadius: BorderRadius.circular(AppRadii.lg),
                border: isUser ? null : Border.all(color: widget.isError ? AppColors.error.withValues(alpha: 0.4) : AppColors.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (hasImages) _buildImageRow(),
                  ..._buildMessageContent(content, context, isUser),
                  if (widget.message.wasStopped)
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(
                        'Stopped',
                        style: TextStyle(color: isUser ? AppColors.onAccent.withValues(alpha: 0.8) : AppColors.textMuted, fontSize: 12, fontStyle: FontStyle.italic),
                      ),
                    ),
                ],
              ),
            ),
            ),
          // A connected provider without credit: straight to that provider's free models.
          if (!isUser && widget.isError && content.contains('Choose a free model'))
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 6),
              child: OutlinedButton.icon(
                key: const Key('choose-free-model'),
                onPressed: () => GoRouter.of(context).push('/api-providers?pick=${providerInNoCreditMessage(content)}&free=1'),
                icon: const Icon(Icons.savings_outlined, size: 18),
                label: const Text('Choose a free model'),
              ),
            ),
          // The model's host is down: pick another model of that provider (free ones first if this one was free).
          if (!isUser && widget.isError && (content.contains("isn't answering on") || content.contains("can't read pictures")) && content.contains('choose another model'))
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 6),
              child: OutlinedButton.icon(
                key: const Key('choose-another-model'),
                onPressed: () {
                  final model = modelInMessage(content);
                  final free = model != null && isFreeModel(model) ? '&free=1' : '';
                  GoRouter.of(context).push('/api-providers?pick=${providerInNoCreditMessage(content)}$free');
                },
                icon: const Icon(Icons.swap_horiz_rounded, size: 18),
                label: const Text('Choose another model'),
              ),
            ),
          if (!isUser && !widget.message.isStreaming && !widget.isError && content.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 4),
              child: Row(
                children: [
                  _MiniIconButton(
                    icon: Icons.copy_rounded,
                    onTap: () {
                      Clipboard.setData(ClipboardData(text: content));
                      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied to clipboard'), duration: Duration(seconds: 1)));
                    },
                  ),
                  ReadAloudButton(text: content),
                  if (widget.onDiscuss != null)
                    Tooltip(
                      message: 'Discuss this',
                      child: _MiniIconButton(icon: Icons.forum_outlined, onTap: () => widget.onDiscuss!(discussableText(content))),
                    ),
                  if (widget.onRewrite != null) _MiniIconButton(icon: Icons.refresh_rounded, onTap: widget.onRewrite!),
                  if (widget.onRate != null) ...[
                    _MiniIconButton(
                      icon: widget.message.rating == 1 ? Icons.thumb_up_alt_rounded : Icons.thumb_up_alt_outlined,
                      color: widget.message.rating == 1 ? AppColors.accentText : null,
                      onTap: () => widget.onRate!(1),
                    ),
                    _MiniIconButton(
                      icon: widget.message.rating == -1 ? Icons.thumb_down_alt_rounded : Icons.thumb_down_alt_outlined,
                      color: widget.message.rating == -1 ? AppColors.accentText : null,
                      onTap: () => widget.onRate!(-1),
                    ),
                  ],
                  if (widget.message.servedBy == 'fallback')
                    Padding(
                      padding: const EdgeInsets.only(left: 6),
                      child: Text('Answered by backup model — ARO is offline', style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _MiniIconButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  final Color? color;
  const _MiniIconButton({required this.icon, required this.onTap, this.color});

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(8),
      onTap: onTap,
      child: Padding(padding: const EdgeInsets.all(6), child: Icon(icon, size: 16, color: color ?? AppColors.textMuted)),
    );
  }
}
