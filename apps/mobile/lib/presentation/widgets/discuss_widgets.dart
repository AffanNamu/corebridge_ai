// ARO Discuss (docs/ARO_DISCUSS.md): bring your own text, pick an approach, keep talking. The text is pinned above the
// composer; ARO's suggested edits appear as cards the user accepts or rejects one by one, and accepted edits make a
// new version while the original stays as version 1.

import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/discussion_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/discussion.dart';
import 'glass.dart';

IconData approachIcon(DiscussApproach a) => switch (a) {
      DiscussApproach.discuss => Icons.forum_outlined,
      DiscussApproach.challenge => Icons.gpp_maybe_outlined,
      DiscussApproach.debate => Icons.balance_rounded,
      DiscussApproach.analyse => Icons.account_tree_outlined,
      DiscussApproach.develop => Icons.edit_note_rounded,
      DiscussApproach.interpret => Icons.groups_2_outlined,
      DiscussApproach.verify => Icons.fact_check_outlined,
    };

/// Saves a change to the open chat's discussion (provider and the conversation in Firestore).
Future<void> saveDiscussion(WidgetRef ref, Discussion? d) async {
  ref.read(activeDiscussionProvider.notifier).state = d;
  try {
    await ref.read(discussionStoreProvider).save(ref.read(activeConversationIdProvider), d);
  } catch (_) {
    // Offline: the change is kept for this session and saved with the next message.
  }
}

class DiscussDraft {
  final String text;
  final DiscussApproach approach;
  const DiscussDraft(this.text, this.approach);
}

/// The sheet where the user pastes, types or imports their text and picks how to discuss it.
Future<DiscussDraft?> showDiscussSheet(BuildContext context, {String initialText = ''}) => showModalBottomSheet<DiscussDraft>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (_) => DiscussSheet(initialText: initialText),
    );

class DiscussSheet extends ConsumerStatefulWidget {
  final String initialText;
  const DiscussSheet({super.key, this.initialText = ''});

  @override
  ConsumerState<DiscussSheet> createState() => _DiscussSheetState();
}

class _DiscussSheetState extends ConsumerState<DiscussSheet> {
  late final _text = TextEditingController(text: widget.initialText);
  DiscussApproach _approach = DiscussApproach.discuss;
  String? _reading;

  static const _extensions = ['pdf', 'docx', 'odt', 'rtf', 'epub', 'html', 'htm', 'txt', 'md', 'pptx'];

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _import() async {
    final picked = await FilePicker.platform.pickFiles(type: FileType.custom, allowedExtensions: _extensions, withData: true);
    final file = picked?.files.firstOrNull;
    final bytes = file?.bytes;
    if (file == null || bytes == null) return;
    setState(() => _reading = file.name);
    try {
      String text;
      if (RegExp(r'\.(txt|md)$', caseSensitive: false).hasMatch(file.name)) {
        text = utf8.decode(bytes, allowMalformed: true);
      } else {
        final r = await ref.read(knowledgeClientProvider).readFile(file.name, bytes);
        text = r['text'] as String? ?? '';
      }
      text = text.trim();
      if (!mounted) return;
      if (text.isEmpty) {
        _snack('"${file.name}" has no text ARO can read.');
      } else {
        if (text.length > Discussion.maxChars) _snack('That file is long: ARO discusses its first ${Discussion.maxChars ~/ 1000}k characters.');
        setState(() => _text.text = text.length > Discussion.maxChars ? text.substring(0, Discussion.maxChars) : text);
      }
    } catch (e) {
      if (mounted) _snack('Couldn\'t read "${file.name}": ${e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '')}');
    } finally {
      if (mounted) setState(() => _reading = null);
    }
  }

