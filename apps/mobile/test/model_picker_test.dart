// Choosing a model: the list the key can use, OpenRouter's free models marked "Free" with a "Free only" filter,
// search, "Type a model id", and the chat's "no credit" message that leads straight to the free models.
// With ARO_SHOTS set, it saves screenshots in both themes.

import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/constants/free_models.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_message_bubble.dart';
import 'package:corebridge_mobile/presentation/widgets/model_picker_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

final _shots = Platform.environment['ARO_SHOTS'];

Future<void> _font(String family, List<String> files) async {
  var d = File(Platform.resolvedExecutable).parent;
  while (!File('${d.path}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').existsSync() && d.parent.path != d.path) {
    d = d.parent;
  }
  final loader = FontLoader(family);
  for (final f in files) {
    final bytes = File('${d.path}/bin/cache/artifacts/material_fonts/$f').readAsBytesSync();
    loader.addFont(Future.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}

Future<void> _shot(WidgetTester t, GlobalKey key, String name) async {
  if (_shots == null) return;
  await t.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    File('$_shots/$name.png').writeAsBytesSync(png!.buffer.asUint8List());
  });
}

const _models = [
  'meta/muse-ember-1.1:free',
  'prime-intellect/intellect-4:free',
  'recursive/flint-v1.1:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'openrouter/auto',
  'anthropic/claude-opus-5.5',
  'openai/gpt-5.5',
  'google/gemini-3.5-pro',
];

const _feloModels = [
  'claude-sonnet-5',
  'gpt-6-mini',
  'stealth/glyph-cluster',
  'toolcall-fast:free',
  'raven-1:free',
];

const _hostDown = '"nvidia/nemotron-3.5-super:free" isn\'t answering on OpenRouter right now: Nvidia, which runs it for OpenRouter,'
    ' reported a problem (DEGRADED function cannot be invoked). Try again in a minute, or choose another model in Settings,'
    ' AI Providers, OpenRouter.';
const _hostDownPaid = '"claude-sonnet-5" isn\'t answering on Felo API right now: Felo API reported a problem (Service temporarily'
    ' unavailable). Try again in a minute, or choose another model in Settings, AI Providers, Felo API.';
const _feloNoCredit = 'Your Felo API account doesn\'t have enough credit for "claude-sonnet-5".'
    ' Choose a free model (marked Free) in Settings, AI Providers, Felo API, or add credit at Billing in the Felo API console.';

const _noCredit = 'Your OpenRouter account doesn\'t have enough credit for "openrouter/auto" (it can pay for about 1000 tokens).'
    ' Choose a free model (marked Free) in Settings, AI Providers, OpenRouter,'
    ' or add credit at openrouter.ai/settings/credits.';

Widget _app(GlobalKey key, ThemeMode mode, Widget home) => RepaintBoundary(
      key: key,
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: AppTheme.light(),
        darkTheme: AppTheme.dark(),
        themeMode: mode,
        builder: (context, child) => AroThemeScope(child: child!),
        home: home,
      ),
    );

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(390 * 3, 844 * 3);
  t.view.devicePixelRatio = 3;
  addTearDown(t.view.reset);
}

/// A page with a button that opens the sheet and shows what it returned.
class _Opener extends StatefulWidget {
  final bool freeOnly;
  final String providerName;
  final String current;
  final Future<List<String>> Function() load;
  const _Opener({required this.load, this.freeOnly = false, this.providerName = 'OpenRouter', this.current = 'openrouter/auto'});
  @override
  State<_Opener> createState() => _OpenerState();
}

