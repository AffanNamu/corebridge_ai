import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/scaffold_key_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../widgets/aro_ui.dart';

/// One navigation destination.
class NavItem {
  final String path;
  final IconData icon;
  final String label;

  /// Detail screens are pushed (real back-stack entry) instead of switched to.
  final bool push;
  const NavItem(this.path, this.icon, this.label, {this.push = false});
}

/// The app frame.
///
/// Chat is the one place to start: ask ARO for a picture, a song, a 3D model, a video or code, and the result
/// lands in the chat and in its Studio. Phones: no bottom bar, just the menu (drawer). Wide screens (web, tablets):
/// the same menu as a left sidebar. In the menu, the Studios list stays folded until "Studios" is tapped.
class AppShell extends ConsumerWidget {
  final Widget child;

  const AppShell({super.key, required this.child});

  /// The main places, at the top of the menu.
  static const tabs = [
    NavItem('/chat', Icons.chat_bubble_outline_rounded, 'Chat'),
    NavItem('/studios', Icons.grid_view_rounded, 'Studios'),
    NavItem('/projects', Icons.folder_outlined, 'Projects'),
    NavItem('/library', Icons.photo_library_outlined, 'Library'),
  ];

  static const more = [
    NavItem('/history', Icons.history_rounded, 'History'),
    NavItem('/artifacts', Icons.code_outlined, 'Artifacts'),
    NavItem('/files', Icons.folder_copy_outlined, 'Files'),
    NavItem('/knowledge-base', Icons.menu_book_outlined, 'Knowledge Base'),
    NavItem('/prompt-library', Icons.library_books_outlined, 'Prompt Library'),
    NavItem('/memory', Icons.psychology_outlined, 'Memory', push: true),
  ];

  static const account = [
    NavItem('/plan', Icons.workspace_premium_outlined, 'Models & Plan', push: true),
    NavItem('/settings', Icons.settings_outlined, 'Settings', push: true),
    NavItem('/api-providers', Icons.vpn_key_outlined, 'API Providers', push: true),
    NavItem('/usage-stats', Icons.bar_chart_rounded, 'Usage & Stats', push: true),
  ];

  /// Every path reachable from the frame (checked by tests against the router).
  static List<String> get allPaths => [...tabs, ...more, ...account].map((e) => e.path).toList();

  static void _go(BuildContext context, WidgetRef ref, NavItem item) {
    if (item.path == '/chat') ref.read(activeConversationIdProvider.notifier).state = null;
    item.push ? context.push(item.path) : context.go(item.path);
  }

  static void _showAccountMenu(BuildContext context, WidgetRef ref) {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final item in account)
              ListTile(
                leading: Icon(item.icon, color: AppColors.accentText),
                title: Text(item.label),
                onTap: () {
                  Navigator.pop(sheetContext);
                  context.push(item.path);
                },
              ),
            ListTile(
              leading: Icon(Icons.logout_rounded, color: AppColors.error),
              title: const Text('Sign out'),
              onTap: () {
                Navigator.pop(sheetContext);
                ref.read(firebaseServiceProvider).signOut();
              },
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isWide = MediaQuery.of(context).size.width >= 900;
    final location = GoRouterState.of(context).matchedLocation;

    final content = isWide
        ? Scaffold(
            body: Row(
              children: [
                const SizedBox(width: 272, child: AppMenu(inDrawer: false)),
                const VerticalDivider(width: 1),
                Expanded(child: child),
              ],
            ),
          )
        : Scaffold(
            key: ref.watch(scaffoldKeyProvider),
            drawer: Drawer(width: 300, backgroundColor: AppColors.canvas, child: const AppMenu(inDrawer: true)),
            body: child,
          );

    // Back on a main screen other than Chat goes to Chat instead of leaving the app.
    // Pushed detail screens have their own back-stack entry and pop normally.
    return PopScope(
      canPop: location == '/chat',
      onPopInvokedWithResult: (didPop, result) {
        if (didPop) return;
        context.go('/chat');
      },
      child: content,
    );
  }
}

/// The menu: the main places, the Studios (folded until "Studios" is tapped), the workspace tools and the account.
class AppMenu extends ConsumerStatefulWidget {
  final bool inDrawer;
  const AppMenu({super.key, required this.inDrawer});

  @override
  ConsumerState<AppMenu> createState() => _AppMenuState();
}

class _AppMenuState extends ConsumerState<AppMenu> {
  bool? _studiosOpen;