  void _snack(String m) => ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(m)));

  @override
  Widget build(BuildContext context) {
    final length = _text.text.trim().length;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Center(
                child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2))),
              ),
              const SizedBox(height: 14),
              Text('Discuss your text', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: AppColors.textPrimary)),
              const SizedBox(height: 4),
              Text('Your words stay yours: ARO comments and suggests, and you decide what changes.',
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              const SizedBox(height: 14),
              TextField(
                key: const ValueKey('discuss-text'),
                controller: _text,
                minLines: 5,
                maxLines: 10,
                maxLength: Discussion.maxChars,
                buildCounter: (_, {required currentLength, required isFocused, maxLength}) => null,
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  hintText: 'Paste or type a thought, an argument, a message or a draft…',
                  filled: true,
                  fillColor: Glass.fill,
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppColors.border)),
                ),
              ),
              const SizedBox(height: 6),
              Row(children: [
                TextButton.icon(
                  onPressed: _reading == null ? _import : null,
                  icon: _reading == null
                      ? Icon(Icons.upload_file_rounded, size: 18, color: AppColors.accentText)
                      : SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.accentText)),
                  label: Text(_reading == null ? 'Import file' : 'Reading…', style: TextStyle(color: AppColors.accentText)),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(length == 0 ? '' : '${_fmt(length)} characters',
                      textAlign: TextAlign.end, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                ),
              ]),
              const SizedBox(height: 10),
              Text('How should ARO approach it?', style: TextStyle(fontWeight: FontWeight.w600, color: AppColors.textPrimary)),
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final a in DiscussApproach.values)
                    GlassChip(label: a.label, icon: approachIcon(a), selected: _approach == a, onTap: () => setState(() => _approach = a)),
                ],
              ),
              const SizedBox(height: 8),
              Text(_approach.hint, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: GradientPillButton(
                  label: 'Start · ${_approach.label}',
                  icon: approachIcon(_approach),
                  onPressed: length == 0 ? null : () => Navigator.pop(context, DiscussDraft(_text.text, _approach)),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

String _fmt(int n) => n < 1000 ? '$n' : '${(n / 1000).toStringAsFixed(n < 10000 ? 1 : 0)}k';

/// The text pinned above the composer, with the approach chips.
class DiscussionBar extends StatelessWidget {
  final Discussion discussion;
  final bool busy;
  final ValueChanged<DiscussApproach> onApproach;
  final VoidCallback onOpen;
  final VoidCallback onCorrect;
  final VoidCallback onEnd;

  const DiscussionBar({
    super.key,
    required this.discussion,
    required this.onApproach,
    required this.onOpen,
    required this.onCorrect,
    required this.onEnd,
    this.busy = false,
  });

  @override
  Widget build(BuildContext context) {
    final v = discussion.current;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Material(
            color: Glass.fill,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(16),
              side: BorderSide(color: AppColors.accentText.withValues(alpha: 0.25)),
            ),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              key: const ValueKey('discussion-card'),
              onTap: onOpen,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
                child: Row(children: [
                  Icon(Icons.format_quote_rounded, color: AppColors.accentText, size: 22),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(
                        v.n == 1 ? 'Your text' : 'Your text · version ${v.n}, edited by you',
                        style: TextStyle(color: AppColors.accentText, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.3),
                      ),
                      Text(discussion.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 14)),
                    ]),
                  ),
                  IconButton(
                    tooltip: tr('Correct how ARO read it'),
                    onPressed: onCorrect,
                    icon: Icon(Icons.rate_review_outlined, size: 20, color: AppColors.textSecondary),
                  ),
                  IconButton(
                    tooltip: tr('End the discussion'),
                    onPressed: onEnd,
                    icon: Icon(Icons.close_rounded, size: 20, color: AppColors.textSecondary),
                  ),
                ]),
              ),
            ),
          ),
          const SizedBox(height: 6),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(children: [
              for (final a in DiscussApproach.values)
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: GlassChip(
                    label: a.label,
                    icon: approachIcon(a),
                    selected: discussion.approach == a,
                    onTap: busy ? () {} : () => onApproach(a),
                  ),
                ),
            ]),
          ),
        ],
      ),
    );
  }
}

/// The full text with its versions: read, compare with the previous version, copy, or go back to an earlier one.
Future<void> showDiscussionTextSheet(BuildContext context) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (_) => const DiscussionTextSheet(),
    );

class DiscussionTextSheet extends ConsumerStatefulWidget {
  const DiscussionTextSheet({super.key});

  @override
  ConsumerState<DiscussionTextSheet> createState() => _DiscussionTextSheetState();
}

class _DiscussionTextSheetState extends ConsumerState<DiscussionTextSheet> {
  int? _viewing;
  bool _showChanges = true;

