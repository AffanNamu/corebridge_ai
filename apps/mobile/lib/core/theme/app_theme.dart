import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'backdrop.dart';

/// ARO AI's design system: deep emerald and frosted glass, in a dark and a light theme (docs/DESIGN_SYSTEM.md).
///
/// The colours come from `design/tokens.json` (the same file the web uses); `design/test_tokens.py` checks that this file
/// matches it and that text stays readable. Screens never hard-code colours: they use [AppColors], which always reads the
/// active theme, so switching theme repaints the whole app without a restart (see `AroThemeScope` in `theme_controller.dart`).

/// ARO's brand greens (the same in both themes).
class AroBrand {
  AroBrand._();
  static const emerald = Color(0xFF34DE94);
  static const softMint = Color(0xFFB5F2D3);
}

/// One theme's semantic colours.
class AroPalette {
  final Brightness brightness;

  /// Page background, and the secondary background (side panels, the composer area).
  final Color canvas, canvasAlt;

  /// Cards; raised things on cards (chips, inputs, menus); a soft green surface for highlights.
  final Color surface, surfaceRaised, surfaceSoft;
  final Color border;
  final Color textPrimary, textSecondary, textMuted;

  /// [accent] for fills, selected marks, progress and icons; [accentAlt] its partner; [accentStrong] solid buttons;
  /// [accentText] green text and focus rings (dark enough to read in the light theme); [onAccent] text on green.
  final Color accent, accentAlt, accentStrong, accentText, onAccent;
  final Color buttonFrom, buttonTo;
  final Color success, warning, error;

  const AroPalette({
    required this.brightness,
    required this.canvas,
    required this.canvasAlt,
    required this.surface,
    required this.surfaceRaised,
    required this.surfaceSoft,
    required this.border,
    required this.textPrimary,
    required this.textSecondary,
    required this.textMuted,
    required this.accent,
    required this.accentAlt,
    required this.accentStrong,
    required this.accentText,
    required this.onAccent,
    required this.buttonFrom,
    required this.buttonTo,
    required this.success,
    required this.warning,
    required this.error,
  });

  bool get isDark => brightness == Brightness.dark;

  static const dark = AroPalette(
    brightness: Brightness.dark,
    canvas: Color(0xFF03100B),
    canvasAlt: Color(0xFF061811),
    surface: Color(0xFF0A2219),
    surfaceRaised: Color(0xFF0F2D22),
    surfaceSoft: Color(0xFF0C3626),
    border: Color(0xFF1F4636),
    textPrimary: Color(0xFFF2FBF6),
    textSecondary: Color(0xFFAFC8BB),
    textMuted: Color(0xFF8FAC9D),
    accent: Color(0xFF34DE94),
    accentAlt: Color(0xFF10A76A),
    accentStrong: Color(0xFF34DE94),
    accentText: Color(0xFF55EAA8),
    onAccent: Color(0xFF02190F),
    buttonFrom: Color(0xFF4BEBA5),
    buttonTo: Color(0xFF17B878),
    success: Color(0xFF41E095),
    warning: Color(0xFFFFC95E),
    error: Color(0xFFFF8080),
  );

  static const light = AroPalette(
    brightness: Brightness.light,
    canvas: Color(0xFFF4FAF6),
    canvasAlt: Color(0xFFFFFFFF),
    surface: Color(0xFFFFFFFF),
    surfaceRaised: Color(0xFFEDF6F1),
    surfaceSoft: Color(0xFFE0F3E8),
    border: Color(0xFFD0E4D9),
    textPrimary: Color(0xFF0C241A),
    textSecondary: Color(0xFF41594E),
    textMuted: Color(0xFF4C6459),
    accent: Color(0xFF0D9E62),
    accentAlt: Color(0xFF0A8451),
    accentStrong: Color(0xFF097A4B),
    accentText: Color(0xFF07653D),
    onAccent: Color(0xFFFFFFFF),
    buttonFrom: Color(0xFF0A8250),
    buttonTo: Color(0xFF07603B),
    success: Color(0xFF07703F),
    warning: Color(0xFF8A4E00),
    error: Color(0xFFB92525),
  );

