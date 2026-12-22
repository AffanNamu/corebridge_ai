import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../../domain/entities/aro_profile.dart';

/// Settings → Your profile (platform stage 9): the details ARO may use for applications, and the Applications list.
/// A task uses the profile only after the user agrees on that task, and only the parts they tick.
class ProfileScreen extends ConsumerWidget {
  const ProfileScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final jobs = ref.read(jobsClientProvider);
    final assets = ref.read(assetsClientProvider);
    return ProfileView(
      load: jobs.profile,
      save: jobs.saveProfile,
      remove: jobs.deleteProfile,
      applications: jobs.applications,
      updateApplication: jobs.updateApplication,
      deleteApplication: jobs.deleteApplication,
      libraryDocuments: () async => [
        for (final a in await assets.listAssets(kind: AssetKind.document, limit: 100)) (id: a.id, title: a.title),
      ],
    );
  }
}

typedef LibraryDoc = ({String id, String title});

/// The screen itself; the calls are passed in so it can be tested without a network.
class ProfileView extends StatefulWidget {
  final Future<AroProfile> Function() load;
  final Future<AroProfile> Function(Map<String, dynamic> data, int version) save;
  final Future<void> Function() remove;
  final Future<List<AroApplication>> Function() applications;
  final Future<void> Function(String id, Map<String, dynamic> patch) updateApplication;
  final Future<void> Function(String id) deleteApplication;
  final Future<List<LibraryDoc>> Function() libraryDocuments;
  final int initialTab;

  const ProfileView({
    super.key,
    required this.load,
    required this.save,
    required this.remove,
    required this.applications,
    required this.updateApplication,
    required this.deleteApplication,
    required this.libraryDocuments,
    this.initialTab = 0,
  });

  @override
  State<ProfileView> createState() => _ProfileViewState();
}

String _message(Object e) => e is HttpException ? e.message : "Couldn't reach ARO. Check your connection and try again.";

class _ProfileViewState extends State<ProfileView> {
  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      initialIndex: widget.initialTab,
      child: Scaffold(
        backgroundColor: AppColors.canvas,
        appBar: AppBar(
          title: const Text('Your profile'),
          bottom: TabBar(
            labelColor: AppColors.textPrimary,
            unselectedLabelColor: AppColors.textMuted,
            indicatorColor: AppColors.accent,
            tabs: const [Tab(key: ValueKey('tab-profile'), text: 'Profile'), Tab(key: ValueKey('tab-applications'), text: 'Applications')],
          ),
        ),
        body: TabBarView(children: [
          _ProfileEditor(view: widget),
          _ApplicationsList(view: widget),
        ]),
      ),
    );
  }
}

// ------------------------------------------------------------------ profile

class _ProfileEditor extends StatefulWidget {
  final ProfileView view;
  const _ProfileEditor({required this.view});

  @override
  State<_ProfileEditor> createState() => _ProfileEditorState();
}

class _ProfileEditorState extends State<_ProfileEditor> with AutomaticKeepAliveClientMixin {
  static const _textFields = [
    ('full', 'Full name', 1),
    ('email', 'Email', 1),
    ('phone', 'Phone', 1),
    ('city', 'Town or city', 1),
    ('country', 'Country', 1),
    ('headline', 'About you, in a line or two', 3),
  ];
  final _c = {for (final f in _textFields) f.$1: TextEditingController()};
  final _skill = TextEditingController();
  Map<String, dynamic> _data = {};
  int _version = 0;
  bool _loading = true;
  bool _busy = false;
  String? _error;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  @override
  void dispose() {
    for (final c in _c.values) {
      c.dispose();
    }
    _skill.dispose();
    super.dispose();
  }

  void _fill(AroProfile p) {
    _data = Map<String, dynamic>.from(p.data);
    _version = p.version;
    _c['full']!.text = p.nested('name', 'full');
    _c['email']!.text = p.text('email');
    _c['phone']!.text = p.text('phone');
    _c['city']!.text = p.nested('location', 'city');
    _c['country']!.text = p.nested('location', 'country');
    _c['headline']!.text = p.text('headline');
  }