  @override
  Widget build(BuildContext context) {
    final d = ref.watch(activeDiscussionProvider);
    if (d == null) return const SizedBox(height: 120, child: Center(child: Text('No text is being discussed.')));
    final idx = (_viewing ?? d.versions.length - 1).clamp(0, d.versions.length - 1);
    final v = d.versions[idx];
    final previous = idx > 0 ? d.versions[idx - 1] : null;
    final isCurrent = idx == d.versions.length - 1;
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Center(child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2)))),
              const SizedBox(height: 12),
              Text(d.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: AppColors.textPrimary)),
              const SizedBox(height: 10),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(children: [
                  for (var i = 0; i < d.versions.length; i++)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: GlassChip(
                        label: d.versions[i].n == 1 ? 'Original' : 'Version ${d.versions[i].n}',
                        selected: i == idx,
                        onTap: () => setState(() => _viewing = i),
                      ),
                    ),
                ]),
              ),
              const SizedBox(height: 8),
              Text(
                v.by == 'user' && v.n == 1 ? 'What you brought. It never changes.' : 'Made from edits you accepted.',
                style: TextStyle(color: AppColors.textMuted, fontSize: 12),
              ),
              if (previous != null)
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  value: _showChanges,
                  onChanged: (on) => setState(() => _showChanges = on),
                  title: Text('Show changes from ${previous.n == 1 ? 'the original' : 'version ${previous.n}'}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                ),
              const SizedBox(height: 6),
              Flexible(
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(color: Glass.fill, borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.border)),
                  child: SingleChildScrollView(
                    child: previous != null && _showChanges
                        ? SelectableText.rich(TextSpan(children: diffSpans(previous.text, v.text)))
                        : SelectableText(v.text, style: TextStyle(color: AppColors.textPrimary, height: 1.45)),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              Wrap(spacing: 8, runSpacing: 8, children: [
                OutlinedButton.icon(
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: v.text));
                    ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('Your text copied'), duration: Duration(seconds: 1)));
                  },
                  icon: const Icon(Icons.copy_rounded, size: 18),
                  label: Text(isCurrent ? 'Copy my text' : 'Copy this version'),
                ),
                if (!isCurrent)
                  FilledButton.icon(
                    onPressed: () async {
                      await saveDiscussion(ref, d.restore(v));
                      setState(() => _viewing = null);
                    },
                    icon: const Icon(Icons.restore_rounded, size: 18),
                    label: const Text('Use this version'),
                  ),
              ]),
            ],
          ),
        ),
      ),
    );
  }
}

/// Word-level changes from [before] to [after]: removed words struck through, added words highlighted.
List<TextSpan> diffSpans(String before, String after) {
  final ops = wordDiff(before, after);
  return [
    for (final (text, kind) in ops)
      TextSpan(
        text: text,
        style: TextStyle(
          color: kind < 0 ? AppColors.error : AppColors.textPrimary,
          decoration: kind < 0 ? TextDecoration.lineThrough : null,
          backgroundColor: kind > 0 ? AppColors.accentText.withValues(alpha: 0.18) : null,
          height: 1.45,
        ),
      ),
  ];
}

/// (text, kind) pieces: 0 unchanged, -1 removed, 1 added. Long texts compare only the changed middle.
List<(String, int)> wordDiff(String a, String b) {
  final x = RegExp(r'\s+|[^\s]+').allMatches(a).map((m) => m.group(0)!).toList();
  final y = RegExp(r'\s+|[^\s]+').allMatches(b).map((m) => m.group(0)!).toList();
  var start = 0;
  while (start < x.length && start < y.length && x[start] == y[start]) {
    start++;
  }
  var endX = x.length, endY = y.length;
  while (endX > start && endY > start && x[endX - 1] == y[endY - 1]) {
    endX--;
    endY--;
  }
  final out = <(String, int)>[];
  void add(String t, int k) {
    if (out.isNotEmpty && out.last.$2 == k) {
      out[out.length - 1] = (out.last.$1 + t, k);
    } else {
      out.add((t, k));
    }
  }

  for (var i = 0; i < start; i++) {
    add(x[i], 0);
  }
  final mx = x.sublist(start, endX), my = y.sublist(start, endY);
  if (mx.length * my.length > 400000) {
    for (final t in mx) {
      add(t, -1);
    }
    for (final t in my) {
      add(t, 1);
    }
  } else {
    final n = mx.length, m = my.length;
    final lcs = List.generate(n + 1, (_) => List<int>.filled(m + 1, 0));
    for (var i = n - 1; i >= 0; i--) {
      for (var j = m - 1; j >= 0; j--) {
        lcs[i][j] = mx[i] == my[j] ? lcs[i + 1][j + 1] + 1 : (lcs[i + 1][j] >= lcs[i][j + 1] ? lcs[i + 1][j] : lcs[i][j + 1]);
      }
    }
    var i = 0, j = 0;
    while (i < n && j < m) {
      if (mx[i] == my[j]) {
        add(mx[i], 0);
        i++;
        j++;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        add(mx[i++], -1);
      } else {
        add(my[j++], 1);
      }
    }
    while (i < n) {
      add(mx[i++], -1);
    }
    while (j < m) {
      add(my[j++], 1);
    }
  }
  for (var i = endX; i < x.length; i++) {
    add(x[i], 0);
  }
  return _groupChanges(out);
}