  /// Five greens that tell categories apart (file types, prompt groups, chart series) without leaving the brand.
  /// Each is readable as an icon on cards in its theme.
  List<Color> get categories => isDark
      ? const [Color(0xFF34DE94), Color(0xFF10A76A), Color(0xFF9BE15D), Color(0xFFB5F2D3), Color(0xFF5FC7B0)]
      : const [Color(0xFF0D9E62), Color(0xFF07653D), Color(0xFF5B8A0A), Color(0xFF2B7D68), Color(0xFF4C7A5A)];

  static AroPalette of(Brightness b) => b == Brightness.dark ? dark : light;

  /// Brand highlight (avatars, the send button, small badges).
  LinearGradient get brandGradient => LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [accent, accentAlt]);

  /// Primary buttons and the active nav pill.
  LinearGradient get buttonGradient => LinearGradient(colors: [buttonFrom, buttonTo]);

  /// The controlled glow under primary actions: a quiet emerald light in the dark theme, a soft green shadow in the light one.
  List<BoxShadow> glow({double strength = 1}) => isDark
      ? [BoxShadow(color: accentAlt.withValues(alpha: 0.30 * strength), blurRadius: 20, offset: const Offset(0, 4))]
      : [BoxShadow(color: accentAlt.withValues(alpha: 0.18 * strength), blurRadius: 16, offset: const Offset(0, 6))];

  /// Resting shadow of cards: none in the dark theme (borders carry it), a faint green-tinted one in the light theme.
  List<BoxShadow> get cardShadow =>
      isDark ? const [] : [BoxShadow(color: const Color(0xFF0B3D1A).withValues(alpha: 0.06), blurRadius: 18, offset: const Offset(0, 6))];
}

/// The active theme's colours. Read them in `build`, never in a `static final` or `const`.
class AppColors {
  AppColors._();

  static AroPalette _palette = AroPalette.dark;

  /// The active palette. Set only by `AroThemeScope` (and tests).
  static AroPalette get palette => _palette;
  static void use(AroPalette p) => _palette = p;

  static bool get isDark => _palette.isDark;
  static Color get canvas => _palette.canvas;
  static Color get canvasAlt => _palette.canvasAlt;
  static Color get surface => _palette.surface;
  static Color get surfaceRaised => _palette.surfaceRaised;
  static Color get surfaceSoft => _palette.surfaceSoft;
  static Color get border => _palette.border;
  static Color get textPrimary => _palette.textPrimary;
  static Color get textSecondary => _palette.textSecondary;
  static Color get textMuted => _palette.textMuted;
  static Color get accent => _palette.accent;
  static Color get accentAlt => _palette.accentAlt;
  static Color get accentStrong => _palette.accentStrong;
  static Color get accentText => _palette.accentText;
  static Color get onAccent => _palette.onAccent;
  static Color get success => _palette.success;
  static Color get warning => _palette.warning;
  static Color get error => _palette.error;
  static LinearGradient get brandGradient => _palette.brandGradient;
  static LinearGradient get buttonGradient => _palette.buttonGradient;
  static List<BoxShadow> glow({double strength = 1}) => _palette.glow(strength: strength);
  static List<BoxShadow> get cardShadow => _palette.cardShadow;

  /// A category colour (see [AroPalette.categories]); [i] wraps around.
  static Color category(int i) => _palette.categories[i % _palette.categories.length];

  /// Dark scrim behind media and over photos; the same in both themes so media looks the same.
  static const Color scrim = Color(0xCC000000);
}

class AppRadii {
  AppRadii._();
  static const double sm = 8;
  static const double md = 12;
  static const double lg = 18;
  static const double xl = 26;
  static const double pill = 999;
}

class AppTheme {
  AppTheme._();

  /// The UI font. Named on every component style so buttons, chips and titles match the body text.
  static const _font = 'Inter';

  static ThemeData dark() => build(AroPalette.dark);
  static ThemeData light() => build(AroPalette.light);

