import 'dart:convert';
import 'dart:typed_data';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import '../../core/di/providers.dart';
import '../../core/providers/draft_message_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/services/voice_input_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/photo_privacy.dart';
import '../../domain/entities/chat_attachment.dart';
import '../screens/live_screen.dart';
import 'model_picker_chip.dart';
import 'voice_input_button.dart';

class ChatComposer extends ConsumerStatefulWidget {
  final void Function(String text, List<ChatAttachment> attachments) onSend;
  final bool isSending;
  final VoidCallback? onStop;

  /// "Discuss a text" in the + menu (docs/ARO_DISCUSS.md). Null hides it.
  final VoidCallback? onDiscuss;

  /// "Practise it live" in the + menu (docs/LIVE_CONVERSATIONS.md). Null hides it.
  final VoidCallback? onPractise;

  const ChatComposer({
    super.key,
    required this.onSend,
    required this.isSending,
    this.onStop,
    this.onDiscuss,
    this.onPractise,
  });

  @override
  ConsumerState<ChatComposer> createState() => _ChatComposerState();
}

/// A document attached to the next message: its name and the text read from it.
class _AttachedDoc {
  final String name;
  final String text;
  final bool truncated;
  const _AttachedDoc(this.name, this.text, {this.truncated = false});
}

class _ChatComposerState extends ConsumerState<ChatComposer> {
  final _controller = TextEditingController();
  final _focusNode = FocusNode();
  final _voiceInput = VoiceInputService();
  final _imagePicker = ImagePicker();

  static const int _pasteCharThreshold = 300;
  static const int _pasteLineThreshold = 8;
  static const int _maxImageDimension = 1568; // keeps base64 payloads reasonable

  String? _attachedContent;
  int _previousLength = 0;
  final List<ChatAttachment> _attachedImages = [];
  final List<_AttachedDoc> _docs = [];
  /// The file being read right now (shown as a chip with a spinner), or null.
  String? _reading;

  static const int _maxDocs = 5;
  /// Characters of document text one message carries (the chat server takes about 400k for a whole conversation).
  static const int _maxDocChars = 200000;
  static const int _maxDocBytes = 10 * 1024 * 1024;

  /// Files the attach button offers: documents, sheets, slides, books, text and code. Pictures use the photo options.
  static const List<String> _docExtensions = [
    'pdf', 'docx', 'pptx', 'xlsx', 'odt', 'ods', 'odp', 'rtf', 'epub', 'html', 'htm',
    'txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log', 'srt', 'vtt',
    'js', 'ts', 'py', 'dart', 'java', 'kt', 'swift', 'go', 'rs', 'rb', 'php', 'c', 'cpp', 'h', 'cs', 'sql', 'sh',
    'doc', 'xls', 'ppt', // Old Office files: the server says how to save them in a format it can read.
  ];

  /// Read on the phone: plain text needs no server.
  static final RegExp _plainText =
      RegExp(r'\.(txt|md|csv|tsv|json|xml|ya?ml|log|srt|vtt|js|ts|py|dart|java|kt|swift|go|rs|rb|php|c|cpp|h|cs|sql|sh)$', caseSensitive: false);
  bool _isListening = false;
  String _preVoiceText = '';

