import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/tool_server.dart';
import 'connected_tools_screen.dart';

String _message(Object e) => '$e'.replaceFirst(RegExp(r'^\w*(Exception|Error): '), '');

/// The largest description file ARO reads (the server checks again).
const _maxFileBytes = 8 * 1024 * 1024;

/// Picks a description file and returns its name and text (tests replace it).
final pickApiFileProvider = Provider<Future<({String name, String text})?> Function()>((ref) => () async {
      final picked = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: const ['json', 'yaml', 'yml', 'graphql', 'gql', 'txt'],
        withData: true,
      );
      final file = picked?.files.singleOrNull;
      final bytes = file?.bytes;
      if (file == null || bytes == null) return null;
      if (bytes.length > _maxFileBytes) throw const FormatException('That file is too large (8 MB at most).');
      return (name: file.name, text: utf8.decode(bytes, allowMalformed: true));
    });

/// Connect a web API from its OpenAPI description or GraphQL schema: read it, pick how ARO signs in, pick the operations
/// ARO may use (at most 64), connect. With [existing], changes the operations of a connected API.
class AddApiScreen extends ConsumerStatefulWidget {
  final ToolServer? existing;
  const AddApiScreen({super.key, this.existing});

  @override
  ConsumerState<AddApiScreen> createState() => _AddApiScreenState();
}

class _AddApiScreenState extends ConsumerState<AddApiScreen> {
  String _way = 'openapi';
  final _address = TextEditingController();
  final _pasted = TextEditingController();
  final _name = TextEditingController();
  final _keyName = TextEditingController(text: 'X-Api-Key');
  final _secret = TextEditingController();
  final _username = TextEditingController();
  final _clientId = TextEditingController();
  final _clientSecret = TextEditingController();
  final _search = TextEditingController();
  bool _paste = false;
  String? _fileName;
  String? _fileText;
  bool _busy = false;
  String? _error;
  ApiImport? _import;
  List<ToolOp> _ops = const [];
  String? _readFor;
  String? _server;
  String _authId = 'none';
  bool _ownApp = false;

  ToolServer? get _existing => widget.existing;

  @override
  void initState() {
    super.initState();
    if (_existing != null) {
      _way = _existing!.apiWay ?? 'openapi';
      _read();
    }
  }

  @override
  void dispose() {
    for (final c in [_address, _pasted, _name, _keyName, _secret, _username, _clientId, _clientSecret, _search]) {
      c.dispose();
    }
    super.dispose();
  }

  String? get _text => _paste ? (_pasted.text.trim().isEmpty ? null : _pasted.text) : _fileText;

  /// What was read; editing it means reading again.
  String get _fingerprint => '$_way|${_address.text.trim()}|${_text?.length}|${_text.hashCode}';

  Map<String, dynamic> get _source => _way == 'graphql'
      ? {'kind': 'graphql', 'endpoint': _address.text.trim(), if (_text != null) 'text': _text}
      : {'kind': 'openapi', if (_text != null) 'text': _text else 'url': _address.text.trim()};

  /// The sign-in choices: the description's own, then the usual ones it doesn't list.
  List<ApiAuthOption> get _authOptions {
    final listed = _import?.auth ?? const <ApiAuthOption>[];
    return [
      const ApiAuthOption(id: 'none', type: 'none'),
      ...listed,
      for (final t in ['bearer', 'api_key', 'basic'])
        if (!listed.any((a) => a.type == t)) ApiAuthOption(id: t, type: t, place: t == 'api_key' ? 'header' : null),
    ];
  }

  ApiAuthOption get _auth => _authOptions.firstWhere((a) => a.id == _authId, orElse: () => _authOptions.first);

  /// The sign-in as aro-connect takes it. The secrets go to ARO's server once and are kept encrypted there.
  Map<String, dynamic> _authMap() {
    final a = _auth;
    return {
      'type': a.type,
      'scheme': a.id,
      if (a.type == 'api_key') ...{'in': a.place ?? 'header', 'name': (a.name ?? _keyName.text).trim(), 'value': _secret.text.trim()},
      if (a.type == 'bearer') 'value': _secret.text.trim(),
      if (a.type == 'basic') ...{'username': _username.text.trim(), 'password': _secret.text},
      if (a.type == 'oauth2' && _ownApp) ...{
        'client_id': _clientId.text.trim(),
        if (_clientSecret.text.trim().isNotEmpty) 'client_secret': _clientSecret.text.trim(),
      },
    };
  }