  Future<void> _reload() async {
    try {
      final p = await widget.view.load();
      if (!mounted) return;
      setState(() {
        _fill(p);
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => (_loading = false, _error = _message(e)));
    }
  }

  /// The profile as the server takes it: empty fields left out.
  Map<String, dynamic> _collect() {
    String t(String k) => _c[k]!.text.trim();
    final out = <String, dynamic>{};
    final name = {...?(_data['name'] as Map?)?.cast<String, dynamic>()};
    name['full'] = t('full');
    name.removeWhere((_, v) => v == null || (v is String && v.isEmpty));
    if (name.isNotEmpty) out['name'] = name;
    if (t('email').isNotEmpty) out['email'] = t('email');
    if (t('phone').isNotEmpty) out['phone'] = t('phone');
    final loc = {...?(_data['location'] as Map?)?.cast<String, dynamic>(), 'city': t('city'), 'country': t('country')};
    loc.removeWhere((_, v) => v == null || (v is String && v.isEmpty));
    if (loc.isNotEmpty) out['location'] = loc;
    if (t('headline').isNotEmpty) out['headline'] = t('headline');
    for (final k in ['links', 'education', 'work', 'skills', 'languages', 'answers', 'documents']) {
      final v = _data[k];
      if (v is List && v.isNotEmpty) out[k] = v;
    }
    return out;
  }

  Future<void> _save() async {
    setState(() => (_busy = true, _error = null));
    try {
      final p = await widget.view.save(_collect(), _version);
      if (!mounted) return;
      setState(() => _fill(p));
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Profile saved.')));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _deleteAll() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Delete your profile?'),
        content: const Text('ARO forgets these details. Tasks that are running keep what you agreed to share with them. Your Library files stay.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(d, true), child: const Text('Delete')),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => _busy = true);
    try {
      await widget.view.remove();
      await _reload();
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  List<Map<String, dynamic>> _rows(String k) => [for (final r in (_data[k] as List? ?? const [])) Map<String, dynamic>.from(r as Map)];

  Future<Map<String, dynamic>?> _editRow(String title, List<(String, String, int)> fields, [Map<String, dynamic>? initial]) {
    final cs = {for (final f in fields) f.$1: TextEditingController(text: '${initial?[f.$1] ?? ''}')};
    return showDialog<Map<String, dynamic>>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            for (final f in fields)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: TextField(
                  key: ValueKey('row-${f.$1}'),
                  controller: cs[f.$1],
                  minLines: 1,
                  maxLines: f.$3,
                  decoration: InputDecoration(labelText: f.$2, isDense: true),
                ),
              ),
          ]),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')),
          FilledButton(
            key: const ValueKey('row-done'),
            onPressed: () {
              final m = {for (final e in cs.entries) if (e.value.text.trim().isNotEmpty) e.key: e.value.text.trim()};
              Navigator.pop(d, m);
            },
            child: const Text('Done'),
          ),
        ],
      ),
    );
  }

  Future<void> _addOrEdit(String k, String title, List<(String, String, int)> fields, bool Function(Map<String, dynamic>) valid, [int? index]) async {
    final rows = _rows(k);
    final m = await _editRow(title, fields, index == null ? null : rows[index]);
    if (m == null || !valid(m)) return;
    setState(() {
      if (index == null) {
        rows.add(m);
      } else {
        rows[index] = m;
      }
      _data[k] = rows;
    });
  }

  void _removeAt(String k, int i) => setState(() => _data[k] = _rows(k)..removeAt(i));

  Future<void> _pickDocument() async {
    List<LibraryDoc> docs;
    try {
      docs = await widget.view.libraryDocuments();
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
      return;
    }
    if (!mounted) return;
    final have = {for (final d in _rows('documents')) d['asset_id']};
    final pick = await showModalBottomSheet<LibraryDoc>(
      context: context,
      backgroundColor: AppColors.surface,
      builder: (s) => SafeArea(
        child: docs.isEmpty
            ? Padding(
                padding: const EdgeInsets.all(20),
                child: Text('No documents in your Library yet. Upload your CV in a chat or in the Library, then add it here.',
                    style: TextStyle(color: AppColors.textSecondary)),
              )
            : ListView(shrinkWrap: true, children: [
                for (final d in docs.where((d) => !have.contains(d.id)))
                  ListTile(
                    leading: Icon(Icons.description_outlined, color: AppColors.textSecondary),
                    title: Text(d.title, style: TextStyle(color: AppColors.textPrimary)),
                    onTap: () => Navigator.pop(s, d),
                  ),
              ]),
      ),
    );
    if (pick == null) return;
    setState(() => _data['documents'] = [..._rows('documents'), {'asset_id': pick.id, 'label': pick.title}]);
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    if (_loading) return const Center(child: CircularProgressIndicator());
    final skills = [for (final s in (_data['skills'] as List? ?? const [])) '$s'];
    return Column(children: [
      Expanded(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
          children: [
            _note(),
            if (_error != null) _errorBox(_error!),
            _section('About you', [
              for (final f in _textFields)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: TextField(
                    key: ValueKey('profile-${f.$1}'),
                    controller: _c[f.$1],
                    minLines: 1,
                    maxLines: f.$3,
                    keyboardType: f.$1 == 'email' ? TextInputType.emailAddress : f.$1 == 'phone' ? TextInputType.phone : TextInputType.text,
                    decoration: InputDecoration(labelText: f.$2, isDense: true),
                  ),
                ),
            ]),
            _listSection(
              'Education', 'education', Icons.school_outlined,
              (r) => [r['qualification'], r['field']].whereType<String>().join(', ').isEmpty ? '${r['school']}' : '${[r['qualification'], r['field']].whereType<String>().join(', ')} · ${r['school']}',
              (r) => _when(r),
              () => _addOrEdit('education', 'Education', const [('school', 'School or university', 1), ('qualification', 'Qualification', 1), ('field', 'Subject', 1), ('start', 'From (year)', 1), ('end', 'To (year, or now)', 1), ('grade', 'Grade', 1)], (m) => (m['school'] ?? '').toString().isNotEmpty),
              (i) => _addOrEdit('education', 'Education', const [('school', 'School or university', 1), ('qualification', 'Qualification', 1), ('field', 'Subject', 1), ('start', 'From (year)', 1), ('end', 'To (year, or now)', 1), ('grade', 'Grade', 1)], (m) => (m['school'] ?? '').toString().isNotEmpty, i),
            ),
            _listSection(
              'Work history', 'work', Icons.work_outline_rounded,
              (r) => '${r['title']} · ${r['organisation']}',
              (r) => _when(r),
              () => _addOrEdit('work', 'Work', _workFields, (m) => (m['title'] ?? '').toString().isNotEmpty && (m['organisation'] ?? '').toString().isNotEmpty),
              (i) => _addOrEdit('work', 'Work', _workFields, (m) => (m['title'] ?? '').toString().isNotEmpty && (m['organisation'] ?? '').toString().isNotEmpty, i),
            ),
            _section('Skills', [
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final s in skills)
                  InputChip(label: Text(s), onDeleted: () => setState(() => _data['skills'] = [...skills]..remove(s))),
              ]),
              const SizedBox(height: 8),
              TextField(
                key: const ValueKey('profile-skill'),
                controller: _skill,
                decoration: const InputDecoration(labelText: 'Add a skill', isDense: true, suffixIcon: Icon(Icons.add_rounded)),
                onSubmitted: (v) {
                  final s = v.trim();
                  if (s.isEmpty || skills.contains(s)) return;
                  setState(() {
                    _data['skills'] = [...skills, s];
                    _skill.clear();
                  });
                },
              ),
            ]),
            _listSection(
              'Languages', 'languages', Icons.translate_rounded,
              (r) => '${r['language']}',
              (r) => r['level'] as String?,
              () => _addOrEdit('languages', 'Language', const [('language', 'Language', 1), ('level', 'Level (e.g. fluent)', 1)], (m) => (m['language'] ?? '').toString().isNotEmpty),
              (i) => _addOrEdit('languages', 'Language', const [('language', 'Language', 1), ('level', 'Level (e.g. fluent)', 1)], (m) => (m['language'] ?? '').toString().isNotEmpty, i),
            ),
            _listSection(
              'Standard answers', 'answers', Icons.question_answer_outlined,
              (r) => '${r['question']}',
              (r) => r['answer'] as String?,
              () => _addOrEdit('answers', 'Standard answer', const [('question', 'Question', 2), ('answer', 'Your answer', 6)], (m) => (m['question'] ?? '').toString().isNotEmpty && (m['answer'] ?? '').toString().isNotEmpty),
              (i) => _addOrEdit('answers', 'Standard answer', const [('question', 'Question', 2), ('answer', 'Your answer', 6)], (m) => (m['question'] ?? '').toString().isNotEmpty && (m['answer'] ?? '').toString().isNotEmpty, i),
              hint: 'Answers you give often, such as "Why do you want this role?". ARO uses them as written.',
            ),
            _listSection(
              'Documents', 'documents', Icons.description_outlined,
              (r) => '${r['label']}',
              (_) => 'From your Library',
              _pickDocument,
              null,
              hint: 'Your CV and other files from your Library. ARO asks before every upload.',
              addLabel: 'Add from Library',
            ),
            const SizedBox(height: 8),
            TextButton.icon(
              key: const ValueKey('profile-delete'),
              onPressed: _busy || _version == 0 ? null : _deleteAll,
              icon: Icon(Icons.delete_outline_rounded, color: _version == 0 ? AppColors.textMuted : AppColors.error),
              label: Text('Delete my profile', style: TextStyle(color: _version == 0 ? AppColors.textMuted : AppColors.error)),
            ),
          ],
        ),
      ),
      SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
          child: SizedBox(
            width: double.infinity,
            child: FilledButton(
              key: const ValueKey('profile-save'),
              onPressed: _busy ? null : _save,
              child: Text(_busy ? 'Saving…' : 'Save profile'),
            ),
          ),
        ),
      ),
    ]);
  }

  static const _workFields = [('title', 'Job title', 1), ('organisation', 'Employer', 1), ('start', 'From (YYYY-MM)', 1), ('end', 'To (YYYY-MM, or now)', 1), ('summary', 'What you did', 4)];

  String? _when(Map<String, dynamic> r) {
    final s = r['start'], e = r['end'];
    if (s == null && e == null) return null;
    return '${s ?? '?'} – ${e ?? '?'}';
  }

  Widget _note() => Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: AppColors.accent.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(AppRadii.md),
          border: Border.all(color: AppColors.accent.withValues(alpha: 0.3)),
        ),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.lock_outline_rounded, size: 18, color: AppColors.accentText),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              'ARO uses these details only for application tasks, and only after you say yes on that task. '
              'Never put card numbers, bank details or passwords here: ARO refuses them, and you type those yourself on the site.',
              style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, height: 1.35),
            ),
          ),
        ]),
      );

  Widget _errorBox(String text) => Container(
        key: const ValueKey('profile-error'),
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(color: AppColors.error.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(AppRadii.sm)),
        child: Text(text, style: TextStyle(color: AppColors.error, fontSize: 13)),
      );

  Widget _section(String title, List<Widget> children, {Widget? action, String? hint}) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        // A Material (not a coloured box), so the rows' ink shows.
        child: Material(
          color: AppColors.surface,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: BorderSide(color: AppColors.border)),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(child: Text(title, style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w700))),
                if (action != null) action,
              ]),
              if (hint != null) ...[
                const SizedBox(height: 2),
                Text(hint, style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.3)),
              ],
              const SizedBox(height: 10),
              ...children,
            ]),
          ),
        ),
      );

  Widget _listSection(
    String title,
    String k,
    IconData icon,
    String Function(Map<String, dynamic>) line,
    String? Function(Map<String, dynamic>) sub,
    VoidCallback add,
    void Function(int)? edit, {
    String? hint,
    String addLabel = 'Add',
  }) {
    final rows = _rows(k);
    return _section(
      title,
      [
        if (rows.isEmpty) Text('Nothing yet.', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
        for (final (i, r) in rows.indexed)
          ListTile(
            key: ValueKey('$k-$i'),
            contentPadding: EdgeInsets.zero,
            dense: true,
            leading: Icon(icon, size: 20, color: AppColors.textSecondary),
            title: Text(line(r), maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 13.5)),
            subtitle: sub(r) == null ? null : Text(sub(r)!, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            onTap: edit == null ? null : () => edit(i),
            trailing: IconButton(
              tooltip: tr('Remove'),
              icon: Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
              onPressed: () => _removeAt(k, i),
            ),
          ),
      ],
      hint: hint,
      action: TextButton.icon(key: ValueKey('add-$k'), onPressed: add, icon: const Icon(Icons.add_rounded, size: 18), label: Text(addLabel)),
    );
  }
}

