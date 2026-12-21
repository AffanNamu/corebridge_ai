import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';

/// Admin → Free access: people (by email) who use everything in ARO without credits or plan limits, for testing.
/// The admin is on the list by default. A tester's access starts the first time they use ARO signed in with that
/// email (Google, Apple or a verified email sign-in). Server: aro-admin freeAccessList / freeAccessSet.
class FreeAccessTab extends StatefulWidget {
  final Future<dynamic> Function(String action, [Map<String, dynamic> params]) call;
  const FreeAccessTab({super.key, required this.call});

  @override
  State<FreeAccessTab> createState() => _FreeAccessTabState();
}

class _FreeAccessTabState extends State<FreeAccessTab> {
  final _email = TextEditingController();
  final _note = TextEditingController();
  int? _days;
  List<Map<String, dynamic>>? _people;
  String? _message;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _email.dispose();
    _note.dispose();
    super.dispose();
  }

  void _take(dynamic out) {
    final list = out is Map ? out['people'] : null;
    _people = [for (final p in (list is List ? list : const [])) if (p is Map) Map<String, dynamic>.from(p)];
  }

  Future<void> _load() => _do(() async => _take(await widget.call('freeAccessList')));

  Future<void> _do(Future<void> Function() action, {String? done}) async {
    setState(() => _busy = true);
    try {
      await action();
      if (mounted) setState(() => _message = done);
    } catch (e) {
      if (mounted) setState(() => _message = e.toString().replaceFirst('HttpException: ', '').replaceFirst('Bad state: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _add() async {
    final email = _email.text.trim();
    if (email.isEmpty) return;
    await _do(() async {
      _take(await widget.call('freeAccessSet', {
        'email': email,
        'on': true,
        if (_note.text.trim().isNotEmpty) 'note': _note.text.trim(),
        if (_days != null) 'days': _days,
      }));
      _email.clear();
      _note.clear();
    }, done: '$email can now use everything for free.');
  }

  Future<void> _remove(String email) async {
    final sure = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Remove free access?'),
        content: Text('$email goes back to their normal plan and credits.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Remove')),
        ],
      ),
    );
    if (sure != true) return;
    await _do(() async => _take(await widget.call('freeAccessSet', {'email': email, 'on': false})), done: 'Removed $email.');
  }

  static String _date(dynamic iso) {
    final d = iso is String ? DateTime.tryParse(iso)?.toLocal() : null;
    return d == null ? '' : '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text('Free access', style: text.titleLarge),
          const SizedBox(height: 4),
          Text(
            'People on this list use everything (images, video, 3D, ARO Code, all models) without credits or plan '
            'limits. Add a tester by the email they sign in with; it starts the first time they use ARO.',
            style: text.bodyMedium?.copyWith(color: AppColors.textSecondary),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('free-email'),
            controller: _email,
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            decoration: const InputDecoration(hintText: 'Email address', prefixIcon: Icon(Icons.alternate_email)),
            onSubmitted: (_) => _add(),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _note,
            decoration: const InputDecoration(hintText: 'Note (optional), e.g. QA team'),
          ),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(
              child: DropdownButtonFormField<int?>(
                initialValue: _days,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'For how long'),
                items: const [
                  DropdownMenuItem(value: null, child: Text('No end date')),
                  DropdownMenuItem(value: 7, child: Text('7 days')),
                  DropdownMenuItem(value: 30, child: Text('30 days')),
                  DropdownMenuItem(value: 90, child: Text('90 days')),
                ],
                onChanged: (v) => setState(() => _days = v),
              ),
            ),
            const SizedBox(width: 12),
            FilledButton.icon(
              key: const Key('free-add'),
              onPressed: _busy ? null : _add,
              icon: const Icon(Icons.person_add_alt_1),
              label: const Text('Add'),
            ),
          ]),
          if (_message != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(_message!)),
          const SizedBox(height: 16),
          if (_people == null)
            const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
          else if (_people!.isEmpty)
            Text('Nobody yet.', style: text.bodyMedium?.copyWith(color: AppColors.textMuted))
          else
            ..._people!.map((p) {
              final admin = p['kind'] == 'admin';
              final email = (p['email'] as String?) ?? 'Admin (no email on the account)';
              final active = p['active'] != false;
              final status = [
                if (admin) 'Admin' else if (p['note'] is String) p['note'] as String,
                if (!active) 'Ended' else if (p['expires_at'] != null) 'Until ${_date(p['expires_at'])}' else 'No end date',
                if (!admin) p['linked'] == true ? 'Signed in' : 'Not signed in yet',
              ].join(' · ');
              return Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Material(
                  color: AppColors.surface,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(AppRadii.lg),
                    side: BorderSide(color: AppColors.border),
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: ListTile(
                  leading: Icon(admin ? Icons.shield_outlined : Icons.verified_user_outlined,
                      color: active ? AppColors.accent : AppColors.textMuted),
                  title: Text(email, overflow: TextOverflow.ellipsis),
                  subtitle: Text(status),
                  trailing: admin || p['email'] == null
                      ? null
                      : IconButton(
                          tooltip: 'Remove',
                          icon: const Icon(Icons.remove_circle_outline),
                          onPressed: _busy ? null : () => _remove(p['email'] as String),
                        ),
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }
}
