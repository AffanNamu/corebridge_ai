import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/core/network/tool_servers_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/data/repositories_impl/mcp_servers_repository.dart';
import 'package:corebridge_mobile/domain/entities/mcp_server.dart';
import 'package:corebridge_mobile/domain/entities/tool_server.dart';
import 'package:corebridge_mobile/presentation/screens/connected_tools_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/connect_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class MemoryStore implements McpServersStore {
  List<McpServer> saved = [];
  bool cleared = false;
  @override
  Future<List<McpServer>> load(String uid) async => List.of(saved);
  @override
  Future<void> clear(String uid) async => (saved = [], cleared = true);
}

final _hashA = 'a' * 64;
final _hashB = 'b' * 64;

Map<String, dynamic> _def(String name, String description, {bool suggestRead = false, String? flag}) =>
    {'name': name, 'description': description, 'reason': '', 'suggest_read': suggestRead, 'flag': flag, 'exact': true, 'params': <String>[]};

/// aro-connect as the app sees it: tool servers with their tools, kept in memory.
class FakeConnect extends ConnectClient {
  FakeConnect() : super('');
  final calls = <(String, Map<String, dynamic>)>[];
  final servers = <String, Map<String, dynamic>>{};
  final ops = <String, List<Map<String, dynamic>>>{};
  final failFor = <String>{};

  /// Web APIs: what the list says about each.
  final apis = <String, Map<String, dynamic>>{};

  static final _apiDefs = {
    'listPets': {..._def('listPets', 'List pets'), 'call': 'GET /pets'},
    'deletePet': {..._def('deletePet', 'Delete a pet'), 'call': 'DELETE /pets/{petId}'},
  };

  Map<String, dynamic> _apiImport({Set<String>? picked}) => {
        'way': 'openapi',
        'title': 'Pet Store',
        'servers': ['https://api.pets.example/v1', 'https://sandbox.pets.example/v1'],
        'auth': [
          {'id': 'petKey', 'type': 'api_key', 'in': 'header', 'name': 'X-Pet-Key'},
          {
            'id': 'petAuth',
            'type': 'oauth2',
            'oauth': {
              'scopes': [
                {'name': 'pets:read'}
              ]
            }
          },
          {'id': 'device', 'type': 'oauth2', 'unsupported': 'ARO does not support the device sign-in.'},
        ],
        'total': 2,
        'warnings': <String>[],
        'max_ops': 64,
        'redirect_uri': 'https://x.supabase.co/functions/v1/aro-connect/mcp/callback',
        'ops': [
          {
            'op': 'listPets',
            'def_hash': _hashA,
            'cls': 'read',
            'proposed': {'op': 'listPets', 'def_hash': _hashA, 'enabled': picked == null || picked.contains('listPets'), 'cls': 'read'},
            'definition': _apiDefs['listPets']
          },
          {
            'op': 'deletePet',
            'def_hash': _hashB,
            'cls': 'destructive',
            'proposed': {'op': 'deletePet', 'def_hash': _hashB, 'enabled': picked?.contains('deletePet') ?? false, 'cls': 'destructive'},
            'definition': _apiDefs['deletePet']
          },
        ],
      };

  /// Custom connectors: the stored source of each.
  final customs = <String, Map<String, dynamic>>{};

  /// Computers offering services through ARO Bridge.
  final bridgeServices = <String>{};

  static String _aroRating(Map c) => switch (c['method']) { 'GET' => 'read', 'DELETE' => 'destructive', _ => 'write' };

  Map<String, dynamic> _customImport(Map<String, dynamic> src) => {
        'way': 'custom',
        'title': src['template'] == 'homeassistant' ? 'Home Assistant' : 'Custom API',
        'servers': [src['via'] == 'bridge' ? 'bridge://${src['service']}' : src['base_url']],
        'auth': <Map>[],
        'total': (src['calls'] as List).length,
        'warnings': <String>[],
        'max_ops': 64,
        'ops': [
          for (final c in (src['calls'] as List).cast<Map>())
            {
              'op': c['name'],
              'def_hash': _hashA,
              'cls': _aroRating(c),
              'proposed': {'op': c['name'], 'def_hash': _hashA, 'enabled': true, 'cls': c['cls']},
              'definition': {..._def(c['name'] as String, c['description'] as String? ?? ''), 'call': '${c['method']} ${c['path']}'},
            }
        ],
        if (src['via'] == 'bridge')
          'bridge': {
            'service': src['service'],
            'found': bridgeServices.contains(src['service']),
            'online': bridgeServices.contains(src['service']),
            if (bridgeServices.contains(src['service'])) 'computer': 'Home server',
          },
      };

  /// Servers that want a sign-in instead of a key.
  final signInFor = <String>{};

  List<Map<String, dynamic>> _proposals() => [
        {
          'op': 'search_notes',
          'def_hash': _hashA,
          'cls': 'write',
          'proposed': {'op': 'search_notes', 'def_hash': _hashA, 'enabled': true, 'cls': 'read'},
          'definition': _def('search_notes', 'Search notes', suggestRead: true)
        },
        {
          'op': 'delete_note',
          'def_hash': _hashB,
          'cls': 'destructive',
          'proposed': {'op': 'delete_note', 'def_hash': _hashB, 'enabled': false, 'cls': 'destructive'},
          'definition': _def('delete_note', 'Delete a note', flag: 'it tells ARO to ignore your instructions')
        },
      ];

