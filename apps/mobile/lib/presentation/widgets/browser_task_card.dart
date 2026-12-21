import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';

/// What a browser task (engine browser.task) is waiting for, from its output: an approval, the user doing something
/// themselves in the browser window, an answer, or the computer.
class BrowserWait {
  final String kind;
  final String text;
  final List<String> details;
  /// kind 'profile': the profile part each line of [details] stands for.
  final List<String> parts;

  /// kind 'email': the whole email, exactly as ARO would send it.
  final BrowserEmail? email;
  final String key;
  const BrowserWait({required this.kind, required this.text, this.details = const [], this.parts = const [], this.email, required this.key});

  static BrowserWait? of(AroJob job) {
    if (job.engine != 'browser.task' || job.state != JobState.waitingForUserApproval) return null;
    final w = job.output['waiting'];
    if (w is! Map || w['key'] is! String || w['text'] is! String) return null;
    return BrowserWait(
      kind: (w['kind'] as String?) ?? 'user',
      text: w['text'] as String,
      details: [for (final d in (w['details'] as List? ?? const [])) '$d'],
      parts: [for (final p in (w['parts'] as List? ?? const [])) '$p'],
      email: w['email'] is Map ? BrowserEmail.fromMap(Map<String, dynamic>.from(w['email'] as Map)) : null,
      key: w['key'] as String,
    );
  }
}

/// An application email waiting for the user's approval.
class BrowserEmail {
  final String from;
  final List<String> to;
  final List<String> cc;
  final String subject;
  final String text;
  final List<String> files;
  const BrowserEmail({required this.from, required this.to, this.cc = const [], required this.subject, required this.text, this.files = const []});
  static List<String> _list(Object? v) => [for (final x in (v as List? ?? const [])) '$x'];
  factory BrowserEmail.fromMap(Map<String, dynamic> m) => BrowserEmail(
        from: m['from'] as String? ?? '',
        to: _list(m['to']),
        cc: _list(m['cc']),
        subject: m['subject'] as String? ?? '',
        text: m['text'] as String? ?? '',
        files: _list(m['files']),
      );
}

/// The card under a waiting browser task. Code on the server decides what needs the user; this only shows it and
/// sends the answer (with the card's key, so an old card can't answer a newer question).
class BrowserWaitView extends StatefulWidget {
  final AroJob job;
  final BrowserWait wait;
  final bool busy;
  final void Function(Map<String, dynamic> reply) onReply;
  const BrowserWaitView({super.key, required this.job, required this.wait, this.busy = false, required this.onReply});

  @override
  State<BrowserWaitView> createState() => _BrowserWaitViewState();
}

class _BrowserWaitViewState extends State<BrowserWaitView> {
  final _answer = TextEditingController();
  late final Set<String> _ticked = {...widget.wait.parts};

