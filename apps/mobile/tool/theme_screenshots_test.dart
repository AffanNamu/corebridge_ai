// Screenshots of representative ARO AI screens in the dark and light themes, at phone, tablet and desktop sizes.
//
// Run from apps/mobile:
//   ARO_SHOTS=/some/folder flutter test tool/theme_screenshots_test.dart
// It renders the real screens with sample data (no Firebase, no network) and real fonts from the Flutter SDK.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/providers/library_providers.dart';
import 'package:corebridge_mobile/core/studios/studio_catalog.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/presentation/screens/auth_screen.dart';
import 'package:corebridge_mobile/presentation/screens/library_screen.dart';
import 'package:corebridge_mobile/presentation/screens/onboarding_screen.dart';
import 'package:corebridge_mobile/presentation/screens/studios_screen.dart';
import 'package:corebridge_mobile/presentation/screens/three_d_studio_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/aro_ui.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_home.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_message_bubble.dart';
import 'package:corebridge_mobile/presentation/widgets/plan_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _out = Platform.environment['ARO_SHOTS'] ?? 'build/theme_shots';
/// The Flutter SDK folder (its bin/cache holds Roboto and the Material icons).
final _sdk = Platform.environment['FLUTTER_ROOT'] ?? _findSdk();
String _findSdk() {
  var d = File(Platform.resolvedExecutable).parent;
  while (!File('${d.path}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').existsSync() && d.parent.path != d.path) {
    d = d.parent;
  }
  return d.path;
}

