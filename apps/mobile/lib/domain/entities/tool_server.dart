import 'dart:convert';

import 'custom_connector.dart';

export 'custom_connector.dart';

/// A tool server (MCP) the user connected. Its address and key are kept encrypted on ARO's server
/// (docs/ARO_CONNECT.md); the app only sees its name, host and tools.
/// A tool server whose address ARO has checked (aro-connect `catalog`).
class CatalogEntry {
  final String id;
  final String label;
  final String name;
  final String url;

  /// 'oauth' (sign in with your account) or 'none' (no account needed).
  final String auth;
  final String what;
  final String category;
  final bool hasReadOnly;
  final String? note;

  /// ARO's daily check: 'ok', 'changed' (it now sends sign-ins somewhere else; on hold), 'unreachable' or 'unchecked'.
  final String check;

  const CatalogEntry({
    required this.id,
    required this.label,
    required this.name,
    required this.url,
    required this.auth,
    this.what = '',
    this.category = '',
    this.hasReadOnly = false,
    this.note,
    this.check = 'unchecked',
  });

  factory CatalogEntry.fromMap(Map<String, dynamic> m, [Map<String, dynamic>? check]) => CatalogEntry(
        id: m['id'] as String,
        label: m['label'] as String? ?? m['id'] as String,
        name: m['name'] as String? ?? m['label'] as String? ?? '',
        url: m['url'] as String? ?? '',
        auth: m['auth'] as String? ?? 'none',
        what: m['what'] as String? ?? '',
        category: m['category'] as String? ?? '',
        hasReadOnly: (m['readScopes'] as List?)?.isNotEmpty == true,
        note: m['note'] as String?,
        check: check?['state'] as String? ?? 'unchecked',
      );

  String get host => Uri.tryParse(url)?.host ?? '';

  /// ARO's daily check found that it changed where it sends sign-ins: not offered until ARO has looked.
  bool get onHold => check == 'changed';
}

class ToolServer {
  final String id;
  final String name;
  final String host;

  /// 'header' (a key is saved) or 'none'.
  final String auth;
  final String status;
  final String? lastError;
  final DateTime? lastCheckedAt;

  /// 'mcp' (a tool server) or 'api' (a web API connected from its OpenAPI description or GraphQL schema).
  final String kind;

  /// Web APIs: 'openapi', 'graphql' or 'custom', the description's title, and how many operations ARO may use.
  final String? apiWay;
  final String? apiTitle;
  final int? apiOps;

  /// Custom connectors: 'cloud' or 'bridge', the ARO Bridge service, and the template it started from.
  final String? apiVia;
  final String? apiService;
  final String? apiTemplate;

  /// Official connectors: the service ('runpod', 'aws').
  final String? apiOfficial;
  const ToolServer(
      {required this.id,
      required this.name,
      required this.host,
      this.auth = 'none',
      this.status = 'ok',
      this.lastError,
      this.lastCheckedAt,
      this.kind = 'mcp',
      this.apiWay,
      this.apiTitle,
      this.apiOps,
      this.apiVia,
      this.apiService,
      this.apiTemplate,
      this.apiOfficial});
  factory ToolServer.fromMap(Map<String, dynamic> m, {Map<String, dynamic>? api}) => ToolServer(
        id: m['id'] as String,
        name: m['login'] as String? ?? '',
        host: m['host'] as String? ?? '',
        auth: m['auth'] as String? ?? 'none',
        status: m['status'] as String? ?? 'ok',
        lastError: (m['last_error'] as String?)?.trim().isNotEmpty == true ? m['last_error'] as String : null,
        lastCheckedAt: DateTime.tryParse(m['last_checked_at'] as String? ?? ''),
        kind: m['kind'] as String? ?? 'mcp',
        apiWay: api?['way'] as String?,
        apiTitle: api?['title'] as String?,
        apiOps: (api?['ops'] as num?)?.toInt(),
        apiVia: api?['via'] as String?,
        apiService: api?['service'] as String?,
        apiTemplate: api?['template'] as String?,
        apiOfficial: api?['official'] as String?,
      );

  bool get isApi => kind == 'api';
  bool get isCustom => isApi && apiWay == 'custom';
  bool get isOfficial => isApi && apiWay == 'official';
  bool get viaBridge => apiVia == 'bridge';

  /// What kind of API it is, for lists.
  String get apiLabel => switch (apiWay) {
        'graphql' => 'GraphQL API',
        'custom' => viaBridge ? 'custom, through ARO Bridge' : 'custom API',
        'official' => 'official connector',
        _ => 'web API',
      };

