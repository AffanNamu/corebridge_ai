import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../data/remote/github/github_api.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/entities/aro_connection.dart';
import '../../domain/entities/github_repo.dart';
import 'composer_attachments.dart';

/// What the user picked in the repository sheet: a repository on GitHub, GitLab or Bitbucket, or none (work with tools only).
class RepoChoice {
  final GitHubRepo? repo;

  /// The user just created [repo] in ARO to build something from scratch.
  final bool isNew;
  const RepoChoice(this.repo, {this.isNew = false});
}

/// A repository ARO just created: its chat starts by planning the project (README.md and PLAN.md).
class NewProjectRepo {
  final GitHubRepo repo;
  const NewProjectRepo(this.repo);
}

/// A repository the user asked for by name in a chat ("open bakery-site and add a contact page"): its chat opens,
/// sends [task] if there is one, and carries what was said before ([carried], from [carriedFrom]).
class OpenRepoRequest {
  final GitHubRepo repo;
  final String task;
  final String? carried;
  final String? carriedFrom;

  /// Just created in ARO for this task: the chat starts by planning the project.
  final bool isNew;

  /// Messages that were waiting in the chat this came from: they go on waiting there.
  final List<OutgoingMessage> waiting;
  const OpenRepoRequest(this.repo, {this.task = '', this.carried, this.carriedFrom, this.isNew = false, this.waiting = const []});
}

/// A repository as the server's `open_repo` event names it.
GitHubRepo repoFromEvent(Map<String, dynamic> m) => GitHubRepo.fromConnect(m, connectionId: m['connectionId'] as String?);

/// The conversation so far, for the chat of the repository opened next: the user's messages and ARO's answers.
String carriedConversation(List<AgentTimelineItem> items, {int maxChars = 6000}) {
  final lines = <String>[
    for (final t in items)
      if (t.kind == 'user' && t.text.trim().isNotEmpty)
        'User: ${t.text.trim()}'
      else if (t.kind == 'text' && t.text.trim().isNotEmpty)
        'ARO: ${t.text.trim()}',
  ];
  final all = lines.join('\n');
  return all.length > maxChars ? all.substring(all.length - maxChars) : all;
}

/// Acts on an `open_repo` event: opens that repository's chat in place of this one, or first asks which one when
/// the name fits more than one.
Future<void> openRepoFromChat(BuildContext context, Map<String, dynamic> data,
    {String? carried, String? carriedFrom, bool replace = true, List<OutgoingMessage> waiting = const []}) async {
  final task = (data['task'] as String? ?? '').trim();
  GitHubRepo? repo;
  final one = data['repo'];
  if (one is Map) {
    repo = repoFromEvent(Map<String, dynamic>.from(one));
  } else {
    final choices = [
      for (final c in (data['choices'] as List? ?? const []))
        if (c is Map) repoFromEvent(Map<String, dynamic>.from(c)),
    ];
    if (choices.isEmpty) return;
    repo = await showModalBottomSheet<GitHubRepo>(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheet) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 6),
            child: Text('Which repository?', style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700)),
          ),
          for (final r in choices)
            ListTile(
              key: ValueKey('open-choice-${r.fullName}'),
              leading: Icon(Icons.source_outlined, color: AppColors.accentText),
              title: Text(r.fullName, style: TextStyle(color: AppColors.textPrimary)),
              subtitle: Text(r.platform, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              onTap: () => Navigator.of(sheet).pop(r),
            ),
          const SizedBox(height: 8),
        ]),
      ),
    );
  }
  if (repo == null || !context.mounted) return;
  final request = OpenRepoRequest(repo, task: task, carried: carried, carriedFrom: carriedFrom, waiting: waiting);
  if (replace) {
    context.pushReplacement('/code/repo', extra: request);
  } else {
    context.push('/code/repo', extra: request);
  }
}

/// Opens the code chat for [repo]: the repository chat, or the workspace without a repository.
void openCodeChat(BuildContext context, GitHubRepo? repo, {bool replace = false, bool newProject = false}) {
  final go = replace ? context.pushReplacement : context.push;
  if (repo == null) {
    go('/code/workspace/session');
  } else {
    go('/code/repo', extra: newProject ? NewProjectRepo(repo) : repo);
  }
}

/// The repository a code chat works in, shown at the top of the chat like the model picker.
/// Tapping it opens [showRepoPicker]; choosing another repository (or none) opens that chat in place of this one.
class RepoPickerChip extends ConsumerWidget {
  final GitHubRepo? repo;

  /// Off while ARO is working, so the chat isn't left half-way.
  final bool enabled;

