import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';

/// The server's model test (aro-jobs/bench_engine.ts): every model does the same small coding tasks on
/// made-up projects, and the report says how many it got right, how long they took, what they cost and how
/// many tasks a monthly plan can include. Keys live only in Supabase secrets (BENCH_OPENROUTER_KEY, ...).
const benchEngineId = 'bench.models';

enum BenchProvider {
  openrouter('openrouter', 'OpenRouter', 'BENCH_OPENROUTER_KEY'),
  agentrouter('agentrouter', 'AgentRouter (test only)', 'BENCH_AGENTROUTER_KEY'),
  anthropic('anthropic', 'Anthropic', 'BENCH_ANTHROPIC_KEY'),
  aro('aro', 'ARO 1.5 (RunPod)', null);

  final String wire;
  final String label;
  final String? secret;
  const BenchProvider(this.wire, this.label, this.secret);
}

/// One model to test, as typed in the form.
class BenchCandidateDraft {
  BenchProvider provider;
  String model;
  String label;
  String inputPrice;
  String outputPrice;
  String usdPerSecond;
  BenchCandidateDraft({
    this.provider = BenchProvider.openrouter,
    this.model = '',
    this.label = '',
    this.inputPrice = '',
    this.outputPrice = '',
    this.usdPerSecond = '',
  });
}

double? _num(String s) {
  final v = double.tryParse(s.trim().replaceAll(',', '.'));
  return v != null && v >= 0 ? v : null;
}

/// The job input for [drafts], or a message saying what to fix.
({Map<String, dynamic>? input, String? problem}) benchInput(
  List<BenchCandidateDraft> drafts, {
  String planUsd = '10',
  String feesPercent = '15',
  String marginPercent = '50',
}) {
  if (drafts.isEmpty) return (input: null, problem: 'Add at least one model.');
  final candidates = <Map<String, dynamic>>[];
  for (final d in drafts) {
    final model = d.model.trim();
    if (d.provider != BenchProvider.aro && model.isEmpty) {
      return (input: null, problem: 'Type the model name for ${d.provider.label}.');
    }
    final inP = _num(d.inputPrice), outP = _num(d.outputPrice);
    if ((inP == null) != (outP == null)) {
      return (input: null, problem: 'Give both prices (input and output) or neither for ${model.isEmpty ? d.provider.label : model}.');
    }
    final perSecond = _num(d.usdPerSecond);
    candidates.add({
      'provider': d.provider.wire,
      if (model.isNotEmpty) 'model': model,
      if (d.label.trim().isNotEmpty) 'label': d.label.trim(),
      if (inP != null && outP != null) 'price': {'input': inP, 'output': outP},
      if (d.provider == BenchProvider.aro && perSecond != null) 'usd_per_second': perSecond,
    });
  }
  final plan = _num(planUsd), fees = _num(feesPercent), margin = _num(marginPercent);
  if (plan == null || plan <= 0) return (input: null, problem: 'Plan price must be a number above 0.');
  if (fees == null || fees > 60) return (input: null, problem: 'Fees must be between 0 and 60%.');
  if (margin == null || margin > 95) return (input: null, problem: 'Profit must be between 0 and 95%.');
  return (
    input: {'candidates': candidates, 'plan_usd': plan, 'fees': fees / 100, 'margin': margin / 100},
    problem: null,
  );
}

class ModelTestsTab extends ConsumerStatefulWidget {
  const ModelTestsTab({super.key});

  @override
  ConsumerState<ModelTestsTab> createState() => _ModelTestsTabState();
}