class _OpenerState extends State<_Opener> {
  String result = 'none';
  @override
  Widget build(BuildContext context) => Scaffold(
        body: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            FilledButton(
              key: const Key('open'),
              onPressed: () async {
                final pick = await ModelPickerSheet.show(context,
                    providerName: widget.providerName, current: widget.current, load: widget.load, freeOnly: widget.freeOnly);
                setState(() => result = pick == null ? 'none' : (pick.typeOwn ? 'type' : pick.model!));
              },
              child: const Text('Open'),
            ),
            Text('picked: $result'),
          ]),
        ),
      );
}

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    await _font('Inter', roboto);
    await _font('Roboto', roboto);
    await _font('FlutterTest', roboto);
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    Directory(_shots!).createSync(recursive: true);
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    final theme = mode == ThemeMode.dark ? 'dark' : 'light';

    testWidgets('OpenRouter models: free ones marked, "Free only", search, pick ($theme)', (t) async {
      _phone(t);
      final key = GlobalKey();
      await t.pumpWidget(_app(key, mode, _Opener(load: () async => _models)));
      await t.tap(find.byKey(const Key('open')));
      await t.pumpAndSettle();

      expect(find.text('OpenRouter model'), findsOneWidget);
      expect(find.text('Free'), findsNWidgets(4));
      expect(find.byIcon(Icons.check_rounded), findsOneWidget, reason: 'the current model is ticked');
      await _shot(t, key, 'model-picker-$theme');

      await t.tap(find.byKey(const Key('model-free-only')));
      await t.pumpAndSettle();
      expect(find.text('anthropic/claude-opus-5.5'), findsNothing);
      expect(find.text('nvidia/nemotron-3.5-super-vl:free'), findsOneWidget);
      await _shot(t, key, 'model-picker-free-$theme');

      await t.enterText(find.byKey(const Key('model-search')), 'flint');
      await t.pumpAndSettle();
      expect(find.byType(ListTile), findsOneWidget);
      await t.tap(find.text('recursive/flint-v1.1:free'));
      await t.pumpAndSettle();
      expect(find.text('picked: recursive/flint-v1.1:free'), findsOneWidget);
    });
  }

  testWidgets('started from the "no credit" message: free models only; "Type a model id"; a list that fails', (t) async {
    _phone(t);
    final key = GlobalKey();
    await t.pumpWidget(_app(key, ThemeMode.dark, _Opener(load: () async => _models, freeOnly: true)));
    await t.tap(find.byKey(const Key('open')));
    await t.pumpAndSettle();
    expect(find.text('openai/gpt-5.5'), findsNothing);
    expect(find.text('meta/muse-ember-1.1:free'), findsOneWidget);
    await t.tap(find.byKey(const Key('model-type-own')));
    await t.pumpAndSettle();
    expect(find.text('picked: type'), findsOneWidget);

    // A provider with no free models shows no filter; a failed list can be tried again.
    var calls = 0;
    await t.pumpWidget(_app(key, ThemeMode.dark, _Opener(load: () async {
      if (calls++ == 0) throw Exception('OpenRouter is unreachable');
      return ['gpt-5.5', 'gpt-5.5-mini'];
    })));
    await t.tap(find.byKey(const Key('open')));
    await t.pumpAndSettle();
    expect(find.textContaining("Couldn't load the models: OpenRouter is unreachable"), findsOneWidget);
    await t.tap(find.text('Try again'));
    await t.pumpAndSettle();
    expect(find.text('gpt-5.5-mini'), findsOneWidget);
    expect(find.byKey(const Key('model-free-only')), findsNothing);
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    final theme = mode == ThemeMode.dark ? 'dark' : 'light';
    testWidgets('chat: the "no credit" message has a "Choose a free model" button ($theme)', (t) async {
      await _noCreditButton(t, mode, _noCredit, 'no-credit-$theme', '/api-providers?pick=openrouter&free=1');
    });
  }

  testWidgets('chat: Felo\'s "no credit" message opens Felo\'s free models', (t) async {
    await _noCreditButton(t, ThemeMode.dark, _feloNoCredit, 'no-credit-felo-dark', '/api-providers?pick=felo&free=1');
  });

  testWidgets('chat: a free model whose host is down opens that provider\'s free models', (t) async {
    await _noCreditButton(t, ThemeMode.dark, _hostDown, 'host-down-openrouter-dark', '/api-providers?pick=openrouter&free=1', button: 'choose-another-model');
    expect(find.byKey(const Key('choose-free-model')), findsNothing);
  });

  testWidgets('chat: a paid model whose host is down opens all of that provider\'s models', (t) async {
    await _noCreditButton(t, ThemeMode.light, _hostDownPaid, 'host-down-felo-light', '/api-providers?pick=felo', button: 'choose-another-model');
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    final theme = mode == ThemeMode.dark ? 'dark' : 'light';
    testWidgets('Felo models: free ones marked by id, a zero-price one named by the server ($theme)', (t) async {
      _phone(t);
      freeModelIds
        ..clear()
        ..add('stealth/glyph-cluster');
      addTearDown(freeModelIds.clear);
      final key = GlobalKey();
      await t.pumpWidget(_app(key, mode, _Opener(providerName: 'Felo API', current: 'claude-sonnet-5', load: () async => _feloModels)));
      await t.tap(find.byKey(const Key('open')));
      await t.pumpAndSettle();
      expect(find.text('Felo API model'), findsOneWidget);
      expect(find.text('Free'), findsNWidgets(3));
      await _shot(t, key, 'model-picker-felo-$theme');
      await t.tap(find.byKey(const Key('model-free-only')));
      await t.pumpAndSettle();
      expect(find.text('claude-sonnet-5'), findsNothing);
      expect(find.text('stealth/glyph-cluster'), findsOneWidget);
      expect(find.text('raven-1:free'), findsOneWidget);
      await _shot(t, key, 'model-picker-felo-free-$theme');
    });
  }

  test('free marks and the provider a "no credit" message names', () {
    expect(isFreeModel('raven-1:free'), isTrue);
    expect(isFreeModel('nvidia/nemotron-3.5-lightning-free'), isTrue);
    expect(isFreeModel('x/freedom-7b'), isFalse);
    expect(isFreeModel('recursive/flint-v1.1'), isFalse);
    freeModelIds.add('recursive/flint-v1.1');
    addTearDown(freeModelIds.clear);
    expect(isFreeModel('recursive/flint-v1.1'), isTrue);
    expect(providerInNoCreditMessage(_feloNoCredit), 'felo');
    expect(providerInNoCreditMessage(_noCredit), 'openrouter');
    expect(providerInNoCreditMessage('Your Vercel AI Gateway account doesn\'t have enough credit for "x". Choose a free model (marked Free) in Settings, AI Providers, Vercel AI Gateway, or add credit to your Vercel AI Gateway account.'), 'vercel');
    expect(providerInNoCreditMessage('Choose a free model'), 'openrouter');
    expect(providerInNoCreditMessage(_hostDownPaid), 'felo');
    expect(modelInMessage(_hostDown), 'nvidia/nemotron-3.5-super:free');
    expect(modelInMessage('No quotes here'), isNull);
  });

  testWidgets('other errors have no free-model button', (t) async {
    await t.pumpWidget(ProviderScope(
      child: MaterialApp(
        home: Scaffold(
          body: ChatMessageBubble(
            isError: true,
            message: MessageEntity(id: 'e', conversationId: 'c', role: MessageRole.assistant, content: 'openai API error (500): oops', createdAt: DateTime(2026)),
          ),
        ),
      ),
    ));
    expect(find.byKey(const Key('choose-free-model')), findsNothing);
  });
}

Future<void> _noCreditButton(WidgetTester t, ThemeMode mode, String message, String shot, String wantRoute, {String button = 'choose-free-model'}) async {
  _phone(t);
  final key = GlobalKey();
  String? went;
  final router = GoRouter(routes: [
    GoRoute(
      path: '/',
      builder: (_, __) => Scaffold(
        body: SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(12),
            child: Column(children: [
              ChatMessageBubble(
                message: MessageEntity(id: 'u', conversationId: 'c', role: MessageRole.user, content: 'hi', createdAt: DateTime(2026)),
              ),
              ChatMessageBubble(
                isError: true,
                message: MessageEntity(id: 'e', conversationId: 'c', role: MessageRole.assistant, content: message, createdAt: DateTime(2026)),
              ),
            ]),
          ),
        ),
      ),
    ),
    GoRoute(path: '/api-providers', builder: (_, s) {
      went = s.uri.toString();
      return const Scaffold(body: Text('providers'));
    }),
  ]);
  await t.pumpWidget(ProviderScope(
    child: RepaintBoundary(
      key: key,
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: AppTheme.light(),
        darkTheme: AppTheme.dark(),
        themeMode: mode,
        builder: (context, child) => AroThemeScope(child: child!),
        routerConfig: router,
      ),
    ),
  ));
  await t.pumpAndSettle();
  expect(find.byKey(Key(button)), findsOneWidget);
  await _shot(t, key, shot);
  await t.tap(find.byKey(Key(button)));
  await t.pumpAndSettle();
  expect(went, wantRoute);
}
