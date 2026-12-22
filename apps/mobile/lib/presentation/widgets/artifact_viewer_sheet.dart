import 'dart:ui';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/artifact_entity.dart';

/// The artifact type for a code block's language tag: markdown is a document, mermaid a diagram, the rest code.
ArtifactType artifactTypeForLanguage(String language) => switch (language.toLowerCase().trim()) {
      'md' || 'markdown' => ArtifactType.markdown,
      'txt' || 'text' || 'plain' || 'plaintext' => ArtifactType.document,
      'mermaid' || 'dot' || 'graphviz' || 'plantuml' => ArtifactType.diagram,
      'vega' || 'vega-lite' || 'chart' => ArtifactType.chart,
      _ => ArtifactType.code,
    };

/// Shows a code block or a saved artifact full screen, with Copy. Opened from chat (with [conversationId]) it also has
/// "Save to Artifacts", which keeps it on the Artifacts screen.
class ArtifactViewerSheet extends ConsumerStatefulWidget {
  final String title;
  final String content;
  final String language;

  /// The chat this came from. When set, the sheet offers "Save to Artifacts".
  final String? conversationId;

  const ArtifactViewerSheet({
    super.key,
    required this.title,
    required this.content,
    required this.language,
    this.conversationId,
  });

  @override
  ConsumerState<ArtifactViewerSheet> createState() => _ArtifactViewerSheetState();
}

class _ArtifactViewerSheetState extends ConsumerState<ArtifactViewerSheet> {
  bool _saving = false;
  bool _saved = false;

  void _copyToClipboard() {
    Clipboard.setData(ClipboardData(text: widget.content));
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied'), duration: Duration(seconds: 1)));
  }

  Future<void> _save() async {
    final ownerId = ref.read(firebaseServiceProvider).currentUserId;
    if (ownerId == null || _saving || _saved) return;
    setState(() => _saving = true);
    final r = await ref.read(artifactRepositoryProvider).createArtifact(
          ownerId: ownerId,
          conversationId: widget.conversationId ?? '',
          title: widget.title,
          type: artifactTypeForLanguage(widget.language),
          initialContent: widget.content,
        );
    if (!mounted) return;
    setState(() {
      _saving = false;
      _saved = r.isSuccess;
    });
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(r.isSuccess ? 'Saved to Artifacts' : "Couldn't save it. Check your connection and try again."),
      duration: const Duration(seconds: 2),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final lang = widget.language.trim();
    return DraggableScrollableSheet(
      initialChildSize: 0.95,
      minChildSize: 0.5,
      maxChildSize: 0.95,
      builder: (context, scrollController) {
        return ClipRRect(
          borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
          child: BackdropFilter(
            filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
            child: Container(
              color: AppColors.surface.withValues(alpha: 0.94),
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Container(
                      width: 40,
                      height: 4,
                      decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2)),
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.fromLTRB(16, 8, 8, 10),
                    decoration: BoxDecoration(border: Border(bottom: BorderSide(color: AppColors.border))),
                    child: Row(
                      children: [
                        Icon(Icons.code_rounded, color: AppColors.accentText),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                            PlainText(widget.title,
                                style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w600),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis),
                            if (lang.isNotEmpty)
                              Text(lang, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5), maxLines: 1, overflow: TextOverflow.ellipsis),
                          ]),
                        ),
                        if (widget.conversationId != null)
                          IconButton(
                            tooltip: tr(_saved ? 'Saved to Artifacts' : 'Save to Artifacts'),
                            onPressed: _saved || _saving ? null : _save,
                            icon: _saving
                                ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.accentText))
                                : Icon(_saved ? Icons.bookmark_added_rounded : Icons.bookmark_add_outlined,
                                    color: _saved ? AppColors.accentText : AppColors.textSecondary, size: 22),
                          ),
                        IconButton(
                          icon: Icon(Icons.copy_rounded, color: AppColors.textSecondary, size: 20),
                          onPressed: _copyToClipboard,
                          tooltip: tr('Copy'),
                        ),
                        IconButton(
                          icon: Icon(Icons.close_rounded, color: AppColors.textSecondary, size: 24),
                          tooltip: tr('Close'),
                          onPressed: () => Navigator.pop(context),
                        ),
                      ],
                    ),
                  ),
                  // Long lines scroll sideways instead of wrapping, so code keeps its shape.
                  Expanded(
                    child: SingleChildScrollView(
                      controller: scrollController,
                      child: SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        padding: const EdgeInsets.all(16),
                        child: SelectableText(
                          widget.content,
                          style: TextStyle(fontFamily: 'monospace', fontSize: 14, height: 1.5, color: AppColors.textSecondary),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