  List<Map<String, dynamic>> _store(List<dynamic> choices) => [
        for (final p in _proposals())
          () {
            final c = choices.cast<Map>().firstWhere((c) => c['op'] == p['op']);
            return {
              'op': p['op'],
              'def_hash': p['def_hash'],
              'cls': c['cls'],
              'aro_cls': p['cls'],
              'enabled': c['enabled'],
              'state': 'approved',
              'usable': c['enabled'],
              'definition': p['definition']
            };
          }(),
      ];

  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    calls.add((action, payload));
    switch (action) {
      case 'list':
        final kind = payload['kind'] ?? 'mcp';
        return {
          'connections': servers.values.where((c) => (c['kind'] ?? 'mcp') == kind).toList(),
          if (kind == 'api')
            'apis': [
              for (final e in apis.entries) {'id': e.key, ...e.value}
            ],
        };
      case 'templates':
        return {
          'templates': [
            {
              'id': 'homeassistant',
              'label': 'Home Assistant',
              'what': 'Your devices.',
              'address': 'http://homeassistant.local:8123',
              'auth': {'type': 'bearer', 'help': 'Profile, Security, Long-lived access tokens.'},
              'docs': 'https://developers.home-assistant.io/docs/api/rest/',
              'bridge_command':
                  'node aro-bridge.mjs add-http homeassistant http://homeassistant.local:8123 --key-header Authorization --key-prefix "Bearer "',
              'calls': [
                {
                  'name': 'get_state',
                  'description': 'One entity.',
                  'method': 'GET',
                  'path': '/api/states/{entity_id}',
                  'query': [],
                  'body': [],
                  'bodyAny': false,
                  'cls': 'read'
                },
                {
                  'name': 'call_service',
                  'description': 'Switch.',
                  'method': 'POST',
                  'path': '/api/services/{domain}/{service}',
                  'query': [],
                  'body': [],
                  'bodyAny': true,
                  'cls': 'write'
                },
              ],
            }
          ]
        };
      case 'api_import':
        if (customs[payload['id']] case final src?) {
          final current = {for (final o in ops[payload['id']] ?? const <Map<String, dynamic>>[]) o['op']: o['cls']};
          final calls = [
            for (final c in (src['calls'] as List).cast<Map>()) {...c, 'cls': current[c['name']] ?? c['cls']}
          ];
          return {
            ..._customImport({...src, 'calls': calls}),
            'custom': {
              'via': src['via'],
              if (src['service'] != null) 'service': src['service'],
              if (src['base_url'] != null) 'base_url': src['base_url'],
              if (src['template'] != null) 'template': src['template'],
              'calls': calls
            },
          };
        }
        if (payload['id'] != null) {
          return _apiImport(picked: {
            for (final o in ops[payload['id']] ?? const [])
              if (o['enabled'] == true) o['op'] as String
          });
        }
        final src = Map<String, dynamic>.from(payload['source'] as Map);
        if (src['kind'] == 'custom') {
          if (src['via'] == 'cloud' && !(src['base_url'] as String).startsWith('https://')) {
            throw const ConnectException(400, "ARO's cloud can't call it. Choose \"On my computer\".");
          }
          return _customImport(src);
        }
        if (src['kind'] == 'openapi' && src['url'] == null && src['text'] == null) throw const ConnectException(400, 'Give the description.');
        return _apiImport();
      case 'api_add':
        final auth = Map<String, dynamic>.from(payload['auth'] as Map? ?? const {});
        final existing = payload['id'] as String?;
        final id = existing ?? '00000000-0000-4000-8000-00000000000${servers.length + 1}';
        final oauth = auth['type'] == 'oauth2';
        final custom =
            payload['source'] is Map && (payload['source'] as Map)['kind'] == 'custom' ? Map<String, dynamic>.from(payload['source'] as Map) : null;
        if (custom != null) {
          customs[id] = custom;
          servers[id] ??= {
            'id': id,
            'kind': 'api',
            'provider': 'api',
            'login': payload['name'],
            'host': custom['via'] == 'bridge' ? custom['service'] : Uri.parse(custom['base_url'] as String).host,
            'auth': auth.isEmpty || auth['type'] == 'none' ? 'none' : 'header',
            'status': 'ok',
          };
          ops[id] = [
            for (final c in (payload['ops'] as List).cast<Map>())
              {
                'op': c['op'],
                'def_hash': c['def_hash'],
                'cls': c['cls'],
                'aro_cls': c['cls'],
                'enabled': true,
                'state': 'approved',
                'usable': true,
                'definition': _def(c['op'] as String, '')
              }
          ];
          apis[id] = {
            'way': 'custom',
            'title': 'Custom',
            'ops': ops[id]!.length,
            'via': custom['via'],
            if (custom['service'] != null) 'service': custom['service'],
          };
          return {'connection': servers[id], 'ops': ops[id], 'stale': 0};
        }
        if (existing == null) {
          servers[id] = {
            'id': id,
            'kind': 'api',
            'provider': 'api',
            'login': payload['name'],
            'host': Uri.parse(payload['base_url'] as String).host,
            'auth': oauth ? 'oauth' : (auth['type'] == 'none' ? 'none' : 'header'),
            'status': oauth ? 'needs_reauth' : 'ok',
          };
        }
        final chosen = [
          for (final c in (payload['ops'] as List).cast<Map>())
            if (c['enabled'] == true) c
        ];
        ops[id] = [
          for (final c in chosen)
            {
              'op': c['op'],
              'def_hash': c['def_hash'],
              'cls': c['cls'],
              'aro_cls': c['cls'],
              'enabled': true,
              'state': 'approved',
              'usable': true,
              'definition': _apiDefs[c['op']]
            }
        ];
        apis[id] = {'way': 'openapi', 'title': 'Pet Store', 'ops': chosen.length, 'source_url': null, 'auth': auth['type']};
        return {
          'connection': servers[id],
          'ops': ops[id],
          'stale': 0,
          if (oauth) 'signIn': {'url': 'https://auth.pets.example/authorize?state=s', 'expiresInSeconds': 900, 'signInHost': 'auth.pets.example'},
        };
      case 'api_sign_in':
        return {'url': 'https://auth.pets.example/authorize?state=again', 'expiresInSeconds': 900, 'signInHost': 'auth.pets.example'};
      case 'catalog':
        return {
          'catalog': [
            {
              'id': 'linear',
              'label': 'Linear',
              'name': 'Linear',
              'url': 'https://mcp.linear.app/mcp',
              'auth': 'oauth',
              'what': 'Issues.',
              'readScopes': ['read']
            },
            {'id': 'deepwiki', 'label': 'DeepWiki', 'name': 'DeepWiki', 'url': 'https://mcp.deepwiki.com/mcp', 'auth': 'none', 'what': 'Repos.'},
          ]
        };
      case 'mcp_sign_in':
        return {'url': 'https://auth.example/authorize?state=s', 'expiresInSeconds': 900, 'signInHost': 'auth.example'};
      case 'mcp_probe':
        if (signInFor.contains((payload['server'] as Map)['url'])) {
          throw const ConnectException(401, 'This tool server needs you to sign in.', code: 'sign_in');
        }
        return {
          'server': {'name': 'notes'},
          'protocol': '2025-11-25',
          'tools': _proposals()
        };
      case 'mcp_add':
        final server = Map<String, dynamic>.from(payload['server'] as Map);
        if (failFor.contains(server['name'])) throw const ConnectException(502, "Couldn't connect to that tool server.");
        final id = '00000000-0000-4000-8000-00000000000${servers.length + 1}';
        servers[id] = {
          'id': id,
          'login': server['name'],
          'host': Uri.parse(server['url'] as String).host,
          'auth': server['headers'] == null ? 'none' : 'header',
          'status': 'ok'
        };
        ops[id] = _store(payload['ops'] as List? ?? [for (final p in _proposals()) p['proposed']]);
        return {'connection': servers[id], 'ops': ops[id], 'stale': 0};
      case 'mcp_tools':
        final id = payload['id'] as String;
        return {'connection': servers[id], 'ops': ops[id]};
      case 'mcp_review':
        final id = payload['id'] as String;
        ops[id] = _store(payload['ops'] as List);
        return {'ops': ops[id], 'stale': 0};
      case 'disconnect':
        servers.remove(payload['id']);
        return {'ok': true};
    }
    throw UnimplementedError(action);
  }
}

