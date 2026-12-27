import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';
import 'asset_widgets.dart';
import 'browser_live_view.dart';
import 'browser_task_card.dart';
import 'opportunity_list.dart';
import 'chat_result.dart';
import 'image_plan.dart';
import 'terms_sheet.dart';

/// A plan ARO proposed in chat (an ```aro-plan block): approve it, watch it run, open the result.
/// In chat ([inChat]), an image plan shows only the pictures: a placeholder while each is made, then the picture.
class PlanCard extends ConsumerStatefulWidget {
  final String planId;

  /// Cancels the plan and answers the request in chat instead (null: not offered).
  final VoidCallback? onAnswerInChat;

  /// Shown in a chat message (not in a Studio).
  final bool inChat;

  /// What the plan block says it is ('image'), so the placeholder shows before the plan loads.
  final String? kind;

  /// Sends a message in chat (Apply on a found opportunity). Null hides those buttons.
  final void Function(String message)? onSendMessage;

  /// Called once when every job has ended while this card was watching.
  final void Function(AroPlan plan)? onEnded;
  const PlanCard({super.key, required this.planId, this.onAnswerInChat, this.inChat = false, this.kind, this.onSendMessage, this.onEnded});

  @override
  ConsumerState<PlanCard> createState() => _PlanCardState();
}

class _PlanCardState extends ConsumerState<PlanCard> {
  AroPlan? _plan;
  String? _error;
  bool _busy = false;
  Timer? _timer;
  bool _ran = false;
  final _started = DateTime.now();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final plan = await ref.read(jobsClientProvider).getPlan(widget.planId);
      if (!mounted) return;
      setState(() {
        _plan = plan;
        _error = null;
      });
      _schedule(plan);
    } catch (e) {
      if (mounted) setState(() => _error = _clean(e));
    }
  }

  /// Polls while the plan runs: every 3 s, then every 8 s after two minutes.
  void _schedule(AroPlan plan) {
    _timer?.cancel();
    if (!plan.isRunning) {
      if (_ran && plan.jobs.every((j) => j.state.isTerminal)) {
        _ran = false;
        widget.onEnded?.call(plan);
      }
      return;
    }
    _ran = true;
    final slow = DateTime.now().difference(_started) > const Duration(minutes: 2);
    _timer = Timer(Duration(seconds: slow ? 8 : 3), _load);
  }

  static String _clean(Object e) => e.toString().replaceFirst(RegExp(r'^\w+(Exception|Error): '), '');

  Future<void> _act(Future<AroPlan> Function() step) async {
    setState(() => _busy = true);
    try {
      final plan = await step();
      if (!mounted) return;
      setState(() => _plan = plan);
      _schedule(plan);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_clean(e))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _openResult(AroJob job) async {
    try {
      final asset = await ref.read(assetsClientProvider).getAsset(job.assetId!);
      if (mounted) await showAssetSheet(context, ref, asset);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't open the result: ${_clean(e)}")));
    }
  }

  @override
  Widget build(BuildContext context) {
    final plan = _plan;
    final jobs = ref.read(jobsClientProvider);
    if (widget.inChat && (plan == null ? widget.kind == 'image' && _error == null : isImagePlan(plan))) {
      return ImagePlanView(
        plan: plan,
        busy: _busy,
        onApprove: plan == null ? null : () => _act(() => jobs.approvePlan(plan.id)),
        onCancel: plan == null ? null : () => _act(() => jobs.cancelPlan(plan.id)),
        shotBuilder: (job) => ImageShot(key: ValueKey('shot-${job.assetId}'), assetId: job.assetId!, pdf: isPoster(job), notes: posterNotes(job)),
      );
    }
    if (plan == null) {
      return _Frame(
        child: _error == null
            ? const Padding(padding: EdgeInsets.all(12), child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))))
            : Row(children: [
                Expanded(child: Text("Couldn't load the plan: $_error", style: TextStyle(color: AppColors.textSecondary))),
                TextButton(onPressed: _load, child: const Text('Retry')),
              ]),
      );
    }
    return PlanCardView(
      plan: plan,
      busy: _busy,
      onApprove: () => _act(() => runWithTerms(context, ref, () => jobs.approvePlan(plan.id))),
      onCancel: () => _act(() => jobs.cancelPlan(plan.id)),
      onAnswerInChat: widget.onAnswerInChat == null
          ? null
          : () async {
              await _act(() => jobs.cancelPlan(plan.id));
              widget.onAnswerInChat!();
            },
      onOpenResult: _openResult,
      resultBuilder: (job) => ChatResultCard(key: ValueKey('result-${job.assetId}'), assetId: job.assetId!),
      onReply: (job, reply) => _act(() async {
        await jobs.replyJob(job.id, reply);
        return jobs.getPlan(plan.id);
      }),
      onBrowserControl: (job, op) => _act(() async {
        if (op == 'cancel') {
          await jobs.cancelJob(job.id);
        } else {
          await jobs.browserControl(job.id, op);
        }
        return jobs.getPlan(plan.id);
      }),
      onBrowserInput: (job, actions) => jobs.browserInput(job.id, actions),
      onApply: widget.onSendMessage,
    );
  }
}

