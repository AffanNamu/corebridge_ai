import 'package:flutter/material.dart';

import '../../../core/theme/app_theme.dart';
import '../../../domain/entities/visual_project.dart';

/// What ARO remembers about a project: where each thing comes from. The user can correct or delete all of it.
class VisualMemoryView extends StatefulWidget {
  final VisualProject project;
  final bool busy;
  final void Function(VisualRecord record, {String? text, double? value}) onCorrect;
  final ValueChanged<VisualRecord> onDelete;
  final ValueChanged<String> onPhoto;
  const VisualMemoryView({super.key, required this.project, required this.busy, required this.onCorrect, required this.onDelete, required this.onPhoto});

  @override
  State<VisualMemoryView> createState() => _VisualMemoryViewState();
}

class _VisualMemoryViewState extends State<VisualMemoryView> {
  bool _history = false;

  Future<void> _edit(VisualRecord r) async {
    final number = r.value != null;
    final controller = TextEditingController(text: number ? plainNumber(r.value!) : r.text);
    final text = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Correct it'),
        content: TextField(
          controller: controller,
          autofocus: true,
          minLines: 1,
          maxLines: number ? 1 : 5,
          keyboardType: number ? const TextInputType.numberWithOptions(decimal: true, signed: true) : null,
          decoration: InputDecoration(suffixText: number ? r.unit : null),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, controller.text.trim()), child: const Text('Save')),
        ],
      ),
    );
    if (text == null || text.isEmpty) return;
    if (!number) return widget.onCorrect(r, text: text);
    final value = double.tryParse(text.replaceAll(',', '.'));
    if (value != null) widget.onCorrect(r, value: value);
  }

  Future<void> _delete(VisualRecord r) async {
    if (await confirmVisual(context, 'Delete this entry?', r.text)) widget.onDelete(r);
  }

  @override
  Widget build(BuildContext context) {
    final records = widget.project.records;
    if (records.isEmpty) return Text('Nothing yet. What you measure, see and decide is kept here.', style: TextStyle(color: AppColors.textMuted));
    final old = records.where((r) => r.replaced).toList();
    Widget title(String t) => Padding(padding: const EdgeInsets.only(top: 14, bottom: 8), child: Text(t, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)));
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final (kind, name) in VisualRecord.groups)
        if (records.any((r) => r.kind == kind && !r.replaced)) ...[
          title(name),
          for (final r in records.where((r) => r.kind == kind && !r.replaced)) _row(r),
        ],
      if (old.isNotEmpty) ...[
        Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: () => setState(() => _history = !_history), child: Text('${_history ? 'Hide' : 'Show'} replaced entries (${old.length})'))),
        if (_history) for (final r in old) Opacity(opacity: 0.75, child: _row(r)),
      ],
    ]);
  }

  Widget _row(VisualRecord r) {
    final photo = widget.project.photos.where((p) => p.id == r.imageId).firstOrNull;
    final tone = switch (r.tone) { RecordTone.good => AppColors.success, RecordTone.bad => AppColors.error, RecordTone.plain => AppColors.textMuted };
    final source = [
      r.ref,
      r.basisLabel,
      if (r.kind == 'measurement' && r.result.isNotEmpty) 'expected ${r.result}',
      if (r.kind == 'test' && r.result.isNotEmpty) r.result,
      if (r.kind == 'test' && r.status == 'next' && r.expects.isNotEmpty) 'expect ${r.expects}',
      if (r.evidence.isNotEmpty) 'based on ${r.evidence.join(', ')}',
    ].where((s) => s.isNotEmpty).join(' · ');
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.fromLTRB(14, 10, 2, 10),
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.border)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text.rich(TextSpan(children: [
              TextSpan(text: r.text, style: TextStyle(color: AppColors.textPrimary)),
              if (r.statusLabel.isNotEmpty) TextSpan(text: ' · ${r.statusLabel}', style: TextStyle(color: tone, fontWeight: FontWeight.w600)),
            ])),
            const SizedBox(height: 2),
            Text(source, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            if (r.reason.isNotEmpty) Text(r.reason, style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
            if (photo != null)
              InkWell(
                onTap: () => widget.onPhoto(photo.id),
                child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text('Photo ${photo.n}', style: TextStyle(color: AppColors.accentText, fontSize: 12, decoration: TextDecoration.underline))),
              ),
          ]),
        ),
        if (!r.replaced) IconButton(iconSize: 18, tooltip: 'Correct ${r.ref}', icon: const Icon(Icons.edit_outlined), onPressed: widget.busy ? null : () => _edit(r)),
        IconButton(iconSize: 18, tooltip: 'Delete ${r.ref}', icon: const Icon(Icons.delete_outline_rounded), onPressed: widget.busy ? null : () => _delete(r)),
      ]),
    );
  }
}

/// "Delete" or not, in plain words.
Future<bool> confirmVisual(BuildContext context, String title, String text) async =>
    await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: Text(text),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(style: FilledButton.styleFrom(backgroundColor: AppColors.error, foregroundColor: Colors.white), onPressed: () => Navigator.pop(context, true), child: const Text('Delete')),
        ],
      ),
    ) ??
    false;
