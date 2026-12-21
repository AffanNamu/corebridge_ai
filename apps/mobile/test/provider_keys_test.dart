// Your own AI provider keys on the server (platform stage 3): the entity, the one-time move off Firestore, and the
// API Providers screen saving, showing and removing keys without ever holding them. With ARO_SHOTS set, it also
// saves screenshots in both themes.
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/aro_keys_client.dart';
import 'package:corebridge_mobile/core/providers/selected_model_provider.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/domain/entities/user_api_keys.dart';
import 'package:corebridge_mobile/domain/repositories/user_settings_repository.dart';
import 'package:corebridge_mobile/presentation/screens/api_providers_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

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

class _Firebase implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  dynamic noSuchMethod(Invocation i) => null;
}

class _Settings implements UserSettingsRepository {
  UserApiKeys keys;
  final saves = <UserApiKeys>[];
  _Settings(this.keys);
  @override
  Future<UserApiKeys> getApiKeys(String uid) async => keys;
  @override
  Future<void> saveApiKeys(String uid, UserApiKeys apiKeys) async {
    keys = apiKeys;
    saves.add(apiKeys);
  }

  @override
  dynamic noSuchMethod(Invocation i) => Completer<Never>().future;
}

class _Keys extends AroKeysClient {
  final moves = <Map<String, String>>[];
  final saved = <String, String>{};
  final regions = <String, String?>{};
  final removed = <String>[];
  _Keys() : super('http://test');

  @override
  Future<List<String>> moveProviderKeys(Map<String, String> keys) async {
    moves.add(keys);
    return keys.keys.toList();
  }

  @override
  Future<SavedProviderKey> saveProviderKey(String provider, String key, {String? region}) async {
    if (key.startsWith('bad')) throw const HttpException("Anthropic didn't accept this key. Check that you copied all of it.");
    saved[provider] = key;
    regions[provider] = region;
    final hint = key.substring(key.length - 4);
    if (provider == 'openrouter') {
      return SavedProviderKey(provider: provider, hint: hint, models: const ['openrouter/auto', 'anthropic/claude-opus-5.5'], visionModels: const ['anthropic/claude-opus-5.5']);
    }
    if (provider == 'bedrock') return SavedProviderKey(provider: provider, hint: hint, models: const ['openai.gpt-oss-120b']);
    return SavedProviderKey(provider: provider, hint: hint, models: const ['claude-opus-test', 'claude-haiku-test']);
  }

  @override
  Future<bool> removeProviderKey(String provider) async {
    removed.add(provider);
    return true;
  }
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

