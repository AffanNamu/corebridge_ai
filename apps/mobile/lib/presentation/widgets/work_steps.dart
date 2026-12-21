import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/agent_story.dart';
import '../../domain/entities/work_step.dart';

/// The icon for a kind of work step.
IconData workStepIcon(String kind) => switch (kind) {
      'search' => Icons.travel_explore_rounded,
      'read' => Icons.article_outlined,
      'docs' => Icons.folder_copy_outlined,
      'memory' => Icons.bookmarks_outlined,
      'help' => Icons.help_outline_rounded,
      'compute' => Icons.calculate_outlined,
      'verify' => Icons.verified_outlined,
      'review' => Icons.rate_review_outlined,
      'continue' => Icons.notes_rounded,
      'plan' => Icons.checklist_rounded,
      'think' => Icons.psychology_outlined,
      'tools' => Icons.extension_outlined,
      'connect' => Icons.link_rounded,
      'vision' => Icons.visibility_outlined,
      _ => Icons.bolt_rounded,
    };

/// What ARO did while answering, above the answer: one line per step with its icon, a spinner while it runs and how
/// long it took. While ARO is still working, it is open and ends with a live "Thinking… 12s" line; once the answer is
/// written it folds into one line ("3 steps · 4s") that opens again on tap.
class WorkSteps extends StatefulWidget {
  final List<WorkStep> steps;

  /// The answer is still streaming.
  final bool working;

  /// Nothing of the answer is written yet (the live "Thinking…" line shows).
  final bool waiting;

  /// When the request was sent, for the live timer.
  final DateTime startedAt;

  const WorkSteps({super.key, required this.steps, required this.working, required this.waiting, required this.startedAt});

  @override
  State<WorkSteps> createState() => _WorkStepsState();
}

class _WorkStepsState extends State<WorkSteps> {
  Timer? _ticker;
  bool? _expanded; // null: follow the default (open while waiting)
  final Set<String> _openItems = {};

  @override
  void initState() {
    super.initState();
    _syncTicker();
  }

  @override
  void didUpdateWidget(covariant WorkSteps oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncTicker();
  }

