import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/network/jobs_client.dart';
import '../../core/theme/app_theme.dart';

/// Runs [action]; when the server asks for terms first (ARO 3D), shows them and, once accepted, runs [action] again.
/// If the user does not accept, the [TermsRequiredException] is rethrown (its message says what is needed).
Future<T> runWithTerms<T>(BuildContext context, WidgetRef ref, Future<T> Function() action) async {
  try {
    return await action();
  } on TermsRequiredException catch (e) {
    if (!context.mounted) rethrow;
    final accepted = await showTermsSheet(context, ref, e.doc);
    if (!accepted) rethrow;
    return action();
  }
}

/// Shows a legal document (docs/legal/, served by aro-jobs). With [readOnly] false it ends in "I agree", which records the
/// acceptance; returns true when the user has accepted the current version. With [required] the sheet can't be swiped
/// away and its other button is [declineLabel] (the caller decides what declining means, e.g. signing out).
Future<bool> showTermsSheet(BuildContext context, WidgetRef ref, String doc,
    {bool readOnly = false, bool required = false, String declineLabel = 'Not now'}) async {
  final jobs = ref.read(jobsClientProvider);
  final result = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    isDismissible: !required,
    enableDrag: !required,
    backgroundColor: AppColors.surface,
    builder: (sheetContext) => FractionallySizedBox(
      heightFactor: 0.92,
      child: FutureBuilder<LegalDoc>(
        future: jobs.getTerms(doc),
        builder: (context, snap) {
          if (snap.hasError) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text("Couldn't load the terms. Check your connection and try again.", style: TextStyle(color: AppColors.textSecondary)),
              ),
            );
          }
          if (!snap.hasData) return const Center(child: CircularProgressIndicator());
          final d = snap.data!;
          return TermsSheetView(
            doc: d,
            readOnly: readOnly || d.accepted == true,
            onOpenLicence: () => showTermsSheet(context, ref, 'tencent-flashvdm-license', readOnly: true),
            onAccept: () async {
              await jobs.acceptTerms(d.id, d.version, adult: d.id == adultDoc);
              if (sheetContext.mounted) Navigator.of(sheetContext).pop(true);
            },
            onClose: () => Navigator.of(sheetContext).pop(d.accepted == true),
            canClose: !required,
            declineLabel: declineLabel,
          );
        },
      ),
    ),
  );
  return result == true;
}

/// The terms that confirm the user is 18 or older: ARO AI is for adults only.
const adultDoc = 'aro-ai-terms';

/// The document itself (no network), so it can be tested.
class TermsSheetView extends StatefulWidget {
  final LegalDoc doc;
  final bool readOnly;
  final Future<void> Function() onAccept;
  final VoidCallback onClose;
  final VoidCallback? onOpenLicence;
  final bool canClose;
  final String declineLabel;
  const TermsSheetView({
    super.key,
    required this.doc,
    required this.readOnly,
    required this.onAccept,
    required this.onClose,
    this.onOpenLicence,
    this.canClose = true,
    this.declineLabel = 'Not now',
  });

  @override
  State<TermsSheetView> createState() => _TermsSheetViewState();
}

class _TermsSheetViewState extends State<TermsSheetView> {
  bool _busy = false;
  bool _adult = false;
  String? _error;

  bool get _needsAdult => widget.doc.id == adultDoc && !widget.readOnly;

  Future<void> _accept() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onAccept();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst(RegExp(r'^\w*(Exception|Error): '), ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.doc;
    final body = TextStyle(color: AppColors.textPrimary, fontSize: 14, height: 1.45);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 8, 4),
          child: Row(children: [
            Expanded(child: Text(d.title, style: TextStyle(color: AppColors.textPrimary, fontSize: 19, fontWeight: FontWeight.w700))),
            if (widget.canClose || widget.readOnly) IconButton(tooltip: 'Close', onPressed: widget.onClose, icon: const Icon(Icons.close_rounded)),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: Text(
            d.accepted == true ? 'Version ${d.version} · you accepted these terms' : 'Version ${d.version}',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12),
          ),
        ),
        const Divider(height: 20),
        Expanded(
          child: d.isMarkdown
              ? Markdown(
                  data: d.body,
                  selectable: true,
                  padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
                  styleSheet: MarkdownStyleSheet(
                    p: body,
                    listBullet: body,
                    strong: body.copyWith(fontWeight: FontWeight.w700),
                    h2: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w700),
                    blockquote: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
                    blockquoteDecoration: BoxDecoration(
                      color: AppColors.surfaceRaised,
                      border: Border(left: BorderSide(color: AppColors.border, width: 3)),
                    ),
                  ),
                )
              : SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
                  child: SelectableText(d.body, style: TextStyle(color: AppColors.textPrimary, fontSize: 13, height: 1.4)),
                ),
        ),
        if (widget.onOpenLicence != null && d.id == 'aro-3d')
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: widget.onOpenLicence,
              icon: const Icon(Icons.description_outlined, size: 18),
              label: const Text('Read the Tencent licence'),
            ),
          ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20),
            child: Text(_error!, style: TextStyle(color: AppColors.error, fontSize: 13)),
          ),
        if (_needsAdult)
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 4, 20, 0),
            child: CheckboxListTile(
              key: const ValueKey('adult-check'),
              value: _adult,
              onChanged: _busy ? null : (v) => setState(() => _adult = v == true),
              controlAffinity: ListTileControlAffinity.leading,
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: Text('I am 18 or older', style: TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w600)),
              subtitle: Text('ARO AI is only for adults.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            ),
          ),
        if (!widget.readOnly)
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
            child: Row(children: [
              Expanded(child: OutlinedButton(onPressed: _busy ? null : widget.onClose, child: Text(widget.declineLabel))),
              const SizedBox(width: 12),
              Expanded(
                child: FilledButton(
                  key: const ValueKey('accept-terms'),
                  onPressed: _busy || (_needsAdult && !_adult) ? null : _accept,
                  child: _busy
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Text('I agree'),
                ),
              ),
            ]),
          )
        else
          const SizedBox(height: 12),
      ],
    );
  }
}