class _ModelTestsTabState extends ConsumerState<ModelTestsTab> {
  final List<BenchCandidateDraft> _drafts = [BenchCandidateDraft()];
  final _plan = TextEditingController(text: '10');
  final _fees = TextEditingController(text: '15');
  final _margin = TextEditingController(text: '50');
  List<AroJob>? _jobs;
  String? _error;
  bool _starting = false;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _poll?.cancel();
    _plan.dispose();
    _fees.dispose();
    _margin.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final jobs = (await ref.read(jobsClientProvider).listJobs(limit: 100)).where((j) => j.engine == benchEngineId).toList();
      if (!mounted) return;
      setState(() {
        _jobs = jobs;
        _error = null;
      });
      _poll?.cancel();
      if (jobs.any((j) => !j.state.isTerminal)) _poll = Timer(const Duration(seconds: 10), _load);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString().replaceFirst('HttpException: ', '').replaceFirst('Bad state: ', ''));
    }
  }

  Future<void> _start() async {
    final built = benchInput(_drafts, planUsd: _plan.text, feesPercent: _fees.text, marginPercent: _margin.text);
    if (built.problem != null) {
      _snack(built.problem!);
      return;
    }
    final secrets = _drafts.map((d) => d.provider.secret).whereType<String>().toSet().join(', ');
    final usesAro = _drafts.any((d) => d.provider == BenchProvider.aro);
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Run the model test?'),
        content: Text([
          'Each model does 6 small coding tasks on made-up projects. This spends real money on the model services.',
          if (secrets.isNotEmpty) 'Needs these Supabase secrets: $secrets.',
          if (usesAro) 'ARO 1.5 uses RunPod GPU time from your RunPod balance.',
        ].join('\n\n')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Run')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _starting = true);
    try {
      await ref.read(jobsClientProvider).submit(engine: benchEngineId, input: built.input!, title: 'Model test');
      _snack('Started. Results appear below when it finishes.');
      await _load();
    } catch (e) {
      _snack(e.toString().replaceFirst('HttpException: ', '').replaceFirst('Bad state: ', ''));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          _box(theme, 'New test', [
            Text(
                'Every model does the same 6 coding tasks on made-up projects. No real code is read and nothing the model writes is run. '
                'Model keys go in Supabase secrets, never here.',
                style: theme.textTheme.bodySmall),
            const SizedBox(height: 8),
            for (var i = 0; i < _drafts.length; i++)
              _CandidateRow(
                key: ObjectKey(_drafts[i]),
                draft: _drafts[i],
                onRemove: _drafts.length > 1 ? () => setState(() => _drafts.removeAt(i)) : null,
                onChanged: () => setState(() {}),
              ),
            if (_drafts.length < 6)
              TextButton.icon(
                onPressed: () => setState(() => _drafts.add(BenchCandidateDraft())),
                icon: const Icon(Icons.add),
                label: const Text('Add a model'),
              ),
            const SizedBox(height: 8),
            Row(children: [
              Expanded(child: _field(_plan, 'Plan \$/month')),
              const SizedBox(width: 8),
              Expanded(child: _field(_fees, 'Fees %')),
              const SizedBox(width: 8),
              Expanded(child: _field(_margin, 'Profit %')),
            ]),
            const SizedBox(height: 12),
            FilledButton.icon(
              key: const Key('bench-run'),
              onPressed: _starting ? null : _start,
              icon:
                  _starting ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.play_arrow),
              label: const Text('Run test'),
            ),
          ]),
          _box(theme, 'Results', [
            if (_error != null) Text(_error!, style: TextStyle(color: AppColors.error)),
            if (_jobs == null && _error == null) const Center(child: CircularProgressIndicator()),
            if (_jobs != null && _jobs!.isEmpty) const Text('No tests yet.'),
            for (final job in _jobs ?? const <AroJob>[]) _ResultTile(job: job),
          ]),
        ],
      ),
    );
  }

  Widget _field(TextEditingController c, String label) => TextField(
        controller: c,
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        decoration: InputDecoration(labelText: label, isDense: true),
      );

  Widget _box(ThemeData theme, String title, List<Widget> children) => Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadii.lg),
          border: Border.all(color: AppColors.border),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(title, style: theme.textTheme.titleLarge),
          const SizedBox(height: 8),
          ...children,
        ]),
      );
}

class _CandidateRow extends StatelessWidget {
  final BenchCandidateDraft draft;
  final VoidCallback? onRemove;
  final VoidCallback onChanged;
  const _CandidateRow({super.key, required this.draft, required this.onRemove, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    final aro = draft.provider == BenchProvider.aro;
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(AppRadii.md),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(
            child: DropdownButton<BenchProvider>(
              value: draft.provider,
              isExpanded: true,
              items: [for (final p in BenchProvider.values) DropdownMenuItem(value: p, child: Text(p.label))],
              onChanged: (p) {
                if (p == null) return;
                draft.provider = p;
                onChanged();
              },
            ),
          ),
          if (onRemove != null) IconButton(tooltip: 'Remove', onPressed: onRemove, icon: const Icon(Icons.close)),
        ]),
        if (!aro)
          TextFormField(
            initialValue: draft.model,
            decoration: InputDecoration(
              labelText: 'Model name',
              hintText: draft.provider == BenchProvider.anthropic ? 'claude-haiku-5-5' : 'e.g. qwen/qwen3-coder',
              isDense: true,
            ),
            onChanged: (v) => draft.model = v,
          ),
        if (aro)
          TextFormField(
            initialValue: draft.usdPerSecond,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(labelText: 'GPU price, \$ per second (optional)', isDense: true),
            onChanged: (v) => draft.usdPerSecond = v,
          ),
        if (!aro)
          Row(children: [
            Expanded(
              child: TextFormField(
                initialValue: draft.inputPrice,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: const InputDecoration(labelText: '\$ per M input', isDense: true),
                onChanged: (v) => draft.inputPrice = v,
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: TextFormField(
                initialValue: draft.outputPrice,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: const InputDecoration(labelText: '\$ per M output', isDense: true),
                onChanged: (v) => draft.outputPrice = v,
              ),
            ),
          ]),
        if (draft.provider.secret != null)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('Key: Supabase secret ${draft.provider.secret}', style: Theme.of(context).textTheme.bodySmall),
          ),
      ]),
    );
  }
}

class _ResultTile extends StatelessWidget {
  final AroJob job;
  const _ResultTile({required this.job});

  @override
  Widget build(BuildContext context) {
    final report = job.output['report'];
    final when = job.createdAt?.toLocal().toString().split('.').first ?? '';
    final status = job.state == JobState.completed
        ? 'Done'
        : job.state.isTerminal
            ? '${job.state.label}${job.errorMessage == null ? '' : ': ${job.errorMessage}'}'
            : '${job.state.label} · ${(job.progress * 100).round()}%';
    return Material(
      type: MaterialType.transparency,
      child: ExpansionTile(
        tilePadding: EdgeInsets.zero,
        title: Text('Model test · $when'),
        subtitle: Text(status),
        children: [
          if (report is String && report.isNotEmpty)
            SingleChildScrollView(scrollDirection: Axis.horizontal, child: SizedBox(width: 720, child: MarkdownBody(data: report, selectable: true)))
          else
            const Padding(padding: EdgeInsets.only(bottom: 8), child: Text('The report appears here when the test finishes.')),
        ],
      ),
    );
  }
}
