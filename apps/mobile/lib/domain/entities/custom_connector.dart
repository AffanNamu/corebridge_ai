/// Custom connectors (docs/ARO_CONNECT.md, phase E): calls the user writes for an API with no description ARO can
/// read, from ARO's cloud (a public https address) or through ARO Bridge on the user's computer (anything else). The
/// user picks what each call does; ARO's own rating is shown next to it.
library;

const customMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const customFieldTypes = ['string', 'number', 'integer', 'boolean'];

/// The names aro-connect accepts (the server checks again).
final customCallName = RegExp(r'^[A-Za-z][A-Za-z0-9_]{0,47}$');
final customServiceName = RegExp(r'^[a-z0-9][a-z0-9_-]{0,39}$');
final customPathParam = RegExp(r'\{([A-Za-z_][A-Za-z0-9_]{0,47})\}');

bool customHasBody(String method) => method == 'POST' || method == 'PUT' || method == 'PATCH';

/// A query parameter or a body field.
class CustomField {
  final String name;
  final String type;
  final bool required;
  final String? description;
  const CustomField({required this.name, this.type = 'string', this.required = false, this.description});
  factory CustomField.fromMap(Map<String, dynamic> m) => CustomField(
        name: m['name'] as String? ?? '',
        type: customFieldTypes.contains(m['type']) ? m['type'] as String : 'string',
        required: m['required'] == true,
        description: m['description'] as String?,
      );
  Map<String, dynamic> toMap() => {'name': name, 'type': type, 'required': required, if (description != null) 'description': description};
  CustomField copyWith({String? name, String? type, bool? required}) =>
      CustomField(name: name ?? this.name, type: type ?? this.type, required: required ?? this.required, description: description);
}

/// One call: method, path ({name} marks a value in it), query parameters and body fields (or any JSON), and what it
/// does — the user's pick, which ARO's approval rules use. `cls` is null until the user picks.
class CustomCall {
  final String name;
  final String description;
  final String method;
  final String path;
  final List<CustomField> query;
  final List<CustomField> body;
  final bool bodyAny;
  final String? cls;
  const CustomCall({
    this.name = '',
    this.description = '',
    this.method = 'GET',
    this.path = '/',
    this.query = const [],
    this.body = const [],
    this.bodyAny = false,
    this.cls,
  });
  factory CustomCall.fromMap(Map<String, dynamic> m) => CustomCall(
        name: m['name'] as String? ?? '',
        description: m['description'] as String? ?? '',
        method: customMethods.contains(m['method']) ? m['method'] as String : 'GET',
        path: m['path'] as String? ?? '/',
        query: [for (final f in m['query'] as List? ?? const []) CustomField.fromMap(Map<String, dynamic>.from(f as Map))],
        body: [for (final f in m['body'] as List? ?? const []) CustomField.fromMap(Map<String, dynamic>.from(f as Map))],
        bodyAny: m['bodyAny'] == true,
        cls: m['cls'] as String?,
      );
  Map<String, dynamic> toMap() {
    final hasBody = customHasBody(method);
    return {
      'name': name.trim(),
      'description': description.trim(),
      'method': method,
      'path': path.trim(),
      'query': [for (final f in query) f.toMap()],
      'body': [
        if (hasBody && !bodyAny)
          for (final f in body) f.toMap()
      ],
      'bodyAny': hasBody && bodyAny,
      'cls': cls,
    };
  }

  CustomCall copyWith({
    String? name,
    String? description,
    String? method,
    String? path,
    List<CustomField>? query,
    List<CustomField>? body,
    bool? bodyAny,
    String? cls,
  }) =>
      CustomCall(
        name: name ?? this.name,
        description: description ?? this.description,
        method: method ?? this.method,
        path: path ?? this.path,
        query: query ?? this.query,
        body: body ?? this.body,
        bodyAny: bodyAny ?? this.bodyAny,
        cls: cls ?? this.cls,
      );

  /// What's wrong with it, for the form (the server checks everything again).
  String? get problem {
    final label = name.trim().isEmpty ? 'A call' : name.trim();
    if (!customCallName.hasMatch(name.trim())) return '$label: the name starts with a letter and has only letters, digits and _.';
    final p = path.trim();
    if (!p.startsWith('/') || RegExp(r'[\s?#\\]').hasMatch(p)) return '$label: the path starts with / and has no spaces, ? or #.';
    if (cls == null) return '$label: pick what the call does.';
    return null;
  }
}