/// Changes separated only by spaces read as one edit: the whole removed phrase, then the whole new one
/// ("Everyone saves two hours" → "Many people save an hour or more", not word by word interleaved).
List<(String, int)> _groupChanges(List<(String, int)> ops) {
  final out = <(String, int)>[];
  var i = 0;
  while (i < ops.length) {
    if (ops[i].$2 == 0) {
      out.add(ops[i++]);
      continue;
    }
    // A run of changes, allowing unchanged pieces that are only whitespace between them.
    var end = i;
    var j = i;
    while (j < ops.length && (ops[j].$2 != 0 || ops[j].$1.trim().isEmpty)) {
      if (ops[j].$2 != 0) end = j;
      j++;
    }
    final removed = StringBuffer(), added = StringBuffer();
    for (var k = i; k <= end; k++) {
      if (ops[k].$2 <= 0) removed.write(ops[k].$1);
      if (ops[k].$2 >= 0) added.write(ops[k].$1);
    }
    final r = removed.toString().trim(), a = added.toString().trim();
    if (r.isNotEmpty) out.add((r, -1));
    if (r.isNotEmpty && a.isNotEmpty) out.add((' ', 0));
    if (a.isNotEmpty) out.add((a, 1));
    i = end + 1;
  }
  return out;
}

/// ARO's suggested edits from a ```aro-suggestions block, as cards with Accept and Reject.
class SuggestionCards extends ConsumerWidget {
  final String block;
  const SuggestionCards({super.key, required this.block});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final d = ref.watch(activeDiscussionProvider);
    final texts = d?.versions.map((v) => v.text);
    final suggestions = DiscussSuggestion.parse('```aro-suggestions\n$block```', texts: texts);
    if (suggestions.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 6, bottom: 6),
          child: Text('Suggested edits · you decide', style: TextStyle(color: AppColors.textSecondary, fontSize: 12, fontWeight: FontWeight.w700)),
        ),
        for (final s in suggestions) _SuggestionCard(s: s, discussion: d),
      ],
    );
  }
}

class _SuggestionCard extends ConsumerWidget {
  final DiscussSuggestion s;
  final Discussion? discussion;
  const _SuggestionCard({required this.s, required this.discussion});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final d = discussion;
    final decision = d?.decisions[s.key];
    final stillThere = d != null && d.text.contains(s.original);
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Glass.fill,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: decision == 'accepted' ? AppColors.accentText.withValues(alpha: 0.5) : AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Your words', style: TextStyle(color: AppColors.textMuted, fontSize: 11, fontWeight: FontWeight.w600)),
          const SizedBox(height: 2),
          PlainText(s.original,
              style: TextStyle(
                  color: AppColors.textSecondary, decoration: decision == 'accepted' ? TextDecoration.lineThrough : null, height: 1.4)),
          const SizedBox(height: 8),
          Text('Suggested', style: TextStyle(color: AppColors.accentText, fontSize: 11, fontWeight: FontWeight.w600)),
          const SizedBox(height: 2),
          PlainText(s.suggested, style: TextStyle(color: AppColors.textPrimary, height: 1.4)),
          if (s.why.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text('Why: ${s.why}', style: TextStyle(color: AppColors.textMuted, fontSize: 12, fontStyle: FontStyle.italic)),
          ],
          const SizedBox(height: 8),
          if (decision != null)
            Row(children: [
              Icon(decision == 'accepted' ? Icons.check_circle_rounded : Icons.do_not_disturb_on_outlined,
                  size: 16, color: decision == 'accepted' ? AppColors.accentText : AppColors.textMuted),
              const SizedBox(width: 6),
              Flexible(
                child: Text(decision == 'accepted' ? 'Accepted · now in your text' : 'Rejected · your words kept',
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
              ),
            ])
          else if (d == null)
            Text('Open the discussion to accept or reject edits.', style: TextStyle(color: AppColors.textMuted, fontSize: 12))
          else if (!stillThere)
            Text('Your text no longer has these words.', style: TextStyle(color: AppColors.textMuted, fontSize: 12))
          else
            Wrap(spacing: 8, runSpacing: 6, children: [
              FilledButton.icon(
                key: ValueKey('accept-${s.key}'),
                onPressed: () => saveDiscussion(ref, d.accept(s)),
                icon: const Icon(Icons.check_rounded, size: 18),
                label: const Text('Accept'),
              ),
              OutlinedButton(
                key: ValueKey('reject-${s.key}'),
                onPressed: () => saveDiscussion(ref, d.reject(s)),
                child: const Text('Reject'),
              ),
            ]),
        ],
      ),
    );
  }
}
