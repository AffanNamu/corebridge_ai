import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../../data/local/local_cache.dart';
import '../widgets/aro_ui.dart';
import '../widgets/geo_mesh_background.dart';

/// First-launch welcome: what ARO AI is, the Studios, and the way in.
class OnboardingScreen extends StatelessWidget {
  const OnboardingScreen({super.key});

  Future<void> _continue(BuildContext context, {required bool signUp}) async {
    await LocalCache.markOnboardingSeen();
    if (context.mounted) context.go(signUp ? '/auth?mode=signup' : '/auth');
  }

  @override
  Widget build(BuildContext context) {
    final shown = [studioById('video')!, studioById('music')!, studioById('3d')!, studioById('code')!, studioById('research')!];
    return Scaffold(
      body: Stack(
        children: [
          const Positioned.fill(child: GeoMeshBackground()),
          SafeArea(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 480),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 24),
                  child: Column(
                    children: [
                      const Spacer(flex: 2),
                      const AroLogoMark(size: 96),
                      const SizedBox(height: 18),
                      const Text('ARO AI', style: TextStyle(color: AppColors.textPrimary, fontSize: 44, fontWeight: FontWeight.w800, letterSpacing: 1)),
                      const SizedBox(height: 12),
                      const Text(
                        'One Intelligence. Multiple Studios.\nUnlimited Possibilities.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: AppColors.textSecondary, fontSize: 18, height: 1.4),
                      ),
                      const Spacer(flex: 2),
                      SizedBox(
                        height: 128,
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            for (var i = 0; i < shown.length; i++)
                              Flexible(
                                child: Padding(
                                  padding: EdgeInsets.only(top: i == 2 ? 0 : 14, left: 4, right: 4),
                                  child: GlassCard(
                                    tint: shown[i].colors,
                                    padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 4),
                                    child: Column(
                                      mainAxisAlignment: MainAxisAlignment.center,
                                      children: [
                                        StudioIcon(studio: shown[i], size: 30),
                                        const SizedBox(height: 8),
                                        FittedBox(
                                          fit: BoxFit.scaleDown,
                                          child: Text('${shown[i].shortName}\nStudio', textAlign: TextAlign.center, maxLines: 2,
                                              style: const TextStyle(color: AppColors.textPrimary, fontSize: 12, fontWeight: FontWeight.w600)),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 14),
                      const Text(
                        'Chat with ARO, then let it work in the right Studio: code, research, and soon video, music, 3D, images and voice.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: AppColors.textMuted, fontSize: 13.5, height: 1.4),
                      ),
                      const Spacer(),
                      GradientButton(label: 'Get Started', onPressed: () => _continue(context, signUp: true)),
                      const SizedBox(height: 14),
                      Wrap(
                        alignment: WrapAlignment.center,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          const Text('Already have an account?', style: TextStyle(color: AppColors.textSecondary)),
                          TextButton(
                            onPressed: () => _continue(context, signUp: false),
                            child: const Text('Log in', style: TextStyle(color: AppColors.accentViolet, fontWeight: FontWeight.w700)),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
