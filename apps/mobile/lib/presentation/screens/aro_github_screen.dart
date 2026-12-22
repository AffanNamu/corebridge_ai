import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/di/providers.dart';
import '../../core/network/aro_keys_client.dart';
import '../../core/theme/app_theme.dart';
import '../widgets/shell_menu_button.dart';
import '../widgets/glass.dart';

/// The workflow file people add to their repository (`.github/workflows/aro.yml`).
const aroWorkflowYaml = '''name: ARO
on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  pull_request_review:
    types: [submitted]
  issues:
    types: [opened, assigned]

permissions:
  contents: write
  issues: write
  pull-requests: write

jobs:
  aro:
    if: contains(github.event.comment.body || github.event.review.body || github.event.issue.body || '', '@aro')
    runs-on: ubuntu-latest
    timeout-minutes: 20
    concurrency:
      group: aro-\${{ github.event.issue.number || github.event.pull_request.number }}
    steps:
      - uses: AffanNamu/corebridge_ai/integrations/github-action@master
        with:
          aro_api_key: \${{ secrets.ARO_API_KEY }}
''';

/// "ARO on GitHub": make an ARO API key, then add the workflow, then write @aro in an issue or pull request.
class AroGitHubScreen extends ConsumerStatefulWidget {
  const AroGitHubScreen({super.key});

  @override
  ConsumerState<AroGitHubScreen> createState() => _AroGitHubScreenState();
}

class _AroGitHubScreenState extends ConsumerState<AroGitHubScreen> {
  List<AroApiKey>? _keys;
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final keys = await ref.read(aroKeysClientProvider).list();
      if (mounted) setState(() => (_keys = keys, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = '$e'.replaceFirst(RegExp(r'^\w*Exception: '), ''));
    }
  }

  Future<void> _create() async {
    final name = await _askName();
    if (name == null || !mounted) return;
    setState(() => _busy = true);
    try {
      final made = await ref.read(aroKeysClientProvider).create(name);
      if (!mounted) return;
      await _showSecret(made.secret);
      await _load();
    } catch (e) {
      _snack('$e'.replaceFirst(RegExp(r'^\w*Exception: '), ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<String?> _askName() {
    final controller = TextEditingController(text: 'GitHub');
    return showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('New API key'),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: 60,
          decoration: const InputDecoration(labelText: 'Name', helperText: 'For example, the repository it is for.'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, controller.text.trim()), child: const Text('Create')),
        ],
      ),
    );
  }

  Future<void> _showSecret(String secret) => showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (context) => AlertDialog(
          title: const Text('Copy your key now'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text("ARO shows it only once. In your repository, open Settings → Secrets and variables → Actions, "
                  'and save it as a new secret named ARO_API_KEY. Never paste it in an issue or a file.'),
              const SizedBox(height: 12),
              SelectableText(secret, key: const Key('aro-key-secret'), style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () {
                Clipboard.setData(ClipboardData(text: secret));
                _snack('Key copied.');
              },
              child: const Text('Copy'),
            ),
            FilledButton(onPressed: () => Navigator.pop(context), child: const Text('I saved it')),
          ],
        ),
      );

  Future<void> _revoke(AroApiKey key) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Revoke "${key.name}"?'),
        content: const Text('Workflows using this key stop working at once. This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Revoke')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(aroKeysClientProvider).revoke(key.id);
      await _load();
    } catch (e) {
      _snack('$e');
    }
  }

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  @override
  Widget build(BuildContext context) {
    final date = DateFormat.yMMMd();
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), title: const Text('ARO on GitHub')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          Text(
            'Write @aro in an issue or pull request, and ARO answers, reviews or fixes it, then replies there. '
            'It runs on your repository\'s own GitHub runner and uses your ARO plan.',
            style: TextStyle(color: AppColors.textSecondary, height: 1.4),
          ),
          const SizedBox(height: 20),
          _step(1, 'Make an API key', 'Then save it in your repository as the secret ARO_API_KEY.'),
          const SizedBox(height: 8),
          if (_error != null)
            Text(_error!, style: TextStyle(color: AppColors.warning))
          else if (_keys == null)
            const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator()))
          else
            for (final k in _keys!)
              Card(
                color: AppColors.surface,
                child: ListTile(
                  leading: Icon(Icons.key_rounded, color: AppColors.accentText),
                  title: Text(k.name),
                  subtitle: Text('${k.prefix}…  ·  made ${k.createdAt == null ? '' : date.format(k.createdAt!)}'
                      '${k.lastUsedAt == null ? '  ·  never used' : '  ·  last used ${date.format(k.lastUsedAt!)}'}'),
                  trailing: GlassMoreButton(tooltip: 'More for ${k.name}', items: [GlassMenuItem('Revoke', Icons.delete_outline_rounded, () => _revoke(k), danger: true)]),
                ),
              ),
          Align(
            alignment: Alignment.centerLeft,
            child: FilledButton.icon(
              onPressed: _busy || _error != null ? null : _create,
              icon: const Icon(Icons.add_rounded),
              label: const Text('New API key'),
            ),
          ),
          const SizedBox(height: 24),
          _step(2, 'Add the workflow', 'Save this as .github/workflows/aro.yml in your repository.'),
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: AppColors.border)),
            child: const SelectableText(aroWorkflowYaml, style: TextStyle(fontFamily: 'monospace', fontSize: 12, height: 1.35)),
          ),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: () {
                Clipboard.setData(const ClipboardData(text: aroWorkflowYaml));
                _snack('Workflow copied.');
              },
              icon: const Icon(Icons.copy_rounded),
              label: const Text('Copy workflow'),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'Also turn on Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests", '
            'so ARO can open its pull request.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: 24),
          _step(3, 'Mention @aro', 'For example: "@aro fix the crash when the cart is empty" or "@aro review this".'),
          const SizedBox(height: 8),
          Text(
            '• Only the owner, members and collaborators can call ARO, so strangers can\'t spend your plan.\n'
            '• ARO works on a branch and opens a pull request; on a pull request it adds commits to that branch.\n'
            '• It never pushes to your main branch and never changes workflow or secret files.\n'
            '• If it needs a decision, it asks in the thread: reply "@aro <your answer>".',
            style: TextStyle(color: AppColors.textSecondary, height: 1.5),
          ),
        ],
      ),
    );
  }

  Widget _step(int n, String title, String subtitle) => Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          CircleAvatar(radius: 13, backgroundColor: AppColors.accentStrong, child: Text('$n', style: TextStyle(fontSize: 13, color: AppColors.onAccent))),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 16)),
                Text(subtitle, style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
              ],
            ),
          ),
        ],
      );
}
