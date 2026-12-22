import 'dart:convert';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/l10n/ui.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/chat_attachment.dart';

/// A text file (or a long paste) attached to a message.
class TextAttachment {
  final String name;
  final String text;
  const TextAttachment({required this.name, required this.text});

  int get lines => '\n'.allMatches(text).length + 1;
}

/// What a message carries once its attachments are folded in.
class OutgoingMessage {
  /// The text sent to the model: what the user typed, then each file in a fenced block.
  final String text;

  /// What the user typed (shown in their bubble).
  final String typed;

  /// Pictures, sent as vision content for this turn only.
  final List<ChatAttachment> images;

  /// A short line for the bubble, e.g. "README.md · Pasted text (42 lines) · 2 pictures".
  final String? summary;

  const OutgoingMessage({required this.text, required this.typed, this.images = const [], this.summary});

  List<Map<String, String>> get imagePayload => [for (final i in images) {'mimeType': i.mimeType, 'data': i.base64Data}];
}

/// The fenced code language for a file name (for readable blocks).
String fenceLanguage(String name) {
  final dot = name.lastIndexOf('.');
  final ext = dot < 0 ? '' : name.substring(dot + 1).toLowerCase();
  const known = {
    'dart', 'ts', 'tsx', 'js', 'jsx', 'py', 'json', 'yaml', 'yml', 'md', 'sql', 'html', 'css', 'go', 'rs',
    'kt', 'swift', 'java', 'rb', 'php', 'sh', 'toml', 'xml', 'c', 'cpp', 'h', 'cs',
  };
  return known.contains(ext) ? ext : 'text';
}

/// Folds attachments into one message. Pure, so it can be tested.
OutgoingMessage composeOutgoing(String typed, List<TextAttachment> files, List<ChatAttachment> images) {
  final trimmed = typed.trim();
  final parts = <String>[if (trimmed.isNotEmpty) trimmed];
  for (final f in files) {
    final body = f.text.replaceAll('```', '`​``');
    parts.add('Attached file: ${f.name}\n```${fenceLanguage(f.name)}\n$body\n```');
  }
  final labels = <String>[
    for (final f in files) f.name == pastedName ? '$pastedName (${f.lines} lines)' : f.name,
    if (images.isNotEmpty) images.length == 1 ? '1 picture' : '${images.length} pictures',
  ];
  var text = parts.join('\n\n');
  if (text.isEmpty && images.isNotEmpty) text = 'Look at the attached ${images.length == 1 ? 'picture' : 'pictures'}.';
  return OutgoingMessage(
    text: text,
    typed: trimmed,
    images: List.unmodifiable(images),
    summary: labels.isEmpty ? null : labels.join(' · '),
  );
}

const pastedName = 'Pasted text';

/// Attachments for a composer: pictures, text files and long pastes (like the chat).
class ComposerAttachments extends ChangeNotifier {
  static const int pasteCharThreshold = 300;
  static const int pasteLineThreshold = 8;
  static const int maxImages = 4;
  static const int maxFileChars = 50000;
  static const int _maxImageDimension = 1568;

  final List<ChatAttachment> images = [];
  final List<TextAttachment> files = [];
  final ImagePicker _imagePicker;
  int _previousLength = 0;

  ComposerAttachments({ImagePicker? imagePicker}) : _imagePicker = imagePicker ?? ImagePicker();

  bool get isEmpty => images.isEmpty && files.isEmpty;

  /// Watches a text field: a long paste becomes a "Pasted text" chip instead of filling the box.
  void watch(TextEditingController controller) {
    controller.addListener(() {
      final current = controller.text;
      final delta = current.length - _previousLength;
      _previousLength = current.length;
      final lines = '\n'.allMatches(current).length + 1;
      if (delta >= pasteCharThreshold || lines > pasteLineThreshold) {
        files.add(TextAttachment(name: pastedName, text: current.trim()));
        _previousLength = 0;
        controller.clear();
        notifyListeners();
      }
    });
  }

  void removeImage(int index) {
    images.removeAt(index);
    notifyListeners();
  }

  void removeFile(int index) {
    files.removeAt(index);
    notifyListeners();
  }

  void clear() {
    images.clear();
    files.clear();
    _previousLength = 0;
    notifyListeners();
  }

  /// The message as it would go out now, with the attachments still in place.
  OutgoingMessage preview(String typed) => composeOutgoing(typed, files, images);

  /// Takes the attachments out, folded into the message.
  OutgoingMessage take(String typed) {
    final out = composeOutgoing(typed, files, images);
    clear();
    return out;
  }

  Future<void> pickImage(BuildContext context, ImageSource source) async {
    if (images.length >= maxImages) return _say(context, 'Attach at most $maxImages pictures to one message.');
    final picked = await _imagePicker.pickImage(
      source: source,
      maxWidth: _maxImageDimension.toDouble(),
      maxHeight: _maxImageDimension.toDouble(),
      imageQuality: 85,
    );
    if (picked == null) return;
    final Uint8List bytes = await picked.readAsBytes();
    images.add(ChatAttachment(mimeType: picked.mimeType ?? _imageType(picked.name), base64Data: base64Encode(bytes), fileName: picked.name));
    notifyListeners();
  }

