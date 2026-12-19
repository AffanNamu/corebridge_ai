import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/providers/scaffold_key_provider.dart';

/// The menu button for a top bar on a phone, on a screen opened from the menu (nothing to go back to). Null otherwise:
/// on wide screens the menu is always shown at the side, and a pushed screen gets its normal back arrow.
Widget? shellMenuButton(BuildContext context) {
  if (MediaQuery.sizeOf(context).width >= 900) return null;
  if (Navigator.of(context).canPop()) return null;
  return IconButton(
    tooltip: 'Menu',
    icon: const Icon(Icons.menu_rounded),
    onPressed: () => ProviderScope.containerOf(context, listen: false).read(scaffoldKeyProvider).currentState?.openDrawer(),
  );
}
