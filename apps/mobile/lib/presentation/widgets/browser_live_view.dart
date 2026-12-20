import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';
import 'browser_takeover.dart';

/// One step of a browser task, from the job's output (`steps`).
class BrowserStep {
  final String what;
  final String result;
  const BrowserStep(this.what, this.result);
}

/// What the live view shows, read from a browser task's output. Code on the server decides what is shown: no picture
/// is taken on sign-in or payment pages (`live: hidden`).
class BrowserLive {
  final String url;
  final String title;
  final int step;
  final int fieldsFilled;
  final String? frameUrl;
  final String? frameAt;
  final bool hidden;
  final List<BrowserStep> steps;

  /// The page can be used from the app (Take control).
  final bool takeover;
  const BrowserLive({
    required this.url,
    required this.title,
    required this.step,
    required this.fieldsFilled,
    this.frameUrl,
    this.frameAt,
    required this.hidden,
    required this.steps,
    this.takeover = false,
  });

  static BrowserLive? of(AroJob job) {
    if (job.engine != 'browser.task') return null;
    final o = job.output;
    if (o['task_state'] == null && o['url'] == null) return null;
    final steps = <BrowserStep>[
      for (final s in (o['steps'] as List? ?? const []))
        if (s is Map && s['what'] is String) BrowserStep(s['what'] as String, (s['result'] as String?) ?? 'done'),
    ];
    return BrowserLive(
      url: (o['url'] as String?) ?? '',
      title: (o['title'] as String?) ?? '',
      step: (o['step'] as num?)?.toInt() ?? 0,
      fieldsFilled: (o['fields_filled'] as num?)?.toInt() ?? 0,
      frameUrl: o['frame_url'] as String?,
      frameAt: o['frame_at'] as String?,
      hidden: o['live'] == 'hidden',
      steps: steps,
      takeover: o['takeover'] == true,
    );
  }

  /// The address split for the address bar: secure?, host, the rest.
  (bool, String, String) get address {
    final u = Uri.tryParse(url);
    if (u == null || u.host.isEmpty) return (false, url, '');
    final rest = '${u.path == '/' ? '' : u.path}${u.hasQuery ? '?…' : ''}';
    return (u.scheme == 'https', u.host, rest);
  }
}

/// The ARO Browser: a live view of the page ARO is working on in the browser on the user's computer.
class BrowserLiveView extends StatefulWidget {
  final AroJob job;
  final BrowserLive live;

  /// The page picture; by default loaded from the job's signed link. Tests pass their own.
  final ImageProvider? frame;

  /// Take control, hand back, pause, carry on or stop ('take', 'give_back', 'pause', 'cancel'). Without it, no buttons.
  final void Function(String op)? onControl;

  /// Sends the user's own input while they have control.
  final BrowserInputFn? onInput;
  final bool busy;
  const BrowserLiveView({super.key, required this.job, required this.live, this.frame, this.onControl, this.onInput, this.busy = false});

  @override
  State<BrowserLiveView> createState() => _BrowserLiveViewState();
}

class _BrowserLiveViewState extends State<BrowserLiveView> with SingleTickerProviderStateMixin {
  late final AnimationController _pulse;
  bool _open = false;

  bool get _active => widget.job.state.isActive;