  @override
  void initState() {
    super.initState();
    _controller.addListener(_handleTextChange);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _takePrefill();
      _warmAro();
    });
  }

  /// A template from the Prompt Library goes into the box (not sent), with the first [blank] selected to type over.
  void _takePrefill() {
    if (!mounted) return;
    final text = ref.read(composerPrefillProvider);
    if (text == null || text.isEmpty) return;
    ref.read(composerPrefillProvider.notifier).state = null;
    _controller.text = text;
    final blank = RegExp(r'\[[^\]]+\]').firstMatch(text);
    _controller.selection = blank == null
        ? TextSelection.collapsed(offset: text.length)
        : TextSelection(baseOffset: blank.start, extentOffset: blank.end);
    _focusNode.requestFocus();
  }

  /// Wakes ARO's model while the user types, so the reply starts sooner (throttled in the client and the server).
  void _warmAro() {
    if (!mounted || !ref.read(selectedModelProvider).isAro) return;
    ref.read(aiRouterClientProvider).warm();
  }

  void _handleTextChange() {
    if (_previousLength == 0 && _controller.text.isNotEmpty) _warmAro();
    if (_isListening) return; // don't treat voice-populated text as a paste

    final current = _controller.text;
    final delta = current.length - _previousLength;
    _previousLength = current.length;

    final lineCount = current.split('\n').length;
    final looksLikeAPaste = delta >= _pasteCharThreshold || lineCount > _pasteLineThreshold;

    if (looksLikeAPaste && _attachedContent == null) {
      setState(() {
        _attachedContent = current.trim();
        _controller.clear();
        _previousLength = 0;
      });
    }
  }

  void _removeAttachment() {
    setState(() => _attachedContent = null);
  }

  void _removeImage(int index) {
    setState(() => _attachedImages.removeAt(index));
  }

  Future<void> _pickImage(ImageSource source) async {
    final picked = await _imagePicker.pickImage(
      source: source,
      maxWidth: _maxImageDimension.toDouble(),
      maxHeight: _maxImageDimension.toDouble(),
      imageQuality: 85,
    );
    if (picked == null) return;

    // Without the place and camera data phones write into photos.
    final Uint8List bytes = withoutCameraData(await picked.readAsBytes());
    final base64Data = base64Encode(bytes);
    final mimeType = picked.mimeType ?? _guessMimeType(picked.name);

    setState(() {
      _attachedImages.add(ChatAttachment(
        mimeType: mimeType,
        base64Data: base64Data,
        fileName: picked.name,
      ));
    });
  }

  String _guessMimeType(String fileName) {
    final lower = fileName.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    return 'image/jpeg';
  }

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  /// Attaches documents: plain text is read here, everything else (PDF, Word, slides, sheets…) by the server.
  Future<void> _pickDocuments() async {
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: _docExtensions,
      allowMultiple: true,
      withData: true,
    );
    if (result == null || result.files.isEmpty) return;
    for (final file in result.files) {
      if (_docs.length >= _maxDocs) {
        _snack('Attach at most $_maxDocs documents to one message.');
        break;
      }
      final bytes = file.bytes;
      if (bytes == null) {
        _snack('"${file.name}" could not be opened.');
        continue;
      }
      if (bytes.length > _maxDocBytes) {
        _snack('"${file.name}" is too large: files can be up to 10 MB.');
        continue;
      }
      if (_plainText.hasMatch(file.name)) {
        try {
          final text = utf8.decode(bytes).trim();
          if (text.isEmpty) {
            _snack('"${file.name}" is empty.');
          } else {
            _addDoc(file.name, text, false);
          }
          continue;
        } on FormatException {
          // Not UTF-8 text after all: let the server try.
        }
      }
      setState(() => _reading = file.name);
      try {
        final r = await ref.read(knowledgeClientProvider).readFile(file.name, bytes);
        final text = (r['text'] as String? ?? '').trim();
        final truncated = r['truncated'] == true;
        if (mounted && text.isNotEmpty) _addDoc(file.name, text, truncated);
      } catch (e) {
        _snack(e.toString().replaceFirst('HttpException: ', '').replaceFirst('StateError: ', ''));
      } finally {
        if (mounted) setState(() => _reading = null);
      }
    }
  }

  /// Adds a read document, cut to what is left of the message's room for document text.
  void _addDoc(String name, String text, bool truncated) {
    final room = _maxDocChars - _docs.fold<int>(0, (n, d) => n + d.text.length);
    if (room < 2000) {
      _snack('This message already carries as much document text as it can. Send it, then attach "$name".');
      return;
    }
    final cut = text.length > room;
    setState(() => _docs.add(_AttachedDoc(name, cut ? text.substring(0, room) : text, truncated: truncated || cut)));
    if (truncated || cut) _snack('"$name" is very long: ARO gets the first part of it.');
  }

  /// A document as the message carries it: a "document" block whose first line is the file name (the chat shows it as
  /// a card with that name). Backtick runs inside are broken up so the block can't end early.
  static String _documentBlock(_AttachedDoc d) {
    final safe = d.text.replaceAll('```', '``\u200b`');
    final note = d.truncated ? '\n[Only the first part of this file is included: it is very long.]' : '';
    return '```document\n${d.name}\n$safe$note\n```';
  }

  void _showAttachMenu() {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(Icons.photo_library_outlined, color: AppColors.accentText),
              title: const Text('Photo Library'),
              onTap: () {
                Navigator.pop(sheetContext);
                _pickImage(ImageSource.gallery);
              },
            ),
            ListTile(
              leading: Icon(Icons.photo_camera_outlined, color: AppColors.accentText),
              title: const Text('Take Photo'),
              onTap: () {
                Navigator.pop(sheetContext);
                _pickImage(ImageSource.camera);
              },
            ),
            ListTile(
              key: const ValueKey('attach-live-camera'),
              leading: Icon(Icons.videocam_outlined, color: AppColors.accentText),
              title: const Text('Live camera'),
              subtitle: const Text('Work on a real thing with ARO Vision'),
              onTap: () {
                Navigator.pop(sheetContext);
                context.push('/vision?start=live');
              },
            ),
            ListTile(
              leading: Icon(Icons.insert_drive_file_outlined, color: AppColors.accentText),
              title: const Text('Attach a document'),
              subtitle: const Text('PDF, Word, Excel, PowerPoint, text and more'),
              onTap: () {
                Navigator.pop(sheetContext);
                _pickDocuments();
              },
            ),
            if (widget.onPractise != null)
              ListTile(
                key: const ValueKey('attach-practise'),
                leading: Icon(Icons.co_present_outlined, color: AppColors.accentText),
                title: const Text('Practise it live'),
                subtitle: const Text('Have the conversation you prepared here, by voice'),
                onTap: () {
                  Navigator.pop(sheetContext);
                  widget.onPractise!();
                },
              ),
            if (widget.onDiscuss != null)
              ListTile(
                leading: Icon(Icons.forum_outlined, color: AppColors.accentText),
                title: const Text('Discuss a text'),
                subtitle: const Text('Bring your own thoughts or writing to challenge, debate or develop'),
                onTap: () {
                  Navigator.pop(sheetContext);
                  widget.onDiscuss!();
                },
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _toggleVoiceInput() async {
    if (_isListening) {
      await _voiceInput.stopListening();
      if (mounted) setState(() => _isListening = false);
      return;
    }

    _preVoiceText = _controller.text;
    final started = await _voiceInput.startListening(
      onResult: (recognizedText, isFinal) {
        if (!mounted) return;
        final separator = _preVoiceText.trim().isEmpty ? '' : ' ';
        setState(() {
          _controller.text = '$_preVoiceText$separator$recognizedText';
          _controller.selection = TextSelection.collapsed(offset: _controller.text.length);
        });
        if (isFinal) {
          setState(() => _isListening = false);
        }
      },
    );

    if (!started) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Microphone permission is needed for voice input.')),
        );
      }
      return;
    }

    setState(() => _isListening = true);
  }

  Future<void> _submit() async {
    final typed = _controller.text.trim();
    final attachment = _attachedContent;

    if (typed.isEmpty && attachment == null && _attachedImages.isEmpty && _docs.isEmpty) return;
    if (_reading != null) {
      _snack('Still reading "$_reading"…');
      return;
    }

    // Await the stop so the guard flag inside VoiceInputService is fully
    // in effect before we build and clear anything below — belt-and-
    // braces on top of the service's own internal guard.
    if (_isListening) {
      await _voiceInput.stopListening();
      _isListening = false;
    }
    final parts = <String>[
      if (typed.isNotEmpty) typed,
      if (attachment != null) '```text\n$attachment\n```',
      ..._docs.map(_documentBlock),
    ];
    // Documents alone still ask something: ARO is told what was sent.
    if (typed.isEmpty && attachment == null && _docs.isNotEmpty) {
      parts.insert(0, _docs.length == 1 ? 'I\'ve attached a document.' : 'I\'ve attached ${_docs.length} documents.');
    }
    final message = parts.join('\n\n');

    widget.onSend(message, List.of(_attachedImages));

    _controller.clear();
    setState(() {
      _attachedContent = null;
      _attachedImages.clear();
      _docs.clear();
    });
    _previousLength = 0;
  }

  bool get _hasText =>
      _controller.text.trim().isNotEmpty || _attachedContent != null || _attachedImages.isNotEmpty || _docs.isNotEmpty;

  @override
  void dispose() {
    _controller.removeListener(_handleTextChange);
    _controller.dispose();
    _focusNode.dispose();
    _voiceInput.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // Voice control stays visible for the whole recording, even once
    // partial speech results start filling the text field — otherwise
    // the mic (and its recording indicator) would vanish mid-sentence.
    final showVoiceControl = _isListening || !_hasText;

    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_attachedImages.isNotEmpty) _buildImageStrip(),
            if (_attachedContent != null) _buildAttachmentChip(),
            for (var i = 0; i < _docs.length; i++) _buildDocChip(i),
            if (_reading != null) _buildReadingChip(_reading!),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
              decoration: BoxDecoration(
                color: AppColors.surface,
                borderRadius: BorderRadius.circular(28),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxHeight: 120),
                    child: Scrollbar(
                      child: TextField(
                        controller: _controller,
                        focusNode: _focusNode,
                        minLines: 1,
                        maxLines: 5,
                        cursorColor: AppColors.accentText,
                        style: TextStyle(color: AppColors.textPrimary, fontSize: 15),
                        onChanged: (_) => setState(() {}),
                        decoration: InputDecoration(
                          hintText: _isListening
                              ? 'Listening…'
                              : (_attachedContent != null || _attachedImages.isNotEmpty)
                                  ? 'Add a message (optional)…'
                                  : widget.isSending
                                      ? 'Send more, ARO takes it next…'
                                      : 'Message ARO…',
                          hintStyle: TextStyle(color: _isListening ? AppColors.accentText : AppColors.textMuted),
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                        ),
                        onSubmitted: (_) => _submit(),
                      ),
                    ),
                  ),
                  Row(
                    children: [
                      IconButton(
                        icon: Icon(Icons.add_circle_outline_rounded, color: AppColors.textSecondary),
                        tooltip: 'Add files',
                        onPressed: _showAttachMenu,
                      ),
                      // The chips scroll sideways on narrow phones instead of overflowing.
                      const Expanded(
                        child: SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          padding: EdgeInsets.symmetric(horizontal: 4),
                          child: ModelPickerChip(),
                        ),
                      ),
                      if (showVoiceControl)
                        _isListening
                            ? BreathingMicButton(onTap: _toggleVoiceInput)
                            : IconButton(
                                icon: Icon(Icons.mic_none_rounded, color: AppColors.textSecondary),
                                tooltip: 'Voice input',
                                onPressed: _toggleVoiceInput,
                              ),
                      if (!widget.isSending && !_isListening && !_hasText)
                        IconButton(
                          key: const ValueKey('open-aro-live'),
                          icon: Icon(Icons.graphic_eq_rounded, color: AppColors.textSecondary),
                          tooltip: 'Talk with ARO Live',
                          onPressed: () => openLive(context),
                        ),
                      if (widget.isSending)
                        Container(
                          decoration: BoxDecoration(color: AppColors.surfaceRaised, shape: BoxShape.circle),
                          margin: const EdgeInsets.only(right: 2),
                          child: IconButton(
                            icon: Icon(Icons.stop_rounded, color: AppColors.textPrimary),
                            tooltip: 'Stop',
                            onPressed: widget.onStop,
                          ),
                        ),
                      // While ARO answers, what the user writes can be sent too: it waits its turn (message_queue.dart).
                      if (!widget.isSending || _hasText)
                        Container(
                          decoration: BoxDecoration(gradient: AppColors.brandGradient, shape: BoxShape.circle),
                          margin: const EdgeInsets.only(right: 2),
                          child: IconButton(
                            icon: Icon(Icons.arrow_upward_rounded, color: AppColors.onAccent),
                            tooltip: widget.isSending ? 'Send when ARO finishes' : 'Send',
                            onPressed: _hasText ? _submit : null,
                          ),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildImageStrip() {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: SizedBox(
        height: 72,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          itemCount: _attachedImages.length,
          separatorBuilder: (_, __) => const SizedBox(width: 8),
          itemBuilder: (context, index) {
            final image = _attachedImages[index];
            return Stack(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(AppRadii.sm),
                  child: Image.memory(
                    base64Decode(image.base64Data),
                    width: 72,
                    height: 72,
                    fit: BoxFit.cover,
                  ),
                ),
                Positioned(
                  top: 2,
                  right: 2,
                  child: InkWell(
                    onTap: () => _removeImage(index),
                    child: Container(
                      decoration: const BoxDecoration(color: Colors.black87, shape: BoxShape.circle),
                      padding: const EdgeInsets.all(2),
                      child: const Icon(Icons.close_rounded, size: 14, color: Colors.white),
                    ),
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }

  /// Words, roughly, for the chip: "1,204 words".
  static String _words(String text) {
    final n = RegExp(r'\S+').allMatches(text).length;
    final s = n.toString().replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');
    return n == 1 ? '1 word' : '$s words';
  }

  Widget _chipShell({required Widget leading, required String title, required String subtitle, Widget? trailing}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(color: AppColors.surfaceRaised, borderRadius: BorderRadius.circular(AppRadii.md)),
        child: Row(
          children: [
            leading,
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 13)),
                  Text(subtitle,
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
                ],
              ),
            ),
            if (trailing != null) trailing,
          ],
        ),
      ),
    );
  }

  Widget _docIcon(IconData icon) => Container(
        width: 32,
        height: 32,
        decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.sm)),
        alignment: Alignment.center,
        child: Icon(icon, color: AppColors.onAccent, size: 16),
      );

  Widget _buildDocChip(int index) {
    final d = _docs[index];
    return _chipShell(
      leading: _docIcon(Icons.description_rounded),
      title: d.name,
      subtitle: '${_words(d.text)}${d.truncated ? ' · first part only' : ''} · sent with your message',
      trailing: IconButton(
        tooltip: 'Remove ${d.name}',
        icon: Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
        onPressed: () => setState(() => _docs.removeAt(index)),
      ),
    );
  }

  Widget _buildReadingChip(String name) => _chipShell(
        leading: SizedBox(
          width: 32,
          height: 32,
          child: Padding(
              padding: const EdgeInsets.all(7), child: CircularProgressIndicator(strokeWidth: 2.4, color: AppColors.accentText)),
        ),
        title: name,
        subtitle: 'Reading the file…',
      );

  Widget _buildAttachmentChip() {
    final lineCount = _attachedContent!.split('\n').length;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: AppColors.surfaceRaised,
          borderRadius: BorderRadius.circular(AppRadii.md),
        ),
        child: Row(
          children: [
            Container(
              width: 32,
              height: 32,
              decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.sm)),
              alignment: Alignment.center,
              child: Icon(Icons.description_rounded, color: AppColors.onAccent, size: 16),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Text attached', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 13)),
                  Text('$lineCount lines · will send as an artifact', style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
                ],
              ),
            ),
            IconButton(
              icon: Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
              onPressed: _removeAttachment,
            ),
          ],
        ),
      ),
    );
  }
}
