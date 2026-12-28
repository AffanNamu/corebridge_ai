import 'dart:ui';


import '../../core/l10n/ui.dart';
import '../../core/theme/app_theme.dart';

// The 2026 "glass" look shared by screens: a soft background with green light, frosted cards with a white edge and a
// gentle shadow, pill buttons with the brand gradient, and a segmented control whose selected part is a soft pill.
// Everything reads AppColors in build, so both themes work (white frost in light, smoked glass in dark).

/// Frosted fill, edge and shadow for the theme.
class Glass {
  Glass._();

  static Color get fill => AppColors.isDark ? const Color(0xFF0E2C21).withValues(alpha: 0.55) : Colors.white.withValues(alpha: 0.66);
  static Color get edge => AppColors.isDark ? const Color(0xFFD6FFEA).withValues(alpha: 0.12) : Colors.white.withValues(alpha: 0.9);

  /// The faint reflection from the upper left.
  static Gradient get sheen => LinearGradient(
        begin: Alignment.topLeft, end: Alignment.bottomRight, stops: const [0, 0.45],
        colors: AppColors.isDark ? [const Color(0xFFD6FFEA).withValues(alpha: 0.07), const Color(0x00D6FFEA)] : [Colors.white.withValues(alpha: 0.7), Colors.white.withValues(alpha: 0)],
      );
  /// Only around the glass: under it, it would show through.
  static List<BoxShadow> get shadow => AppColors.isDark
      ? [BoxShadow(blurStyle: BlurStyle.outer, color: Colors.black.withValues(alpha: 0.30), blurRadius: 30, offset: const Offset(0, 12))]
      : [
          BoxShadow(blurStyle: BlurStyle.outer, color: const Color(0xFF0B3D1A).withValues(alpha: 0.07), blurRadius: 24, offset: const Offset(0, 10)),
          BoxShadow(blurStyle: BlurStyle.outer, color: const Color(0xFF0B3D1A).withValues(alpha: 0.03), blurRadius: 4, offset: const Offset(0, 1)),
        ];

  /// The soft green of icon tiles and the selected segment.
  static Color get tint => AppColors.accent.withValues(alpha: AppColors.isDark ? 0.14 : 0.13);
}

/// A sheet of glass: see-through fill, thin edge, a faint reflection and a soft shadow. [blur] only where something moves behind it (a list
/// under a bar, a page under a menu): the background itself is already soft, and blurring costs battery.
class GlassPane extends StatelessWidget {
  final Widget child;
  final double radius;
  final bool blur;
  final Color? fill;
  const GlassPane({super.key, required this.child, this.radius = AppRadii.xl, this.blur = false, this.fill});

  @override
  Widget build(BuildContext context) {
    final r = BorderRadius.circular(radius);
    Widget body = DecoratedBox(
      decoration: BoxDecoration(borderRadius: r, color: fill ?? Glass.fill, border: Border.all(color: AppColors.isDark ? Glass.edge : AppColors.border)),
      child: DecoratedBox(decoration: BoxDecoration(borderRadius: r, gradient: Glass.sheen), child: child),
    );
    if (blur) body = ClipRRect(borderRadius: r, child: BackdropFilter(filter: ImageFilter.blur(sigmaX: 22, sigmaY: 22), child: body));
    return DecoratedBox(decoration: BoxDecoration(borderRadius: r, boxShadow: Glass.shadow), child: body);
  }
}

/// A frosted card. [onTap] makes the whole card a button.
class GlassCard extends StatelessWidget {
  final Widget child;
  final VoidCallback? onTap;
  final EdgeInsetsGeometry padding;
  final double radius;
  final bool blur;

  const GlassCard({super.key, required this.child, this.onTap, this.padding = const EdgeInsets.all(16), this.radius = 22, this.blur = false});

  @override
  Widget build(BuildContext context) {
    final r = BorderRadius.circular(radius);
    return GlassPane(
      radius: radius,
      blur: blur,
      child: Material(
        type: MaterialType.transparency,
        shape: RoundedRectangleBorder(borderRadius: r),
        clipBehavior: Clip.antiAlias,
        child: InkWell(onTap: onTap, child: Padding(padding: padding, child: child)),
      ),
    );
  }
}

/// A rounded square with a soft green fill and an icon: what kind of thing a card is.
class GlassIconTile extends StatelessWidget {
  final IconData icon;
  final double size;
  const GlassIconTile(this.icon, {super.key, this.size = 46});

  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(color: Glass.tint, borderRadius: BorderRadius.circular(size * 0.32)),
        child: Icon(icon, size: size * 0.46, color: AppColors.accentText),
      );
}