Future<void> _font(String family, List<String> files) async {
  final loader = FontLoader(family);
  for (final f in files) {
    final bytes = File(f.startsWith('/') ? f : '$_sdk/bin/cache/artifacts/material_fonts/$f').readAsBytesSync();
    loader.addFont(Future.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}

final _assets = [
  AroAsset(id: '1', kind: AssetKind.model3d, title: 'Heavy truck 3D model', currentVersion: 1, bytes: 5 << 20, updatedAt: DateTime(2026, 12, 6)),
  AroAsset(id: '2', kind: AssetKind.video, title: 'Launch teaser.mp4', hasFile: true, bytes: 18 << 20, updatedAt: DateTime(2026, 12, 5)),
  AroAsset(id: '3', kind: AssetKind.audio, title: 'Sunrise (Afrobeats).mp3', hasFile: true, bytes: 3 << 20, updatedAt: DateTime(2026, 12, 4)),
  AroAsset(id: '4', kind: AssetKind.code, title: 'main.dart', currentVersion: 2, bytes: 4096, updatedAt: DateTime(2026, 11, 29)),
  AroAsset(id: '5', kind: AssetKind.document, title: 'Solar in Kano: research report', currentVersion: 1, bytes: 22000, updatedAt: DateTime(2026, 11, 28)),
];

MessageEntity _msg(String id, MessageRole role, String text) =>
    MessageEntity(id: id, conversationId: 'c', role: role, content: text, createdAt: DateTime(2026, 12, 6, 9), provider: 'aro', model: 'aro-1.5');

AroPlan get _plan => AroPlan.fromMap(const {
      'id': 'p1', 'title': 'Heavy truck 3D model', 'summary': 'ARO 3D builds a game-ready model from your photo.', 'state': 'approved',
      'total_credits': 80, 'notes': <String>[],
      'jobs': [
        {'id': 'j1', 'plan_id': 'p1', 'engine': '3d.from_image', 'title': 'Build the 3D model', 'state': 'running', 'stage': 'Building the 3D model',
         'progress': 0.65, 'quote_credits': 80},
      ],
    });

/// Components and their states, as the theme draws them.
class _Components extends StatefulWidget {
  const _Components();
  @override
  State<_Components> createState() => _ComponentsState();
}

class _ComponentsState extends State<_Components> {
  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Scaffold(
      appBar: AppBar(title: const AroLogo(size: 22)),
      body: ListView(padding: const EdgeInsets.all(20), children: [
        Text('Settings · Appearance', style: t.titleLarge),
        const SizedBox(height: 10),
        SegmentedButton<AroThemeChoice>(
          showSelectedIcon: false,
          segments: [for (final c in AroThemeChoice.values) ButtonSegment(value: c, icon: Icon(c.icon, size: 18), label: Text(c == AroThemeChoice.system ? 'System' : c.label))],
          selected: {AppColors.isDark ? AroThemeChoice.dark : AroThemeChoice.light},
          onSelectionChanged: (_) {},
        ),
        const SizedBox(height: 20),
        Wrap(spacing: 10, runSpacing: 10, children: [
          FilledButton(onPressed: () {}, child: const Text('Build 3D model')),
          const FilledButton(onPressed: null, child: Text('Disabled')),
          OutlinedButton(onPressed: () {}, child: const Text('Cancel')),
          TextButton(onPressed: () {}, child: const Text('Text action')),
        ]),
        const SizedBox(height: 14),
        const GradientButton(label: 'Get Started', onPressed: null, loading: false),
        const SizedBox(height: 10),
        GradientButton(label: 'Ask ARO AI', onPressed: () {}),
        const SizedBox(height: 20),
        const TextField(decoration: InputDecoration(labelText: 'Name', hintText: 'My truck')),
        const SizedBox(height: 12),
        const TextField(decoration: InputDecoration(labelText: 'Length (m)', errorText: 'Sizes are in metres, between 0 and 60.')),
        const SizedBox(height: 16),
        Row(children: [
          Switch(value: true, onChanged: (_) {}), Switch(value: false, onChanged: (_) {}),
          Checkbox(value: true, onChanged: (_) {}), Checkbox(value: false, onChanged: (_) {}),
          Expanded(child: Slider(value: 0.6, onChanged: (_) {})),
        ]),
        Wrap(spacing: 8, children: [
          ChoiceChip(label: const Text('Afrobeats'), selected: true, onSelected: (_) {}),
          ChoiceChip(label: const Text('Highlife'), selected: false, onSelected: (_) {}),
          const StatusBadge(status: StudioStatus.available, label: 'Available'),
          const StatusBadge(status: StudioStatus.preview, label: 'Preview'),
          const StatusBadge(status: StudioStatus.comingSoon, label: 'Coming soon'),
        ]),
        const SizedBox(height: 16),
        const LinearProgressIndicator(value: 0.65),
        const SizedBox(height: 16),
        AlertDialog(
          title: const Text('Delete this model?'),
          content: const Text('It leaves your Library and projects. This can’t be undone.'),
          actions: [TextButton(onPressed: () {}, child: const Text('Keep')), TextButton(onPressed: () {}, child: Text('Delete', style: TextStyle(color: AppColors.error)))],
        ),
      ]),
    );
  }
}

Widget _chat() => Scaffold(
      appBar: AppBar(title: const Text('Chat')),
      body: ListView(padding: const EdgeInsets.all(12), children: [
        ChatMessageBubble(message: _msg('1', MessageRole.user, 'Turn this photo into a 3D model. It is 6.9 m long.')),
        ChatMessageBubble(message: _msg('2', MessageRole.assistant,
            'I can build a **game-ready 3D model** from your photo: a GLB with detail levels and collision.\n\n```text\nmodel.glb · LODs · collision\n```\nApprove the plan to start.')),
        PlanCardView(plan: _plan, onApprove: () {}, onCancel: () {}, onOpenResult: (_) {}),
      ]),
    );

final _screens = <String, Widget Function()>{
  'onboarding': () => const OnboardingScreen(),
  'login': () => const AuthScreen(),
  'chat-home': () => Scaffold(body: ChatHomeView(name: 'Affan', onStudio: (_) {}, onMore: () {})),
  'chat': _chat,
  'studios': () => Scaffold(appBar: AppBar(title: const Text('Studios')), body: StudiosGrid(onOpen: (_) {})),
  '3d-studio': () => const ThreeDStudioScreen(),
  'library': () => Scaffold(appBar: AppBar(title: const Text('Library')), body: const AssetsTab()),
  'components': () => const _Components(),
};

const _sizes = {'phone': Size(390, 844), 'tablet': Size(820, 1180), 'desktop': Size(1280, 800)};

void main() {
  setUpAll(() async {
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf', 'Roboto-Black.ttf', 'Roboto-Light.ttf'];
    await _font('Inter', roboto); // The theme's font; on devices without Inter it falls back to Roboto the same way.
    await _font('Roboto', roboto);
    await _font('FlutterTest', roboto); // the test runner's default family (styles that name no font)
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    const mono = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'; // code text, where the machine has it
    if (File(mono).existsSync()) await _font('monospace', [mono]);
    Directory(_out).createSync(recursive: true);
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    for (final size in _sizes.entries) {
      for (final screen in _screens.entries) {
        if (size.key != 'phone' && !{'chat-home', 'studios', '3d-studio', 'components'}.contains(screen.key)) continue;
        testWidgets('${screen.key} ${size.key} ${mode.name}', (t) async {
          t.view.devicePixelRatio = 1;
          t.view.physicalSize = size.value;
          addTearDown(t.view.reset);
          final key = GlobalKey();
          await t.pumpWidget(ProviderScope(
            overrides: [
              model3dPriceProvider.overrideWith((ref) async => 80),
              model3dAssetsProvider.overrideWith((ref) async => [_assets.first]),
              libraryImportProvider.overrideWith((ref) async => 0),
              assetsProvider.overrideWith((ref, f) async => f.kind == null ? _assets : _assets.where((a) => a.kind == f.kind).toList()),
            ],
            child: RepaintBoundary(
              key: key,
              child: MaterialApp(
                debugShowCheckedModeBanner: false,
                theme: AppTheme.light(),
                darkTheme: AppTheme.dark(),
                themeMode: mode,
                themeAnimationDuration: Duration.zero,
                builder: (context, child) => AroThemeScope(child: child!),
                home: screen.value(),
              ),
            ),
          ));
          for (var i = 0; i < 6; i++) {
            await t.pump(const Duration(milliseconds: 200));
          }
          // Wait for images (the ARO AI icon) to finish loading, then draw them.
          await t.runAsync(() async {
            for (final e in find.byType(Image).evaluate().toList()) {
              await precacheImage((e.widget as Image).image, e);
            }
          });
          await t.pump();
          await t.runAsync(() async {
            final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
            final image = await boundary.toImage();
            final png = await image.toByteData(format: ui.ImageByteFormat.png);
            File('$_out/${screen.key}-${size.key}-${mode.name}.png').writeAsBytesSync(png!.buffer.asUint8List());
          });
          AppColors.use(AroPalette.dark);
        });
      }
    }
  }
}