  const RepoPickerChip({super.key, this.repo, this.enabled = true});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final label = repo?.fullName ?? 'No repository';
    return Material(
      color: AppColors.surface,
      shape: StadiumBorder(side: BorderSide(color: AppColors.border)),
      child: InkWell(
        key: const ValueKey('repo-picker'),
        customBorder: const StadiumBorder(),
        onTap: !enabled
            ? null
            : () async {
                final pick = await showRepoPicker(context, ref, current: repo);
                if (pick == null || !context.mounted || (pick.repo == repo && !pick.isNew)) return;
                openCodeChat(context, pick.repo, replace: true, newProject: pick.isNew);
              },
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 7, 8, 7),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(repo == null ? Icons.folder_off_outlined : Icons.source_outlined,
                size: 16, color: repo == null ? AppColors.textMuted : AppColors.accentText),
            const SizedBox(width: 6),
            Flexible(
              child: Text(label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: AppColors.textPrimary, fontSize: 13, fontWeight: FontWeight.w600)),
            ),
            Icon(Icons.keyboard_arrow_down_rounded, size: 18, color: AppColors.textMuted),
          ]),
        ),
      ),
    );
  }
}

/// A sheet to choose the repository: "No repository", then the user's GitHub, GitLab and Bitbucket repositories with search.
/// Without a code host connected it offers to connect. Returns null when dismissed.
Future<RepoChoice?> showRepoPicker(BuildContext context, WidgetRef ref, {GitHubRepo? current}) {
  return showModalBottomSheet<RepoChoice>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surfaceRaised,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
    builder: (_) => _RepoSheet(current: current),
  );
}

class _RepoSheet extends ConsumerStatefulWidget {
  final GitHubRepo? current;
  const _RepoSheet({this.current});

  @override
  ConsumerState<_RepoSheet> createState() => _RepoSheetState();
}

class _RepoSheetState extends ConsumerState<_RepoSheet> {
  List<GitHubRepo>? _repos;
  String? _error;
  String _query = '';

  /// The user's code-host connections (aro-connect): GitHub first, then GitLab and Bitbucket accounts.
  List<AroConnection> _connections = const [];

  bool get _connected => _connections.isNotEmpty;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    final client = ref.read(connectClientProvider);
    final repos = <GitHubRepo>[];
    final problems = <String>[];
    var connections = <AroConnection>[];
    try {
      final github = await client.github(uid, ref.read(userSettingsRepositoryProvider));
      final others = (await client.list(kind: 'source')).where((c) => c.provider != 'github').toList();
      connections = [if (github != null) github, ...others];
      for (final c in connections) {
        if (c.needsReauth) {
          problems.add('${_label(c)} refused the saved key. Connect again: Settings → Connections.');
          continue;
        }
        try {
          repos.addAll(c.provider == 'github' ? await ref.read(gitHubApiProvider).listRepos(c.id) : await client.repos(c));
        } catch (e) {
          problems.add('${_label(c)}: ${'$e'.replaceFirst(RegExp(r'^\w*Exception: '), '')}');
        }
      }
    } catch (e) {
      problems.add('$e'.replaceFirst(RegExp(r'^\w*Exception: '), ''));
    }
    if (!mounted) return;
    setState(() {
      _connections = connections;
      _repos = repos;
      _error = problems.isEmpty ? null : problems.join('\n');
    });
  }

  static String _label(AroConnection c) => switch (c.provider) {
        'github' => 'GitHub',
        'bitbucket' => 'Bitbucket',
        _ => c.host == 'gitlab.com' ? 'GitLab' : 'GitLab (${c.host})',
      };

  Future<void> _createRepo(AroConnection connection) async {
    final created = await showDialog<GitHubRepo>(
      context: context,
      builder: (_) => NewRepoDialog(
        where: _label(connection),
        create: (name, description, isPrivate) => connection.provider == 'github'
            ? ref.read(gitHubApiProvider).createRepo(connection.id, name: name, description: description, isPrivate: isPrivate)
            : ref.read(connectClientProvider).createRepo(connection, name: name, description: description, isPrivate: isPrivate),
      ),
    );
    if (created != null && mounted) Navigator.pop(context, RepoChoice(created, isNew: true));
  }

  @override
  Widget build(BuildContext context) {
    final repos = _repos;
    final q = _query.toLowerCase();
    final shown = repos == null ? const <GitHubRepo>[] : (q.isEmpty ? repos : repos.where((r) => r.fullName.toLowerCase().contains(q)).toList());
    final manyHosts = _connections.length > 1;

    Widget choice(
            {required Widget leading, required String title, String? subtitle, required bool selected, required VoidCallback onTap, Key? key}) =>
        ListTile(
          key: key,
          leading: leading,
          title:
              Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
          subtitle: subtitle == null
              ? null
              : Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          trailing: selected ? Icon(Icons.check_rounded, color: AppColors.accentText) : null,
          onTap: onTap,
        );

    return SafeArea(
      child: SizedBox(
        height: MediaQuery.of(context).size.height * 0.72,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 16, 12, 4),
            child: Row(children: [
              Expanded(child: Text('Work in', style: Theme.of(context).textTheme.titleLarge)),
              if (_connected)
                TextButton(
                  onPressed: () {
                    Navigator.pop(context);
                    context.push('/code/connect');
                  },
                  child: Text(manyHosts ? 'Connections' : '@${_connections.first.login}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                ),
            ]),
          ),
          if (_connected)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
              child: TextField(
                onChanged: (v) => setState(() => _query = v),
                style: TextStyle(color: AppColors.textPrimary),
                decoration: InputDecoration(
                    isDense: true, hintText: 'Search repositories', prefixIcon: Icon(Icons.search_rounded, color: AppColors.textMuted)),
              ),
            ),
          Expanded(
            child: ListView(children: [
              choice(
                key: const ValueKey('repo-none'),
                leading: Icon(Icons.folder_off_outlined, color: AppColors.textMuted),
                title: 'No repository',
                subtitle: 'Build with ARO and your tools, without a code host',
                selected: widget.current == null,
                onTap: () => Navigator.pop(context, const RepoChoice(null)),
              ),
              const Divider(height: 1),
              if (repos == null)
                const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))
              else if (!_connected)
                Padding(
                  padding: const EdgeInsets.all(20),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('Connect GitHub, GitLab or Bitbucket to let ARO read, fix and push code in your repositories.',
                        style: TextStyle(color: AppColors.textSecondary)),
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      key: const ValueKey('repo-connect'),
                      icon: const Icon(Icons.link_rounded),
                      label: const Text('Connect a code host'),
                      onPressed: () {
                        Navigator.pop(context);
                        context.push('/code/connect');
                      },
                    ),
                  ]),
                )
              else ...[
                for (final c in _connections.where((c) => !c.needsReauth))
                  choice(
                    key: ValueKey(c.provider == 'github' ? 'repo-new' : 'repo-new-${c.id}'),
                    leading: Icon(Icons.add_circle_outline_rounded, color: AppColors.accentText),
                    title: manyHosts ? 'New repository on ${_label(c)}' : 'New repository',
                    subtitle: 'ARO creates it on your ${_label(c)} and builds your idea from scratch',
                    selected: false,
                    onTap: () => _createRepo(c),
                  ),
                const Divider(height: 1),
                if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_error!, style: TextStyle(color: AppColors.error))),
                if (shown.isEmpty && _error == null)
                  Padding(
                    padding: const EdgeInsets.all(20),
                    child: Text(
                        repos.isEmpty ? 'No repositories found. Check which repositories your token can reach.' : 'No repositories match "$_query".',
                        style: TextStyle(color: AppColors.textMuted)),
                  ),
                for (final r in shown)
                  choice(
                    leading: Icon(r.isPrivate ? Icons.lock_outline_rounded : Icons.public_rounded, color: AppColors.textMuted, size: 20),
                    title: r.fullName,
                    subtitle: [
                      if (manyHosts) r.platform,
                      r.canPush ? 'branch: ${r.defaultBranch}' : "read-only: your token can't push here",
                    ].join(' · '),
                    selected: widget.current?.fullName == r.fullName && widget.current?.provider == r.provider,
                    onTap: () => Navigator.pop(context, RepoChoice(r)),
                  ),
              ],
            ]),
          ),
        ]),
      ),
    );
  }
}