class _Frame extends StatelessWidget {
  final Widget child;
  const _Frame({required this.child});

  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.symmetric(vertical: 6),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(AppRadii.lg),
          border: Border.all(color: AppColors.accent.withValues(alpha: 0.5)),
          gradient: LinearGradient(colors: [AppColors.accent.withValues(alpha: 0.16), AppColors.surface.withValues(alpha: 0.9)]),
        ),
        child: child,
      );
}

/// The plan card itself (no network), so it can be tested.
class PlanCardView extends StatelessWidget {
  final AroPlan plan;
  final bool busy;
  final VoidCallback onApprove;
  final VoidCallback onCancel;
  final VoidCallback? onAnswerInChat;
  final void Function(AroJob job) onOpenResult;

  /// Shows a finished job's result inside the chat (preview + Download). Without it, an "Open result" button.
  final Widget Function(AroJob job)? resultBuilder;

  /// Answers a job that waits for the user (a browser task's approval, hand-back or question).
  final void Function(AroJob job, Map<String, dynamic> reply)? onReply;

  /// The browser task's page picture, for tests (the app loads it from the job's signed link).
  final ImageProvider? browserFrame;

  /// Take control of a browser task's page, hand it back, pause, carry on or stop it.
  final void Function(AroJob job, String op)? onBrowserControl;

  /// The user's own input while they control the page; returns a fresh picture.
  final Future<BrowserFrame> Function(AroJob job, List<Map<String, dynamic>> actions)? onBrowserInput;

  /// Apply on a found opportunity: sends the apply request in chat (null hides the buttons).
  final void Function(String message)? onApply;

  const PlanCardView({
    super.key,
    required this.plan,
    this.busy = false,
    required this.onApprove,
    required this.onCancel,
    this.onAnswerInChat,
    required this.onOpenResult,
    this.resultBuilder,
    this.onReply,
    this.browserFrame,
    this.onBrowserControl,
    this.onBrowserInput,
    this.onApply,
  });

  Widget _stateIcon(AroJob job) => switch (job.state) {
        JobState.completed => Icon(Icons.check_circle_rounded, color: AppColors.success, size: 20),
        JobState.failed => Icon(Icons.error_rounded, color: AppColors.error, size: 20),
        JobState.cancelled => Icon(Icons.cancel_rounded, color: AppColors.textMuted, size: 20),
        JobState.waitingForUserApproval || JobState.waitingForDependency || JobState.queued =>
          Icon(Icons.radio_button_unchecked_rounded, color: AppColors.textMuted, size: 20),
        _ => const SizedBox(width: 20, height: 20, child: Padding(padding: EdgeInsets.all(2), child: CircularProgressIndicator(strokeWidth: 2))),
      };