  /// Text and code files become chips; picture files join the pictures.
  Future<void> pickFiles(BuildContext context) async {
    final result = await FilePicker.platform.pickFiles(withData: true, allowMultiple: true);
    if (result == null) return;
    for (final file in result.files) {
      final bytes = file.bytes;
      if (bytes == null) continue;
      if (_isImage(file.name)) {
        if (images.length >= maxImages) {
          if (context.mounted) _say(context, 'Attach at most $maxImages pictures to one message.');
          continue;
        }
        if (bytes.length > 3 * 1024 * 1024) {
          if (context.mounted) _say(context, '"${file.name}" is too large (3 MB at most). Use Photo Library to send a smaller copy.');
          continue;
        }
        images.add(ChatAttachment(mimeType: _imageType(file.name), base64Data: base64Encode(bytes), fileName: file.name));
        continue;
      }
      String text;
      try {
        text = utf8.decode(bytes);
      } catch (_) {
        if (context.mounted) _say(context, '"${file.name}" isn\'t a text file. Attach code, text or a picture.');
        continue;
      }
      if (text.length > maxFileChars) {
        if (context.mounted) _say(context, '"${file.name}" is too long (about ${maxFileChars ~/ 1000}k characters at most). Attach the part that matters.');
        continue;
      }
      files.add(TextAttachment(name: file.name, text: text.trim()));
    }
    notifyListeners();
  }

  void showMenu(BuildContext context) {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheet) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(Icons.photo_library_outlined, color: AppColors.accentText),
              title: const Text('Photo Library'),
              onTap: () {
                Navigator.pop(sheet);
                pickImage(context, ImageSource.gallery);
              },
            ),
            ListTile(
              leading: Icon(Icons.photo_camera_outlined, color: AppColors.accentText),
              title: const Text('Take Photo'),
              onTap: () {
                Navigator.pop(sheet);
                pickImage(context, ImageSource.camera);
              },
            ),
            ListTile(
              leading: Icon(Icons.insert_drive_file_outlined, color: AppColors.accentText),
              title: const Text('Attach Files'),
              subtitle: Text('Code, text or pictures', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              onTap: () {
                Navigator.pop(sheet);
                pickFiles(context);
              },
            ),
          ],
        ),
      ),
    );
  }

  static bool _isImage(String name) => RegExp(r'\.(png|jpe?g|webp|gif)$', caseSensitive: false).hasMatch(name);

  static String _imageType(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    return 'image/jpeg';
  }

  void _say(BuildContext context, String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
}

/// Shows the attached pictures (with remove buttons) and file chips above the text box.
class ComposerAttachmentsView extends StatelessWidget {
  final ComposerAttachments attachments;
  const ComposerAttachmentsView({super.key, required this.attachments});

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: attachments,
      builder: (context, _) {
        if (attachments.isEmpty) return const SizedBox.shrink();
        return Padding(
          padding: const EdgeInsets.only(top: 6, right: 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (attachments.images.isNotEmpty)
                SizedBox(
                  height: 64,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    itemCount: attachments.images.length,
                    separatorBuilder: (_, __) => const SizedBox(width: 8),
                    itemBuilder: (context, i) => Stack(
                      children: [
                        ClipRRect(
                          borderRadius: BorderRadius.circular(AppRadii.sm),
                          child: Image.memory(base64Decode(attachments.images[i].base64Data), width: 64, height: 64, fit: BoxFit.cover),
                        ),
                        Positioned(
                          top: 2,
                          right: 2,
                          child: _RemoveDot(tooltip: tr('Remove picture'), onTap: () => attachments.removeImage(i)),
                        ),
                      ],
                    ),
                  ),
                ),
              for (final (i, f) in attachments.files.indexed)
                Container(
                  margin: const EdgeInsets.only(top: 6),
                  padding: const EdgeInsets.fromLTRB(10, 8, 4, 8),
                  decoration: BoxDecoration(color: AppColors.surfaceRaised, borderRadius: BorderRadius.circular(AppRadii.md)),
                  child: Row(
                    children: [
                      Container(
                        width: 30,
                        height: 30,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.sm)),
                        child: Icon(f.name == pastedName ? Icons.description_rounded : Icons.insert_drive_file_rounded,
                            color: AppColors.onAccent, size: 16),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(f.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 13)),
                            Text('${f.lines} ${f.lines == 1 ? 'line' : 'lines'} · sent with your message',
                                style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
                          ],
                        ),
                      ),
                      IconButton(
                        icon: Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
                        tooltip: tr('Remove'),
                        visualDensity: VisualDensity.compact,
                        onPressed: () => attachments.removeFile(i),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _RemoveDot extends StatelessWidget {
  final String tooltip;
  final VoidCallback onTap;
  const _RemoveDot({required this.tooltip, required this.onTap});

  @override
  Widget build(BuildContext context) => Tooltip(
        message: tooltip,
        child: InkWell(
          onTap: onTap,
          child: Container(
            decoration: const BoxDecoration(color: Colors.black87, shape: BoxShape.circle),
            padding: const EdgeInsets.all(2),
            child: const Icon(Icons.close_rounded, size: 14, color: Colors.white),
          ),
        ),
      );
}