// ------------------------------------------------------------------ applications

class _ApplicationsList extends StatefulWidget {
  final ProfileView view;
  const _ApplicationsList({required this.view});

  @override
  State<_ApplicationsList> createState() => _ApplicationsListState();
}

class _ApplicationsListState extends State<_ApplicationsList> with AutomaticKeepAliveClientMixin {
  List<AroApplication>? _list;
  String? _error;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  Future<void> _reload() async {
    try {
      final l = await widget.view.applications();
      if (mounted) setState(() => (_list = l, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    }
  }

  Future<void> _run(Future<void> Function() f) async {
    try {
      await f();
      await _reload();
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final list = _list;
    if (list == null && _error == null) return const Center(child: CircularProgressIndicator());
    return RefreshIndicator(
      onRefresh: _reload,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        children: [
          if (_error != null)
            Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(_error!, style: TextStyle(color: AppColors.error))),
          if (list != null && list.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 40),
              child: Column(children: [
                Icon(Icons.assignment_outlined, size: 40, color: AppColors.textMuted),
                const SizedBox(height: 10),
                Text('No applications yet', style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                Text(
                  'Ask ARO in a chat, for example: "Apply for the junior developer job at https://… using my profile". '
                  'Every application ARO works on is listed here.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
                ),
              ]),
            ),
          for (final a in list ?? const <AroApplication>[]) _card(a),
        ],
      ),
    );
  }

  Color _statusColor(String s) => switch (s) {
        'submitted' => AppColors.success,
        'unknown' => AppColors.warning,
        'failed' => AppColors.error,
        _ => AppColors.textMuted,
      };

  Widget _card(AroApplication a) {
    final meta = [
      applicationSkillLabel(a.skill),
      opportunityLabel(a.opportunity),
      if (a.deadline != null) 'Closes ${a.deadline}',
      if (a.eligibility == 'likely_eligible') 'Likely eligible' else 'Eligibility: check it',
    ];
    return Container(
      key: ValueKey('application-${a.id}'),
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.fromLTRB(14, 12, 6, 12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            PlainText(a.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 14.5, fontWeight: FontWeight.w700)),
            if (a.organisation != null) PlainText(a.organisation!, style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
            const SizedBox(height: 6),
            Row(children: [
              Container(width: 8, height: 8, decoration: BoxDecoration(color: _statusColor(a.status), shape: BoxShape.circle)),
              const SizedBox(width: 6),
              Flexible(child: Text(applicationStatusLabel(a.status), style: TextStyle(color: AppColors.textPrimary, fontSize: 12.5, fontWeight: FontWeight.w600))),
            ]),
            if (a.reference != null) Text('Reference ${a.reference}', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
            const SizedBox(height: 4),
            Text(meta.join(' · '), style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            if (a.notes != null && a.notes!.isNotEmpty) ...[
              const SizedBox(height: 4),
              PlainText(a.notes!, maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5, height: 1.3)),
            ],
          ]),
        ),
        PopupMenuButton<String>(
          key: ValueKey('application-menu-${a.id}'),
          icon: Icon(Icons.more_vert_rounded, color: AppColors.textMuted),
          onSelected: (v) => switch (v) {
            'submitted' || 'withdrawn' => _run(() => widget.view.updateApplication(a.id, {'status': v})),
            'delete' => _run(() => widget.view.deleteApplication(a.id)),
            _ => null,
          },
          itemBuilder: (_) => [
            if (a.status != 'submitted') const PopupMenuItem(value: 'submitted', child: Text('I checked: it was sent')),
            if (a.status != 'withdrawn') const PopupMenuItem(value: 'withdrawn', child: Text('Mark as withdrawn')),
            const PopupMenuItem(value: 'delete', child: Text('Remove from the list')),
          ],
        ),
      ]),
    );
  }
}
