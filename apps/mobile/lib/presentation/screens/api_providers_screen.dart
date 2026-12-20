import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/network/aro_keys_client.dart';
import '../../core/constants/ai_models.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/user_api_keys.dart';

class ApiProvidersScreen extends ConsumerStatefulWidget {
  const ApiProvidersScreen({super.key});

  @override
  ConsumerState<ApiProvidersScreen> createState() => _ApiProvidersScreenState();
}

class _ProviderMeta {
  final String key;
  final String name;
  final Color color;
  final IconData icon;
  const _ProviderMeta(this.key, this.name, this.color, this.icon);
}

class _ApiProvidersScreenState extends ConsumerState<ApiProvidersScreen> {
  UserApiKeys _keys = const UserApiKeys();
  bool _isLoading = true;
  String? _detectingProvider;

  static const _providers = [
    _ProviderMeta('claude', 'Anthropic (Claude)', Color(0xFFD97757), Icons.auto_awesome_rounded),
    _ProviderMeta('openai', 'OpenAI', Color(0xFF10A37F), Icons.bubble_chart_rounded),
    _ProviderMeta('gemini', 'Google Gemini', Color(0xFF4285F4), Icons.diamond_rounded),
    _ProviderMeta('qwen', 'Qwen (Alibaba)', Color(0xFF6236FF), Icons.hub_rounded),
  ];

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    var keys = await ref.read(userSettingsRepositoryProvider).getApiKeys(uid);
    // Keys from before they were kept on the server move there once, and leave Firestore.
    try {
      keys = await moveProviderKeysToServer(
        client: ref.read(aroKeysClientProvider),
        save: (k) => ref.read(userSettingsRepositoryProvider).saveApiKeys(uid, k),
        keys: keys,
      );
    } catch (_) {
      // They keep working from the app until the move succeeds next time.
    }
    if (mounted) setState(() {
      _keys = keys;
      _isLoading = false;
    });
  }

  bool _hasKey(String provider) => _keys.hasKeyFor(provider);

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  String _providerName(String key) {
    if (key == 'aro') return 'ARO';
    return _providers.firstWhere((p) => p.key == key, orElse: () => _ProviderMeta(key, key, AppColors.accentText, Icons.hub_rounded)).name;
  }

  /// ARO 1.5 is built in: no key, always listed first.
  Widget _buildAroTile() {
    final isDefault = (_keys.defaultProvider ?? '').isEmpty || _keys.defaultProvider == 'aro';
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.accent.withValues(alpha: 0.5)),
      ),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.sm)),
            alignment: Alignment.center,
            child: Icon(Icons.auto_awesome_rounded, color: AppColors.onAccent, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('ARO models', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                Text("ARO AI's own models — built in, no key needed. Your plan decides which ones you can use.", style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ],
            ),
          ),
          if (isDefault)
            Text('Default', style: TextStyle(color: AppColors.accentText, fontSize: 12, fontWeight: FontWeight.w600))
          else
            TextButton(onPressed: () => _setDefault('aro'), child: const Text('Set default')),
        ],
      ),
    );
  }

  Future<void> _save(UserApiKeys updated) async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    await ref.read(userSettingsRepositoryProvider).saveApiKeys(uid, updated);
    if (mounted) setState(() => _keys = updated);
  }

  /// Persists which provider Chat should open with. Read once per app
  /// session by ChatScreen (see defaultProviderAppliedProvider) so it
  /// doesn't fight with manual switches made later in the same session.
  Future<void> _setDefault(String providerKey) async {
    await _save(_keys.copyWith(defaultProvider: providerKey));
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('${_providerName(providerKey)} set as your default')),
      );
    }
  }

  /// Asks the provider which models the key can use. An empty [apiKey] means the key saved on the server.
  Future<void> _autoDetectModel(String providerKey, String apiKey) async {
    setState(() => _detectingProvider = providerKey);
    try {
      final models = await ref.read(aiRouterClientProvider).listModels(
            provider: providerKey,
            apiKey: apiKey,
          );

      if (models.isEmpty) return;

      var updated = _applyModel(_keys, providerKey, models.first);

      // Qwen keeps its vision-capable models under separate ids, so detect
      // one too — images sent with Qwen use it (UserApiKeys.modelFor).
      if (providerKey == 'qwen') {
        try {
          final visionModels = await ref.read(aiRouterClientProvider).listModels(
                provider: providerKey,
                apiKey: apiKey,
                capability: 'vision',
              );
          if (visionModels.isNotEmpty) updated = updated.copyWith(qwenVisionModel: visionModels.first);
        } catch (_) {
          // Text chat still works without a detected vision model.
        }
      }
      await _save(updated);

      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Detected model for this key: ${models.first}')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text("Couldn't auto-detect a model for this key. Using the default — you can set one manually via \"Edit model\" if it doesn't work.")),
        );
      }
    } finally {
      if (mounted) setState(() => _detectingProvider = null);
    }
  }

  Future<void> _showKeyDialog(_ProviderMeta provider, {bool isEdit = false}) async {
    // The saved key never comes back from the server: editing means pasting a new one.
    final controller = TextEditingController();
    final hint = _keys.serverHint(provider.key);

    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: Text(isEdit ? 'Replace ${provider.name} key' : 'Connect ${provider.name}'),
        content: TextField(
          controller: controller,
          obscureText: true,
          autofocus: true,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: InputDecoration(
            hintText: isEdit ? 'Paste a new key' : 'Paste your API key',
            helperText: isEdit && hint.isNotEmpty ? 'The saved key ends in $hint.' : 'Checked with the provider, then kept sealed on ARO\'s server.',
            helperMaxLines: 2,
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );

    if (result != null && result.isNotEmpty) {
      setState(() => _detectingProvider = provider.key);
      SavedProviderKey saved;
      try {
        saved = await ref.read(aroKeysClientProvider).saveProviderKey(provider.key, result);
      } catch (e) {
        _snack(e is HttpException ? e.message : "Couldn't save the key. Check your connection and try again.");
        if (mounted) setState(() => _detectingProvider = null);
        return;
      }
      var updated = _keys.withServerKey(provider.key, saved.hint);
      if (saved.models.isNotEmpty) updated = _applyModel(updated, provider.key, saved.models.first);
      if (provider.key == 'qwen' && saved.visionModels.isNotEmpty) updated = updated.copyWith(qwenVisionModel: saved.visionModels.first);
      // First-ever connected provider becomes the default automatically
      // — most users only ever connect one, and this way "def is the
      // one in the chat screen" holds true without an extra tap.
      final hadNoDefault = (_keys.defaultProvider ?? '').isEmpty;
      if (hadNoDefault) {
        updated = updated.copyWith(defaultProvider: provider.key);
      }
      await _save(updated);
      if (mounted) setState(() => _detectingProvider = null);
      _snack(saved.models.isEmpty ? 'Key saved.' : 'Key saved. Using ${saved.models.first}.');
    }
  }

  Future<void> _showModelDialog(_ProviderMeta provider) async {
    final currentDefault = AiModels.defaultFor(provider.key);
    final controller = TextEditingController(text: _keys.modelFor(provider.key) == currentDefault ? '' : _keys.modelFor(provider.key));

    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: Text('${provider.name} model'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Enter the exact model string your API key works with. Leave blank to use auto-detection / the current default ($currentDefault).',
              style: TextStyle(color: AppColors.textMuted, fontSize: 13),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: controller,
              autofocus: true,
              style: TextStyle(color: AppColors.textPrimary),
              decoration: InputDecoration(hintText: currentDefault),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, controller.text.trim()),
            child: const Text('Save'),
          ),
        ],
      ),
    );

    if (result != null) {
      final updated = _applyModel(_keys, provider.key, result);
      await _save(updated);
    }
  }

  Future<void> _removeKey(_ProviderMeta provider) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: Text('Remove ${provider.name} key?'),
        content: const Text('You will need to add it again to use this provider.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text('Remove', style: TextStyle(color: AppColors.error)),
          ),
        ],
      ),
    );

    if (confirmed == true) {
      if (_keys.serverHint(provider.key).isNotEmpty) {
        try {
          await ref.read(aroKeysClientProvider).removeProviderKey(provider.key);
        } catch (_) {
          _snack("Couldn't remove the key. Check your connection and try again.");
          return;
        }
      }
      var updated = _keys.withServerKey(provider.key, '');
      updated = _applyModel(updated, provider.key, '');
      if (provider.key == 'qwen') updated = updated.copyWith(qwenVisionModel: '');
      // Clear the default if this provider WAS the default — leaving a
      // default pointing at a removed key would silently break Chat.
      if (_keys.defaultProvider == provider.key) {
        updated = updated.copyWith(defaultProvider: '');
      }
      await _save(updated);
    }
  }

  static UserApiKeys _applyModel(UserApiKeys base, String providerKey, String value) {
    switch (providerKey) {
      case 'claude':
        return base.copyWith(claudeModel: value);
      case 'openai':
        return base.copyWith(openaiModel: value);
      case 'gemini':
        return base.copyWith(geminiModel: value);
      case 'qwen':
        return base.copyWith(qwenModel: value);
      default:
        return base;
    }
  }

  @override
  Widget build(BuildContext context) {
    final connected = _providers.where((p) => _hasKey(p.key)).toList();
    final available = _providers.where((p) => !_hasKey(p.key)).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('API Providers')),
      body: _isLoading
          ? Center(child: CircularProgressIndicator(color: AppColors.accentText))
          : ListView(
              padding: const EdgeInsets.all(20),
              children: [
                Text(
                  'Connect your AI provider API keys. We automatically detect which model works with your key, and your default provider is the one Chat opens with.',
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
                const SizedBox(height: 20),
                _buildAroTile(),
                const SizedBox(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: Text('Connected Providers', maxLines: 1, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.titleLarge),
                    ),
                    if (available.isNotEmpty)
                      TextButton.icon(
                        onPressed: () => _showAddProviderSheet(available),
                        icon: const Icon(Icons.add_rounded, size: 18),
                        label: const Text('Add Provider'),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                if (connected.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 16),
                    child: Text('No providers connected yet.', style: Theme.of(context).textTheme.bodyMedium),
                  )
                else
                  ...connected.map((p) => _buildProviderTile(p, isDefault: p.key == _keys.defaultProvider)),
                if (available.isNotEmpty) ...[
                  const SizedBox(height: 24),
                  Text('Available Providers', style: Theme.of(context).textTheme.titleLarge),
                  const SizedBox(height: 8),
                  ...available.map((p) => _buildAvailableTile(p)),
                ],
                const SizedBox(height: 24),
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    borderRadius: BorderRadius.circular(AppRadii.md),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: Row(
                    children: [
                      Icon(Icons.shield_outlined, color: AppColors.accentText, size: 20),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('Your keys are safe and secure', style: Theme.of(context).textTheme.bodyLarge),
                            const SizedBox(height: 2),
                            Text(
                              'Each key is checked with its provider, then kept encrypted on ARO\'s server. It is never shown again or sent back to the app; ARO opens it only to call the provider you chose.',
                              style: Theme.of(context).textTheme.labelSmall,
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
    );
  }

  Widget _buildProviderTile(_ProviderMeta provider, {required bool isDefault}) {
    final resolvedModel = _keys.modelFor(provider.key);
    final isDetecting = _detectingProvider == provider.key;

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(color: provider.color.withValues(alpha: 0.15), borderRadius: BorderRadius.circular(AppRadii.sm)),
            alignment: Alignment.center,
            child: Icon(provider.icon, color: provider.color, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: 6,
                  runSpacing: 2,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(provider.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                    if (isDefault) ...[
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(color: AppColors.accent.withValues(alpha: 0.15), borderRadius: BorderRadius.circular(6)),
                        child: Text('Default', style: TextStyle(color: AppColors.accentText, fontSize: 11, fontWeight: FontWeight.w600)),
                      ),
                    ],
                  ],
                ),
                if (isDetecting)
                  Text('Detecting your model…', style: TextStyle(color: AppColors.textMuted, fontSize: 12))
                else
                  Text('Model: $resolvedModel', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                if (_keys.serverHint(provider.key).isNotEmpty)
                  Text('Key •••• ${_keys.serverHint(provider.key)}', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
              ],
            ),
          ),
          if (isDetecting)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.accentText)),
            )
          else
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(color: AppColors.success.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(8)),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.circle, size: 6, color: AppColors.success),
                  const SizedBox(width: 4),
                  Text('Connected', style: TextStyle(color: AppColors.success, fontSize: 11, fontWeight: FontWeight.w600)),
                ],
              ),
            ),
          PopupMenuButton<String>(
            icon: Icon(Icons.more_vert_rounded, color: AppColors.textMuted, size: 18),
            color: AppColors.surfaceRaised,
            onSelected: (value) {
              if (value == 'edit') _showKeyDialog(provider, isEdit: true);
              if (value == 'model') _showModelDialog(provider);
              if (value == 'redetect') _autoDetectModel(provider.key, _keys.forProvider(provider.key) ?? '');
              if (value == 'setDefault') _setDefault(provider.key);
              if (value == 'remove') _removeKey(provider);
            },
            itemBuilder: (context) => [
              if (!isDefault) const PopupMenuItem(value: 'setDefault', child: Text('Set as default')),
              const PopupMenuItem(value: 'edit', child: Text('Replace key')),
              const PopupMenuItem(value: 'model', child: Text('Edit model')),
              const PopupMenuItem(value: 'redetect', child: Text('Re-detect model')),
              const PopupMenuItem(value: 'remove', child: Text('Remove key')),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildAvailableTile(_ProviderMeta provider) {
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(color: provider.color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(AppRadii.sm)),
            alignment: Alignment.center,
            child: Icon(provider.icon, color: provider.color, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(provider.name, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
          ),
          TextButton(
            onPressed: () => _showKeyDialog(provider),
            child: const Text('Connect'),
          ),
        ],
      ),
    );
  }

  void _showAddProviderSheet(List<_ProviderMeta> available) {
    showModalBottomSheet(
      context: context,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.xl))),
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: available.map((p) => ListTile(
            leading: Icon(p.icon, color: p.color),
            title: Text(p.name),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () {
              Navigator.pop(sheetContext);
              _showKeyDialog(p);
            },
          )).toList(),
        ),
      ),
    );
  }
}
