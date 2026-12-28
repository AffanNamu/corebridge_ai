import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';

/// Shared building blocks of the ARO AI design (docs/ARO_PLATFORM_PLAN.md step 1.1).

/// Where the approved ARO AI icon lives. It is used exactly as supplied: never redrawn, recoloured or approximated.
const aroIconAsset = 'assets/brand/aro_icon.png';

/// The approved ARO AI icon: a neon-green ribbon A crossed by an orbital ring, on a dark rounded tile with green waves.
///
/// If the file is not in the build yet, an empty rounded tile holds its place: ARO never draws a stand-in logo.
class AroLogoMark extends StatelessWidget {
  final double size;
  const AroLogoMark({super.key, this.size = 28});

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(size * 0.22);
    return Semantics(
      label: 'ARO AI',
      image: true,
      child: ClipRRect(
        borderRadius: radius,
        child: Image.asset(
          aroIconAsset,
          width: size,
          height: size,
          fit: BoxFit.cover,
          // Decode at the size shown, not the full 1254 px master.
          cacheWidth: (size * (MediaQuery.maybeDevicePixelRatioOf(context) ?? 3)).ceil(),
          filterQuality: FilterQuality.medium,
          errorBuilder: (_, __, ___) => Container(
            width: size,
            height: size,
            decoration: BoxDecoration(color: const Color(0xFF050905), borderRadius: radius, border: Border.all(color: AppColors.border)),
          ),
        ),
      ),
    );
  }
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
        border: Border.all(color: tint == null ? (AppColors.isDark ? const Color(0xFFD6FFEA).withValues(alpha: 0.12) : AppColors.border) : tint!.first.withValues(alpha: AppColors.isDark ? 0.35 : 0.45)),
        boxShadow: AppColors.cardShadow,
        // A restrained green wash for tinted cards; plain cards stay calm surfaces.
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: tint == null
              ? (AppColors.isDark
                  ? [AppColors.surfaceRaised.withValues(alpha: 0.78), AppColors.surface.withValues(alpha: 0.62)]
                  : [AppColors.surface.withValues(alpha: 0.92), AppColors.surface.withValues(alpha: 0.72)])
              : [
                  Color.alphaBlend(tint!.first.withValues(alpha: AppColors.isDark ? 0.14 : 0.10), AppColors.surface),
                  Color.alphaBlend(tint!.last.withValues(alpha: AppColors.isDark ? 0.04 : 0.03), AppColors.surface),
                ],
        ),
      ),
      child: Material(
        color: Colors.transparent,
        child: InkWell(borderRadius: radius, onTap: onTap, child: Padding(padding: padding, child: child)),
      ),
    );
  }
}

/// The primary pill button (Log In, Get Started, Ask ARO AI): the ARO green gradient with a controlled glow.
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
          boxShadow: enabled ? AppColors.glow() : null,
        ),
        child: Material(
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(28),
            onTap: enabled ? onPressed : null,
            child: Center(
              child: loading
                  ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.onAccent))
                  : Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const SizedBox(width: 24),
                        Text(label, style: TextStyle(color: AppColors.onAccent, fontSize: 17, fontWeight: FontWeight.w700)),
                        if (trailingIcon != null) ...[const SizedBox(width: 10), Icon(trailingIcon, color: AppColors.onAccent, size: 20)],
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

/// A Studio's icon in its green tone (solid in the light theme, so it stays crisp on white).
class StudioIcon extends StatelessWidget {
  final Studio studio;
  final double size;
  const StudioIcon({super.key, required this.studio, this.size = 28});

  @override
  Widget build(BuildContext context) {
    if (!AppColors.isDark) return Icon(studio.icon, size: size, color: studio.colors.last);
    return ShaderMask(
      shaderCallback: (r) => LinearGradient(colors: [studio.colors.first, studio.colors.last]).createShader(r),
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
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 13, fontWeight: FontWeight.w500)),
        ],
      ),
    );
  }
}

/// Opens a Studio: live Studios go to their screen, the rest to their info page.
void openStudio(BuildContext context, WidgetRef ref, Studio studio) {
  if (studio.route != null) {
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