/// How a self-hosted tool takes its key.
class TemplateAuth {
  /// 'none', 'bearer' or 'api_key'.
  final String type;
  final String? name;
  final String? prefix;
  final String help;
  const TemplateAuth({this.type = 'none', this.name, this.prefix, this.help = ''});
  factory TemplateAuth.fromMap(Map<String, dynamic> m) => TemplateAuth(
      type: m['type'] as String? ?? 'none', name: m['name'] as String?, prefix: m['prefix'] as String?, help: m['help'] as String? ?? '');
}

/// A ready-made set of calls for a common self-hosted tool (aro-connect `templates`).
class ConnectorTemplate {
  final String id;
  final String label;
  final String what;
  final String address;
  final TemplateAuth auth;
  final String docs;
  final String bridgeCommand;
  final List<CustomCall> calls;
  const ConnectorTemplate({
    required this.id,
    required this.label,
    this.what = '',
    this.address = '',
    this.auth = const TemplateAuth(),
    this.docs = '',
    this.bridgeCommand = '',
    this.calls = const [],
  });
  factory ConnectorTemplate.fromMap(Map<String, dynamic> m) => ConnectorTemplate(
        id: m['id'] as String,
        label: m['label'] as String? ?? m['id'] as String,
        what: m['what'] as String? ?? '',
        address: m['address'] as String? ?? '',
        auth: TemplateAuth.fromMap(Map<String, dynamic>.from(m['auth'] as Map? ?? {})),
        docs: m['docs'] as String? ?? '',
        bridgeCommand: m['bridge_command'] as String? ?? '',
        calls: [for (final c in m['calls'] as List? ?? const []) CustomCall.fromMap(Map<String, dynamic>.from(c as Map))],
      );
}

/// Whether one of the user's computers offers a service through ARO Bridge.
class BridgeServiceStatus {
  final String service;
  final bool found;
  final bool online;
  final String? computer;
  const BridgeServiceStatus({required this.service, this.found = false, this.online = false, this.computer});
  factory BridgeServiceStatus.fromMap(Map<String, dynamic> m) => BridgeServiceStatus(
      service: m['service'] as String? ?? '', found: m['found'] == true, online: m['online'] == true, computer: m['computer'] as String?);

  String get label => !found
      ? 'No computer offers "$service" yet. Run the command below on the computer that can reach it.'
      : online
          ? '${computer ?? 'Your computer'} offers "$service".'
          : '${computer ?? 'The computer'} that offers "$service" is offline. Start ARO Bridge there.';
}

/// A stored custom connector, for its edit form.
class CustomConnector {
  /// 'cloud' or 'bridge'.
  final String via;
  final String? service;
  final String? baseUrl;
  final String? template;
  final List<CustomCall> calls;
  const CustomConnector({required this.via, this.service, this.baseUrl, this.template, this.calls = const []});
  factory CustomConnector.fromMap(Map<String, dynamic> m) => CustomConnector(
        via: m['via'] as String? ?? 'cloud',
        service: m['service'] as String?,
        baseUrl: m['base_url'] as String?,
        template: m['template'] as String?,
        calls: [for (final c in m['calls'] as List? ?? const []) CustomCall.fromMap(Map<String, dynamic>.from(c as Map))],
      );
}

/// The command that adds a local service to ARO Bridge (the key is typed there, on the computer).
String bridgeAddCommand(String service, String address, {String keyType = 'none', String? keyName, String? prefix}) {
  final svc = service.trim().isEmpty ? 'myservice' : service.trim();
  final addr = address.trim().isEmpty ? 'http://localhost:8080' : address.trim();
  final key = switch (keyType) {
    'bearer' => ' --key-header Authorization --key-prefix "Bearer "',
    'api_key' => ' --key-header ${(keyName ?? '').trim().isEmpty ? 'X-Api-Key' : keyName!.trim()}'
        '${(prefix ?? '').isNotEmpty ? ' --key-prefix "$prefix"' : ''}',
    _ => '',
  };
  return 'node aro-bridge.mjs add-http $svc $addr$key';
}
