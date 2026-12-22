import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/tool_server.dart';
import 'connected_tools_screen.dart';

String _message(Object e) => '$e'.replaceFirst(RegExp(r'^\w*(Exception|Error): '), '');

/// A custom connector (docs/ARO_CONNECT.md, phase E): calls the user writes for an API ARO can't read a description
/// of, or a template for a common self-hosted tool. It runs from ARO's cloud for a public https address, or through
/// ARO Bridge on the user's computer for anything else (that computer keeps the address and the key). The user picks
/// what each call does; ARO shows its own rating next to it after Check. With [existing], edits a connected one.
class CustomApiScreen extends ConsumerStatefulWidget {
  final ToolServer? existing;
  const CustomApiScreen({super.key, this.existing});

  @override
  ConsumerState<CustomApiScreen> createState() => _CustomApiScreenState();
}

class _CustomApiScreenState extends ConsumerState<CustomApiScreen> {
  final _name = TextEditingController();
  final _address = TextEditingController();
  final _service = TextEditingController();
  final _localAddress = TextEditingController();
  final _keyName = TextEditingController(text: 'X-Api-Key');
  final _prefix = TextEditingController();
  final _secret = TextEditingController();
  final _username = TextEditingController();
  List<ConnectorTemplate>? _templates;
  String? _template;
  String? _templateHelp;
  String _via = 'cloud';
  String _authType = 'none';
  List<CustomCall> _calls = const [];
  ApiImport? _import;
  String? _checkedFor;
  bool _busy = false;
  bool _loading = false;
  String? _error;

  ToolServer? get _existing => widget.existing;

  @override
  void initState() {
    super.initState();
    if (_existing != null) {
      _loadExisting();
    } else {
      _loadTemplates();
    }
  }