/// aro-connect with the official connectors (RunPod, AWS) and the daily spending limit.
class OfficialFake extends FakeConnect {
  double? cap;
  bool awsReady = false;
  bool gmailApp = true;

  static Map<String, dynamic> _op(String op, String cls) => {
        'op': op,
        'def_hash': _hashA,
        'cls': cls,
        'proposed': {'op': op, 'def_hash': _hashA, 'enabled': true, 'cls': cls},
        'definition': {..._def(op, op), 'call': 'official'},
      };

  static Map<String, dynamic> _import(String provider) => provider == 'gmail'
      ? {
          'way': 'official',
          'title': 'Gmail',
          'servers': ['https://gmail.googleapis.com'],
          'auth': [
            {'id': 'oauth2', 'type': 'oauth2', 'description': 'Sign in with Google.'}
          ],
          'total': 2,
          'max_ops': 64,
          'official': 'gmail',
          'ops': [_op('get_profile', 'read'), _op('create_draft', 'write')],
        }
      : {
        'way': 'official',
        'title': provider == 'aws' ? 'AWS' : 'RunPod',
        'servers': [provider == 'aws' ? 'https://sts.amazonaws.com' : 'https://api.runpod.io'],
        'auth': <Map>[],
        'total': 2,
        'max_ops': 64,
        'official': provider,
        'ops': provider == 'aws'
            ? [_op('list_instances', 'read'), _op('start_instances', 'financial')]
            : [_op('get_balance', 'read'), _op('create_pod', 'financial')],
      };

  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    switch (action) {
      case 'official':
        calls.add((action, payload));
        return {
          'official': [
            {
              'id': 'runpod',
              'title': 'RunPod',
              'description': 'GPU pods.',
              'auth': 'bearer',
              'key_help': 'RunPod → Settings → API Keys.',
              'ops': [
                {'op': 'create_pod', 'summary': 'Start a GPU pod', 'cls': 'financial', 'priced': true}
              ]
            },
            {'id': 'aws', 'title': 'AWS', 'description': 'Your AWS account.', 'auth': 'aws_role', 'key_help': '', 'ops': <Map>[]},
            {
              'id': 'gmail',
              'title': 'Gmail',
              'description': 'Your Gmail account.',
              'auth': 'oauth2',
              'key_help': 'Sign in with the Google account you apply from.',
              'sign_in_host': 'accounts.google.com',
              'aro_app': gmailApp,
              'ops': <Map>[]
            },
          ]
        };
      case 'spend_get':
      case 'spend_set':
        calls.add((action, payload));
        if (action == 'spend_set') cap = (payload['daily_usd'] as num?)?.toDouble();
        return {'cap': cap, 'spent_today': 1.5, 'day': '2026-12-14', 'entries': <Map>[]};
      case 'aws_setup':
        calls.add((action, payload));
        if (!awsReady) throw const ConnectException(503, "ARO isn't set up for AWS yet: its AWS principal is missing.");
        return {
          'external_id': 'aro-0123456789abcdef0123456789abcdef',
          'principal': 'arn:aws:iam::111122223333:root',
          'trust_policy': {'Version': '2012-10-17'},
          'read_policy': {'Version': '2012-10-17'},
          'write_policy': {'Version': '2012-10-17'},
          'steps': ['Create the role.', 'Attach the read-only policy.', 'Paste its ARN.'],
        };
      case 'api_import':
        final src = payload['source'] as Map?;
        if (src?['kind'] == 'official') {
          calls.add((action, payload));
          return _import(src!['provider'] as String);
        }
      case 'api_add':
        final src = payload['source'] as Map?;
        if (src?['kind'] == 'official') {
          calls.add((action, payload));
          final provider = src!['provider'] as String;
          final id = '00000000-0000-4000-8000-00000000000${servers.length + 1}';
          servers[id] = {
            'id': id,
            'kind': 'api',
            'provider': 'api',
            'login': payload['name'],
            'host': provider == 'aws' ? 'sts.amazonaws.com' : provider == 'gmail' ? 'gmail.googleapis.com' : 'api.runpod.io',
            'auth': provider == 'aws' ? 'none' : 'header',
            'status': 'ok'
          };
          apis[id] = {'way': 'official', 'title': payload['name'], 'ops': (payload['ops'] as List).length, 'official': provider};
          ops[id] = <Map<String, dynamic>>[];
          return {
            'connection': servers[id],
            'ops': ops[id],
            'stale': 0,
            if (provider == 'gmail')
              'signIn': {'url': 'https://accounts.google.com/o/oauth2/v2/auth?state=g', 'expiresInSeconds': 900, 'signInHost': 'accounts.google.com'},
          };
        }
    }
    return super.call(action, payload);
  }
}