  static ThemeData build(AroPalette p) {
    final scheme = ColorScheme(
      brightness: p.brightness,
      primary: p.accentStrong,
      onPrimary: p.onAccent,
      primaryContainer: p.surfaceSoft,
      onPrimaryContainer: p.textPrimary,
      secondary: p.accentAlt,
      onSecondary: p.onAccent,
      secondaryContainer: p.surfaceSoft,
      onSecondaryContainer: p.textPrimary,
      tertiary: p.accent,
      onTertiary: p.onAccent,
      error: p.error,
      onError: p.isDark ? const Color(0xFF1A0505) : Colors.white,
      surface: p.surface,
      onSurface: p.textPrimary,
      onSurfaceVariant: p.textSecondary,
      surfaceContainerLowest: p.canvas,
      surfaceContainerLow: p.canvasAlt,
      surfaceContainer: p.surface,
      surfaceContainerHigh: p.surfaceRaised,
      surfaceContainerHighest: p.surfaceRaised,
      outline: p.border,
      outlineVariant: p.border,
      shadow: Colors.black,
      scrim: Colors.black,
      inverseSurface: p.textPrimary,
      onInverseSurface: p.canvas,
      inversePrimary: p.accent,
      surfaceTint: Colors.transparent,
    );
    final radius = BorderRadius.circular(AppRadii.md);
    final focusRing = BorderSide(color: p.accentText, width: 2);
    OutlineInputBorder field(Color c, [double w = 1]) => OutlineInputBorder(borderRadius: radius, borderSide: BorderSide(color: c, width: w));
    final buttonShape = WidgetStatePropertyAll(RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md)));
    const buttonPadding = WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal: 20, vertical: 14));
    // A visible ring on keyboard focus, for every button.
    WidgetStateProperty<BorderSide?> focusSide([BorderSide? rest]) =>
        WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.focused) ? focusRing : rest);
    final disabledFill = p.textMuted.withValues(alpha: 0.18);
    final disabledText = p.textMuted;

    final text = TextTheme(
      displaySmall: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w700, fontSize: 32, height: 1.15),
      headlineLarge: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w700, fontSize: 28, height: 1.2),
      headlineMedium: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w700, fontSize: 22, height: 1.25),
      headlineSmall: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w700, fontSize: 20),
      titleLarge: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w600, fontSize: 18),
      titleMedium: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w600, fontSize: 16),
      titleSmall: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w600, fontSize: 14),
      bodyLarge: TextStyle(fontFamily: _font, color: p.textPrimary, fontSize: 16, height: 1.45),
      bodyMedium: TextStyle(fontFamily: _font, color: p.textSecondary, fontSize: 14, height: 1.45),
      bodySmall: TextStyle(fontFamily: _font, color: p.textSecondary, fontSize: 12.5, height: 1.4),
      labelLarge: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w600, fontSize: 14),
      labelMedium: TextStyle(fontFamily: _font, color: p.textSecondary, fontSize: 12.5),
      labelSmall: TextStyle(fontFamily: _font, color: p.textMuted, fontSize: 12),
    );

    return ThemeData(
      useMaterial3: true,
      brightness: p.brightness,
      colorScheme: scheme,
      // Every page stands on the shared background (backdrop.dart), which the page transitions put under it.
      scaffoldBackgroundColor: Colors.transparent,
      pageTransitionsTheme: aroPageTransitions,
      canvasColor: p.canvas,
      cardColor: p.surface,
      dividerColor: p.border,
      hintColor: p.textMuted,
      disabledColor: disabledText,
      focusColor: p.accent.withValues(alpha: 0.16),
      hoverColor: p.accent.withValues(alpha: p.isDark ? 0.06 : 0.05),
      highlightColor: p.accent.withValues(alpha: 0.08),
      splashColor: p.accent.withValues(alpha: 0.12),
      fontFamily: 'Inter',
      textTheme: text,
      iconTheme: IconThemeData(color: p.textSecondary),
      textSelectionTheme: TextSelectionThemeData(
        cursorColor: p.accentText,
        selectionColor: p.accent.withValues(alpha: 0.3),
        selectionHandleColor: p.accentText,
      ),
      cardTheme: CardThemeData(
        color: p.surface.withValues(alpha: p.isDark ? 0.72 : 0.82),
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: p.border)),
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: Colors.transparent,
        systemOverlayStyle: p.isDark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
        surfaceTintColor: Colors.transparent,
        foregroundColor: p.textPrimary,
        iconTheme: IconThemeData(color: p.textPrimary),
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        titleTextStyle: TextStyle(fontFamily: _font, color: p.textPrimary, fontWeight: FontWeight.w700, fontSize: 20),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: ButtonStyle(
          backgroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? disabledFill : p.accentStrong),
          foregroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? disabledText : p.onAccent),
          overlayColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.pressed) ? p.onAccent.withValues(alpha: 0.14) : p.onAccent.withValues(alpha: 0.06)),
          shape: buttonShape,
          padding: buttonPadding,
          side: focusSide(),
          textStyle: const WidgetStatePropertyAll(TextStyle(fontFamily: _font, fontWeight: FontWeight.w700, fontSize: 15)),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ButtonStyle(
          backgroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? disabledFill : p.accentStrong),
          foregroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? disabledText : p.onAccent),
          overlayColor: WidgetStatePropertyAll(p.onAccent.withValues(alpha: 0.1)),
          elevation: const WidgetStatePropertyAll(0),
          shape: buttonShape,
          padding: buttonPadding,
          side: focusSide(),
          textStyle: const WidgetStatePropertyAll(TextStyle(fontFamily: _font, fontWeight: FontWeight.w700, fontSize: 15)),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: ButtonStyle(
          foregroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? disabledText : p.textPrimary),
          overlayColor: WidgetStatePropertyAll(p.accent.withValues(alpha: 0.08)),
          shape: buttonShape,
          padding: buttonPadding,
          side: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.focused)
              ? focusRing
              : BorderSide(color: s.contains(WidgetState.disabled) ? p.border : (s.contains(WidgetState.hovered) ? p.accentText : p.border))),
          textStyle: const WidgetStatePropertyAll(TextStyle(fontFamily: _font, fontWeight: FontWeight.w600, fontSize: 14)),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: ButtonStyle(
          foregroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.disabled) ? disabledText : p.accentText),
          overlayColor: WidgetStatePropertyAll(p.accent.withValues(alpha: 0.08)),
          shape: buttonShape,
          side: focusSide(),
          textStyle: const WidgetStatePropertyAll(TextStyle(fontFamily: _font, fontWeight: FontWeight.w600, fontSize: 14)),
        ),
      ),
      iconButtonTheme: IconButtonThemeData(
        style: ButtonStyle(
          foregroundColor: WidgetStateProperty.resolveWith((s) {
            if (s.contains(WidgetState.disabled)) return p.textMuted.withValues(alpha: 0.6);
            if (s.contains(WidgetState.selected)) return p.accentText;
            return p.textSecondary;
          }),
          overlayColor: WidgetStatePropertyAll(p.accent.withValues(alpha: 0.1)),
          side: focusSide(),
        ),
      ),
      floatingActionButtonTheme: FloatingActionButtonThemeData(
        backgroundColor: p.accentStrong,
        foregroundColor: p.onAccent,
        elevation: 0,
        focusElevation: 0,
        hoverElevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg)),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: ButtonStyle(
          backgroundColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? p.accent.withValues(alpha: p.isDark ? 0.18 : 0.14) : Colors.transparent),
          foregroundColor: WidgetStateProperty.resolveWith((s) {
            if (s.contains(WidgetState.disabled)) return disabledText;
            return s.contains(WidgetState.selected) ? p.accentText : p.textSecondary;
          }),
          side: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.focused) ? focusRing : BorderSide(color: p.border)),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: p.surface.withValues(alpha: p.isDark ? 0.66 : 0.86),
        hoverColor: p.accent.withValues(alpha: 0.04),
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        border: field(p.border),
        enabledBorder: field(p.border),
        focusedBorder: field(p.accentText, 2),
        errorBorder: field(p.error),
        focusedErrorBorder: field(p.error, 2),
        disabledBorder: field(p.border.withValues(alpha: 0.5)),
        labelStyle: TextStyle(fontFamily: _font, color: p.textSecondary),
        floatingLabelStyle: WidgetStateTextStyle.resolveWith((s) => TextStyle(fontFamily: _font, color: s.contains(WidgetState.error) ? p.error : (s.contains(WidgetState.focused) ? p.accentText : p.textSecondary))),
        hintStyle: TextStyle(fontFamily: _font, color: p.textMuted),
        helperStyle: TextStyle(fontFamily: _font, color: p.textMuted),
        errorStyle: TextStyle(fontFamily: _font, color: p.error),
        prefixIconColor: p.textMuted,
        suffixIconColor: p.textMuted,
        counterStyle: TextStyle(fontFamily: _font, color: p.textMuted, fontSize: 11),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: p.surfaceRaised,
        selectedColor: p.accent.withValues(alpha: p.isDark ? 0.18 : 0.14),
        disabledColor: disabledFill,
        side: BorderSide(color: p.border),
        labelStyle: TextStyle(fontFamily: _font, color: p.textPrimary, fontSize: 13),
        secondaryLabelStyle: TextStyle(fontFamily: _font, color: p.accentText, fontSize: 13),
        checkmarkColor: p.accentText,
        iconTheme: IconThemeData(color: p.textSecondary, size: 16),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.pill)),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: p.surface,
        surfaceTintColor: Colors.transparent,
        elevation: p.isDark ? 0 : 8,
        shadowColor: const Color(0xFF0B3D1A).withValues(alpha: 0.2),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.xl), side: BorderSide(color: p.border)),
        titleTextStyle: TextStyle(fontFamily: _font, color: p.textPrimary, fontSize: 20, fontWeight: FontWeight.w700),
        contentTextStyle: TextStyle(fontFamily: _font, color: p.textSecondary, fontSize: 14, height: 1.45),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: p.surface,
        modalBackgroundColor: p.surface,
        surfaceTintColor: Colors.transparent,
        dragHandleColor: p.border,
        showDragHandle: false,
        shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: p.surfaceRaised,
        surfaceTintColor: Colors.transparent,
        elevation: p.isDark ? 0 : 6,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md), side: BorderSide(color: p.border)),
        textStyle: TextStyle(fontFamily: _font, color: p.textPrimary, fontSize: 14),
        labelTextStyle: WidgetStatePropertyAll(TextStyle(fontFamily: _font, color: p.textPrimary, fontSize: 14)),
      ),
      menuTheme: MenuThemeData(
        style: MenuStyle(
          backgroundColor: WidgetStatePropertyAll(p.surfaceRaised),
          surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
          side: WidgetStatePropertyAll(BorderSide(color: p.border)),
          shape: WidgetStatePropertyAll(RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md))),
        ),
      ),
      dropdownMenuTheme: DropdownMenuThemeData(
        textStyle: TextStyle(fontFamily: _font, color: p.textPrimary),
        menuStyle: MenuStyle(
          backgroundColor: WidgetStatePropertyAll(p.surfaceRaised),
          surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
          side: WidgetStatePropertyAll(BorderSide(color: p.border)),
        ),
      ),
      tooltipTheme: TooltipThemeData(
        decoration: BoxDecoration(color: p.isDark ? p.surfaceRaised : p.textPrimary, borderRadius: BorderRadius.circular(AppRadii.sm), border: p.isDark ? Border.all(color: p.border) : null),
        textStyle: TextStyle(fontFamily: _font, color: p.isDark ? p.textPrimary : p.canvasAlt, fontSize: 12),
        waitDuration: const Duration(milliseconds: 400),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: p.isDark ? p.surfaceRaised : p.textPrimary,
        contentTextStyle: TextStyle(fontFamily: _font, color: p.isDark ? p.textPrimary : p.canvasAlt, fontSize: 14),
        actionTextColor: p.isDark ? p.accentText : AroBrand.softMint,
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md), side: p.isDark ? BorderSide(color: p.border) : BorderSide.none),
      ),
      bannerTheme: MaterialBannerThemeData(backgroundColor: p.surfaceSoft, contentTextStyle: TextStyle(fontFamily: _font, color: p.textPrimary)),
      listTileTheme: ListTileThemeData(
        iconColor: p.textSecondary,
        textColor: p.textPrimary,
        selectedColor: p.accentText,
        selectedTileColor: p.accent.withValues(alpha: p.isDark ? 0.10 : 0.08),
        subtitleTextStyle: TextStyle(fontFamily: _font, color: p.textSecondary, fontSize: 13),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md)),
      ),
      expansionTileTheme: ExpansionTileThemeData(iconColor: p.accentText, collapsedIconColor: p.textMuted, textColor: p.textPrimary, collapsedTextColor: p.textPrimary),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((s) {
          if (s.contains(WidgetState.disabled)) return p.textMuted.withValues(alpha: 0.5);
          return s.contains(WidgetState.selected) ? p.onAccent : p.textMuted;
        }),
        trackColor: WidgetStateProperty.resolveWith((s) {
          if (s.contains(WidgetState.disabled)) return p.border.withValues(alpha: 0.5);
          return s.contains(WidgetState.selected) ? p.accentStrong : p.surfaceRaised;
        }),
        trackOutlineColor: WidgetStateProperty.resolveWith((s) {
          if (s.contains(WidgetState.focused)) return p.accentText;
          return s.contains(WidgetState.selected) ? Colors.transparent : p.border;
        }),
      ),
      checkboxTheme: CheckboxThemeData(
        fillColor: WidgetStateProperty.resolveWith((s) {
          if (s.contains(WidgetState.disabled)) return s.contains(WidgetState.selected) ? disabledFill : Colors.transparent;
          return s.contains(WidgetState.selected) ? p.accentStrong : Colors.transparent;
        }),
        checkColor: WidgetStatePropertyAll(p.onAccent),
        side: WidgetStateBorderSide.resolveWith((s) => BorderSide(color: s.contains(WidgetState.focused) ? p.accentText : p.textMuted, width: s.contains(WidgetState.focused) ? 2 : 1.5)),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(4)),
      ),
      radioTheme: RadioThemeData(
        fillColor: WidgetStateProperty.resolveWith((s) {
          if (s.contains(WidgetState.disabled)) return disabledText;
          return s.contains(WidgetState.selected) ? p.accentStrong : p.textMuted;
        }),
      ),
      sliderTheme: SliderThemeData(
        activeTrackColor: p.accentStrong,
        inactiveTrackColor: p.border,
        thumbColor: p.accentStrong,
        overlayColor: p.accent.withValues(alpha: 0.16),
        valueIndicatorColor: p.accentStrong,
        valueIndicatorTextStyle: TextStyle(fontFamily: _font, color: p.onAccent, fontWeight: FontWeight.w600),
        disabledActiveTrackColor: p.textMuted.withValues(alpha: 0.4),
        disabledThumbColor: p.textMuted,
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: p.accent,
        linearTrackColor: p.border,
        circularTrackColor: Colors.transparent,
        refreshBackgroundColor: p.surfaceRaised,
      ),
      tabBarTheme: TabBarThemeData(
        labelColor: p.accentText,
        unselectedLabelColor: p.textMuted,
        indicatorColor: p.accent,
        dividerColor: p.border,
        labelStyle: const TextStyle(fontFamily: _font, fontWeight: FontWeight.w600, fontSize: 14),
        unselectedLabelStyle: const TextStyle(fontFamily: _font, fontSize: 14),
        overlayColor: WidgetStatePropertyAll(p.accent.withValues(alpha: 0.08)),
      ),
      badgeTheme: BadgeThemeData(backgroundColor: p.accentStrong, textColor: p.onAccent),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: p.canvasAlt,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        height: 68,
        indicatorColor: p.accent.withValues(alpha: p.isDark ? 0.16 : 0.14),
        labelTextStyle: WidgetStateProperty.resolveWith((s) {
          final selected = s.contains(WidgetState.selected);
          return TextStyle(fontFamily: _font, color: selected ? p.textPrimary : p.textMuted, fontSize: 12, fontWeight: selected ? FontWeight.w600 : FontWeight.w400);
        }),
        iconTheme: WidgetStateProperty.resolveWith((s) => IconThemeData(color: s.contains(WidgetState.selected) ? p.accentText : p.textMuted)),
      ),
      navigationRailTheme: NavigationRailThemeData(
        backgroundColor: p.canvasAlt,
        selectedIconTheme: IconThemeData(color: p.accentText),
        unselectedIconTheme: IconThemeData(color: p.textMuted),
        selectedLabelTextStyle: TextStyle(fontFamily: _font, color: p.accentText, fontSize: 12, fontWeight: FontWeight.w600),
        unselectedLabelTextStyle: TextStyle(fontFamily: _font, color: p.textMuted, fontSize: 12),
        indicatorColor: p.accent.withValues(alpha: 0.14),
      ),
      drawerTheme: DrawerThemeData(backgroundColor: p.canvasAlt, surfaceTintColor: Colors.transparent, scrimColor: Colors.black.withValues(alpha: p.isDark ? 0.6 : 0.3)),
      dividerTheme: DividerThemeData(color: p.border, thickness: 1, space: 1),
      scrollbarTheme: ScrollbarThemeData(thumbColor: WidgetStatePropertyAll(p.textMuted.withValues(alpha: 0.4))),
    );
  }
}
