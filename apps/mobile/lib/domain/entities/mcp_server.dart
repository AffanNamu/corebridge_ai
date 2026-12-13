/// A tool server (MCP) address and key as the user types it. Sent once to aro-connect, which keeps it encrypted;
/// the app doesn't store it ([ToolServer] is what the app sees afterwards). Older app versions kept these on the
/// user's Firestore record; they are moved once (moveToolServersToAro).
class McpServer {
  final String id;
  final String name;
  final String url;

  /// The auth header, usually "Authorization" (value "Bearer <token>").
  final String headerName;
  final String token;
  final bool enabled;

  const McpServer({
    required this.id,
    required this.name,
    required this.url,
    this.headerName = 'Authorization',
    this.token = '',
    this.enabled = true,
  });

  factory McpServer.fromMap(Map<String, dynamic> m) => McpServer(
        id: m['id'] as String? ?? '',
        name: m['name'] as String? ?? '',
        url: m['url'] as String? ?? '',
        headerName: (m['headerName'] as String?)?.trim().isNotEmpty == true ? m['headerName'] as String : 'Authorization',
        token: m['token'] as String? ?? '',
        enabled: m['enabled'] as bool? ?? true,
      );

  Map<String, dynamic> toMap() => {'id': id, 'name': name, 'url': url, 'headerName': headerName, 'token': token, 'enabled': enabled};

  /// The token as the header value: "Bearer …" for Authorization unless it already has a scheme.
  String get headerValue {
    final t = token.trim();
    if (t.isEmpty) return '';
    if (headerName.toLowerCase() == 'authorization' && !t.contains(' ')) return 'Bearer $t';
    return t;
  }

  /// What the server receives (aro-agent / aro-mcp).
  Map<String, dynamic> toRequest() => {
        'name': name,
        'url': url,
        if (headerValue.isNotEmpty) 'headers': {headerName: headerValue},
      };

  McpServer copyWith({String? name, String? url, String? headerName, String? token, bool? enabled}) => McpServer(
        id: id,
        name: name ?? this.name,
        url: url ?? this.url,
        headerName: headerName ?? this.headerName,
        token: token ?? this.token,
        enabled: enabled ?? this.enabled,
      );

  /// Same rules as the server: a short name and a public https address.
  static String? validate(String name, String url) {
    if (!RegExp(r'^[A-Za-z0-9][A-Za-z0-9 _-]{0,29}$').hasMatch(name.trim())) {
      return 'Use a short name: letters, numbers, spaces, - or _ (up to 30).';
    }
    final u = Uri.tryParse(url.trim());
    if (u == null || u.scheme != 'https' || u.host.isEmpty) return 'The address must start with https://';
    return null;
  }
}