/// A user with deleting actions paused, and a catalogue where ARO's daily check flagged two entries.
class HoldFake extends FakeConnect {
  var held = true;

  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    switch (action) {
      case 'activity_get':
      case 'activity_resume':
        calls.add((action, payload));
        if (action == 'activity_resume') held = false;
        return {
          'holds': [
            if (held)
              {'cls': 'destructive', 'until': DateTime.now().add(const Duration(minutes: 25)).toUtc().toIso8601String(), 'calls': 6, 'minutes': 10},
          ],
        };
      case 'catalog':
        return {
          ...await super.call(action, payload),
          'checks': {
            'linear': {'state': 'changed', 'checked_at': '2026-12-14T04:23:00Z', 'detail': ''},
            'deepwiki': {'state': 'unreachable', 'checked_at': '2026-12-14T04:23:00Z', 'detail': ''},
          },
        };
    }
    return super.call(action, payload);
  }
}

final opened = <Uri>[];

Widget _app(MemoryStore store, FakeConnect connect) => ProviderScope(
      key: UniqueKey(),
      overrides: [
        mcpServersRepositoryProvider.overrideWithValue(store),
        toolServersClientProvider.overrideWithValue(ToolServersClient(connect)),
        openInBrowserProvider.overrideWithValue((uri) async {
          opened.add(uri);
          return true;
        }),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: const ConnectedToolsScreen(uid: 'u1')),
    );