  /// Keeps what the list said about an API (replies about one connection leave it out).
  ToolServer withApiFrom(ToolServer other) => ToolServer(
      id: id,
      name: name,
      host: host,
      auth: auth,
      status: status,
      lastError: lastError,
      lastCheckedAt: lastCheckedAt,
      kind: kind,
      apiWay: apiWay ?? other.apiWay,
      apiTitle: apiTitle ?? other.apiTitle,
      apiOps: apiOps ?? other.apiOps,
      apiVia: apiVia ?? other.apiVia,
      apiService: apiService ?? other.apiService,
      apiTemplate: apiTemplate ?? other.apiTemplate,
      apiOfficial: apiOfficial ?? other.apiOfficial);

  bool get signedIn => auth == 'oauth';

  /// The sign-in ended (or was withdrawn): ARO doesn't use it until the user signs in again.
  bool get needsSignIn => status == 'needs_reauth';
}

/// Risk classes, decided by ARO (never by what a server says about itself).
const opClasses = ['read', 'write', 'admin', 'destructive', 'financial'];

String opClassLabel(String cls) => switch (cls) {
      'read' => 'Only reads',
      'write' => 'Changes things',
      'admin' => 'Access, keys or settings',
      'destructive' => 'Can delete',
      'financial' => 'Can cost money',
      _ => cls,
    };

/// What ARO does before using a tool of this class.
String opClassRule(String cls) => switch (cls) {
      'read' => 'Runs without asking',
      'write' => 'Asks first; you can allow it for a chat',
      _ => 'Asks every time',
    };

/// One tool of a server, and the user's choice for it.
class ToolOp {
  final String op;
  final String defHash;

  /// The class in use, and the one ARO's rules gave.
  final String cls;
  final String aroCls;
  final bool enabled;

  /// 'new', 'changed' (the server changed it since you approved it) or 'approved'.
  final String state;
  final bool usable;
  final String description;
  final String? title;
  final String reason;

  /// Why its text looks aimed at ARO instead of describing the tool, if it does.
  final String? flag;
  final bool suggestRead;

  /// Web APIs: what it calls, e.g. "GET /pets/{petId}" or "query issues".
  final String? call;

  const ToolOp({
    required this.op,
    required this.defHash,
    required this.cls,
    required this.aroCls,
    required this.enabled,
    this.state = 'approved',
    this.usable = false,
    this.description = '',
    this.title,
    this.reason = '',
    this.flag,
    this.suggestRead = false,
    this.call,
  });

  static ToolOp _from(Map<String, dynamic> m, Map<String, dynamic> d,
          {required String cls, required String aroCls, required bool enabled, required String state, required bool usable}) =>
      ToolOp(
        op: m['op'] as String,
        defHash: m['def_hash'] as String,
        cls: cls,
        aroCls: aroCls,
        enabled: enabled,
        state: state,
        usable: usable,
        description: d['description'] as String? ?? '',
        title: d['title'] as String?,
        reason: d['reason'] as String? ?? '',
        flag: d['flag'] as String?,
        suggestRead: d['suggest_read'] == true,
        call: d['call'] as String?,
      );

  /// A tool as stored on ARO's server. A new tool the user hasn't decided on yet shows ARO's proposal (on unless its
  /// text looks aimed at ARO; "only reads" when the server says so); it is used only once the user saves.
  factory ToolOp.fromStored(Map<String, dynamic> m) {
    final d = Map<String, dynamic>.from(m['definition'] as Map? ?? {});
    final state = m['state'] as String? ?? 'new';
    final aroCls = m['aro_cls'] as String? ?? 'write';
    final fresh = state == 'new' && m['enabled'] != true;
    return _from(m, d,
        cls: fresh ? (d['suggest_read'] == true ? 'read' : aroCls) : m['cls'] as String? ?? 'write',
        aroCls: aroCls,
        enabled: fresh ? d['flag'] == null : m['enabled'] == true,
        state: state,
        usable: m['usable'] == true);
  }

  /// A tool found when checking a server, with what ARO proposes.
  factory ToolOp.fromProposal(Map<String, dynamic> m) {
    final proposed = Map<String, dynamic>.from(m['proposed'] as Map? ?? {});
    return _from(m, Map<String, dynamic>.from(m['definition'] as Map? ?? {}),
        cls: proposed['cls'] as String? ?? 'write',
        aroCls: m['cls'] as String? ?? 'write',
        enabled: proposed['enabled'] == true,
        state: 'new',
        usable: false);
  }

