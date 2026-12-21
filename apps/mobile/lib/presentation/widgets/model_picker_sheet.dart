import 'package:flutter/material.dart';
import '../../core/theme/app_theme.dart';

/// OpenRouter's free variants end in ":free" (they cost nothing; an account without credit can use only these).
bool isFreeModel(String id) => id.endsWith(':free');

/// What the sheet returns: a model id, or a request to type one.
class ModelPick {
  final String? model;
  final bool typeOwn;
  const ModelPick.model(String this.model) : typeOwn = false;
  const ModelPick.typeOwn()
      : model = null,
        typeOwn = true;
}

/// Lists the models a key can use (as the provider listed them, best first) to pick one.
/// Free models carry a "Free" badge; "Free only" hides the rest.
class ModelPickerSheet extends StatefulWidget {
  final String providerName;
  final String current;
  final Future<List<String>> Function() load;

  /// Start with "Free only" on (from the "no credit" message in chat).
  final bool freeOnly;

  const ModelPickerSheet({super.key, required this.providerName, required this.current, required this.load, this.freeOnly = false});

  static Future<ModelPick?> show(BuildContext context,
      {required String providerName, required String current, required Future<List<String>> Function() load, bool freeOnly = false}) {
    return showModalBottomSheet<ModelPick>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surfaceRaised,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.lg))),
      builder: (_) => ModelPickerSheet(providerName: providerName, current: current, load: load, freeOnly: freeOnly),
    );
  }

  @override
  State<ModelPickerSheet> createState() => _ModelPickerSheetState();
}

class _ModelPickerSheetState extends State<ModelPickerSheet> {
  List<String>? _models;
  String? _error;
  String _query = '';
  late bool _freeOnly = widget.freeOnly;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  Future<void> _fetch() async {
    setState(() {
      _models = null;
      _error = null;
    });
    try {
      final models = await widget.load();
      if (mounted) setState(() => _models = models);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst(RegExp(r'^\w*Exception: '), ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final models = _models ?? const <String>[];
    final hasFree = models.any(isFreeModel);
    final q = _query.trim().toLowerCase();
    final shown = models.where((m) => (!_freeOnly || isFreeModel(m)) && (q.isEmpty || m.toLowerCase().contains(q))).toList();

    return SafeArea(
      child: SizedBox(
        height: MediaQuery.of(context).size.height * 0.8,
        child: Padding(
          padding: EdgeInsets.fromLTRB(16, 12, 16, 8 + MediaQuery.of(context).viewInsets.bottom),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Center(
                child: Container(width: 36, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2))),
              ),
              const SizedBox(height: 12),
              Text('${widget.providerName} model', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 4),
              Text(
                hasFree
                    ? 'The models your key can use. Free ones cost nothing; they allow a limited number of messages a day.'
                    : 'The models your key can use, best first.',
                style: TextStyle(color: AppColors.textMuted, fontSize: 13),
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('model-search'),
                onChanged: (v) => setState(() => _query = v),
                style: TextStyle(color: AppColors.textPrimary),
                decoration: const InputDecoration(hintText: 'Search models', prefixIcon: Icon(Icons.search_rounded), isDense: true),
              ),
              if (hasFree) ...[
                const SizedBox(height: 8),
                FilterChip(
                  key: const Key('model-free-only'),
                  label: const Text('Free only'),
                  selected: _freeOnly,
                  onSelected: (v) => setState(() => _freeOnly = v),
                ),
              ],
              const SizedBox(height: 8),
              Expanded(child: _list(shown)),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  key: const Key('model-type-own'),
                  onPressed: () => Navigator.pop(context, const ModelPick.typeOwn()),
                  icon: const Icon(Icons.edit_outlined, size: 18),
                  label: const Text('Type a model id'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _list(List<String> shown) {
    if (_error != null) {
      return Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text("Couldn't load the models: $_error", textAlign: TextAlign.center, style: TextStyle(color: AppColors.textMuted)),
          const SizedBox(height: 8),
          OutlinedButton(onPressed: _fetch, child: const Text('Try again')),
        ]),
      );
    }
    if (_models == null) return const Center(child: CircularProgressIndicator());
    if (shown.isEmpty) return Center(child: Text('No models match.', style: TextStyle(color: AppColors.textMuted)));
    return ListView.builder(
      key: const Key('model-list'),
      itemCount: shown.length,
      itemBuilder: (context, i) {
        final id = shown[i];
        final selected = id == widget.current;
        return ListTile(
          key: Key('model-$id'),
          dense: true,
          contentPadding: const EdgeInsets.symmetric(horizontal: 4),
          title: Text(id, style: TextStyle(color: AppColors.textPrimary, fontWeight: selected ? FontWeight.w600 : FontWeight.w400)),
          trailing: Row(mainAxisSize: MainAxisSize.min, children: [
            if (isFreeModel(id)) const FreeBadge(),
            if (selected) Padding(padding: const EdgeInsets.only(left: 8), child: Icon(Icons.check_rounded, color: AppColors.accentText, size: 20)),
          ]),
          onTap: () => Navigator.pop(context, ModelPick.model(id)),
        );
      },
    );
  }
}

class FreeBadge extends StatelessWidget {
  const FreeBadge({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: AppColors.success.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(AppRadii.pill),
        border: Border.all(color: AppColors.success.withValues(alpha: 0.4)),
      ),
      child: Text('Free', style: TextStyle(color: AppColors.success, fontSize: 11, fontWeight: FontWeight.w600)),
    );
  }
}
