import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/agent_story.dart';
import '../../domain/entities/agent_session.dart';

/// The live line at the end of a running task: a spinner, the time since the user's message, and what ARO is doing now
/// ("1m 12s · Reading lib/main.dart"). It ticks by itself and says when a thought takes long.
class LiveWorkLine extends StatefulWidget {
  final String text;
  final DateTime? startedAt;
  const LiveWorkLine({super.key, required this.text, this.startedAt});

  @override
  State<LiveWorkLine> createState() => _LiveWorkLineState();
}

class _LiveWorkLineState extends State<LiveWorkLine> {
  late final Timer _tick;
  DateTime _since = DateTime.now();

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void didUpdateWidget(covariant LiveWorkLine old) {
    super.didUpdateWidget(old);
    if (old.text != widget.text) _since = DateTime.now();
  }

  @override
  void dispose() {
    _tick.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final started = widget.startedAt;
    return Semantics(
      liveRegion: true,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.accentText)),
            const SizedBox(width: 10),
            Expanded(
              child: Text.rich(
                TextSpan(children: [
                  if (started != null)
                    TextSpan(
                      text: '${workedTime(now.difference(started))} · ',
                      style: TextStyle(color: AppColors.accentText, fontWeight: FontWeight.w600, fontFeatures: const [FontFeature.tabularFigures()]),
                    ),
                  TextSpan(text: liveText(widget.text, now.difference(_since))),
                ]),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: AppColors.textSecondary),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One of several tasks ARO works on at the same time.
class ParallelTaskRow extends StatelessWidget {
  final AgentTimelineItem item;

  /// The run is still going: a task without an end shows a spinner.
  final bool running;
  const ParallelTaskRow({super.key, required this.item, this.running = false});

  @override
  Widget build(BuildContext context) {
    final busy = item.output == null && running;
    final said = item.input?.trim() ?? '';
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 3),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: busy
                ? SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 1.8, color: AppColors.accentText))
                : Icon(item.output == null || !item.ok ? Icons.error_outline_rounded : Icons.check_circle_outline_rounded,
                    size: 16, color: item.output == null || !item.ok ? AppColors.error : AppColors.success),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(item.text, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 13.5)),
                if (said.isNotEmpty)
                  Text(said, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12.5)),
              ],
            ),
          ),
          if (item.output != null)
            Padding(padding: const EdgeInsets.only(left: 8, top: 1), child: Text(item.output!, style: TextStyle(color: AppColors.textMuted, fontSize: 12))),
        ],
      ),
    );
  }
}