  ToolOp copyWith({bool? enabled, String? cls}) => ToolOp(
        op: op,
        defHash: defHash,
        cls: cls ?? this.cls,
        aroCls: aroCls,
        enabled: enabled ?? this.enabled,
        state: state,
        usable: usable,
        description: description,
        title: title,
        reason: reason,
        flag: flag,
        suggestRead: suggestRead,
        call: call,
      );

  /// The user's decision, bound to the version they looked at.
  Map<String, dynamic> toChoice() => {'op': op, 'def_hash': defHash, 'enabled': enabled, 'cls': cls};

  bool get needsReview => state != 'approved';
}

/// A way to sign in to a web API: from its description, or one the user picks when it says nothing.
class ApiAuthOption {
  final String id;

  /// 'none', 'api_key', 'bearer', 'basic' or 'oauth2'.
  final String type;

  /// api_key: 'header' or 'query', and the key's name.
  final String? place;
  final String? name;
  final String? description;

  /// OAuth: the access it asks for.
  final List<String> scopes;

  /// Why ARO can't use it yet, if it can't.
  final String? unsupported;
  const ApiAuthOption({required this.id, required this.type, this.place, this.name, this.description, this.scopes = const [], this.unsupported});
  factory ApiAuthOption.fromMap(Map<String, dynamic> m) => ApiAuthOption(
        id: m['id'] as String? ?? m['type'] as String? ?? 'none',
        type: m['type'] as String? ?? 'none',
        place: m['in'] as String?,
        name: m['name'] as String?,
        description: m['description'] as String?,
        scopes: [for (final s in (m['oauth'] as Map?)?['scopes'] as List? ?? const []) (s as Map)['name'] as String],
        unsupported: m['unsupported'] as String?,
      );

  String get label => switch (type) {
        'none' => 'No sign-in',
        'bearer' => 'Token',
        'basic' => 'User name and password',
        'oauth2' => 'Sign in with your account (OAuth)',
        'api_key' => place == 'query' ? 'Key in the address${name != null ? ' ($name)' : ''}' : 'Key in a header${name != null ? ' ($name)' : ''}',
        _ => type,
      };
}

/// What ARO read from an API's description: nothing is saved until the user picks operations and connects it.
class ApiImport {
  final String way;
  final String title;
  final List<String> servers;
  final List<ApiAuthOption> auth;
  final List<ToolOp> ops;
  final int total;
  final List<String> warnings;
  final int maxOps;

  /// The return address to register when the API needs the user's own app for signing in.
  final String redirectUri;

  /// Custom connectors through ARO Bridge: whether a computer offers the service.
  final BridgeServiceStatus? bridge;

  /// A stored custom connector: its calls, with the classes in use.
  final CustomConnector? custom;
  const ApiImport({
    required this.way,
    required this.title,
    required this.servers,
    required this.auth,
    required this.ops,
    this.total = 0,
    this.warnings = const [],
    this.maxOps = 64,
    this.redirectUri = '',
    this.bridge,
    this.custom,
  });
  factory ApiImport.fromMap(Map<String, dynamic> m) => ApiImport(
        way: m['way'] as String? ?? 'openapi',
        title: m['title'] as String? ?? 'API',
        servers: [for (final s in m['servers'] as List? ?? const []) s as String],
        auth: [for (final a in m['auth'] as List? ?? const []) ApiAuthOption.fromMap(Map<String, dynamic>.from(a as Map))],
        ops: [for (final o in m['ops'] as List? ?? const []) ToolOp.fromProposal(Map<String, dynamic>.from(o as Map))],
        total: (m['total'] as num?)?.toInt() ?? 0,
        warnings: [for (final w in m['warnings'] as List? ?? const []) w as String],
        maxOps: (m['max_ops'] as num?)?.toInt() ?? 64,
        redirectUri: m['redirect_uri'] as String? ?? '',
        bridge: m['bridge'] is Map ? BridgeServiceStatus.fromMap(Map<String, dynamic>.from(m['bridge'] as Map)) : null,
        custom: m['custom'] is Map ? CustomConnector.fromMap(Map<String, dynamic>.from(m['custom'] as Map)) : null,
      );
}

/// A service ARO connects to with its own built-in operations (RunPod, AWS), each with a fixed class; ARO shows the
/// price before anything that costs money.
class OfficialConnector {
  final String id;
  final String title;
  final String description;

