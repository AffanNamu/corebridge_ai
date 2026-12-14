import '../../data/repositories_impl/mcp_servers_repository.dart';
import '../../domain/entities/mcp_server.dart';
import '../../domain/entities/tool_server.dart';
import 'connect_client.dart';

/// The user's tool servers (MCP), through aro-connect (docs/ARO_CONNECT.md). Addresses and keys are sent once, when a
/// server is connected, and kept encrypted on ARO's server; nothing secret is kept on the device.
class ToolServersClient {
  final ConnectClient connect;
  ToolServersClient(this.connect);

  static const maxServers = 10;

  /// Tool servers and web APIs.
  Future<List<ToolServer>> list() async {
    final results = await Future.wait([
      connect.call('list', {'kind': 'mcp'}),
      connect.call('list', {'kind': 'api'})
    ]);
    final apis = {
      for (final a in results[1]['apis'] as List? ?? const []) (a as Map)['id'] as String: Map<String, dynamic>.from(a),
    };
    return [
      for (final out in results)
        for (final c in out['connections'] as List? ?? const []) ToolServer.fromMap(Map<String, dynamic>.from(c as Map), api: apis[(c)['id']]),
    ];
  }

  /// Reads an API's description (OpenAPI address or file, or a GraphQL endpoint with an optional schema file). Nothing
  /// is saved. `auth`: a token or key for GraphQL endpoints that only show their schema to signed-in callers.
  Future<ApiImport> importApi(Map<String, dynamic> source, {Map<String, dynamic>? auth}) async =>
      ApiImport.fromMap(await connect.call('api_import', {'source': source, if (auth != null) 'auth': auth}));

  /// The description again for a connected API, with its operations ticked (to change them).
  Future<ApiImport> importStoredApi(String id, {String? text}) async =>
      ApiImport.fromMap(await connect.call('api_import', {'id': id, if (text != null) 'text': text}));

  /// Connects an API (or, with `id`, changes a connected one). For OAuth, `signInUrl` is opened in the browser.
  Future<({ToolServer server, List<ToolOp> tools, int stale, String? signInUrl, String signInHost})> addApi({
    String? id,
    String? name,
    Map<String, dynamic>? source,
    String? baseUrl,
    Map<String, dynamic>? auth,
    Map<String, dynamic>? aws,
    required List<ToolOp> ops,
  }) async {
    final out = await connect.call('api_add', {
      if (id != null) 'id': id,
      if (name != null) 'name': name,
      if (source != null) 'source': source,
      if (baseUrl != null) 'base_url': baseUrl,
      if (auth != null) 'auth': auth,
      if (aws != null) 'aws': aws,
      'ops': [
        for (final o in ops)
          if (o.enabled) o.toChoice()
      ],
    });
    final signIn = out['signIn'] as Map?;
    return (
      server: ToolServer.fromMap(Map<String, dynamic>.from(out['connection'] as Map)),
      tools: _ops(out['ops']),
      stale: (out['stale'] as num?)?.toInt() ?? 0,
      signInUrl: signIn?['url'] as String?,
      signInHost: signIn?['signInHost'] as String? ?? '',
    );
  }

  /// Services with ARO's own built-in operations (RunPod, AWS).
  Future<List<OfficialConnector>> official() async => ((await connect.call('official'))['official'] as List? ?? const [])
      .map((o) => OfficialConnector.fromMap(Map<String, dynamic>.from(o as Map)))
      .toList();

  /// The role to create in AWS (External ID and policies). Fails until ARO's own AWS principal is set up.
  Future<AwsSetup> awsSetup() async => AwsSetup.fromMap(await connect.call('aws_setup'));

  /// Today's spending through ARO and the daily limit.
  Future<SpendStatus> spend() async => SpendStatus.fromMap(await connect.call('spend_get'));

  /// Kinds of action ARO paused after an unusual burst.
  Future<List<ActivityHold>> activity() async => ActivityHold.listFrom(await connect.call('activity_get'));

  /// Lifts the pause on one kind of action (or all of them).
  Future<List<ActivityHold>> resumeActivity(String? cls) async => ActivityHold.listFrom(await connect.call('activity_resume', {'cls': cls}));

  /// Sets the daily limit for calls that cost money (null removes it).
  Future<SpendStatus> setSpendLimit(double? dailyUsd) async => SpendStatus.fromMap(await connect.call('spend_set', {'daily_usd': dailyUsd}));

  /// Ready-made calls for common self-hosted tools, each with the ARO Bridge command that adds it on a computer.
  Future<List<ConnectorTemplate>> templates() async => ((await connect.call('templates'))['templates'] as List? ?? const [])
      .map((t) => ConnectorTemplate.fromMap(Map<String, dynamic>.from(t as Map)))
      .toList();

  /// Signs in again to an API that uses OAuth.
  Future<({String url, String signInHost})> apiSignIn(String id) async {
    final out = await connect.call('api_sign_in', {'id': id});
    return (url: out['url'] as String, signInHost: out['signInHost'] as String? ?? '');
  }