  @override
  void initState() {
    super.initState();
    _pulse = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400));
    if (_active) _pulse.repeat();
  }

  @override
  void didUpdateWidget(covariant BrowserLiveView old) {
    super.didUpdateWidget(old);
    if (_active && !_pulse.isAnimating) _pulse.repeat();
    if (!_active && _pulse.isAnimating) _pulse.stop();
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  bool get _finished => widget.job.state.isTerminal;

  (String, Color) get _badge => _finished
      ? _stateBadge
      : switch (widget.job.controlOwner) {
          'user' => ('You have control', AppColors.accentText),
          'paused' => ('Paused', AppColors.warning),
          _ => _stateBadge,
        };

  (String, Color) get _stateBadge => switch (widget.job.state) {
        JobState.completed => ('Done', AppColors.success),
        JobState.failed => ('Stopped', AppColors.error),
        JobState.cancelled => ('Cancelled', AppColors.textMuted),
        JobState.waitingForUserApproval => ('Your turn', AppColors.warning),
        _ => ('Live', AppColors.success),
      };

  @override
  Widget build(BuildContext context) {
    final l = widget.live;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final (secure, host, rest) = l.address;
    final (badge, badgeColor) = _badge;
    final last = l.steps.isEmpty ? null : l.steps.last;
    final chrome = dark ? const Color(0xFF0E1320) : const Color(0xFFF4F6FB);
    final pill = dark ? const Color(0xFF1A2133) : Colors.white;
    return Container(
      key: const ValueKey('browser-live'),
      margin: const EdgeInsets.only(top: 8, bottom: 4),
      decoration: BoxDecoration(
        color: chrome,
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: AppColors.border.withValues(alpha: dark ? 0.9 : 0.7)),
        boxShadow: dark ? [BoxShadow(color: Colors.black.withValues(alpha: 0.3), blurRadius: 18, offset: const Offset(0, 6))] : null,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Tab and status.
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
            child: Row(children: [
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Container(
                  padding: const EdgeInsets.fromLTRB(6, 6, 12, 6),
                  decoration: BoxDecoration(color: pill, borderRadius: BorderRadius.circular(AppRadii.pill)),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Container(
                      width: 20,
                      height: 20,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        gradient: LinearGradient(colors: [AppColors.accent, AppColors.accentAlt]),
                      ),
                      child: Icon(Icons.public_rounded, size: 13, color: AppColors.onAccent),
                    ),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(l.title.isEmpty ? (host.isEmpty ? 'New page' : host) : l.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: AppColors.textPrimary, fontSize: 12.5, fontWeight: FontWeight.w600)),
                    ),
                  ]),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              _Badge(text: badge, color: badgeColor, pulse: _active ? _pulse : null),
            ]),
          ),
          // Address bar.
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
            child: Container(
              key: const ValueKey('browser-address'),
              height: 36,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              decoration: BoxDecoration(
                color: pill,
                borderRadius: BorderRadius.circular(AppRadii.pill),
                border: Border.all(color: AppColors.border.withValues(alpha: 0.6)),
              ),
              child: Row(children: [
                Icon(secure ? Icons.lock_rounded : Icons.info_outline_rounded, size: 14, color: secure ? AppColors.success : AppColors.textMuted),
                const SizedBox(width: 8),
                Expanded(
                  child: Text.rich(
                    TextSpan(children: [
                      TextSpan(text: host, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                      TextSpan(text: rest, style: TextStyle(color: AppColors.textMuted)),
                    ]),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
              ]),
            ),
          ),
          // The page: yours to use while you have control.
          if (!_finished && widget.job.controlOwner == 'user' && widget.onInput != null)
            BrowserTakeoverPanel(key: ValueKey('takeover-${widget.job.id}'), onInput: widget.onInput!)
          else
          Padding(
            padding: const EdgeInsets.fromLTRB(10, 10, 10, 0),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(16),
              child: LayoutBuilder(builder: (context, box) => AspectRatio(
                // Phones get a taller view, so the page reads larger.
                aspectRatio: box.maxWidth < 420 ? 4 / 3.4 : 16 / 10,
                child: Stack(fit: StackFit.expand, children: [
                  AnimatedSwitcher(
                    duration: const Duration(milliseconds: 350),
                    layoutBuilder: (current, previous) => Stack(fit: StackFit.expand, children: [...previous, if (current != null) current]),
                    child: KeyedSubtree(key: ValueKey('${l.hidden}-${l.frameAt}'), child: _page(l, dark)),
                  ),
                  if (last != null && !l.hidden)
                    Positioned(
                      left: 10,
                      right: 10,
                      bottom: 10,
                      child: Align(alignment: Alignment.bottomLeft, child: _Activity(text: last.what, dark: dark)),
                    ),
                ]),
              )),
            ),
          ),
          if (!_finished && widget.onControl != null)
            BrowserControlBar(owner: widget.job.controlOwner, takeover: l.takeover, busy: widget.busy, onControl: widget.onControl!),
          // Step count, fields and the step list.
          InkWell(
            borderRadius: const BorderRadius.vertical(bottom: Radius.circular(22)),
            onTap: l.steps.isEmpty ? null : () => setState(() => _open = !_open),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(14, 10, 8, 10),
              child: Row(children: [
                Expanded(
                  child: Wrap(spacing: 14, runSpacing: 4, children: [
                    _Meta(icon: Icons.bolt_rounded, text: 'Step ${l.step}'),
                    if (l.fieldsFilled > 0)
                      _Meta(icon: Icons.edit_note_rounded, text: '${l.fieldsFilled} ${l.fieldsFilled == 1 ? 'field' : 'fields'} filled'),
                  ]),
                ),
                if (l.steps.isNotEmpty) ...[
                  Text(_open ? 'Hide steps' : 'Steps', style: TextStyle(color: AppColors.accentText, fontSize: 12.5, fontWeight: FontWeight.w600)),
                  Icon(_open ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 18, color: AppColors.accentText),
                ],
              ]),
            ),
          ),
          if (_open)
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
              child: Column(children: [for (final s in l.steps.reversed.take(12)) _StepRow(step: s)]),
            ),
        ],
      ),
    );
  }

  Widget _page(BrowserLive l, bool dark) {
    if (l.hidden) {
      return _Placeholder(
        dark: dark,
        icon: Icons.shield_moon_rounded,
        title: 'Hidden on sign-in and payment pages',
        text: 'What you type there stays on your computer. ARO never types passwords or card numbers.',
      );
    }
    final image = widget.frame ?? (l.frameUrl == null ? null : NetworkImage(l.frameUrl!));
    if (image == null) {
      return _Placeholder(dark: dark, icon: Icons.travel_explore_rounded, title: 'Opening the page…', text: 'The live view appears after ARO reads the page.');
    }
    return Image(
      image: image,
      fit: BoxFit.cover,
      alignment: Alignment.topCenter,
      gaplessPlayback: true,
      errorBuilder: (_, __, ___) => _Placeholder(dark: dark, icon: Icons.image_not_supported_outlined, title: 'No picture right now', text: 'ARO carries on; the view updates at the next step.'),
    );
  }
}