  /// A GraphQL endpoint may want the token or key before it shows its schema.
  Map<String, dynamic>? get _introspectionAuth {
    final a = _auth;
    if (_way != 'graphql' || _secret.text.trim().isEmpty) return null;
    if (a.type == 'bearer' || (a.type == 'api_key' && (a.place ?? 'header') == 'header')) return _authMap();
    return null;
  }

  Future<void> _pickFile() async {
    try {
      final file = await ref.read(pickApiFileProvider)();
      if (file == null || !mounted) return;
      setState(() => (_fileName = file.name, _fileText = file.text, _paste = false, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    }
  }

  Future<void> _read() async {
    final client = ref.read(toolServersClientProvider);
    final existing = _existing;
    if (existing == null) {
      final addr = _address.text.trim();
      if (_way == 'graphql' && !addr.startsWith('https://')) return setState(() => _error = 'Give the GraphQL endpoint (an https:// address).');
      if (_way == 'openapi' && _text == null && !addr.startsWith('https://')) {
        return setState(() => _error = "Give the description's https:// address, or upload or paste it.");
      }
    }
    setState(() => (_busy = true, _error = null));
    try {
      final imp =
          existing != null ? await client.importStoredApi(existing.id, text: _text) : await client.importApi(_source, auth: _introspectionAuth);
      if (!mounted) return;
      setState(() {
        _import = imp;
        _ops = imp.ops;
        _readFor = _fingerprint;
        _server = imp.servers.contains(_server) ? _server : imp.servers.firstOrNull;
        if (_name.text.trim().isEmpty) _name.text = imp.title.length > 40 ? imp.title.substring(0, 40).trim() : imp.title;
        final usable = imp.auth.where((a) => a.unsupported == null).toList();
        if (existing == null && _authId == 'none' && usable.isNotEmpty) _authId = usable.first.id;
      });
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  int get _picked => _ops.where((o) => o.enabled).length;

  Future<void> _connect() async {
    final imp = _import;
    if (imp == null) return;
    final existing = _existing;
    if (_picked == 0) return setState(() => _error = 'Pick at least one operation.');
    if (_picked > imp.maxOps) return setState(() => _error = 'Pick at most ${imp.maxOps} operations.');
    if (existing == null && _name.text.trim().length < 2) return setState(() => _error = 'Give the API a short name.');
    setState(() => (_busy = true, _error = null));
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    try {
      final client = ref.read(toolServersClientProvider);
      final out = existing != null
          ? await client.addApi(
              id: existing.id,
              // A stored API read from a new file: that file is the description now.
              source: _text == null
                  ? null
                  : _way == 'graphql'
                      ? {'kind': 'graphql', 'endpoint': imp.servers.firstOrNull ?? '', 'text': _text}
                      : {'kind': 'openapi', 'text': _text},
              ops: _ops)
          : await client.addApi(name: _name.text.trim(), source: _source, baseUrl: _server, auth: _authMap(), ops: _ops);
      if (!mounted) return;
      var result = CatalogConnect.added;
      if (out.signInUrl case final url?) {
        final opened = await ref.read(openInBrowserProvider)(Uri.parse(url));
        messenger.showSnackBar(SnackBar(
          content: Text(opened
              ? 'Saved. Finish signing in on ${out.signInHost} in your browser, then come back to ARO.'
              : "Saved. Couldn't open your browser: open the API and tap Sign in again."),
        ));
        if (opened) result = CatalogConnect.signingIn;
      } else if (out.stale > 0) {
        messenger.showSnackBar(SnackBar(
          content: Text('Saved. ${out.stale} operation${out.stale == 1 ? '' : 's'} changed meanwhile and wait for your review.'),
        ));
      }
      navigator.pop(result);
    } catch (e) {
      if (mounted) setState(() => (_error = _message(e), _busy = false));
    }
  }

  Widget _authFields(ApiImport imp) {
    final a = _auth;
    final muted = TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35);
    const kept = "Kept encrypted on ARO's server, never on this device.";
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (a.description case final d? when d.trim().isNotEmpty)
        Padding(padding: const EdgeInsets.only(top: 4), child: Text(d, maxLines: 3, style: muted)),
      if (a.type == 'api_key') ...[
        if (a.name == null)
          TextField(key: const ValueKey('api-key-name'), controller: _keyName, decoration: const InputDecoration(labelText: 'Header name')),
        TextField(
            key: const ValueKey('api-secret'),
            controller: _secret,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'Key', helperText: kept)),
      ],
      if (a.type == 'bearer')
        TextField(
            key: const ValueKey('api-secret'),
            controller: _secret,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'Token', helperText: kept)),
      if (a.type == 'basic') ...[
        TextField(key: const ValueKey('api-username'), controller: _username, decoration: const InputDecoration(labelText: 'User name')),
        TextField(
            key: const ValueKey('api-secret'),
            controller: _secret,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'Password', helperText: kept)),
      ],
      if (a.type == 'oauth2') ...[
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Text(
            "After you connect, you sign in on the service's own page in your browser; ARO never sees your password."
            '${a.scopes.isNotEmpty ? ' It asks for: ${a.scopes.take(6).join(', ')}.' : ''}',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
          ),
        ),
        SwitchListTile(
          key: const ValueKey('api-own-app'),
          contentPadding: EdgeInsets.zero,
          title: const Text('Use my own app'),
          subtitle: const Text("For services that don't let ARO sign in with its own app. Register an app there first."),
          value: _ownApp,
          onChanged: (v) => setState(() => _ownApp = v),
        ),
        if (_ownApp) ...[
          if (imp.redirectUri.isNotEmpty) SelectableText('Return address to register: ${imp.redirectUri}', style: muted),
          TextField(key: const ValueKey('api-client-id'), controller: _clientId, decoration: const InputDecoration(labelText: 'Client ID')),
          TextField(
            key: const ValueKey('api-client-secret'),
            controller: _clientSecret,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'Client secret (if the app has one)', helperText: kept),
          ),
        ],
      ],
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final imp = _import;
    final existing = _existing;
    final read = imp != null && (existing != null || _readFor == _fingerprint);
    final q = _search.text.trim().toLowerCase();
    final shown = [
      for (var i = 0; i < _ops.length; i++)
        if (q.isEmpty || '${_ops[i].op} ${_ops[i].call ?? ''} ${_ops[i].description}'.toLowerCase().contains(q)) i,
    ];
    final muted = TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4);
    return Scaffold(
      appBar: AppBar(title: Text(existing != null ? existing.name : 'Connect a web API')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          if (existing == null) ...[
            Text(
              'Connect an API from its OpenAPI description or its GraphQL endpoint. You pick the operations ARO may use; '
              'ARO asks you before anything that changes, deletes or costs something.',
              style: TextStyle(color: AppColors.textSecondary, height: 1.4),
            ),
            const SizedBox(height: 12),
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'openapi', label: Text('OpenAPI')),
                ButtonSegment(value: 'graphql', label: Text('GraphQL')),
              ],
              selected: {_way},
              onSelectionChanged: _busy ? null : (s) => setState(() => (_way = s.first, _import = null, _ops = const [], _authId = 'none')),
            ),
            TextField(
              key: const ValueKey('api-address'),
              controller: _address,
              keyboardType: TextInputType.url,
              decoration: InputDecoration(
                labelText: _way == 'graphql' ? 'GraphQL endpoint' : 'Description address',
                hintText: _way == 'graphql' ? 'https://api.example.com/graphql' : 'https://api.example.com/openapi.json',
                helperText: _way == 'graphql' ? 'ARO asks it for its schema, unless you give the schema below.' : 'Or upload or paste it below.',
              ),
              onChanged: (_) => setState(() {}),
            ),
          ] else
            Text(
              [existing.host, if (existing.apiOps != null) '${existing.apiOps} operation${existing.apiOps == 1 ? '' : 's'} in use'].join('  ·  '),
              style: TextStyle(color: AppColors.textMuted),
            ),
          const SizedBox(height: 8),
          Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            OutlinedButton.icon(
              key: const ValueKey('api-upload'),
              icon: const Icon(Icons.upload_file_rounded),
              label: Text(_way == 'graphql' ? 'Upload schema' : 'Upload file'),
              onPressed: _busy ? null : _pickFile,
            ),
            TextButton(
              key: const ValueKey('api-paste-toggle'),
              onPressed: _busy ? null : () => setState(() => _paste = !_paste),
              child: Text(_paste ? 'Use a file instead' : 'Paste it'),
            ),
            if (_fileName != null && !_paste) Text(_fileName!, style: muted),
          ]),
          if (_paste)
            TextField(
              key: const ValueKey('api-pasted'),
              controller: _pasted,
              minLines: 4,
              maxLines: 10,
              style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
              decoration: InputDecoration(
                labelText: _way == 'graphql' ? 'Schema (SDL or introspection JSON)' : 'Description (JSON or YAML)',
                alignLabelWithHint: true,
              ),
              onChanged: (_) => setState(() {}),
            ),
          if (existing == null && imp == null && _way == 'graphql') ...[
            const SizedBox(height: 8),
            Text('If the endpoint only shows its schema to signed-in callers, read it after choosing the sign-in below.', style: muted),
          ],
          const SizedBox(height: 12),
          if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(_error!, style: TextStyle(color: AppColors.warning))),
          if (existing == null || imp == null || _text != null)
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton(
                key: const ValueKey('api-read'),
                onPressed: _busy ? null : _read,
                child: Text(_busy && !read ? 'Reading…' : (read ? 'Read again' : 'Read')),
              ),
            ),
          if (imp != null) ...[
            const SizedBox(height: 16),
            Text('${imp.title}  ·  ${imp.way == 'graphql' ? 'GraphQL' : 'OpenAPI'}', style: const TextStyle(fontWeight: FontWeight.w600)),
            for (final w in imp.warnings.take(5)) Padding(padding: const EdgeInsets.only(top: 4), child: Text(w, style: muted)),
            if (existing == null) ...[
              const SizedBox(height: 12),
              TextField(key: const ValueKey('api-name'), controller: _name, decoration: const InputDecoration(labelText: 'Name')),
              const SizedBox(height: 8),
              if (imp.servers.isEmpty)
                Text('The description lists no https:// address ARO can call.', style: TextStyle(color: AppColors.warning))
              else
                DropdownButtonFormField<String>(
                  key: const ValueKey('api-server'),
                  initialValue: _server,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Address ARO calls'),
                  items: [for (final s in imp.servers) DropdownMenuItem(value: s, child: Text(s, overflow: TextOverflow.ellipsis))],
                  onChanged: (s) => setState(() => _server = s),
                ),
              const SizedBox(height: 8),
              DropdownButtonFormField<String>(
                key: const ValueKey('api-auth'),
                initialValue: _auth.id,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'How ARO signs in'),
                items: [
                  for (final a in _authOptions)
                    DropdownMenuItem(
                      value: a.id,
                      enabled: a.unsupported == null,
                      child: Text(a.unsupported == null ? a.label : '${a.label} (not supported)', overflow: TextOverflow.ellipsis),
                    ),
                ],
                onChanged: (id) => setState(() => _authId = id ?? 'none'),
              ),
              for (final a in imp.auth.where((a) => a.unsupported != null).take(2))
                Padding(padding: const EdgeInsets.only(top: 4), child: Text(a.unsupported!, style: muted)),
              _authFields(imp),
            ],
            const SizedBox(height: 16),
            Text(
              'Operations: $_picked of ${imp.maxOps} picked'
              '${imp.total > _ops.length ? ' (${_ops.length} of ${imp.total} listed)' : ''}',
              key: const ValueKey('api-picked'),
              style: TextStyle(fontWeight: FontWeight.w600, color: _picked > imp.maxOps ? AppColors.warning : null),
            ),
            const SizedBox(height: 4),
            Text(
              'ARO rated each operation from its method and what it does. Switch on the ones ARO may use.'
              '${_ops.length > imp.maxOps ? ' Nothing is on yet: the API has more than ${imp.maxOps}, so pick the ones you need.' : ''}',
              style: muted,
            ),
            if (_ops.length > 8)
              TextField(
                key: const ValueKey('api-search'),
                controller: _search,
                decoration: const InputDecoration(prefixIcon: Icon(Icons.search_rounded), hintText: 'Search operations'),
                onChanged: (_) => setState(() {}),
              ),
            const SizedBox(height: 8),
            for (final i in shown) ToolOpTile(op: _ops[i], onChanged: (next) => setState(() => _ops = [..._ops]..[i] = next)),
            const SizedBox(height: 12),
            FilledButton(
              key: const ValueKey('api-connect'),
              onPressed: _busy || !read || (existing == null && imp.servers.isEmpty) ? null : _connect,
              child: Text(existing != null ? 'Save' : (_auth.type == 'oauth2' ? 'Connect and sign in' : 'Connect')),
            ),
          ],
        ],
      ),
    );
  }
}