  /// Connects to a server and lists its tools with ARO's proposals. Nothing is saved.
  Future<({String serverName, String protocol, List<ToolOp> tools})> probe(McpServer server) async {
    final out = await connect.call('mcp_probe', {'server': server.toRequest()});
    final info = Map<String, dynamic>.from(out['server'] as Map? ?? {});
    return (
      serverName: (info['name'] as String?)?.isNotEmpty == true ? info['name'] as String : server.name,
      protocol: out['protocol'] as String? ?? '',
      tools: (out['tools'] as List? ?? const []).map((t) => ToolOp.fromProposal(Map<String, dynamic>.from(t as Map))).toList(),
    );
  }

  /// Saves a server with the user's choices (without them: ARO's proposals).
  Future<({ToolServer server, List<ToolOp> tools, int stale})> add(McpServer server, {List<ToolOp>? tools}) async {
    final out = await connect.call('mcp_add', {'server': server.toRequest(), if (tools != null) 'ops': tools.map((t) => t.toChoice()).toList()});
    return (
      server: ToolServer.fromMap(Map<String, dynamic>.from(out['connection'] as Map)),
      tools: _ops(out['ops']),
      stale: (out['stale'] as num?)?.toInt() ?? 0
    );
  }

  /// Reads a server's tools again; new and changed ones wait for review.
  Future<({ToolServer server, List<ToolOp> tools, String? error})> tools(String id) async {
    final out = await connect.call('mcp_tools', {'id': id});
    return (server: ToolServer.fromMap(Map<String, dynamic>.from(out['connection'] as Map)), tools: _ops(out['ops']), error: out['error'] as String?);
  }

  Future<({List<ToolOp> tools, int stale})> review(String id, List<ToolOp> tools) async {
    final out = await connect.call('mcp_review', {'id': id, 'ops': tools.map((t) => t.toChoice()).toList()});
    return (tools: _ops(out['ops']), stale: (out['stale'] as num?)?.toInt() ?? 0);
  }

  Future<void> remove(String id) async => connect.call('disconnect', {'id': id});

  /// Tool servers whose addresses ARO has checked, with ARO's latest daily check of each.
  Future<List<CatalogEntry>> catalog() async {
    final out = await connect.call('catalog');
    final checks = Map<String, dynamic>.from(out['checks'] as Map? ?? const {});
    return (out['catalog'] as List? ?? const []).map((e) {
      final m = Map<String, dynamic>.from(e as Map);
      final c = checks[m['id']];
      return CatalogEntry.fromMap(m, c is Map ? Map<String, dynamic>.from(c) : null);
    }).toList();
  }

  /// Starts signing in to a tool server (one from the catalogue, one typed in, or a stored one again): open `url` in a
  /// browser. The server is saved when the browser comes back to ARO; its tools then wait for review.
  Future<({String url, String signInHost})> signIn({McpServer? server, String? catalog, String? id, bool readOnly = false}) async {
    final out = await connect.call('mcp_sign_in', {
      if (server != null) 'server': {'name': server.name, 'url': server.url},
      if (catalog != null) 'catalog': catalog,
      if (id != null) 'id': id,
      if (readOnly) 'read_only': true,
    });
    return (url: out['url'] as String, signInHost: out['signInHost'] as String? ?? '');
  }

  static List<ToolOp> _ops(dynamic raw) => (raw as List? ?? const []).map((o) => ToolOp.fromStored(Map<String, dynamic>.from(o as Map))).toList();
}

/// Moves tool servers that older app versions kept in the user's Firestore record (with their keys) to ARO's server,
/// once. The Firestore copy is deleted only when every server has moved; a server that can't be reached stays there
/// and is tried again next time.
Future<({int moved, List<String> failed})> moveToolServersToAro(McpServersStore store, ToolServersClient client, String uid) async {
  final saved = await store.load(uid);
  if (saved.isEmpty) return (moved: 0, failed: const <String>[]);
  var moved = 0;
  final failed = <String>[];
  for (final s in saved) {
    try {
      final out = await client.add(s);
      // A server the user had switched off keeps all its tools off.
      if (!s.enabled) await client.review(out.server.id, [for (final t in out.tools) t.copyWith(enabled: false)]);
      moved++;
    } catch (e) {
      failed.add('${s.name}: $e');
    }
  }
  if (failed.isEmpty) await store.clear(uid);
  return (moved: moved, failed: failed);
}

final _movedFor = <String>{};

/// [moveToolServersToAro] at most once per app run (before ARO Code or Workspace starts). The Connected tools page
/// tries again for servers that couldn't be moved.
Future<void> moveToolServersOnce(McpServersStore store, ToolServersClient client, String uid) async {
  if (!_movedFor.add(uid)) return;
  try {
    await moveToolServersToAro(store, client, uid);
  } catch (_) {
    // Tried again on the Connected tools page.
  }
}
