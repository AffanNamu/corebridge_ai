import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/github_repo.dart';

/// What the user picked in the repository sheet: a GitHub repository, or none (work with tools only).
class RepoChoice {
  final GitHubRepo? repo;
  const RepoChoice(this.repo);
}

/// Opens the code chat for [repo]: the repository chat, or the workspace without a repository.
void openCodeChat(BuildContext context, GitHubRepo? repo, {bool replace = false}) {
  final go = replace ? context.pushReplacement : context.push;
  repo == null ? go('/code/workspace/session') : go('/code/repo', extra: repo);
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
                if (pick == null || !context.mounted || pick.repo == repo) return;
                openCodeChat(context, pick.repo, replace: true);
              },
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 7, 8, 7),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(repo == null ? Icons.folder_off_outlined : Icons.source_outlined, size: 16, color: repo == null ? AppColors.textMuted : AppColors.accentText),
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

/// A sheet to choose the repository: "No repository", then the user's GitHub repositories with search.
/// Without GitHub connected it offers to connect. Returns null when dismissed.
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
  String? _login;
  bool _connected = false;
  String? _error;
  String _query = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      final keys = await ref.read(userSettingsRepositoryProvider).getApiKeys(uid);
      final repos = keys.hasGitHub ? await ref.read(gitHubApiProvider).listRepos(keys.github!) : const <GitHubRepo>[];
      if (!mounted) return;
      setState(() {
        _connected = keys.hasGitHub;
        _login = keys.githubLogin;
        _repos = repos;
      });
    } catch (e) {
      if (mounted) setState(() => (_repos = const [], _error = e.toString().replaceFirst(RegExp(r'^\w*Exception: '), '')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final repos = _repos;
    final q = _query.toLowerCase();
    final shown = repos == null ? const <GitHubRepo>[] : (q.isEmpty ? repos : repos.where((r) => r.fullName.toLowerCase().contains(q)).toList());

    Widget choice({required Widget leading, required String title, String? subtitle, required bool selected, required VoidCallback onTap, Key? key}) =>
        ListTile(
          key: key,
          leading: leading,
          title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
          subtitle: subtitle == null ? null : Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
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
                  child: Text('@${_login ?? 'GitHub'}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                ),
            ]),
          ),
          if (_connected)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
              child: TextField(
                onChanged: (v) => setState(() => _query = v),
                style: TextStyle(color: AppColors.textPrimary),
                decoration: InputDecoration(isDense: true, hintText: 'Search repositories', prefixIcon: Icon(Icons.search_rounded, color: AppColors.textMuted)),
              ),
            ),
          Expanded(
            child: ListView(children: [
              choice(
                key: const ValueKey('repo-none'),
                leading: Icon(Icons.folder_off_outlined, color: AppColors.textMuted),
                title: 'No repository',
                subtitle: 'Build with ARO and your tools, without GitHub',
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
                    Text('Connect GitHub to let ARO read, fix and push code in your repositories.', style: TextStyle(color: AppColors.textSecondary)),
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      key: const ValueKey('repo-connect'),
                      icon: const Icon(Icons.link_rounded),
                      label: const Text('Connect GitHub'),
                      onPressed: () {
                        Navigator.pop(context);
                        context.push('/code/connect');
                      },
                    ),
                  ]),
                )
              else ...[
                if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_error!, style: TextStyle(color: AppColors.error))),
                if (shown.isEmpty && _error == null)
                  Padding(
                    padding: const EdgeInsets.all(20),
                    child: Text(repos.isEmpty ? 'No repositories found. Check which repositories your token can reach.' : 'No repositories match "$_query".',
                        style: TextStyle(color: AppColors.textMuted)),
                  ),
                for (final r in shown)
                  choice(
                    leading: Icon(r.isPrivate ? Icons.lock_outline_rounded : Icons.public_rounded, color: AppColors.textMuted, size: 20),
                    title: r.fullName,
                    subtitle: r.canPush ? 'branch: ${r.defaultBranch}' : "read-only: your token can't push here",
                    selected: widget.current?.fullName == r.fullName,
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