typedef CreateRepo = Future<GitHubRepo> Function(String name, String? description, bool isPrivate);

/// Name, description and visibility for a new repository. Returns the created repository, or null when cancelled.
class NewRepoDialog extends StatefulWidget {
  final CreateRepo create;

  /// The host it is created on, shown in the title (GitHub, GitLab).
  final String? where;
  const NewRepoDialog({super.key, required this.create, this.where});

  @override
  State<NewRepoDialog> createState() => _NewRepoDialogState();
}

class _NewRepoDialogState extends State<NewRepoDialog> {
  final _name = TextEditingController();
  final _description = TextEditingController();
  bool _private = true;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final problem = GitHubApi.repoNameProblem(_name.text);
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final repo = await widget.create(_name.text.trim(), _description.text.trim(), _private);
      if (mounted) Navigator.pop(context, repo);
    } catch (e) {
      if (mounted) setState(() => (_busy = false, _error = e.toString().replaceFirst(RegExp(r'^\w*Exception: '), '')));
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: AppColors.surfaceRaised,
      title: Text(widget.where == null ? 'New repository' : 'New repository on ${widget.where}'),
      content: SingleChildScrollView(
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          TextField(
            key: const ValueKey('new-repo-name'),
            controller: _name,
            autofocus: true,
            decoration: const InputDecoration(labelText: 'Name', hintText: 'my-new-app'),
            onSubmitted: (_) => _submit(),
          ),
          const SizedBox(height: 8),
          TextField(
            key: const ValueKey('new-repo-description'),
            controller: _description,
            decoration: const InputDecoration(labelText: 'Short description (optional)'),
          ),
          const SizedBox(height: 8),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: _private,
            onChanged: _busy ? null : (v) => setState(() => _private = v),
            title: const Text('Private'),
            subtitle: Text(_private ? 'Only you (and people you invite) can see it.' : 'Anyone on the internet can see it.',
                style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ),
          Text('Next, describe what you want built. ARO writes README.md and PLAN.md first, then builds it step by step.',
              style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(_error!, style: TextStyle(color: AppColors.error))),
        ]),
      ),
      actions: [
        TextButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          key: const ValueKey('new-repo-create'),
          onPressed: _busy ? null : _submit,
          child: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Create'),
        ),
      ],
    );
  }
}