  @override
  void dispose() {
    for (final c in [_name, _address, _service, _localAddress, _keyName, _prefix, _secret, _username]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _loadTemplates() async {
    try {
      final t = await ref.read(toolServersClientProvider).templates();
      if (mounted) setState(() => _templates = t);
    } catch (_) {
      if (mounted) setState(() => _templates = const []);
    }
  }

  Future<void> _loadExisting() async {
    setState(() => _loading = true);
    try {
      final imp = await ref.read(toolServersClientProvider).importStoredApi(_existing!.id);
      final c = imp.custom;
      if (!mounted) return;
      setState(() {
        _import = imp;
        if (c != null) {
          _via = c.via;
          _service.text = c.service ?? '';
          _address.text = c.baseUrl ?? '';
          _template = c.template;
          _calls = c.calls;
        }
        _checkedFor = _fingerprint;
      });
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _useTemplate(ConnectorTemplate t) {
    setState(() {
      _template = t.id;
      _templateHelp = t.auth.help;
      _name.text = t.label.length > 40 ? t.label.substring(0, 40) : t.label;
      _via = 'bridge';
      _service.text = t.id;
      _localAddress.text = t.address;
      _authType = t.auth.type;
      _keyName.text = t.auth.name ?? 'X-Api-Key';
      _prefix.text = (t.auth.prefix ?? '').trim();
      _calls = t.calls;
      _import = null;
      _error = null;
    });
  }

  Map<String, dynamic> get _source => {
        'kind': 'custom',
        'via': _via,
        if (_via == 'bridge') 'service': _service.text.trim() else 'base_url': _address.text.trim(),
        if (_template != null) 'template': _template,
        'calls': [for (final c in _calls) c.toMap()],
      };

  /// What was checked; changing it means checking again.
  String get _fingerprint => jsonEncode(_source);

  String get _prefixWord => _prefix.text.trim().isEmpty ? '' : '${_prefix.text.trim()} ';

  /// The sign-in for a cloud connector. The key goes to ARO's server once and is kept encrypted there.
  Map<String, dynamic>? _authMap() {
    if (_via == 'bridge') return null;
    final existing = _existing;
    // Editing: the saved key stays unless a new one is typed.
    if (existing != null && _secret.text.trim().isEmpty && _authType != 'none') return null;
    if (existing != null && _authType == 'none' && existing.auth == 'header') return null;
    return switch (_authType) {
      'bearer' => {'type': 'bearer', 'value': _secret.text.trim()},
      'api_key' => {
          'type': 'api_key',
          'in': 'header',
          'name': _keyName.text.trim(),
          if (_prefixWord.isNotEmpty) 'prefix': _prefixWord,
          'value': _secret.text.trim()
        },
      'basic' => {'type': 'basic', 'username': _username.text.trim(), 'password': _secret.text},
      _ => {'type': 'none'},
    };
  }

  String? get _formProblem {
    if (_calls.isEmpty) return 'Add at least one call.';
    for (final c in _calls) {
      if (c.problem case final p?) return p;
    }
    if (_via == 'bridge' && !customServiceName.hasMatch(_service.text.trim())) {
      return 'Give the service a short name (lowercase letters, digits, - or _), the same as in ARO Bridge.';
    }
    if (_via == 'cloud' && !_address.text.trim().startsWith('https://')) {
      return 'ARO\'s cloud only calls public https:// addresses. For a local or private one, choose "On my computer".';
    }
    return null;
  }

  Future<void> _check() async {
    if (_formProblem case final p?) return setState(() => _error = p);
    setState(() => (_busy = true, _error = null));
    try {
      final imp = await ref.read(toolServersClientProvider).importApi(_source);
      if (!mounted) return;
      setState(() => (_import = imp, _checkedFor = _fingerprint));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _connect() async {
    final imp = _import;
    final existing = _existing;
    if (imp == null) return;
    if (existing == null && _name.text.trim().length < 2) return setState(() => _error = 'Give it a short name.');
    if (existing == null && _via == 'cloud' && _authType != 'none' && _secret.text.trim().isEmpty) {
      return setState(() => _error = _authType == 'basic' ? 'Enter the password.' : 'Enter the key.');
    }
    setState(() => (_busy = true, _error = null));
    final navigator = Navigator.of(context);
    try {
      final client = ref.read(toolServersClientProvider);
      final ops = [for (final o in imp.ops) o.copyWith(enabled: true)];
      await (existing != null
          ? client.addApi(id: existing.id, source: _source, auth: _authMap(), ops: ops)
          : client.addApi(name: _name.text.trim(), source: _source, auth: _authMap(), ops: ops));
      if (mounted) navigator.pop(CatalogConnect.added);
    } catch (e) {
      if (mounted) setState(() => (_error = _message(e), _busy = false));
    }
  }

  Future<void> _editCall(int? i) async {
    final call = await Navigator.of(context).push<CustomCall>(MaterialPageRoute(
      builder: (_) => CustomCallScreen(call: i == null ? null : _calls[i], taken: [
        for (var j = 0; j < _calls.length; j++)
          if (j != i) _calls[j].name
      ]),
    ));
    if (call == null || !mounted) return;
    setState(() => _calls = i == null ? [..._calls, call] : ([..._calls]..[i] = call));
  }

  String get _command => bridgeAddCommand(_service.text, _localAddress.text,
      keyType: _authType == 'basic' ? 'none' : _authType, keyName: _keyName.text, prefix: _prefixWord);

  Widget _keyFields() {
    final existing = _existing;
    final kept = existing != null && existing.auth == 'header'
        ? 'A key is saved. Leave this empty to keep it.'
        : "Kept encrypted on ARO's server, never on this device.";
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (_authType == 'api_key') ...[
        TextField(key: const ValueKey('custom-key-name'), controller: _keyName, decoration: const InputDecoration(labelText: 'Header name')),
        TextField(
          key: const ValueKey('custom-prefix'),
          controller: _prefix,
          decoration: const InputDecoration(labelText: 'Word before the key (if any)', hintText: 'for example token'),
          onChanged: (_) => setState(() {}),
        ),
      ],
      if (_authType == 'basic' && _via == 'cloud')
        TextField(key: const ValueKey('custom-username'), controller: _username, decoration: const InputDecoration(labelText: 'User name')),
      if (_via == 'cloud' && _authType != 'none')
        TextField(
          key: const ValueKey('custom-secret'),
          controller: _secret,
          obscureText: true,
          decoration: InputDecoration(labelText: switch (_authType) { 'bearer' => 'Token', 'basic' => 'Password', _ => 'Key' }, helperText: kept),
        ),
      if (_templateHelp case final h? when h.isNotEmpty)
        Padding(padding: const EdgeInsets.only(top: 6), child: Text(h, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35))),
    ]);
  }

  Widget _bridgeBox(BridgeServiceStatus? status) {
    final muted = TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35);
    return Card(
      color: AppColors.surface,
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(
            'On the computer that can reach it, run this in the ARO Bridge folder. ARO Bridge asks for the key there and keeps it, '
            'with the address, on that computer; ARO never sees either.',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(
              child: SelectableText(_command,
                  key: const ValueKey('custom-bridge-command'), style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
            ),
            IconButton(
              tooltip: tr('Copy'),
              icon: const Icon(Icons.copy_rounded, size: 18),
              onPressed: () async {
                await Clipboard.setData(ClipboardData(text: _command));
                if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Copied.')));
              },
            ),
          ]),
          Text('Then restart ARO Bridge.', style: muted),
          if (status != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(status.label,
                  key: const ValueKey('custom-bridge-status'),
                  style: TextStyle(color: status.found && status.online ? AppColors.textSecondary : AppColors.warning, fontSize: 13)),
            ),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final existing = _existing;
    final imp = _import;
    final checked = imp != null && _checkedFor == _fingerprint;
    final muted = TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4);
    final aroCls = {for (final o in imp?.ops ?? const <ToolOp>[]) o.op: o.aroCls};
    final templates = _templates ?? const <ConnectorTemplate>[];
    return Scaffold(
      appBar: AppBar(title: Text(existing?.name ?? 'Custom API')),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
              children: [
                if (existing == null) ...[
                  Text(
                    'Describe the calls ARO may make to an API, or start from a self-hosted tool. You pick what each call does; '
                    'ARO asks you before anything that changes, deletes or costs something.',
                    style: TextStyle(color: AppColors.textSecondary, height: 1.4),
                  ),
                  if (templates.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    const Text('Self-hosted tools', style: TextStyle(fontWeight: FontWeight.w600)),
                    const SizedBox(height: 6),
                    Wrap(spacing: 8, runSpacing: 8, children: [
                      for (final t in templates)
                        Tooltip(
                          message: t.what,
                          child: ChoiceChip(
                            key: ValueKey('custom-template-${t.id}'),
                            label: Text(t.label),
                            selected: _template == t.id,
                            onSelected: _busy ? null : (_) => _useTemplate(t),
                          ),
                        ),
                    ]),
                  ],
                  const SizedBox(height: 12),
                  TextField(key: const ValueKey('custom-name'), controller: _name, decoration: const InputDecoration(labelText: 'Name')),
                  const SizedBox(height: 12),
                  SegmentedButton<String>(
                    key: const ValueKey('custom-via'),
                    segments: const [
                      ButtonSegment(value: 'cloud', label: Text('On the internet'), icon: Icon(Icons.public_rounded)),
                      ButtonSegment(value: 'bridge', label: Text('On my computer'), icon: Icon(Icons.computer_rounded)),
                    ],
                    selected: {_via},
                    onSelectionChanged: _busy
                        ? null
                        : (s) => setState(() {
                              _via = s.first;
                              if (_via == 'bridge' && _authType == 'basic') _authType = 'none';
                            }),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    _via == 'cloud'
                        ? 'ARO\'s cloud calls a public https:// address.'
                        : 'For something on your network (a home server, a NAS, localhost): ARO Bridge on your computer makes the calls.',
                    style: muted,
                  ),
                ] else
                  Text([existing.host, existing.apiLabel].join('  ·  '), style: TextStyle(color: AppColors.textMuted)),
                const SizedBox(height: 8),
                if (_via == 'cloud')
                  TextField(
                    key: const ValueKey('custom-address'),
                    controller: _address,
                    keyboardType: TextInputType.url,
                    decoration: const InputDecoration(labelText: 'Address', hintText: 'https://api.example.com'),
                    onChanged: (_) => setState(() {}),
                  )
                else ...[
                  TextField(
                    key: const ValueKey('custom-service'),
                    controller: _service,
                    decoration: const InputDecoration(labelText: 'Service name in ARO Bridge', hintText: 'homeassistant'),
                    onChanged: (_) => setState(() {}),
                  ),
                  TextField(
                    key: const ValueKey('custom-local-address'),
                    controller: _localAddress,
                    keyboardType: TextInputType.url,
                    decoration: const InputDecoration(labelText: 'Its address on your network', helperText: 'Only used in the command below.'),
                    onChanged: (_) => setState(() {}),
                  ),
                ],
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  key: const ValueKey('custom-auth'),
                  initialValue: _authType,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Key'),
                  items: [
                    const DropdownMenuItem(value: 'none', child: Text('No key')),
                    const DropdownMenuItem(value: 'bearer', child: Text('Token (Authorization: Bearer)')),
                    const DropdownMenuItem(value: 'api_key', child: Text('Key in a header')),
                    if (_via == 'cloud') const DropdownMenuItem(value: 'basic', child: Text('User name and password')),
                  ],
                  onChanged: _busy ? null : (v) => setState(() => _authType = v ?? 'none'),
                ),
                _keyFields(),
                if (_via == 'bridge') ...[const SizedBox(height: 12), _bridgeBox(checked ? imp.bridge : null)],
                const SizedBox(height: 16),
                Row(children: [
                  Expanded(child: Text('Calls (${_calls.length})', style: const TextStyle(fontWeight: FontWeight.w600))),
                  TextButton.icon(
                    key: const ValueKey('custom-add-call'),
                    icon: const Icon(Icons.add_rounded),
                    label: const Text('Add a call'),
                    onPressed: _busy || _calls.length >= 64 ? null : () => _editCall(null),
                  ),
                ]),
                if (_calls.isEmpty) Text('No calls yet.', style: muted),
                for (var i = 0; i < _calls.length; i++)
                  Card(
                    color: AppColors.surface,
                    child: ListTile(
                      key: ValueKey('custom-call-$i'),
                      title: Text('${_calls[i].method} ${_calls[i].path}', style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
                      subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('${_calls[i].name}  ·  ${_calls[i].cls == null ? 'pick what it does' : opClassLabel(_calls[i].cls!)}',
                            style: TextStyle(color: _calls[i].cls == null ? AppColors.warning : AppColors.textMuted, fontSize: 12)),
                        if ((checked ? aroCls[_calls[i].name] : null) case final a? when a != _calls[i].cls)
                          Text('ARO rates it: ${opClassLabel(a)}', style: TextStyle(color: AppColors.warning, fontSize: 12)),
                      ]),
                      trailing: IconButton(
                        tooltip: tr('Remove'),
                        icon: const Icon(Icons.close_rounded, size: 18),
                        onPressed: _busy ? null : () => setState(() => _calls = [..._calls]..removeAt(i)),
                      ),
                      onTap: _busy ? null : () => _editCall(i),
                    ),
                  ),
                const SizedBox(height: 12),
                if (_error != null)
                  Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(_error!, style: TextStyle(color: AppColors.warning))),
                if (checked)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text(
                      'Checked. ARO uses the class you picked for each call; where its own rating differs, it is shown above.',
                      style: muted,
                    ),
                  ),
                Wrap(spacing: 8, children: [
                  OutlinedButton(
                    key: const ValueKey('custom-check'),
                    onPressed: _busy || _calls.isEmpty ? null : _check,
                    child: Text(_busy && !checked ? 'Checking…' : (checked ? 'Check again' : 'Check')),
                  ),
                  FilledButton(
                    key: const ValueKey('custom-connect'),
                    onPressed: _busy || !checked ? null : _connect,
                    child: Text(existing != null ? 'Save' : 'Connect'),
                  ),
                ]),
              ],
            ),
    );
  }
}