  group('UserApiKeys with keys on the server', () {
    test('a server key counts as connected and is never a key the app sends', () {
      const k = UserApiKeys(openai: 'sk-local-key', serverKeys: {'claude': 'abcd', 'gemini': ''});
      expect(k.hasKeyFor('openai'), isTrue);
      expect(k.hasKeyFor('claude'), isTrue);
      expect(k.forProvider('claude'), isNull, reason: 'the app has no copy to send');
      expect(k.hasKeyFor('gemini'), isFalse, reason: "'' means removed");
      expect(k.serverHint('claude'), 'abcd');

      final moved = k.withServerKey('openai', '-key');
      expect(moved.forProvider('openai'), '');
      expect(moved.serverHint('openai'), '-key');
      expect(moved.serverHint('claude'), 'abcd');

      final back = UserApiKeys.fromMap(moved.toMap());
      expect(back.serverKeys, {'claude': 'abcd', 'gemini': '', 'openai': '-key'});
      expect(back.hasKeyFor('openai'), isTrue);
      expect(UserApiKeys.fromMap({'serverKeys': {'qwen': 7}}).serverHint('qwen'), '', reason: 'bad data is ignored');
    });

    test('the one-time move sends local keys, then clears them from Firestore', () async {
      final client = _Keys();
      UserApiKeys? stored;
      const keys = UserApiKeys(claude: 'sk-ant-old-1234', qwen: '  ', defaultProvider: 'claude', github: 'ghp_x');
      final out = await moveProviderKeysToServer(client: client, save: (k) async => stored = k, keys: keys);
      expect(client.moves, [{'claude': 'sk-ant-old-1234'}]);
      expect(stored, isNotNull);
      expect(out.forProvider('claude'), '');
      expect(out.serverHint('claude'), '1234');
      expect(out.defaultProvider, 'claude');
      expect(out.github, 'ghp_x', reason: 'only AI provider keys move');
      expect(out.toMap().values.whereType<String>().any((v) => v.contains('sk-ant')), isFalse);

      // Nothing left to move: no call, no write.
      stored = null;
      await moveProviderKeysToServer(client: client, save: (k) async => stored = k, keys: out);
      expect(client.moves, hasLength(1));
      expect(stored, isNull);
    });

    test('the server describes a key without the key', () {
      final s = SavedProviderKey.fromMap({
        'provider': 'qwen', 'hint': 'WXYZ', 'profile': {'models': ['qwen-max'], 'visionModels': ['qwen-vl-max'], 'checked': true},
      });
      expect([s.provider, s.hint, s.models, s.visionModels], ['qwen', 'WXYZ', ['qwen-max'], ['qwen-vl-max']]);
      expect(SavedProviderKey.fromMap({'provider': 'openai'}).models, isEmpty);
    });
  });

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('API Providers: old key moves, new key saved on the server, removed (${mode.name})', (t) async {
      t.view.physicalSize = const Size(390 * 3, 844 * 3);
      t.view.devicePixelRatio = 3;
      addTearDown(t.view.reset);
      final settings = _Settings(const UserApiKeys(openai: 'sk-proj-old-9f3c', defaultProvider: 'openai'));
      final client = _Keys();
      final key = GlobalKey();
      await t.pumpWidget(ProviderScope(
        overrides: [
          firebaseServiceProvider.overrideWithValue(_Firebase()),
          userSettingsRepositoryProvider.overrideWithValue(settings),
          aroKeysClientProvider.overrideWithValue(client),
        ],
        child: RepaintBoundary(
          key: key,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            darkTheme: AppTheme.dark(),
            themeMode: mode,
            builder: (context, child) => AroThemeScope(child: child!),
            home: const ApiProvidersScreen(),
          ),
        ),
      ));
      await t.pumpAndSettle();
      Future<void> shot(String name) async {
        if (_shots == null) return;
        await t.runAsync(() async {
          final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final image = await boundary.toImage(pixelRatio: 2);
          final png = await image.toByteData(format: ui.ImageByteFormat.png);
          File('$_shots/keys-${mode.name}-$name.png').writeAsBytesSync(png!.buffer.asUint8List());
        });
      }

      // The Firestore key moved to the server and left Firestore.
      expect(client.moves, [{'openai': 'sk-proj-old-9f3c'}]);
      expect(settings.keys.forProvider('openai'), '');
      expect(find.textContaining('Key •••• 9f3c'), findsOneWidget);
      await t.scrollUntilVisible(find.textContaining('kept encrypted on ARO'), 200);
      expect(find.textContaining('kept encrypted on ARO'), findsOneWidget);
      await t.scrollUntilVisible(find.text('Anthropic (Claude)'), -400);

      // A key the provider refuses is not saved, and the reason is shown.
      // Claude's Connect button (more providers are listed below it now).
      final connect = find.descendant(
        of: find.ancestor(of: find.text('Anthropic (Claude)'), matching: find.byType(Row)).first,
        matching: find.widgetWithText(TextButton, 'Connect'),
      );
      await t.ensureVisible(connect);
      await t.pumpAndSettle();
      await t.tap(connect);
      await t.pumpAndSettle();
      expect(find.textContaining('kept sealed on ARO'), findsOneWidget);
      await t.enterText(find.byType(TextField), 'bad-key-0000000000');
      await t.tap(find.widgetWithText(FilledButton, 'Save'));
      await t.pumpAndSettle();
      expect(find.textContaining("didn't accept this key"), findsOneWidget);
      expect(client.saved, isEmpty);
      await t.pumpAndSettle(const Duration(seconds: 5));

      // A good key: saved on the server, model from the check, nothing kept in the app.
      await t.ensureVisible(connect);
      await t.pumpAndSettle();
      await t.tap(connect);
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), 'sk-ant-new-key-abcd');
      await t.tap(find.widgetWithText(FilledButton, 'Save'));
      await t.pumpAndSettle();
      expect(client.saved, {'claude': 'sk-ant-new-key-abcd'});
      expect(settings.keys.forProvider('claude'), '');
      expect(settings.keys.serverHint('claude'), 'abcd');
      expect(settings.keys.modelFor('claude'), 'claude-opus-test');
      expect(find.text('Key saved. Using claude-opus-test.'), findsOneWidget);
      await t.pumpAndSettle(const Duration(seconds: 5));
      await t.scrollUntilVisible(find.textContaining('Key •••• abcd'), -200);
      await t.pumpAndSettle();
      expect(find.text('Key •••• abcd'), findsOneWidget);
      expect(find.text('Model: claude-opus-test'), findsOneWidget);
      await shot('saved');

      // Replace shows only the last four characters, never the key.
      // Connected providers are listed Claude first, then OpenAI.
      await t.ensureVisible(find.byIcon(Icons.more_vert_rounded).first);
      await t.pumpAndSettle();
      await t.tap(find.byIcon(Icons.more_vert_rounded).first);
      await t.pumpAndSettle();
      await t.tap(find.text('Replace key'));
      await t.pumpAndSettle();
      expect(find.text('The saved key ends in abcd.'), findsOneWidget);
      expect(t.widget<TextField>(find.byType(TextField)).controller!.text, '');
      await shot('replace');
      await t.tap(find.text('Cancel'));
      await t.pumpAndSettle();

      // Remove deletes it on the server.
      await t.ensureVisible(find.byIcon(Icons.more_vert_rounded).last);
      await t.pumpAndSettle();
      await t.tap(find.byIcon(Icons.more_vert_rounded).last);
      await t.pumpAndSettle();
      await t.tap(find.text('Remove key'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(TextButton, 'Remove'));
      await t.pumpAndSettle();
      expect(client.removed, ['openai']);
      expect(settings.keys.hasKeyFor('openai'), isFalse);
      expect(settings.keys.defaultProvider, '');
      expect(find.textContaining('Key •••• 9f3c'), findsNothing);
    });
  }

  testWidgets('API Providers: one key, many models (OpenRouter, Amazon Bedrock with its region)', (t) async {
    t.view.physicalSize = const Size(390 * 3, 844 * 3);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    final settings = _Settings(const UserApiKeys());
    final client = _Keys();
    final key = GlobalKey();
    final container = ProviderContainer(overrides: [
      firebaseServiceProvider.overrideWithValue(_Firebase()),
      userSettingsRepositoryProvider.overrideWithValue(settings),
      aroKeysClientProvider.overrideWithValue(client),
    ]);
    addTearDown(container.dispose);
    await t.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          themeMode: ThemeMode.dark,
          builder: (context, child) => AroThemeScope(child: child!),
          home: const ApiProvidersScreen(),
        ),
      ),
    ));
    await t.pumpAndSettle();
    Future<void> shot(String name) async {
      if (_shots == null) return;
      await t.runAsync(() async {
        final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage(pixelRatio: 2);
        final png = await image.toByteData(format: ui.ImageByteFormat.png);
        File('$_shots/keys-hub-$name.png').writeAsBytesSync(png!.buffer.asUint8List());
      });
    }

    await t.scrollUntilVisible(find.text('One key, many models'), 300);
    await t.pumpAndSettle();
    expect(find.text('OpenRouter'), findsOneWidget);
    expect(find.text('Amazon Bedrock'), findsOneWidget);
    await shot('list');
    expect(container.read(selectedModelProvider).provider, 'aro');
    expect(pickerModels(const {}, availableModels.first).any((m) => m.provider == 'openrouter'), isFalse, reason: 'not in the picker before a key');

    // OpenRouter: the blurb and a link to get a key; the detected model and picture model are kept.
    final orTile = find.ancestor(of: find.text('OpenRouter'), matching: find.byType(Row)).first;
    await t.tap(find.descendant(of: orTile, matching: find.widgetWithText(TextButton, 'Connect')));
    await t.pumpAndSettle();
    expect(find.text('Get a key from OpenRouter'), findsOneWidget);
    expect(find.text('AWS region of the key'), findsNothing);
    await shot('openrouter-dialog');
    await t.enterText(find.byType(TextField), 'sk-or-v1-test-key-or42');
    await t.tap(find.widgetWithText(FilledButton, 'Save'));
    await t.pumpAndSettle();
    expect(client.saved['openrouter'], 'sk-or-v1-test-key-or42');
    expect(client.regions['openrouter'], isNull);
    expect(settings.keys.serverHint('openrouter'), 'or42');
    expect(settings.keys.modelFor('openrouter'), 'openrouter/auto');
    // A picture keeps the user's own model; the server has another model read it when this one can't see.
    expect(settings.keys.modelFor('openrouter', hasImages: true), 'openrouter/auto');
    expect(settings.keys.models['openrouter.vision'], 'anthropic/claude-opus-5.5');
    expect(settings.keys.defaultProvider, 'openrouter', reason: 'the first key becomes the default');
    expect(container.read(connectedProvidersProvider), {'openrouter'});
    expect(pickerModels(container.read(connectedProvidersProvider), availableModels.first).where((m) => m.provider == 'openrouter').length, 1);
    await t.pumpAndSettle(const Duration(seconds: 5));

    // Amazon Bedrock asks for the key's region too.
    await t.scrollUntilVisible(find.text('Amazon Bedrock'), 300);
    await t.pumpAndSettle();
    final brTile = find.ancestor(of: find.text('Amazon Bedrock'), matching: find.byType(Row)).first;
    await t.tap(find.descendant(of: brTile, matching: find.widgetWithText(TextButton, 'Connect')));
    await t.pumpAndSettle();
    expect(find.text('AWS region of the key'), findsOneWidget);
    await t.tap(find.text('us-east-1'));
    await t.pumpAndSettle();
    await t.tap(find.text('eu-west-1').last);
    await t.pumpAndSettle();
    await shot('bedrock-dialog');
    await t.enterText(find.byType(TextField), 'ABSKtestbedrockkey-br77');
    await t.tap(find.widgetWithText(FilledButton, 'Save'));
    await t.pumpAndSettle();
    expect(client.regions['bedrock'], 'eu-west-1');
    expect(settings.keys.modelFor('bedrock'), 'openai.gpt-oss-120b');
    expect(container.read(connectedProvidersProvider), {'openrouter', 'bedrock'});
    await t.pumpAndSettle(const Duration(seconds: 5));
    await t.scrollUntilVisible(find.text('Connected Providers'), -600);
    await t.pumpAndSettle();
    await shot('connected');
    expect(find.text('Key •••• or42'), findsOneWidget);
    expect(find.text('Key •••• br77'), findsOneWidget);

    // Removing clears its models too.
    await t.tap(find.byIcon(Icons.more_vert_rounded).first);
    await t.pumpAndSettle();
    await t.tap(find.text('Remove key'));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(TextButton, 'Remove'));
    await t.pumpAndSettle();
    expect(client.removed, ['openrouter']);
    expect(settings.keys.models['openrouter'], '');
    expect(container.read(connectedProvidersProvider), {'bedrock'});
  });
}