/// The main action: a green gradient pill with a soft glow.
class GradientPillButton extends StatelessWidget {
  final String label;
  final IconData? icon;
  final VoidCallback? onPressed;
  const GradientPillButton({super.key, required this.label, this.icon, this.onPressed});

  @override
  Widget build(BuildContext context) {
    final dark = AppColors.isDark;
    final colors = dark ? [AppColors.accent, AppColors.accentAlt] : [const Color(0xFF22C55E), const Color(0xFF15803D)];
    final text = dark ? AppColors.onAccent : Colors.white;
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(AppRadii.pill),
        gradient: LinearGradient(colors: colors),
        boxShadow: [BoxShadow(color: colors.last.withValues(alpha: dark ? 0.35 : 0.30), blurRadius: 18, offset: const Offset(0, 8))],
      ),
      child: Material(
        color: Colors.transparent,
        shape: const StadiumBorder(),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onPressed,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              if (icon != null) ...[Icon(icon, size: 18, color: text), const SizedBox(width: 8)],
              Text(label, style: TextStyle(color: text, fontWeight: FontWeight.w700, fontSize: 15)),
            ]),
          ),
        ),
      ),
    );
  }
}

/// A rounded frosted search box.
class GlassSearchField extends StatelessWidget {
  final TextEditingController controller;
  final String hint;
  final ValueChanged<String> onChanged;
  const GlassSearchField({super.key, required this.controller, required this.hint, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      radius: 18,
      child: SizedBox(
        height: 52,
        child: Row(children: [
          Icon(Icons.search_rounded, color: AppColors.textMuted, size: 22),
          const SizedBox(width: 12),
          Expanded(
            child: TextField(
              controller: controller,
              onChanged: onChanged,
              style: TextStyle(color: AppColors.textPrimary, fontSize: 15),
              decoration: InputDecoration(
                hintText: hint,
                hintStyle: TextStyle(color: AppColors.textMuted, fontSize: 15),
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                filled: false,
                isDense: true,
              ),
            ),
          ),
          if (controller.text.isNotEmpty)
            IconButton(
              tooltip: tr('Clear'),
              icon: Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
              onPressed: () {
                controller.clear();
                onChanged('');
              },
            ),
        ]),
      ),
    );
  }
}

/// One choice in a [GlassSegmented].
class GlassSegment<T> {
  final T value;
  final String label;
  final IconData icon;
  const GlassSegment(this.value, this.label, this.icon);
}

/// A frosted bar of choices; the selected one sits on a soft green pill.
class GlassSegmented<T> extends StatelessWidget {
  final List<GlassSegment<T>> segments;
  final T selected;
  final ValueChanged<T> onChanged;
  const GlassSegmented({super.key, required this.segments, required this.selected, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      padding: const EdgeInsets.all(5),
      radius: AppRadii.pill,
      child: Row(children: [
        for (final s in segments)
          Expanded(
            child: Semantics(
              selected: s.value == selected,
              button: true,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => onChanged(s.value),
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 220),
                  curve: Curves.easeOutCubic,
                  height: 42,
                  decoration: BoxDecoration(
                    color: s.value == selected ? Glass.tint : Colors.transparent,
                    borderRadius: BorderRadius.circular(AppRadii.pill),
                  ),
                  child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                    Icon(s.icon, size: 18, color: s.value == selected ? AppColors.accentText : AppColors.textMuted),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(s.label,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: s.value == selected ? FontWeight.w700 : FontWeight.w500,
                            color: s.value == selected ? AppColors.accentText : AppColors.textSecondary,
                          )),
                    ),
                  ]),
                ),
              ),
            ),
          ),
      ]),
    );
  }
}

/// A section title with an icon and an "N items" pill.
class GlassSectionHeader extends StatelessWidget {
  final String title;
  final IconData icon;
  final int? count;
  const GlassSectionHeader({super.key, required this.title, required this.icon, this.count});

  @override
  Widget build(BuildContext context) {
    return Row(children: [
      Icon(icon, size: 20, color: AppColors.textSecondary),
      const SizedBox(width: 10),
      Expanded(child: Text(title, style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700))),
      if (count != null)
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
          decoration: BoxDecoration(
            color: Glass.fill,
            borderRadius: BorderRadius.circular(AppRadii.pill),
            border: Border.all(color: AppColors.isDark ? Glass.edge : AppColors.border),
          ),
          child: Text('$count ${count == 1 ? 'item' : 'items'}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13, fontWeight: FontWeight.w500)),
        ),
    ]);
  }
}