  @override
  Widget build(BuildContext context) {
    final inDrawer = widget.inDrawer;
    final email = ref.watch(firebaseServiceProvider).auth.currentUser?.email ?? '';
    final location = GoRouterState.of(context).matchedLocation;
    // Folded by default; open while the user is inside a Studio so they can see where they are.
    final studiosOpen = _studiosOpen ?? location.startsWith('/studios/');

    void close() {
      if (inDrawer) Navigator.of(context).pop();
    }

    Widget tile(NavItem item) {
      final selected = item.path == location;
      final isStudios = item.path == '/studios';
      return Padding(
        padding: const EdgeInsets.fromLTRB(10, 2, 10, 2),
        child: Container(
          decoration: selected
              ? BoxDecoration(gradient: AppColors.buttonGradient, borderRadius: BorderRadius.circular(AppRadii.md))
              : null,
          child: ListTile(
            key: isStudios ? const ValueKey('menu-studios') : null,
            dense: true,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md)),
            leading: Icon(item.icon, size: 20, color: selected ? AppColors.onAccent : AppColors.textSecondary),
            title: Text(item.label,
                style: TextStyle(color: selected ? AppColors.onAccent : AppColors.textPrimary, fontWeight: selected ? FontWeight.w600 : FontWeight.w400)),
            trailing: isStudios
                ? AnimatedRotation(
                    turns: studiosOpen ? 0.5 : 0,
                    duration: const Duration(milliseconds: 180),
                    child: Icon(Icons.keyboard_arrow_down_rounded, color: selected ? AppColors.onAccent : AppColors.textMuted),
                  )
                : null,
            onTap: () {
              if (isStudios) {
                setState(() => _studiosOpen = !studiosOpen);
                return;
              }
              close();
              AppShell._go(context, ref, item);
            },
          ),
        ),
      );
    }

    Widget header(String text) => Padding(
          padding: const EdgeInsets.fromLTRB(24, 16, 16, 6),
          child: Text(text.toUpperCase(), style: TextStyle(color: AppColors.textMuted, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.8)),
        );

    return Container(
      decoration: BoxDecoration(
        gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [AppColors.canvasAlt, AppColors.canvas]),
      ),
      child: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 14, 8, 10),
              child: Row(
                children: [
                  const AroLogo(size: 28),
                  const Spacer(),
                  if (inDrawer)
                    IconButton(icon: Icon(Icons.close_rounded, color: AppColors.textMuted), onPressed: () => Navigator.of(context).pop()),
                ],
              ),
            ),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.only(bottom: 8),
                children: [
                  ...AppShell.tabs.take(2).map(tile),
                  AnimatedSize(
                    duration: const Duration(milliseconds: 180),
                    curve: Curves.easeOut,
                    alignment: Alignment.topCenter,
                    child: !studiosOpen
                        ? const SizedBox(width: double.infinity)
                        : Column(children: [
                            for (final s in studios)
                              Padding(
                                padding: const EdgeInsets.fromLTRB(26, 0, 10, 0),
                                child: ListTile(
                                  dense: true,
                                  visualDensity: VisualDensity.compact,
                                  leading: StudioIcon(studio: s, size: 20),
                                  title: Text(s.name, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                                  trailing: s.isLive ? null : Text('Soon', style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
                                  onTap: () {
                                    close();
                                    openStudio(context, ref, s);
                                  },
                                ),
                              ),
                          ]),
                  ),
                  ...AppShell.tabs.skip(2).map(tile),
                  header('Workspace'),
                  ...AppShell.more.map(tile),
                  header('Account'),
                  ...AppShell.account.map(tile),
                ],
              ),
            ),
            const Divider(height: 1),
            InkWell(
              onTap: () => AppShell._showAccountMenu(context, ref),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Row(
                  children: [
                    _Avatar(email: email),
                    const SizedBox(width: 10),
                    Expanded(
                      child: PlainText(email, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600), overflow: TextOverflow.ellipsis),
                    ),
                    Icon(Icons.keyboard_arrow_down_rounded, color: AppColors.textMuted),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Avatar extends StatelessWidget {
  final String email;
  const _Avatar({required this.email});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 36,
      height: 36,
      decoration: BoxDecoration(gradient: AppColors.brandGradient, shape: BoxShape.circle),
      alignment: Alignment.center,
      child: PlainText(email.isNotEmpty ? email[0].toUpperCase() : '?', style: TextStyle(color: AppColors.onAccent, fontWeight: FontWeight.w700)),
    );
  }
}

/// Top bar of the main screens on phones: menu, ARO AI logo, an action and the account avatar.
class AroTopBar extends ConsumerWidget {
  final Widget? action;
  const AroTopBar({super.key, this.action});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isWide = MediaQuery.of(context).size.width >= 900;
    final email = ref.watch(firebaseServiceProvider).auth.currentUser?.email ?? '';
    return SafeArea(
      bottom: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(8, 6, 12, 4),
        child: Row(
          children: [
            if (!isWide)
              IconButton(
                icon: Icon(Icons.menu_rounded, color: AppColors.textPrimary),
                tooltip: tr('Menu'),
                onPressed: () => ref.read(scaffoldKeyProvider).currentState?.openDrawer(),
              )
            else
              const SizedBox(width: 8),
            Expanded(child: Center(child: isWide ? const SizedBox.shrink() : const AroLogo(size: 24))),
            if (action != null) action!,
            InkWell(
              customBorder: const CircleBorder(),
              onTap: () => AppShell._showAccountMenu(context, ref),
              child: Padding(padding: const EdgeInsets.all(4), child: _Avatar(email: email)),
            ),
          ],
        ),
      ),
    );
  }
}