class _Badge extends StatelessWidget {
  final String text;
  final Color color;
  final Animation<double>? pulse;
  const _Badge({required this.text, required this.color, this.pulse});

  @override
  Widget build(BuildContext context) {
    final dot = Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle));
    return Container(
      key: const ValueKey('browser-badge'),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(AppRadii.pill)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        SizedBox(
          width: 14,
          height: 14,
          child: Stack(alignment: Alignment.center, children: [
            if (pulse != null)
              AnimatedBuilder(
                animation: pulse!,
                builder: (_, __) => Container(
                  width: 8 + 6 * pulse!.value,
                  height: 8 + 6 * pulse!.value,
                  decoration: BoxDecoration(color: color.withValues(alpha: 0.45 * (1 - pulse!.value)), shape: BoxShape.circle),
                ),
              ),
            dot,
          ]),
        ),
        const SizedBox(width: 6),
        Text(text, style: TextStyle(color: color, fontSize: 12, fontWeight: FontWeight.w700)),
      ]),
    );
  }
}

class _Activity extends StatelessWidget {
  final String text;
  final bool dark;
  const _Activity({required this.text, required this.dark});

  @override
  Widget build(BuildContext context) => ClipRRect(
        borderRadius: BorderRadius.circular(AppRadii.pill),
        child: BackdropFilter(
          filter: ui.ImageFilter.blur(sigmaX: 14, sigmaY: 14),
          child: Container(
            key: const ValueKey('browser-activity'),
            padding: const EdgeInsets.fromLTRB(6, 6, 12, 6),
            decoration: BoxDecoration(
              color: (dark ? const Color(0xFF0B0F1A) : Colors.white).withValues(alpha: dark ? 0.72 : 0.82),
              borderRadius: BorderRadius.circular(AppRadii.pill),
              border: Border.all(color: Colors.white.withValues(alpha: dark ? 0.08 : 0.6)),
            ),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  gradient: LinearGradient(colors: [AppColors.accent, AppColors.accentAlt]),
                  borderRadius: BorderRadius.circular(AppRadii.pill),
                ),
                child: Text('ARO', style: TextStyle(color: AppColors.onAccent, fontSize: 10.5, fontWeight: FontWeight.w800, letterSpacing: 0.6)),
              ),
              const SizedBox(width: 8),
              Flexible(
                child: Text(text,
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 12.5, fontWeight: FontWeight.w600)),
              ),
            ]),
          ),
        ),
      );
}

class _Placeholder extends StatelessWidget {
  final bool dark;
  final IconData icon;
  final String title;
  final String text;
  const _Placeholder({required this.dark, required this.icon, required this.title, required this.text});

  @override
  Widget build(BuildContext context) => Container(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: dark
                ? [const Color(0xFF151B2E), const Color(0xFF0D1220)]
                : [const Color(0xFFEEF0FF), const Color(0xFFE8F7FB)],
          ),
        ),
        padding: const EdgeInsets.all(20),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          Container(
            width: 46,
            height: 46,
            decoration: BoxDecoration(color: AppColors.accent.withValues(alpha: 0.16), shape: BoxShape.circle),
            child: Icon(icon, color: AppColors.accentText, size: 24),
          ),
          const SizedBox(height: 10),
          Text(title, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text(text, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, height: 1.35)),
        ]),
      );
}

class _Meta extends StatelessWidget {
  final IconData icon;
  final String text;
  const _Meta({required this.icon, required this.text});

  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 15, color: AppColors.textMuted),
        const SizedBox(width: 4),
        Flexible(
          child: Text(text,
              maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, fontWeight: FontWeight.w600)),
        ),
      ]);
}

class _StepRow extends StatelessWidget {
  final BrowserStep step;
  const _StepRow({required this.step});

  @override
  Widget build(BuildContext context) {
    final (icon, color, label) = switch (step.result) {
      'done' => (Icons.check_circle_rounded, AppColors.success, ''),
      'by_you' => (Icons.person_rounded, AppColors.accentText, 'by you'),
      'declined' => (Icons.do_not_disturb_on_rounded, AppColors.textMuted, 'you said no'),
      'refused' => (Icons.block_rounded, AppColors.textMuted, 'not allowed'),
      'unknown' => (Icons.help_rounded, AppColors.warning, 'not sure it happened'),
      _ => (Icons.error_rounded, AppColors.error, 'failed'),
    };
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, size: 16, color: color),
        const SizedBox(width: 8),
        Expanded(child: Text(step.what, style: TextStyle(color: AppColors.textPrimary, fontSize: 12.5, height: 1.3))),
        if (label.isNotEmpty) ...[
          const SizedBox(width: 8),
          Text(label, style: TextStyle(color: color, fontSize: 11.5)),
        ],
      ]),
    );
  }
}