  void _syncTicker() {
    if (widget.working && _ticker == null) {
      _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    } else if (!widget.working) {
      _ticker?.cancel();
      _ticker = null;
    }
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  bool get _isOpen => _expanded ?? widget.waiting;

  @override
  Widget build(BuildContext context) {
    final steps = widget.steps;
    final running = steps.any((s) => s.isRunning);
    final showThinking = widget.working && widget.waiting && !running;
    if (steps.isEmpty && !showThinking) return const SizedBox.shrink();

    final elapsed = DateTime.now().difference(widget.startedAt).inMilliseconds;
    final total = steps.fold<int>(0, (sum, s) => sum + (s.ms ?? 0));
    final rows = <Widget>[
      for (var i = 0; i < steps.length; i++) _row(steps[i], last: i == steps.length - 1 && !showThinking),
      if (showThinking)
        _Line(
          leading: const _Spinner(),
          title: liveText('Thinking…', Duration(milliseconds: elapsed)),
          trailing: stepDuration(elapsed),
          last: true,
          italic: true,
        ),
    ];

    final current = steps.lastWhere((s) => s.isRunning, orElse: () => steps.isEmpty ? const WorkStep(id: '', kind: 'think', title: 'Thinking…') : steps.last);
    final header = InkWell(
      key: const Key('work-steps-header'),
      borderRadius: BorderRadius.circular(AppRadii.sm),
      onTap: () => setState(() => _expanded = !_isOpen),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          children: [
            if (widget.working && (running || showThinking))
              const _Spinner()
            else
              Icon(Icons.task_alt_rounded, size: 16, color: AppColors.textMuted),
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                widget.working && (running || showThinking)
                    ? '${current.title} · ${stepDuration(elapsed)}'
                    : '${steps.length} ${steps.length == 1 ? 'step' : 'steps'}${total > 0 ? ' · ${stepDuration(total)}' : ''}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: AppColors.textSecondary, fontSize: 13, fontWeight: FontWeight.w600),
              ),
            ),
            const SizedBox(width: 2),
            Icon(_isOpen ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 18, color: AppColors.textMuted),
          ],
        ),
      ),
    );

    return Semantics(
      container: true,
      label: 'Steps ARO took',
      child: Container(
        margin: const EdgeInsets.only(top: 6, bottom: 2),
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.82),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // While ARO is still working with nothing written yet, the steps show directly, like a live log.
            if (!(widget.waiting && _expanded == null)) header,
            AnimatedSize(
              duration: const Duration(milliseconds: 180),
              alignment: Alignment.topLeft,
              child: _isOpen
                  ? Padding(padding: const EdgeInsets.only(left: 2, top: 2), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: rows))
                  : const SizedBox(width: double.infinity),
            ),
          ],
        ),
      ),
    );
  }

  Widget _row(WorkStep step, {required bool last}) {
    final color = step.failed ? AppColors.error : AppColors.textMuted;
    final open = _openItems.contains(step.id);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _Line(
          key: Key('work-step-${step.id}'),
          leading: step.isRunning ? const _Spinner() : Icon(workStepIcon(step.kind), size: 16, color: color),
          title: step.title,
          detail: step.detail,
          trailing: step.isRunning || step.ms == null || step.ms == 0 ? null : stepDuration(step.ms!),
          error: step.failed,
          last: last && !open,
          expandable: step.items.isNotEmpty,
          open: open,
          onTap: step.items.isEmpty ? null : () => setState(() => open ? _openItems.remove(step.id) : _openItems.add(step.id)),
        ),
        if (open)
          Padding(
            padding: const EdgeInsets.only(left: 30, bottom: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final item in step.items)
                  InkWell(
                    onTap: item.url == null ? null : () => launchUrl(Uri.parse(item.url!), mode: LaunchMode.externalApplication),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 3),
                      child: Row(
                        children: [
                          Icon(item.url == null ? Icons.circle : Icons.link_rounded, size: item.url == null ? 5 : 14, color: AppColors.textMuted),
                          const SizedBox(width: 6),
                          Flexible(
                            child: Text(
                              item.url == null ? item.title : '${item.title} · ${_site(item.url!)}',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: item.url == null ? AppColors.textSecondary : AppColors.accentText, fontSize: 12.5),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
      ],
    );
  }
}

String _site(String url) => (Uri.tryParse(url)?.host ?? url).replaceFirst(RegExp(r'^www\.'), '');

/// One step: icon on a thin vertical line (the line joins it to the next step), title, optional detail, duration.
class _Line extends StatelessWidget {
  final Widget leading;
  final String title;
  final String? detail;
  final String? trailing;
  final bool last;
  final bool error;
  final bool italic;
  final bool expandable;
  final bool open;
  final VoidCallback? onTap;

  const _Line({
    super.key,
    required this.leading,
    required this.title,
    this.detail,
    this.trailing,
    this.last = false,
    this.error = false,
    this.italic = false,
    this.expandable = false,
    this.open = false,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(AppRadii.sm),
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              width: 22,
              child: Column(
                children: [
                  const SizedBox(height: 4),
                  SizedBox(height: 16, child: Center(child: leading)),
                  if (!last) Expanded(child: Container(width: 1, margin: const EdgeInsets.symmetric(vertical: 3), color: AppColors.border)),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.only(top: 3, bottom: 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: TextStyle(
                        color: error ? AppColors.error : AppColors.textSecondary,
                        fontSize: 13,
                        fontStyle: italic ? FontStyle.italic : FontStyle.normal,
                      ),
                    ),
                    if (detail != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 1),
                        child: Text(detail!, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                      ),
                  ],
                ),
              ),
            ),
            if (trailing != null)
              Padding(
                padding: const EdgeInsets.only(top: 4, left: 6),
                child: Text(trailing!, style: TextStyle(color: AppColors.textMuted, fontSize: 11.5, fontFeatures: const [FontFeature.tabularFigures()])),
              ),
            if (expandable)
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Icon(open ? Icons.expand_less_rounded : Icons.chevron_right_rounded, size: 16, color: AppColors.textMuted),
              ),
          ],
        ),
      ),
    );
  }
}

class _Spinner extends StatelessWidget {
  const _Spinner();

  @override
  Widget build(BuildContext context) =>
      SizedBox(width: 13, height: 13, child: CircularProgressIndicator(strokeWidth: 1.8, color: AppColors.accentText));
}