/// Edits one call: its name, method, path, query parameters, body fields (or any JSON) and what it does.
class CustomCallScreen extends StatefulWidget {
  final CustomCall? call;

  /// The other calls' names (a name can't be used twice).
  final List<String> taken;
  const CustomCallScreen({super.key, this.call, this.taken = const []});

  @override
  State<CustomCallScreen> createState() => _CustomCallScreenState();
}

class _FieldRow {
  final TextEditingController name;
  String type;
  bool required;
  final String? description;
  _FieldRow(CustomField f)
      : name = TextEditingController(text: f.name),
        type = f.type,
        required = f.required,
        description = f.description;
  CustomField get field => CustomField(name: name.text.trim(), type: type, required: required, description: description);
}

class _CustomCallScreenState extends State<CustomCallScreen> {
  late final _name = TextEditingController(text: widget.call?.name ?? '');
  late final _description = TextEditingController(text: widget.call?.description ?? '');
  late final _path = TextEditingController(text: widget.call?.path ?? '/');
  late String _method = widget.call?.method ?? 'GET';
  late bool _bodyAny = widget.call?.bodyAny ?? false;
  late String? _cls = widget.call?.cls;
  late final List<_FieldRow> _query = [for (final f in widget.call?.query ?? const <CustomField>[]) _FieldRow(f)];
  late final List<_FieldRow> _body = [for (final f in widget.call?.body ?? const <CustomField>[]) _FieldRow(f)];
  String? _error;

