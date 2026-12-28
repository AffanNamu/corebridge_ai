import 'package:flutter/cupertino.dart' show CupertinoPageTransitionsBuilder;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'app_theme.dart';

/// The background of every page: large, smooth folds of emerald light on near-black green, or soft green on white (design/backdrop, the same
/// picture as on the website). It is one still picture, so it costs nothing while a page scrolls.
class AroBackdrop extends StatelessWidget {
  const AroBackdrop({super.key});

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context), dark = Theme.of(context).brightness == Brightness.dark;
    final left = BackdropFrame._leftOf(context);
    // Always drawn for the whole window, wherever the page sits in it, so the light runs on under the menu and the bar.
    return IgnorePointer(
      child: ColoredBox(
        color: AroPalette.of(Theme.of(context).brightness).canvas,
        child: ClipRect(
          child: OverflowBox(
            alignment: Alignment.topLeft,
            minWidth: size.width, maxWidth: size.width, minHeight: size.height, maxHeight: size.height,
            child: Transform.translate(
              offset: Offset(-left, 0),
              child: Image.asset(
                'assets/backdrop/${dark ? 'dark' : 'light'}-${size.width > size.height * 0.9 ? 'wide' : 'tall'}.webp',
                fit: BoxFit.cover,
                gaplessPlayback: true,
                excludeFromSemantics: true,
                filterQuality: FilterQuality.medium,
                errorBuilder: (_, __, ___) => const SizedBox.shrink(),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Tells the background of the pages inside how far from the window's left edge they stand.
class BackdropFrame extends InheritedWidget {
  final double left;
  const BackdropFrame({super.key, required this.left, required super.child});
  static double _leftOf(BuildContext context) => context.dependOnInheritedWidgetOfExactType<BackdropFrame>()?.left ?? 0;
  @override
  bool updateShouldNotify(BackdropFrame oldWidget) => oldWidget.left != left;
}

/// The page on its background, with status-bar icons that can be read on it.
class _OnBackdrop extends StatelessWidget {
  final Widget child;
  const _OnBackdrop(this.child);
  @override
  Widget build(BuildContext context) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: Theme.of(context).brightness == Brightness.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
        child: Stack(fit: StackFit.passthrough, children: [const Positioned.fill(child: RepaintBoundary(child: AroBackdrop())), child]),
      );
}

/// The main places: moving between them is a soft change, not a step deeper.
const _places = {'/chat', '/studios', '/projects', '/library'};

/// Pages come in with a short fade and a slight rise. On iPhones and Macs a page that goes deeper slides in as usual, with the swipe back.
class AroPageTransitionsBuilder extends PageTransitionsBuilder {
  final bool apple;
  const AroPageTransitionsBuilder({this.apple = false});
  static const _slide = CupertinoPageTransitionsBuilder();

  @override
  Duration get transitionDuration => apple ? _slide.transitionDuration : const Duration(milliseconds: 260);
  @override
  Duration get reverseTransitionDuration => apple ? _slide.reverseTransitionDuration : const Duration(milliseconds: 200);

  @override
  Widget buildTransitions<T>(PageRoute<T> route, BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) {
    final page = _OnBackdrop(child);
    if (apple && !_places.contains(route.settings.name)) return _slide.buildTransitions(route, context, animation, secondaryAnimation, page);
    if (MediaQuery.maybeDisableAnimationsOf(context) ?? false) return page;
    final soft = CurvedAnimation(parent: animation, curve: Curves.easeOutCubic, reverseCurve: Curves.easeInCubic);
    return FadeTransition(
      opacity: soft,
      child: SlideTransition(position: Tween(begin: const Offset(0, 0.012), end: Offset.zero).animate(soft), child: page),
    );
  }
}

const aroPageTransitions = PageTransitionsTheme(builders: {
  TargetPlatform.android: AroPageTransitionsBuilder(),
  TargetPlatform.iOS: AroPageTransitionsBuilder(apple: true),
  TargetPlatform.macOS: AroPageTransitionsBuilder(apple: true),
  TargetPlatform.linux: AroPageTransitionsBuilder(),
  TargetPlatform.windows: AroPageTransitionsBuilder(),
  TargetPlatform.fuchsia: AroPageTransitionsBuilder(),
});