void main() {
  test('McpServer: request shape, Bearer prefix, validation', () {
    const s = McpServer(id: '1', name: 'Notes', url: 'https://mcp.example/mcp', token: 'abc');
    expect(s.toRequest(), {
      'name': 'Notes',
      'url': 'https://mcp.example/mcp',
      'headers': {'Authorization': 'Bearer abc'}
    });
    expect(const McpServer(id: '1', name: 'N', url: 'https://x.example', headerName: 'X-Api-Key', token: 'k').toRequest()['headers'],
        {'X-Api-Key': 'k'});
    expect(const McpServer(id: '1', name: 'N', url: 'https://x.example').toRequest().containsKey('headers'), isFalse);
    expect(McpServer.validate('Notes', 'http://x.example'), contains('https://'));
    expect(McpServer.validate('', 'https://x.example'), contains('short name'));
    expect(McpServer.validate('Notes', 'https://x.example/mcp'), isNull);
  });

  test('ToolOp: proposals, stored tools and choices', () {
    final p = ToolOp.fromProposal({
      'op': 'search',
      'def_hash': _hashA,
      'cls': 'write',
      'proposed': {'enabled': true, 'cls': 'read'},
      'definition': _def('search', 'Find', suggestRead: true),
    });
    expect((p.cls, p.aroCls, p.enabled, p.suggestRead, p.state), ('read', 'write', true, true, 'new'));
    expect(p.copyWith(enabled: false).toChoice(), {'op': 'search', 'def_hash': _hashA, 'enabled': false, 'cls': 'read'});
    final s = ToolOp.fromStored({
      'op': 'x',
      'def_hash': _hashB,
      'cls': 'write',
      'aro_cls': 'write',
      'enabled': true,
      'state': 'changed',
      'usable': false,
      'definition': _def('x', 'X')
    });
    expect((s.needsReview, s.usable), (true, false));
    expect(opClassRule('destructive'), 'Asks every time');
  });

  testWidgets('older servers move off the device once; the copy is cleared only when all moved', (tester) async {
    final store = MemoryStore()
      ..saved = [
        const McpServer(id: '1', name: 'Notes', url: 'https://mcp.example/mcp', token: 'k'),
        const McpServer(id: '2', name: 'Old', url: 'https://old.example/mcp', enabled: false),
      ];
    final connect = FakeConnect();
    await tester.pumpWidget(_app(store, connect));
    await tester.pumpAndSettle();
    expect(store.cleared, isTrue);
    expect(find.textContaining('Moved 2 tool servers'), findsOneWidget);
    expect(find.text('Notes'), findsOneWidget);
    // The server the user had switched off keeps every tool off.
    final oldId = connect.servers.entries.firstWhere((e) => e.value['login'] == 'Old').key;
    expect(connect.ops[oldId]!.every((o) => o['enabled'] == false), isTrue);
    final notesId = connect.servers.entries.firstWhere((e) => e.value['login'] == 'Notes').key;
    expect(connect.ops[notesId]!.firstWhere((o) => o['op'] == 'search_notes')['enabled'], isTrue);

    final store2 = MemoryStore()..saved = [const McpServer(id: '3', name: 'Down', url: 'https://down.example/mcp')];
    final connect2 = FakeConnect()..failFor.add('Down');
    await tester.pumpWidget(_app(store2, connect2));
    await tester.pumpAndSettle();
    expect(store2.cleared, isFalse, reason: 'kept until it can be moved');
    expect(find.textContaining("couldn't be moved"), findsOneWidget);
  });

  testWidgets('connect a tool: check it, choose its tools, save; review and remove', (tester) async {
    tester.view.physicalSize = const Size(900, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final connect = FakeConnect();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();
    expect(find.text('No tools connected yet.'), findsOneWidget);

    await tester.tap(find.text('Connect a tool'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name'), 'Notes');
    await tester.enterText(find.widgetWithText(TextField, 'MCP server address'), 'http://mcp.example/mcp');
    await tester.tap(find.text('Check'));
    await tester.pumpAndSettle();
    expect(find.textContaining('must start with https://'), findsOneWidget);
    expect(connect.calls.where((c) => c.$1 == 'mcp_probe'), isEmpty, reason: 'nothing is sent for an invalid address');

    await tester.enterText(find.widgetWithText(TextField, 'MCP server address'), 'https://mcp.example/mcp');
    await tester.enterText(find.widgetWithText(TextField, 'Key (optional)'), 'secret-token');
    await tester.tap(find.text('Check'));
    await tester.pumpAndSettle();
    expect(find.text('Found 2 tools'), findsOneWidget);
    expect(find.text('Runs without asking'), findsOneWidget);
    expect(find.textContaining('Careful: it tells ARO to ignore'), findsOneWidget);
    expect(find.text('Not used'), findsOneWidget, reason: 'the flagged tool is proposed off');
    final probe = connect.calls.firstWhere((c) => c.$1 == 'mcp_probe').$2;
    expect((probe['server'] as Map)['headers'], {'Authorization': 'Bearer secret-token'});

    // Switch off search_notes before saving.
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('op-search_notes')), matching: find.byType(Switch)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Connect'));
    await tester.pumpAndSettle();
    final add = connect.calls.firstWhere((c) => c.$1 == 'mcp_add').$2;
    expect(add['ops'], [
      {'op': 'search_notes', 'def_hash': _hashA, 'enabled': false, 'cls': 'read'},
      {'op': 'delete_note', 'def_hash': _hashB, 'enabled': false, 'cls': 'destructive'},
    ]);
    expect(find.textContaining('mcp.example  ·  key saved'), findsOneWidget);

    // Open it, switch search_notes back on, save.
    await tester.tap(find.text('Notes'));
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('op-search_notes')), matching: find.byType(Switch)));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Save'));
    await tester.pumpAndSettle();
    final review = connect.calls.lastWhere((c) => c.$1 == 'mcp_review').$2;
    expect((review['ops'] as List).first, {'op': 'search_notes', 'def_hash': _hashA, 'enabled': true, 'cls': 'read'});

    await tester.tap(find.byTooltip('More'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Remove'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();
    expect(connect.servers, isEmpty);
    expect(find.text('No tools connected yet.'), findsOneWidget);
  });

  testWidgets('sign in: catalogue cards (read only), a typed-in server that wants a sign-in, signing in again', (tester) async {
    tester.view.physicalSize = const Size(900, 2600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    opened.clear();
    final connect = FakeConnect()
      ..signInFor.add('https://mcp.acme.example/mcp')
      ..servers['00000000-0000-4000-8000-0000000000aa'] = {
        'id': '00000000-0000-4000-8000-0000000000aa',
        'login': 'Old',
        'host': 'old.example',
        'auth': 'oauth',
        'status': 'needs_reauth',
      }
      ..ops['00000000-0000-4000-8000-0000000000aa'] = [];
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();
    expect(find.textContaining('signed in  ·  sign in again'), findsOneWidget);
    expect(find.text('Popular tools'), findsOneWidget);
    expect(find.textContaining('Sign in with your account'), findsOneWidget);
    expect(find.textContaining('No account needed'), findsOneWidget);

    // A catalogue server: read only is on by default.
    await tester.tap(find.byKey(const ValueKey('catalog-linear')));
    await tester.pumpAndSettle();
    expect(find.text('Read only'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Sign in'));
    await tester.pumpAndSettle();
    final start = connect.calls.lastWhere((c) => c.$1 == 'mcp_sign_in').$2;
    expect(start, {'catalog': 'linear', 'read_only': true});
    expect(opened.single.host, 'auth.example');
    expect(find.textContaining('Finish signing in on auth.example'), findsWidgets);

    // A server typed in that wants a sign-in: no key needed.
    await tester.tap(find.text('Connect a tool'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name'), 'Acme');
    await tester.enterText(find.widgetWithText(TextField, 'MCP server address'), 'https://mcp.acme.example/mcp');
    await tester.tap(find.text('Check'));
    await tester.pumpAndSettle();
    expect(find.text('This tool server needs you to sign in.'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Sign in'));
    await tester.pumpAndSettle();
    expect(connect.calls.lastWhere((c) => c.$1 == 'mcp_sign_in').$2, {
      'server': {'name': 'Acme', 'url': 'https://mcp.acme.example/mcp'}
    });
    expect(opened, hasLength(2));
    expect(find.text('Connected tools'), findsOneWidget, reason: 'back on the list');

    // A server whose sign-in ended: sign in again by its id.
    await tester.tap(find.text('Old'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sign in again'));
    await tester.pumpAndSettle();
    expect(connect.calls.lastWhere((c) => c.$1 == 'mcp_sign_in').$2, {'id': '00000000-0000-4000-8000-0000000000aa'});
    expect(opened, hasLength(3));
  });

  test('new tools from a sign-in show ARO\'s proposal until the user saves', () {
    final read = ToolOp.fromStored({
      'op': 'list',
      'def_hash': _hashA,
      'cls': 'write',
      'aro_cls': 'write',
      'enabled': false,
      'state': 'new',
      'usable': false,
      'definition': _def('list', 'List', suggestRead: true),
    });
    expect((read.enabled, read.cls, read.usable), (true, 'read', false));
    final flagged = ToolOp.fromStored({
      'op': 'x',
      'def_hash': _hashB,
      'cls': 'write',
      'aro_cls': 'write',
      'enabled': false,
      'state': 'new',
      'usable': false,
      'definition': _def('x', 'X', flag: 'odd'),
    });
    expect(flagged.enabled, isFalse);
    final off = ToolOp.fromStored({
      'op': 'y',
      'def_hash': _hashB,
      'cls': 'write',
      'aro_cls': 'write',
      'enabled': false,
      'state': 'approved',
      'usable': false,
      'definition': _def('y', 'Y'),
    });
    expect(off.enabled, isFalse, reason: 'a decision the user made stays');
  });

  testWidgets('a Connect card for a popular tool server signs in right there, and shows it connected when the user comes back', (tester) async {
    tester.view.physicalSize = const Size(900, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    opened.clear();
    final connect = FakeConnect();
    final item = connectItem({
      'provider': 'mcp',
      'catalog': 'linear',
      'host': 'mcp.linear.app',
      'auth': 'oauth',
      'label': 'Linear',
      'status': 'missing',
      'oneTap': false,
      'reason': 'to read your issues',
    }, DateTime(2026, 12, 14));
    await tester.pumpWidget(ProviderScope(
      overrides: [
        connectClientProvider.overrideWithValue(connect),
        toolServersClientProvider.overrideWithValue(ToolServersClient(connect)),
        openInBrowserProvider.overrideWithValue((uri) async {
          opened.add(uri);
          return true;
        }),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: ConnectCard(item: item))),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Connect Linear'), findsWidgets);
    expect(find.textContaining('Sign in to Linear in your browser'), findsOneWidget);

    await tester.tap(find.widgetWithText(FilledButton, 'Connect Linear'));
    await tester.pumpAndSettle();
    expect(find.text('Read only'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Sign in'));
    await tester.pumpAndSettle();
    expect(connect.calls.lastWhere((c) => c.$1 == 'mcp_sign_in').$2, {'catalog': 'linear', 'read_only': true});
    expect(opened.single.host, 'auth.example');

    // Signed in on the browser; back in the app the card checks again.
    connect.servers['s1'] = {
      'id': 's1',
      'provider': 'mcp',
      'kind': 'mcp',
      'login': 'Work',
      'host': 'mcp.linear.app',
      'auth': 'oauth',
      'status': 'ok'
    };
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('Linear connected as "Work"'), findsOneWidget);
  });

  testWidgets('connect a web API: read its description, pick a key and operations; change them later', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final connect = FakeConnect();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('connect-api')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('api-address')), 'http://api.pets.example/openapi.json');
    await tester.tap(find.byKey(const ValueKey('api-read')));
    await tester.pumpAndSettle();
    expect(find.textContaining('https:// address'), findsOneWidget);
    expect(connect.calls.where((c) => c.$1 == 'api_import'), isEmpty, reason: 'nothing is sent for an http address');

    await tester.enterText(find.byKey(const ValueKey('api-address')), 'https://api.pets.example/openapi.json');
    await tester.tap(find.byKey(const ValueKey('api-read')));
    await tester.pumpAndSettle();
    expect((connect.calls.lastWhere((c) => c.$1 == 'api_import').$2['source'] as Map),
        {'kind': 'openapi', 'url': 'https://api.pets.example/openapi.json'});
    expect(find.text('Pet Store  ·  OpenAPI'), findsOneWidget);
    expect(find.text('GET /pets'), findsOneWidget);
    expect(find.text('DELETE /pets/{petId}'), findsOneWidget);
    expect(find.text('Operations: 1 of 64 picked'), findsOneWidget, reason: 'reads are proposed on; deleting is not');
    expect(find.text('Key in a header (X-Pet-Key)'), findsOneWidget, reason: "the description's own sign-in is picked");
    await tester.enterText(find.byKey(const ValueKey('api-secret')), 'pet-secret');
    await tester.tap(find.byKey(const ValueKey('api-connect')));
    await tester.pumpAndSettle();

    final add = connect.calls.firstWhere((c) => c.$1 == 'api_add').$2;
    expect(add['name'], 'Pet Store');
    expect(add['base_url'], 'https://api.pets.example/v1');
    expect(add['auth'], {'type': 'api_key', 'scheme': 'petKey', 'in': 'header', 'name': 'X-Pet-Key', 'value': 'pet-secret'});
    expect(add['ops'], [
      {'op': 'listPets', 'def_hash': _hashA, 'enabled': true, 'cls': 'read'}
    ]);
    expect(find.textContaining('api.pets.example  ·  API, 1 operation  ·  key saved'), findsOneWidget);

    // Open it and switch on deleting too.
    await tester.tap(find.text('Pet Store'));
    await tester.pumpAndSettle();
    expect(find.textContaining('web API'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('change-ops')));
    await tester.pumpAndSettle();
    expect(connect.calls.last.$2, {'id': connect.servers.keys.single});
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('op-deletePet')), matching: find.byType(Switch)));
    await tester.pumpAndSettle();
    expect(find.text('Operations: 2 of 64 picked'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('api-connect')));
    await tester.pumpAndSettle();
    final change = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(change.keys.toSet(), {'id', 'ops'}, reason: 'the key and description stay as they were');
    expect((change['ops'] as List).length, 2);
    expect(find.byKey(const ValueKey('op-deletePet')), findsOneWidget);
    expect(find.text('Asks every time'), findsOneWidget);
  });

  testWidgets('a web API that signs in with OAuth through the user\'s own app; signing in again', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    opened.clear();
    final connect = FakeConnect();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('connect-api')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('api-address')), 'https://api.pets.example/openapi.json');
    await tester.tap(find.byKey(const ValueKey('api-read')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('api-auth')));
    await tester.pumpAndSettle();
    expect(find.text('Sign in with your account (OAuth) (not supported)'), findsWidgets, reason: 'the device sign-in is listed but off');
    await tester.tap(find.text('Sign in with your account (OAuth)').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('It asks for: pets:read.'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('api-own-app')));
    await tester.pumpAndSettle();
    expect(find.textContaining('aro-connect/mcp/callback'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('api-client-id')), 'my-pets-app');
    await tester.tap(find.text('Connect and sign in'));
    await tester.pumpAndSettle();

    final add = connect.calls.firstWhere((c) => c.$1 == 'api_add').$2;
    expect(add['auth'], {'type': 'oauth2', 'scheme': 'petAuth', 'client_id': 'my-pets-app'});
    expect(opened.single.host, 'auth.pets.example');
    expect(find.textContaining('ARO can use it once you come back'), findsOneWidget);
    expect(find.textContaining('sign in again'), findsOneWidget);

    await tester.tap(find.text('Pet Store'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Sign in again'));
    await tester.pumpAndSettle();
    expect(connect.calls.last.$1, 'api_sign_in');
    expect(opened.last.query, 'state=again');
  });

  testWidgets('a self-hosted tool from a template, through ARO Bridge: no key leaves the computer; the user picks classes', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final connect = FakeConnect();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('connect-custom')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('custom-template-homeassistant')));
    await tester.pumpAndSettle();
    expect(find.text('GET /api/states/{entity_id}'), findsOneWidget);
    expect(find.byKey(const ValueKey('custom-secret')), findsNothing, reason: 'through ARO Bridge the key is typed on the computer');
    expect(tester.widget<SelectableText>(find.byKey(const ValueKey('custom-bridge-command'))).data,
        'node aro-bridge.mjs add-http homeassistant http://homeassistant.local:8123 --key-header Authorization --key-prefix "Bearer "');

    // Check: no computer offers it yet.
    await tester.tap(find.byKey(const ValueKey('custom-check')));
    await tester.pumpAndSettle();
    final source = connect.calls.lastWhere((c) => c.$1 == 'api_import').$2['source'] as Map;
    expect((source['kind'], source['via'], source['service'], source['template']), ('custom', 'bridge', 'homeassistant', 'homeassistant'));
    expect(source.containsKey('base_url'), isFalse, reason: 'the local address stays on the computer');
    expect(find.textContaining('No computer offers "homeassistant" yet'), findsOneWidget);

    // A call of the user's own; it must say what it does before it can be saved.
    await tester.tap(find.byKey(const ValueKey('custom-add-call')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('call-name')), 'get_config');
    await tester.enterText(find.byKey(const ValueKey('call-path')), '/api/config');
    await tester.tap(find.byKey(const ValueKey('call-add-query')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('field-name-query-0')), 'section');
    await tester.tap(find.byKey(const ValueKey('call-done')));
    await tester.pumpAndSettle();
    expect(find.text('get_config: pick what the call does.'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('call-cls')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Changes things  ·  Asks first; you can allow it for a chat').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('call-done')));
    await tester.pumpAndSettle();
    expect(find.text('GET /api/config'), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const ValueKey('custom-connect'))).onPressed, isNull, reason: 'changed since the check');

    connect.bridgeServices.add('homeassistant');
    await tester.tap(find.byKey(const ValueKey('custom-check')));
    await tester.pumpAndSettle();
    expect(find.text('Home server offers "homeassistant".'), findsOneWidget);
    expect(find.text('ARO rates it: Only reads'), findsOneWidget, reason: "the user's pick differs from ARO's rating");
    await tester.tap(find.byKey(const ValueKey('custom-connect')));
    await tester.pumpAndSettle();

    final add = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(add['name'], 'Home Assistant');
    expect(add.containsKey('auth'), isFalse, reason: 'no key is sent for a bridge connector');
    expect(
        [for (final o in (add['ops'] as List).cast<Map>()) '${o['op']}:${o['cls']}'], ['get_state:read', 'call_service:write', 'get_config:write']);
    final calls = ((add['source'] as Map)['calls'] as List).cast<Map>();
    expect(calls.last['query'], [
      {'name': 'section', 'type': 'string', 'required': false}
    ]);
    expect(find.textContaining('homeassistant  ·  through ARO Bridge, 3 calls'), findsOneWidget);

    // Edit it: the calls come back with the classes in use.
    await tester.tap(find.text('Home Assistant'));
    await tester.pumpAndSettle();
    expect(find.textContaining('custom, through ARO Bridge'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('change-ops')));
    await tester.pumpAndSettle();
    expect(find.text('GET /api/config'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('custom-call-0')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('call-description')), 'One entity, like light.kitchen.');
    await tester.tap(find.byKey(const ValueKey('call-done')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('custom-check')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('custom-connect')));
    await tester.pumpAndSettle();
    final change = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(change['id'], connect.servers.keys.single);
    expect(change.containsKey('auth'), isFalse);
    expect((((change['source'] as Map)['calls'] as List).first as Map)['description'], 'One entity, like light.kitchen.');
  });

  testWidgets('a custom API on the internet: https only, a key with a word before it', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final connect = FakeConnect();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('connect-custom')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('custom-name')), 'Forge');
    await tester.enterText(find.byKey(const ValueKey('custom-address')), 'http://192.168.1.20:3000');
    await tester.tap(find.byKey(const ValueKey('custom-add-call')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('call-name')), 'create_issue');
    await tester.enterText(find.byKey(const ValueKey('call-path')), '/api/v1/repos/{owner}/{repo}/issues');
    await tester.tap(find.byKey(const ValueKey('call-method')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('POST').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('call-add-body')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('field-name-body-0')), 'title');
    await tester.tap(find.byKey(const ValueKey('call-cls')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Changes things  ·  Asks first; you can allow it for a chat').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('call-done')));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('custom-check')));
    await tester.pumpAndSettle();
    expect(find.textContaining('choose "On my computer"'), findsOneWidget);
    expect(connect.calls.where((c) => c.$1 == 'api_import'), isEmpty, reason: 'nothing is sent for a private http address');

    await tester.enterText(find.byKey(const ValueKey('custom-address')), 'https://git.example.com');
    await tester.tap(find.byKey(const ValueKey('custom-auth')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Key in a header').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('custom-key-name')), 'Authorization');
    await tester.enterText(find.byKey(const ValueKey('custom-prefix')), 'token');
    await tester.enterText(find.byKey(const ValueKey('custom-secret')), 'gitea-key');
    await tester.tap(find.byKey(const ValueKey('custom-check')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('custom-connect')));
    await tester.pumpAndSettle();

    final add = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(add['auth'], {'type': 'api_key', 'in': 'header', 'name': 'Authorization', 'prefix': 'token ', 'value': 'gitea-key'});
    final call = (((add['source'] as Map)['calls'] as List).single as Map);
    expect((call['method'], call['bodyAny'], call['cls']), ('POST', false, 'write'));
    expect(call['body'], [
      {'name': 'title', 'type': 'string', 'required': false}
    ]);
    expect((add['source'] as Map)['base_url'], 'https://git.example.com');
    expect(find.textContaining('git.example.com  ·  custom API, 1 call  ·  key saved'), findsOneWidget);
  });

  testWidgets('a pause after unusual activity shows with Resume; catalogue entries flagged by the daily check', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final connect = HoldFake();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('activity-hold-destructive')), findsOneWidget);
    expect(find.textContaining('Deleting actions paused until'), findsOneWidget);
    expect(find.textContaining('ARO was asked for 6 deleting actions in 10 minutes'), findsOneWidget);

    // Linear is on hold: no sign-in starts from it. DeepWiki is offered, with a note.
    expect(find.textContaining('On hold: ARO\'s daily check found that it changed where it sends sign-ins'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('catalog-linear')));
    await tester.pumpAndSettle();
    expect(connect.calls.where((c) => c.$1 == 'mcp_sign_in'), isEmpty);
    expect(find.textContaining("Didn't answer ARO's last check"), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('activity-resume-destructive')));
    await tester.pumpAndSettle();
    expect(connect.calls.where((c) => c.$1 == 'activity_resume').single.$2, {'cls': 'destructive'});
    expect(find.byKey(const ValueKey('activity-hold-destructive')), findsNothing);
  });

  testWidgets('official connectors: RunPod with a key, AWS by role, and the daily spending limit', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final connect = OfficialFake();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('official-runpod')), findsOneWidget);
    expect(find.byKey(const ValueKey('official-aws')), findsOneWidget);
    expect(find.textContaining('No limit set · \$1.50 spent through ARO today'), findsOneWidget);

    // The daily limit.
    await tester.tap(find.byKey(const ValueKey('spend-limit')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const ValueKey('spend-limit-field')), '5');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(connect.calls.lastWhere((c) => c.$1 == 'spend_set').$2, {'daily_usd': 5.0});
    expect(find.textContaining('\$1.50 of \$5.00 spent through ARO today'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('spend-limit')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Remove limit'));
    await tester.pumpAndSettle();
    expect(connect.calls.lastWhere((c) => c.$1 == 'spend_set').$2, {'daily_usd': null});

    // RunPod: a key, and its operations as ARO defines them.
    await tester.tap(find.byKey(const ValueKey('official-runpod')));
    await tester.pumpAndSettle();
    expect(connect.calls.lastWhere((c) => c.$1 == 'api_import').$2['source'], {'kind': 'official', 'provider': 'runpod'});
    expect(find.byKey(const ValueKey('op-create_pod')), findsOneWidget);
    expect(find.textContaining('shows the price on the approval card'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('official-connect')));
    await tester.pumpAndSettle();
    expect(find.text('Paste your RunPod API key.'), findsOneWidget);
    expect(connect.calls.where((c) => c.$1 == 'api_add'), isEmpty);
    await tester.enterText(find.byKey(const ValueKey('official-key')), 'rpa_secret');
    await tester.tap(find.byKey(const ValueKey('official-connect')));
    await tester.pumpAndSettle();
    final add = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(add['source'], {'kind': 'official', 'provider': 'runpod'});
    expect(add['auth'], {'type': 'bearer', 'value': 'rpa_secret'});
    expect(add.containsKey('aws'), isFalse);
    expect((add['ops'] as List).length, 2);
    expect(find.byKey(const ValueKey('official-runpod')), findsNothing, reason: 'connected, so not offered again');

    // AWS before ARO's own principal is set up: said plainly, nothing to send.
    await tester.tap(find.byKey(const ValueKey('official-aws')));
    await tester.pumpAndSettle();
    expect(find.textContaining("isn't set up for AWS yet"), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const ValueKey('official-connect'))).onPressed, isNull);
    await tester.pageBack();
    await tester.pumpAndSettle();

    // Then with it: the External ID and policies to copy, and the role's ARN.
    connect.awsReady = true;
    await tester.tap(find.byKey(const ValueKey('official-aws')));
    await tester.pumpAndSettle();
    expect(find.text('aro-0123456789abcdef0123456789abcdef'), findsOneWidget);
    expect(find.byKey(const ValueKey('aws-trust')), findsOneWidget);
    expect(find.byKey(const ValueKey('aws-read')), findsOneWidget);
    expect(find.byKey(const ValueKey('official-key')), findsNothing, reason: 'no keys for AWS');
    await tester.enterText(find.byKey(const ValueKey('aws-role-arn')), 'arn:aws:iam::123456789012:role/aro-ai');
    await tester.enterText(find.byKey(const ValueKey('aws-region')), 'eu-west-1');
    await tester.tap(find.byKey(const ValueKey('official-connect')));
    await tester.pumpAndSettle();
    final aws = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(aws['source'], {'kind': 'official', 'provider': 'aws'});
    expect(aws['aws'], {'role_arn': 'arn:aws:iam::123456789012:role/aro-ai', 'region': 'eu-west-1'});
    expect(aws.containsKey('auth'), isFalse);
    expect(find.byKey(const ValueKey('official-aws')), findsNothing);
  });

  testWidgets("Gmail: sign in with ARO's own app; the browser opens at Google", (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    opened.clear();
    final connect = OfficialFake();
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();
    expect(find.textContaining('sends only emails you approve'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('official-gmail')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('official-key')), findsNothing, reason: 'no keys: the user signs in');
    expect(find.byKey(const ValueKey('official-client-id')), findsNothing, reason: "ARO's own app by default");
    expect(find.byKey(const ValueKey('op-get_profile')), findsOneWidget);
    expect(find.byKey(const ValueKey('op-create_draft')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('official-connect')));
    await tester.pumpAndSettle();
    final add = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(add['source'], {'kind': 'official', 'provider': 'gmail'});
    expect(add['auth'], {'type': 'oauth2'});
    expect(opened.single.host, 'accounts.google.com');
    expect(find.textContaining('Finish signing in on accounts.google.com'), findsOneWidget);
  });

  testWidgets("Gmail without ARO's app: the user's own client ID is asked for", (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    opened.clear();
    final connect = OfficialFake()..gmailApp = false;
    await tester.pumpWidget(_app(MemoryStore(), connect));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('official-gmail')));
    await tester.pumpAndSettle();
    expect(find.textContaining("ARO's own Gmail sign-in isn't set up yet"), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('official-connect')));
    await tester.pumpAndSettle();
    expect(find.text("Enter your app's client ID."), findsOneWidget);
    expect(connect.calls.where((c) => c.$1 == 'api_add'), isEmpty);
    await tester.enterText(find.byKey(const ValueKey('official-client-id')), 'my-google-app');
    await tester.enterText(find.byKey(const ValueKey('official-client-secret')), 'my-secret');
    await tester.tap(find.byKey(const ValueKey('official-connect')));
    await tester.pumpAndSettle();
    final add = connect.calls.lastWhere((c) => c.$1 == 'api_add').$2;
    expect(add['auth'], {'type': 'oauth2', 'client_id': 'my-google-app', 'client_secret': 'my-secret'});
    expect(opened.single.host, 'accounts.google.com');
  });
}
