import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/providers/conversation_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';

/// Shared building blocks of the ARO AI design (docs/ARO_PLATFORM_PLAN.md step 1.1).

/// The ARO "A" mark: a gradient chevron with an inner stroke.
class AroLogoMark extends StatelessWidget {
  final double size;
  const AroLogoMark({super.key, this.size = 28});

  @override
  Widget build(BuildContext context) {
    return SizedBox(width: size, height: size, child: CustomPaint(painter: _AroMarkPainter()));
  }
}

class _AroMarkPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width, h = size.height;
    final rect = Offset.zero & size;
    final stroke = Paint()
      ..shader = AppColors.logoGradient.createShader(rect)
      ..style = PaintingStyle.stroke
      ..strokeWidth = w * 0.17
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final outer = Path()
      ..moveTo(w * 0.12, h * 0.9)
      ..lineTo(w * 0.5, h * 0.1)
      ..lineTo(w * 0.88, h * 0.9);
    canvas.drawPath(outer, stroke);
    final inner = Path()
      ..moveTo(w * 0.36, h * 0.7)
      ..lineTo(w * 0.62, h * 0.7);
    canvas.drawPath(inner, stroke..strokeWidth = w * 0.11);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

/// Mark plus the "ARO AI" wordmark.
class AroLogo extends StatelessWidget {
  final double size;
  const AroLogo({super.key, this.size = 26});

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        AroLogoMark(size: size),
        SizedBox(width: size * 0.3),
        Text('ARO AI', style: TextStyle(color: AppColors.textPrimary, fontSize: size * 0.8, fontWeight: FontWeight.w700, letterSpacing: 0.5)),
      ],
    );
  }
}

/// Rounded, bordered surface used for every card.
class GlassCard extends StatelessWidget {
  final Widget child;
  final EdgeInsetsGeometry padding;
  final VoidCallback? onTap;
  final List<Color>? tint;

  const GlassCard({super.key, required this.child, this.padding = const EdgeInsets.all(16), this.onTap, this.tint});

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(AppRadii.lg);
    return Container(
      decoration: BoxDecoration(
        borderRadius: radius,
        border: Border.all(color: tint == null ? AppColors.border : tint!.first.withValues(alpha: 0.55)),
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: tint == null
              ? [AppColors.surfaceRaised.withValues(alpha: 0.9), AppColors.surface.withValues(alpha: 0.9)]
              : [tint!.first.withValues(alpha: 0.32), tint!.last.withValues(alpha: 0.12)],
        ),
      ),
      child: Material(
        color: Colors.transparent,
        child: InkWell(borderRadius: radius, onTap: onTap, child: Padding(padding: padding, child: child)),
      ),
    );
  }
}

/// Violet → blue pill button (Log In, Get Started, Ask ARO AI).
class GradientButton extends StatelessWidget {
  final String label;
  final VoidCallback? onPressed;
  final bool loading;
  final IconData? trailingIcon;

  const GradientButton({super.key, required this.label, this.onPressed, this.loading = false, this.trailingIcon = Icons.arrow_forward_rounded});

  @override
  Widget build(BuildContext context) {
    final enabled = onPressed != null && !loading;
    return Opacity(
      opacity: enabled || loading ? 1 : 0.5,
      child: Container(
        height: 56,
        decoration: BoxDecoration(
          gradient: AppColors.buttonGradient,
          borderRadius: BorderRadius.circular(28),
          boxShadow: [BoxShadow(color: AppColors.accentPurple.withValues(alpha: 0.35), blurRadius: 18, offset: const Offset(0, 6))],
        ),
        child: Material(
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(28),
            onTap: enabled ? onPressed : null,
            child: Center(
              child: loading
                  ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const SizedBox(width: 24),
                        Text(label, style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w700)),
                        if (trailingIcon != null) ...[const SizedBox(width: 10), Icon(trailingIcon, color: Colors.white, size: 20)],
                        const SizedBox(width: 24),
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Small status badge: Available / Preview / Coming soon.
class StatusBadge extends StatelessWidget {
  final StudioStatus status;
  final String label;
  const StatusBadge({super.key, required this.status, required this.label});

  @override
  Widget build(BuildContext context) {
    final color = switch (status) {
      StudioStatus.available => AppColors.success,
      StudioStatus.preview => AppColors.warning,
      StudioStatus.comingSoon => AppColors.textMuted,
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.15),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: color.withValues(alpha: 0.5)),
      ),
      child: Text(label, style: TextStyle(color: color, fontSize: 11, fontWeight: FontWeight.w600)),
    );
  }
}

/// Gradient-filled icon in a Studio's colours.
class StudioIcon extends StatelessWidget {
  final Studio studio;
  final double size;
  const StudioIcon({super.key, required this.studio, this.size = 28});

  @override
  Widget build(BuildContext context) {
    return ShaderMask(
      shaderCallback: (r) => LinearGradient(colors: [studio.colors.first, studio.colors.last, Colors.white]).createShader(r),
      child: Icon(studio.icon, size: size, color: Colors.white),
    );
  }
}

/// Square tile on the chat home ("What would you like to create today?").
class StudioQuickTile extends StatelessWidget {
  final String label;
  final Widget icon;
  final List<Color> colors;
  final VoidCallback onTap;

  const StudioQuickTile({super.key, required this.label, required this.icon, required this.colors, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      tint: colors,
      padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 4),
      onTap: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          icon,
          const SizedBox(height: 6),
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.textPrimary, fontSize: 13, fontWeight: FontWeight.w500)),
        ],
      ),
    );
  }
}

/// Opens a Studio: live Studios go to their screen, the rest to their info page.
void openStudio(BuildContext context, WidgetRef ref, Studio studio) {
  if (studio.id == 'research') {
    startResearchChat(context, ref);
  } else if (studio.route != null) {
    context.push(studio.route!);
  } else {
    context.push('/studios/${studio.id}');
  }
}

/// Research Studio today: a new chat on ARO 1.5 · Research with web search and ARO Verified on.
void startResearchChat(BuildContext context, WidgetRef ref) {
  ref.read(selectedModelProvider.notifier).state =
      availableModels.firstWhere((m) => m.aroModel == 'aro-research', orElse: () => availableModels.first);
  ref.read(webSearchEnabledProvider.notifier).state = true;
  ref.read(verifyAnswersProvider.notifier).state = true;
  ref.read(activeConversationIdProvider.notifier).state = null;
  context.go('/chat');
}
