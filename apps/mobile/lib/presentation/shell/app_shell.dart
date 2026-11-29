import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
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

/// The app frame (docs/ARO_PLATFORM_PLAN.md step 1.2).
///
/// Phones: a bottom bar with the four main places (Chat, Studios, Projects,
/// Library) plus a drawer with everything else. Wide screens (web, tablets):
/// a left sidebar with the same places, the Studios list and the workspace tools.
class AppShell extends ConsumerWidget {
  final Widget child;

  const AppShell({super.key, required this.child});

  /// Bottom bar on phones, top of the sidebar on wide screens.
  static const tabs = [
    NavItem('/chat', Icons.chat_bubble_outline_rounded, 'Chat'),
    NavItem('/studios', Icons.grid_view_rounded, 'Studios'),
    NavItem('/projects', Icons.folder_outlined, 'Projects'),
    NavItem('/library', Icons.photo_library_outlined, 'Library'),
  ];

  static const more = [
    NavItem('/history', Icons.history_rounded, 'History'),
    NavItem('/code', Icons.terminal_rounded, 'Code (repositories)'),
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

  /// The tab a location belongs to, or -1 (detail screens hide the bottom bar).
  static int tabIndexFor(String location) {
    if (location.startsWith('/studios')) return 1;
    if (location.startsWith('/projects/')) return -1;
    return tabs.indexWhere((t) => t.path == location);
  }

  static void _go(BuildContext context, WidgetRef ref, NavItem item) {
    if (item.path == '/chat') ref.read(activeConversationIdProvider.notifier).state = null;
    item.push ? context.push(item.path) : context.go(item.path);
  }

  Widget _sidebar(BuildContext context, WidgetRef ref, {required bool inDrawer}) {
    final email = ref.watch(firebaseServiceProvider).auth.currentUser?.email ?? '';
    final location = GoRouterState.of(context).matchedLocation;

    Widget tile(NavItem item, {double indent = 0}) {
      final selected = item.path == location || (item.path == '/studios' && location.startsWith('/studios/'));
      return Padding(
        padding: EdgeInsets.fromLTRB(10 + indent, 2, 10, 2),
        child: Container(
          decoration: selected
              ? BoxDecoration(gradient: AppColors.buttonGradient, borderRadius: BorderRadius.circular(AppRadii.md))
              : null,
          child: ListTile(
            dense: true,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md)),
            leading: Icon(item.icon, size: 20, color: selected ? Colors.white : AppColors.textSecondary),
            title: Text(item.label,
                style: TextStyle(color: selected ? Colors.white : AppColors.textPrimary, fontWeight: selected ? FontWeight.w600 : FontWeight.w400)),
            onTap: () {
              if (inDrawer) Navigator.of(context).pop();
              _go(context, ref, item);
            },
          ),
        ),
      );
    }

    Widget header(String text) => Padding(
          padding: const EdgeInsets.fromLTRB(24, 16, 16, 6),
          child: Text(text.toUpperCase(), style: const TextStyle(color: AppColors.textMuted, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.8)),
        );

    return Container(
      decoration: const BoxDecoration(
        gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFF15122E), AppColors.canvas]),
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
                    IconButton(icon: const Icon(Icons.close_rounded, color: AppColors.textMuted), onPressed: () => Navigator.of(context).pop()),
                ],
              ),
            ),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.only(bottom: 8),
                children: [
                  ...tabs.take(2).map(tile),
                  for (final s in studios)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(26, 0, 10, 0),
                      child: ListTile(
                        dense: true,
                        visualDensity: VisualDensity.compact,
                        leading: StudioIcon(studio: s, size: 20),
                        title: Text(s.name, style: const TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                        trailing: s.isLive ? null : const Text('Soon', style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
                        onTap: () {
                          if (inDrawer) Navigator.of(context).pop();
                          openStudio(context, ref, s);
                        },
                      ),
                    ),
                  ...tabs.skip(2).map(tile),
                  header('Workspace'),
                  ...more.map(tile),
                  header('Account'),
                  ...account.map(tile),
                ],
              ),
            ),
            const Divider(height: 1),
            InkWell(
              onTap: () => _showAccountMenu(context, ref),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Row(
                  children: [
                    _Avatar(email: email),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(email, style: const TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600), overflow: TextOverflow.ellipsis),
                    ),
                    const Icon(Icons.keyboard_arrow_down_rounded, color: AppColors.textMuted),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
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
                leading: Icon(item.icon, color: AppColors.accentViolet),
                title: Text(item.label),
                onTap: () {
                  Navigator.pop(sheetContext);
                  context.push(item.path);
                },
              ),
            ListTile(
              leading: const Icon(Icons.logout_rounded, color: Colors.redAccent),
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
    final tabIndex = tabIndexFor(location);

    final content = isWide
        ? Scaffold(
            body: Row(
              children: [
                SizedBox(width: 272, child: _sidebar(context, ref, inDrawer: false)),
                const VerticalDivider(width: 1),
                Expanded(child: child),
              ],
            ),
          )
        : Scaffold(
            key: ref.watch(scaffoldKeyProvider),
            drawer: Drawer(width: 300, backgroundColor: AppColors.canvas, child: _sidebar(context, ref, inDrawer: true)),
            body: child,
            bottomNavigationBar: tabIndex < 0
                ? null
                : NavigationBar(
                    selectedIndex: tabIndex,
                    onDestinationSelected: (i) => _go(context, ref, tabs[i]),
                    destinations: [for (final t in tabs) NavigationDestination(icon: Icon(t.icon), label: t.label)],
                  ),
          );

    // Back on a main tab other than Chat goes to Chat instead of leaving the app.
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

class _Avatar extends StatelessWidget {
  final String email;
  const _Avatar({required this.email});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 36,
      height: 36,
      decoration: const BoxDecoration(gradient: AppColors.brandGradient, shape: BoxShape.circle),
      alignment: Alignment.center,
      child: Text(email.isNotEmpty ? email[0].toUpperCase() : '?', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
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
                icon: const Icon(Icons.menu_rounded, color: AppColors.textPrimary),
                tooltip: 'Menu',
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