/// One choice in a [GlassMoreButton] menu.
class GlassMenuItem {
  final String label;
  final IconData icon;
  final VoidCallback onTap;
  final bool danger;
  const GlassMenuItem(this.label, this.icon, this.onTap, {this.danger = false});
}

/// The round "•••" button that opens a menu of actions for a card.
class GlassMoreButton extends StatelessWidget {
  final List<GlassMenuItem> items;

  /// Says whose menu this is, where a screen has several.
  final String tooltip;
  final bool enabled;
  const GlassMoreButton({super.key, required this.items, this.tooltip = 'More', this.enabled = true});

  @override
  Widget build(BuildContext context) {
    return PopupMenuButton<int>(
      tooltip: tr(tooltip),
      enabled: enabled,
      position: PopupMenuPosition.under,
      offset: const Offset(0, 6),
      color: AppColors.isDark ? AppColors.surfaceRaised : Colors.white,
      elevation: 12,
      shadowColor: Colors.black.withValues(alpha: 0.25),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      onSelected: (i) => items[i].onTap(),
      itemBuilder: (_) => [
        for (var i = 0; i < items.length; i++) ...[
          if (items[i].danger && i > 0) const PopupMenuDivider(height: 8),
          PopupMenuItem<int>(
            value: i,
            height: 46,
            child: Row(children: [
              Icon(items[i].icon, size: 20, color: items[i].danger ? AppColors.error : AppColors.textSecondary),
              const SizedBox(width: 14),
              Flexible(
                child: Text(items[i].label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: items[i].danger ? AppColors.error : AppColors.textPrimary)),
              ),
            ]),
          ),
        ],
      ],
      child: Container(
        width: 40,
        height: 40,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: AppColors.isDark ? Colors.white.withValues(alpha: 0.05) : Colors.white,
          border: Border.all(color: AppColors.isDark ? Glass.edge : AppColors.border),
        ),
        child: Icon(Icons.more_horiz_rounded, size: 20, color: AppColors.textSecondary),
      ),
    );
  }
}

/// Asks for a new name. Returns the trimmed name, or null when cancelled, empty or unchanged.
Future<String?> showRenameDialog(BuildContext context,
    {required String title, required String initial, String hint = 'Name', String action = 'Save', int maxLength = 120, int maxLines = 1}) async {
  final name = await showDialog<String>(
      context: context,
      builder: (_) => _RenameDialog(title: title, initial: initial, hint: hint, action: action, maxLength: maxLength, maxLines: maxLines));
  final t = name?.trim() ?? '';
  return t.isEmpty || t == initial ? null : t;
}

// The dialog owns its text controller, so it is disposed only after the closing animation.
class _RenameDialog extends StatefulWidget {
  final String title;
  final String initial;
  final String hint;
  final String action;
  final int maxLength;
  final int maxLines;
  const _RenameDialog(
      {required this.title, required this.initial, required this.hint, this.action = 'Save', this.maxLength = 120, this.maxLines = 1});

  @override
  State<_RenameDialog> createState() => _RenameDialogState();
}

class _RenameDialogState extends State<_RenameDialog> {
  late final _controller = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: AppColors.surfaceRaised,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      title: Text(widget.title),
      content: TextField(
        controller: _controller,
        autofocus: true,
        maxLength: widget.maxLength,
        minLines: 1,
        maxLines: widget.maxLines,
        decoration: InputDecoration(hintText: widget.hint),
        onSubmitted: widget.maxLines == 1 ? (v) => Navigator.pop(context, v) : null,
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(context, _controller.text), child: Text(widget.action)),
      ],
    );
  }
}

/// A frosted pill for a filter; the selected one is soft green.
class GlassChip extends StatelessWidget {
  final String label;
  final IconData? icon;
  final bool selected;
  final VoidCallback onTap;
  const GlassChip({super.key, required this.label, this.icon, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final color = selected ? AppColors.accentText : AppColors.textSecondary;
    return Semantics(
      button: true,
      selected: selected,
      child: Material(
        color: selected ? Glass.tint : Glass.fill,
        shape: StadiumBorder(side: BorderSide(color: selected ? AppColors.accentText.withValues(alpha: 0.35) : (AppColors.isDark ? Glass.edge : AppColors.border))),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              if (icon != null) ...[Icon(icon, size: 17, color: color), const SizedBox(width: 7)],
              Text(label, style: TextStyle(color: color, fontSize: 14, fontWeight: selected ? FontWeight.w700 : FontWeight.w500)),
            ]),
          ),
        ),
      ),
    );
  }
}
