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
  });

  factory CatalogEntry.fromMap(Map<String, dynamic> m) => CatalogEntry(
        id: m['id'] as String,
        label: m['label'] as String? ?? m['id'] as String,
        name: m['name'] as String? ?? m['label'] as String? ?? '',
        url: m['url'] as String? ?? '',
        auth: m['auth'] as String? ?? 'none',
        what: m['what'] as String? ?? '',
        category: m['category'] as String? ?? '',
        hasReadOnly: (m['readScopes'] as List?)?.isNotEmpty == true,
        note: m['note'] as String?,
      );

  String get host => Uri.tryParse(url)?.host ?? '';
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

  const ToolServer(
      {required this.id, required this.name, required this.host, this.auth = 'none', this.status = 'ok', this.lastError, this.lastCheckedAt});

  factory ToolServer.fromMap(Map<String, dynamic> m) => ToolServer(
        id: m['id'] as String,
        name: m['login'] as String? ?? '',
        host: m['host'] as String? ?? '',
        auth: m['auth'] as String? ?? 'none',
        status: m['status'] as String? ?? 'ok',
        lastError: (m['last_error'] as String?)?.trim().isNotEmpty == true ? m['last_error'] as String : null,
        lastCheckedAt: DateTime.tryParse(m['last_checked_at'] as String? ?? ''),
      );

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
      );

  /// The user's decision, bound to the version they looked at.
  Map<String, dynamic> toChoice() => {'op': op, 'def_hash': defHash, 'enabled': enabled, 'cls': cls};

  bool get needsReview => state != 'approved';
}