  /// 'bearer' (an API key), 'aws_role' (an IAM role ARO assumes) or 'oauth2' (signing in: Gmail, Outlook).
  final String auth;
  final String keyHelp;
  final List<({String op, String summary, String cls, bool priced})> ops;

  /// OAuth: where the user signs in, and whether ARO's own app is ready there (else the user brings their own).
  final String signInHost;
  final bool aroApp;
  const OfficialConnector(
      {required this.id,
      required this.title,
      required this.description,
      required this.auth,
      this.keyHelp = '',
      this.ops = const [],
      this.signInHost = '',
      this.aroApp = false});
  factory OfficialConnector.fromMap(Map<String, dynamic> m) => OfficialConnector(
        id: m['id'] as String,
        title: m['title'] as String? ?? m['id'] as String,
        description: m['description'] as String? ?? '',
        auth: m['auth'] as String? ?? 'bearer',
        keyHelp: m['key_help'] as String? ?? '',
        signInHost: m['sign_in_host'] as String? ?? '',
        aroApp: m['aro_app'] == true,
        ops: [
          for (final o in m['ops'] as List? ?? const [])
            (
              op: (o as Map)['op'] as String? ?? '',
              summary: o['summary'] as String? ?? '',
              cls: o['cls'] as String? ?? 'read',
              priced: o['priced'] == true,
            ),
        ],
      );
  bool get byRole => auth == 'aws_role';
  bool get bySignIn => auth == 'oauth2';
  int get pricedOps => ops.where((o) => o.priced).length;
}

/// What the user puts in AWS to let ARO in: a role that trusts ARO's principal with the user's own External ID.
class AwsSetup {
  final String externalId;
  final String principal;
  final String trustPolicy;
  final String readPolicy;
  final String writePolicy;
  final List<String> steps;
  const AwsSetup(
      {required this.externalId,
      required this.principal,
      required this.trustPolicy,
      required this.readPolicy,
      required this.writePolicy,
      this.steps = const []});
  static String _json(Object? v) => const JsonEncoder.withIndent('  ').convert(v ?? const {});
  factory AwsSetup.fromMap(Map<String, dynamic> m) => AwsSetup(
        externalId: m['external_id'] as String? ?? '',
        principal: m['principal'] as String? ?? '',
        trustPolicy: _json(m['trust_policy']),
        readPolicy: _json(m['read_policy']),
        writePolicy: _json(m['write_policy']),
        steps: [for (final s in m['steps'] as List? ?? const []) s as String],
      );
}

/// Today's spending through ARO on calls that cost money (UTC day), and the user's daily limit (null: none).
/// A kind of action ARO paused after an unusual burst (for example many deleting actions in a few minutes).
class ActivityHold {
  /// read, write, admin, destructive or financial.
  final String cls;
  final DateTime until;
  final int calls;
  final int minutes;
  const ActivityHold({required this.cls, required this.until, required this.calls, required this.minutes});

  factory ActivityHold.fromMap(Map<String, dynamic> m) => ActivityHold(
        cls: m['cls'] as String? ?? '',
        until: DateTime.tryParse(m['until'] as String? ?? '')?.toLocal() ?? DateTime.now(),
        calls: (m['calls'] as num?)?.toInt() ?? 0,
        minutes: (m['minutes'] as num?)?.toInt() ?? 0,
      );

  static List<ActivityHold> listFrom(Map<String, dynamic> m) =>
      (m['holds'] as List? ?? const []).map((h) => ActivityHold.fromMap(Map<String, dynamic>.from(h as Map))).toList();

  String get what => switch (cls) {
        'read' => 'Reading',
        'write' => 'Changing',
        'admin' => 'Settings and access',
        'destructive' => 'Deleting',
        'financial' => 'Paid',
        _ => cls,
      };

  String get untilText => '${until.hour.toString().padLeft(2, '0')}:${until.minute.toString().padLeft(2, '0')}';
}

class SpendStatus {
  final double? cap;
  final double spentToday;
  final String? day;
  const SpendStatus({this.cap, this.spentToday = 0, this.day});
  factory SpendStatus.fromMap(Map<String, dynamic> m) =>
      SpendStatus(cap: (m['cap'] as num?)?.toDouble(), spentToday: (m['spent_today'] as num?)?.toDouble() ?? 0, day: m['day'] as String?);

  static String usd(double v) => v >= 100 ? '\$${v.toStringAsFixed(0)}' : '\$${v.toStringAsFixed(2)}';
}