  @override
  void dispose() {
    for (final c in [
      _name,
      _description,
      _path,
      for (final r in [..._query, ..._body]) r.name
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  void _done() {
    final call = CustomCall(
      name: _name.text.trim(),
      description: _description.text.trim(),
      method: _method,
      path: _path.text.trim(),
      query: [
        for (final r in _query)
          if (r.name.text.trim().isNotEmpty) r.field
      ],
      body: [
        for (final r in _body)
          if (r.name.text.trim().isNotEmpty) r.field
      ],
      bodyAny: _bodyAny,
      cls: _cls,
    );
    if (call.problem case final p?) return setState(() => _error = p);
    if (widget.taken.any((n) => n.toLowerCase() == call.name.toLowerCase())) return setState(() => _error = 'Another call is called ${call.name}.');
    final inPath = customPathParam.allMatches(call.path).map((m) => m.group(1)).toSet();
    if (call.query.any((q) => inPath.contains(q.name))) return setState(() => _error = 'A query parameter has the same name as a value in the path.');
    Navigator.of(context).pop(call);
  }

  Widget _fields(String kind, List<_FieldRow> rows) => Column(children: [
        for (var i = 0; i < rows.length; i++)
          Row(children: [
            Expanded(
              child: TextField(
                key: ValueKey('field-name-$kind-$i'),
                controller: rows[i].name,
                decoration: const InputDecoration(labelText: 'Name', isDense: true),
              ),
            ),
            const SizedBox(width: 8),
            DropdownButton<String>(
              value: rows[i].type,
              items: [for (final t in customFieldTypes) DropdownMenuItem(value: t, child: Text(t))],
              onChanged: (v) => setState(() => rows[i].type = v ?? 'string'),
            ),
            Tooltip(
              message: 'Required',
              child: Checkbox(value: rows[i].required, onChanged: (v) => setState(() => rows[i].required = v ?? false)),
            ),
            IconButton(
              tooltip: tr('Remove'),
              icon: const Icon(Icons.close_rounded, size: 18),
              onPressed: () => setState(() => rows.removeAt(i).name.dispose()),
            ),
          ]),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton.icon(
            key: ValueKey('call-add-$kind'),
            icon: const Icon(Icons.add_rounded, size: 18),
            label: Text(kind == 'query' ? 'Add a query parameter' : 'Add a body field'),
            onPressed: rows.length >= 30 ? null : () => setState(() => rows.add(_FieldRow(const CustomField(name: '')))),
          ),
        ),
      ]);

  @override
  Widget build(BuildContext context) {
    final muted = TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35);
    final hasBody = customHasBody(_method);
    return Scaffold(
      appBar: AppBar(title: Text(widget.call == null ? 'Add a call' : 'Edit call'), actions: [
        TextButton(key: const ValueKey('call-done'), onPressed: _done, child: const Text('Done')),
      ]),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          TextField(
            key: const ValueKey('call-name'),
            controller: _name,
            decoration: const InputDecoration(labelText: 'Name', hintText: 'get_state', helperText: 'Letters, digits and _.'),
          ),
          TextField(
            key: const ValueKey('call-description'),
            controller: _description,
            maxLines: 2,
            decoration: const InputDecoration(labelText: 'What it does', helperText: 'ARO reads this to know when to use it.'),
          ),
          const SizedBox(height: 8),
          Row(children: [
            DropdownButton<String>(
              key: const ValueKey('call-method'),
              value: _method,
              items: [for (final m in customMethods) DropdownMenuItem(value: m, child: Text(m))],
              onChanged: (v) => setState(() => _method = v ?? 'GET'),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: TextField(
                key: const ValueKey('call-path'),
                controller: _path,
                style: const TextStyle(fontFamily: 'monospace'),
                decoration: const InputDecoration(labelText: 'Path', hintText: '/api/states/{entity_id}'),
              ),
            ),
          ]),
          Text('Write a value in the path as {name}; ARO fills it in.', style: muted),
          const SizedBox(height: 12),
          const Text('Query parameters', style: TextStyle(fontWeight: FontWeight.w600)),
          _fields('query', _query),
          if (hasBody) ...[
            const SizedBox(height: 8),
            const Text('JSON body', style: TextStyle(fontWeight: FontWeight.w600)),
            SwitchListTile(
              key: const ValueKey('call-body-any'),
              contentPadding: EdgeInsets.zero,
              title: const Text('Any JSON object'),
              subtitle: const Text('When the body has no fixed fields. ARO can then check less about it.'),
              value: _bodyAny,
              onChanged: (v) => setState(() => _bodyAny = v),
            ),
            if (!_bodyAny) _fields('body', _body),
          ],
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            key: const ValueKey('call-cls'),
            initialValue: _cls,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'What it does'),
            hint: const Text('Pick one'),
            items: [for (final c in opClasses) DropdownMenuItem(value: c, child: Text('${opClassLabel(c)}  ·  ${opClassRule(c)}'))],
            onChanged: (v) => setState(() => _cls = v),
          ),
          const SizedBox(height: 4),
          Text('ARO follows your pick. After Check, it shows its own rating where it differs.', style: muted),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: TextStyle(color: AppColors.warning))),
        ],
      ),
    );
  }
}