  @override
  void dispose() {
    _answer.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final w = widget.wait;
    final busy = widget.busy;
    final (icon, title) = switch (w.kind) {
      'approval' => (Icons.verified_user_rounded, 'ARO asks before it does this'),
      'question' => (Icons.help_outline_rounded, 'ARO needs a detail from you'),
      'computer' => (Icons.computer_rounded, 'Your computer is not answering'),
      'profile' => (Icons.badge_outlined, 'Use your profile?'),
      'email' => (Icons.forward_to_inbox_rounded, 'Send this email?'),
      _ => (Icons.pan_tool_alt_rounded, 'Your turn, in the browser on your computer'),
    };
    final url = widget.job.output['url'];
    final asks = w.kind == 'approval' || w.kind == 'profile' || w.kind == 'email';
    return Container(
      key: const ValueKey('browser-wait'),
      margin: const EdgeInsets.only(top: 4, bottom: 6, left: 30),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surface.withValues(alpha: 0.9),
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: (asks ? AppColors.accent : AppColors.warning).withValues(alpha: 0.6)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(icon, size: 18, color: asks ? AppColors.accentText : AppColors.warning),
            const SizedBox(width: 8),
            Expanded(child: Text(title, style: TextStyle(color: AppColors.textPrimary, fontSize: 13.5, fontWeight: FontWeight.w700))),
          ]),
          const SizedBox(height: 6),
          Text(w.text, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
          if (w.kind == 'profile' && w.parts.length == w.details.length) ...[
            const SizedBox(height: 4),
            for (final (i, d) in w.details.indexed)
              Material(type: MaterialType.transparency, child: CheckboxListTile(
                key: ValueKey('profile-part-${w.parts[i]}'),
                value: _ticked.contains(w.parts[i]),
                onChanged: busy ? null : (v) => setState(() => v == true ? _ticked.add(w.parts[i]) : _ticked.remove(w.parts[i])),
                title: Text(d, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 13)),
                dense: true,
                visualDensity: VisualDensity.compact,
                contentPadding: EdgeInsets.zero,
                controlAffinity: ListTileControlAffinity.leading,
              )),
            Text('Only what you tick is used, for this task only. Card, bank and password details are never kept in your profile.',
                style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.3)),
          ] else if (w.kind == 'email' && w.email != null) ...[
            const SizedBox(height: 8),
            _EmailPreview(email: w.email!),
          ] else if (w.details.isNotEmpty) ...[
            const SizedBox(height: 6),
            for (final d in w.details.take(14))
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text(d, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.3)),
              ),
          ] else if (url is String && url.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(url, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
          const SizedBox(height: 10),
          if (w.kind == 'question') ...[
            TextField(
              controller: _answer,
              minLines: 1,
              maxLines: 4,
              decoration: const InputDecoration(hintText: 'Your answer', isDense: true),
            ),
            const SizedBox(height: 8),
          ],
          Wrap(spacing: 8, runSpacing: 6, children: [
            if (w.kind == 'profile') ...[
              FilledButton(
                key: const ValueKey('profile-use'),
                onPressed: busy || _ticked.isEmpty ? null : () => widget.onReply({'approve': true, 'parts': [for (final p in w.parts) if (_ticked.contains(p)) p], 'key': w.key}),
                child: const Text('Use these details'),
              ),
              OutlinedButton(
                key: const ValueKey('profile-skip'),
                onPressed: busy ? null : () => widget.onReply({'approve': false, 'key': w.key}),
                child: const Text("Don't use my profile"),
              ),
            ] else if (w.kind == 'email') ...[
              FilledButton.icon(
                key: const ValueKey('email-send'),
                onPressed: busy ? null : () => widget.onReply({'approve': true, 'key': w.key}),
                icon: const Icon(Icons.send_rounded, size: 16),
                label: const Text('Send'),
              ),
              OutlinedButton(
                key: const ValueKey('email-skip'),
                onPressed: busy ? null : () => widget.onReply({'approve': false, 'key': w.key}),
                child: const Text("Don't send"),
              ),
            ] else if (w.kind == 'approval') ...[
              FilledButton(onPressed: busy ? null : () => widget.onReply({'approve': true, 'key': w.key}), child: const Text('Allow')),
              OutlinedButton(onPressed: busy ? null : () => widget.onReply({'approve': false, 'key': w.key}), child: const Text('No')),
            ] else if (w.kind == 'question')
              FilledButton(
                onPressed: busy ? null : () {
                  final a = _answer.text.trim();
                  if (a.isNotEmpty) widget.onReply({'answer': a, 'key': w.key});
                },
                child: const Text('Send'),
              )
            else
              FilledButton.icon(
                onPressed: busy ? null : () => widget.onReply({'resume': true, 'key': w.key}),
                icon: const Icon(Icons.play_arrow_rounded, size: 18),
                label: Text(w.kind == 'computer' ? 'Try again' : "I've done it, carry on"),
              ),
          ]),
        ],
      ),
    );
  }
}

/// The email as it will be sent: who it goes to, the subject, the whole text and the attachments.
class _EmailPreview extends StatelessWidget {
  final BrowserEmail email;
  const _EmailPreview({required this.email});

  @override
  Widget build(BuildContext context) {
    final label = TextStyle(color: AppColors.textMuted, fontSize: 12);
    final value = TextStyle(color: AppColors.textPrimary, fontSize: 12.5);
    Widget row(String k, String v) => Padding(
          padding: const EdgeInsets.only(bottom: 3),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            SizedBox(width: 62, child: Text(k, style: label)),
            Expanded(child: Text(v, style: value)),
          ]),
        );
    return Container(
      key: const ValueKey('email-preview'),
      width: double.infinity,
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: AppColors.canvas.withValues(alpha: 0.6),
        borderRadius: BorderRadius.circular(AppRadii.sm),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        row('From', email.from),
        row('To', email.to.join(', ')),
        if (email.cc.isNotEmpty) row('Cc', email.cc.join(', ')),
        row('Subject', email.subject),
        Divider(height: 14, color: AppColors.border),
        ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 260),
          child: SingleChildScrollView(child: SelectableText(email.text, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4))),
        ),
        if (email.files.isNotEmpty) ...[
          const SizedBox(height: 8),
          Wrap(spacing: 6, runSpacing: 4, children: [
            for (final f in email.files)
              Chip(
                avatar: Icon(Icons.attach_file_rounded, size: 14, color: AppColors.textSecondary),
                label: Text(f, style: const TextStyle(fontSize: 12)),
                visualDensity: VisualDensity.compact,
              ),
          ]),
        ],
      ]),
    );
  }
}