  @override
  Widget build(BuildContext context) {
    final running = plan.isRunning || plan.jobs.any((j) => BrowserWait.of(j) != null);
    final cancelled = plan.state == 'cancelled' || (plan.jobs.isNotEmpty && plan.jobs.every((j) => j.state == JobState.cancelled));
    final headline = plan.isProposed
        ? 'Plan · waiting for your approval'
        : cancelled
            ? 'Plan · cancelled'
            : running
                ? 'Working in the background · ${(plan.progress * 100).round()}%'
                : plan.jobs.any((j) => j.state == JobState.failed)
                    ? 'Plan · finished with a problem'
                    : 'Plan · done';
    return _Frame(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.auto_awesome_rounded, color: AppColors.accentText, size: 18),
              const SizedBox(width: 8),
              Expanded(child: Text(headline, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, fontWeight: FontWeight.w600))),
              Text(plan.totalCredits == 0 ? 'Free' : '${plan.totalCredits} credits', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            ],
          ),
          const SizedBox(height: 6),
          Text(plan.title, style: TextStyle(color: AppColors.textPrimary, fontSize: 15.5, fontWeight: FontWeight.w700)),
          if (plan.summary.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(plan.summary, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
          ],
          if (running) ...[
            const SizedBox(height: 10),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(value: plan.progress.clamp(0.02, 1.0), minHeight: 6, backgroundColor: AppColors.border),
            ),
          ],
          const SizedBox(height: 8),
          for (final job in plan.jobs)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _stateIcon(job),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(job.title, style: TextStyle(color: AppColors.textPrimary, fontSize: 13.5)),
                        if (job.state != JobState.waitingForUserApproval)
                          Text(job.statusLine,
                              style: TextStyle(color: job.state == JobState.failed ? AppColors.error : AppColors.textMuted, fontSize: 12))
                        else if (BrowserWait.of(job) != null)
                          Text('Waiting for you · step ${job.output['step'] ?? ''}', style: TextStyle(color: AppColors.warning, fontSize: 12)),
                      ],
                    ),
                  ),
                  if (job.state == JobState.completed && job.assetId != null && resultBuilder == null)
                    TextButton(onPressed: () => onOpenResult(job), child: const Text('Open result')),
                ],
              ),
            ),
          for (final job in plan.jobs)
            if (BrowserLive.of(job) case final live?)
              BrowserLiveView(
                key: ValueKey('live-${job.id}'),
                job: job,
                live: live,
                frame: browserFrame,
                busy: busy,
                onControl: onBrowserControl == null ? null : (op) => onBrowserControl!(job, op),
                onInput: onBrowserInput == null ? null : (actions) => onBrowserInput!(job, actions),
              ),
          for (final job in plan.jobs)
            if (BrowserWait.of(job) case final wait? when onReply != null && wait.kind != 'control' && wait.kind != 'paused')
              BrowserWaitView(key: ValueKey('wait-${wait.key}'), job: job, wait: wait, busy: busy, onReply: (r) => onReply!(job, r)),
          for (final job in plan.jobs)
            if (job.state == JobState.completed && Opportunity.listOf(job).isNotEmpty) OpportunityList(job: job, onApply: onApply),
          for (final job in plan.jobs)
            if (job.state == JobState.completed && job.assetId != null && resultBuilder != null) resultBuilder!(job),
          for (final note in plan.notes)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.lock_clock_rounded, color: AppColors.textMuted, size: 20),
                  const SizedBox(width: 10),
                  Expanded(child: Text(note, style: TextStyle(color: AppColors.textMuted, fontSize: 13, fontStyle: FontStyle.italic))),
                ],
              ),
            ),
          if (plan.isProposed) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                FilledButton.icon(
                  onPressed: busy ? null : onApprove,
                  icon: busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.play_arrow_rounded, size: 18),
                  label: const Text('Approve'),
                ),
                OutlinedButton(onPressed: busy ? null : onCancel, child: const Text('Cancel')),
                if (onAnswerInChat != null) TextButton(onPressed: busy ? null : onAnswerInChat, child: const Text('Answer in chat instead')),
              ],
            ),
          ] else if (running)
            Align(alignment: Alignment.centerRight, child: TextButton(onPressed: busy ? null : onCancel, child: const Text('Cancel'))),
        ],
      ),
    );
  }
}
