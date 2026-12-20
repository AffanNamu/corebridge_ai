import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../widgets/geo_mesh_background.dart';
import '../widgets/tool_use_card.dart';

/// "Usage & Stats": what you used today and this month (requests, credits, tokens),
/// where (chat, ARO Code, background jobs), day by day, per model, and your credit history.
/// Days are UTC, the same days your plan's daily limits use.
class UsageStatsScreen extends ConsumerStatefulWidget {
  const UsageStatsScreen({super.key});

  @override
  ConsumerState<UsageStatsScreen> createState() => _UsageStatsScreenState();
}

class _UsageStatsScreenState extends ConsumerState<UsageStatsScreen> {
  Map<String, dynamic>? _usage;
  Map<String, dynamic>? _overview;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final client = ref.read(aiRouterClientProvider);
      final results = await Future.wait([client.usage(), client.overview().catchError((_) => <String, dynamic>{})]);
      if (mounted) setState(() => (_usage = results[0], _overview = results[1]));
    } catch (e) {
      if (mounted) setState(() => _error = '$e'.replaceFirst(RegExp(r'^\w*Exception: '), ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final usage = _usage;
    return Scaffold(
      appBar: AppBar(title: const Text('Usage & Stats'), actions: [IconButton(tooltip: 'Refresh', onPressed: _load, icon: const Icon(Icons.refresh_rounded))]),
      body: Stack(
        children: [
          const Positioned.fill(child: GeoMeshBackground()),
          if (_error != null)
            Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: TextStyle(color: AppColors.warning))))
          else if (usage == null)
            const Center(child: CircularProgressIndicator())
          else
            RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
                children: [
                  _allowance(usage),
                  ..._todayMeters(),
                  const SizedBox(height: 12),
                  Row(children: [
                    Expanded(child: _PeriodCard(title: 'Today', data: _map(_map(usage['totals'])['today']))),
                    const SizedBox(width: 12),
                    Expanded(child: _PeriodCard(title: 'This month', data: _map(_map(usage['totals'])['month']))),
                  ]),
                  const SizedBox(height: 16),
                  _section('Last 30 days', _DailyChart(days: _list(usage['daily']))),
                  _section('By model this month', _byModel(_list(usage['by_model']))),
                  _section('Background jobs this month', Text(
                    '${_int(_map(usage['jobs'])['completed'])} finished · ${_int(_map(usage['jobs'])['credits'])} credits',
                    style: TextStyle(color: AppColors.textSecondary),
                  )),
                  if (usage['resources'] is Map) _section('Tools ARO used for you', ToolUseCard(resources: _map(usage['resources']))),
                  _section('Credits', _credits(usage)),
                  const SizedBox(height: 8),
                  Text('Days are counted in UTC, the same days your plan\'s daily limits use.',
                      style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                ],
              ),
            ),
        ],
      ),
    );
  }

  /// The plan's ARO token allowance: the 3-hour window, today and this month (admins: unlimited).
  Widget _allowance(Map<String, dynamic> usage) {
    if (usage['is_admin'] == true) {
      return _section('ARO tokens', Text('Unlimited: you are an admin, so no token, request or speed limits apply.',
          style: TextStyle(color: AppColors.textSecondary)));
    }
    final a = _map(usage['allowance']);
    final w = _map(a['window']);
    if (w['total_limit'] == null && _map(a['day'])['limit'] == null && _map(a['month'])['limit'] == null) return const SizedBox.shrink();
    final resets = DateTime.tryParse('${w['resets_at'] ?? ''}')?.toLocal();
    final hours = _int(w['hours']) == 0 ? 3 : _int(w['hours']);
    final windowUsed = _int(w['input_used']) + _int(w['output_used']);
    return _section('ARO tokens', Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (a['allowed'] == false)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Text(
            'Used up. ${a['resets_at'] != null ? 'Refreshes at ${DateFormat.MMMd().add_jm().format(DateTime.parse('${a['resets_at']}').toLocal())}.' : ''}',
            style: TextStyle(color: AppColors.warning, fontWeight: FontWeight.w600),
          ),
        ),
      if (w['total_limit'] != null)
        _TokenMeter(
          label: 'This $hours-hour window',
          used: windowUsed,
          limit: _int(w['total_limit']),
          note: resets == null
              ? 'Starts with your next message'
              : 'Refreshes at ${DateFormat.jm().format(resets)} · ${_compact(_int(w['input_used']))} in, ${_compact(_int(w['output_used']))} out',
        ),
      if (_map(a['day'])['limit'] != null)
        _TokenMeter(label: "Today's tokens", used: _int(_map(a['day'])['used']), limit: _int(_map(a['day'])['limit']), note: 'Refreshes at midnight UTC'),
      if (_map(a['month'])['limit'] != null)
        _TokenMeter(label: "This month's tokens", used: _int(_map(a['month'])['used']), limit: _int(_map(a['month'])['limit']), note: 'Refreshes on the 1st'),
      if (a['max_concurrent_agents'] != null)
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Text('Up to ${a['max_concurrent_agents']} ARO Code tasks at once.', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ),
      Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Text('Only ARO models count. Chats with your own Claude, ChatGPT, Gemini or Qwen key are free here.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
      ),
    ]));
  }

  /// Today's requests against each daily limit (from the plan), as meters.
  List<Widget> _todayMeters() {
    final models = _list(_overview?['models']).where((m) => m['included'] == true && m['daily_limit'] != null && _int(m['daily_limit']) > 0).toList();
    final plan = _map(_overview?['plan'])['name'];
    return [
      if (plan != null) Text('Plan: $plan', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 16)),
      for (final m in models.take(4))
        Padding(
          padding: const EdgeInsets.only(top: 10),
          child: _Meter(label: '${m['name']}', used: _int(m['used_today']), limit: _int(m['daily_limit'])),
        ),
    ];
  }

  Widget _byModel(List<Map<String, dynamic>> rows) {
    if (rows.isEmpty) return Text('Nothing yet this month.', style: TextStyle(color: AppColors.textMuted));
    return Column(
      children: [
        for (final r in rows)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(children: [
              Expanded(child: Text('${r['name']}')),
              Text('${_int(r['requests'])} requests${_int(r['credits']) > 0 ? ' · ${_int(r['credits'])} credits' : ''}',
                  style: TextStyle(color: AppColors.textSecondary)),
            ]),
          ),
      ],
    );
  }

  Widget _credits(Map<String, dynamic> usage) {
    final ledger = _list(usage['ledger']);
    final when = DateFormat.MMMd().add_jm();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Balance: ${_int(usage['credits'])} credits', style: const TextStyle(fontWeight: FontWeight.w600)),
        const SizedBox(height: 6),
        if (ledger.isEmpty) Text('No credit changes yet.', style: TextStyle(color: AppColors.textMuted)),
        for (final l in ledger)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 3),
            child: Row(children: [
              SizedBox(
                width: 56,
                child: Text(_int(l['delta']) > 0 ? '+${_int(l['delta'])}' : '${_int(l['delta'])}',
                    style: TextStyle(fontWeight: FontWeight.w600, color: _int(l['delta']) > 0 ? AppColors.success : AppColors.textSecondary)),
              ),
              Expanded(child: Text(_reason('${l['reason']}', l['model_id'] as String?), style: TextStyle(color: AppColors.textSecondary))),
              Text(DateTime.tryParse('${l['at']}') == null ? '' : when.format(DateTime.parse('${l['at']}').toLocal()),
                  style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            ]),
          ),
      ],
    );
  }

  static String _reason(String reason, String? model) {
    final base = switch (reason) {
      'usage' => 'Used',
      'refund' => 'Refunded',
      'purchase' => 'Bought',
      'grant' || 'gift' || 'admin' => 'Added',
      _ => reason.isEmpty ? 'Change' : '${reason[0].toUpperCase()}${reason.substring(1).replaceAll('_', ' ')}',
    };
    return model == null ? base : '$base · $model';
  }

  Widget _section(String title, Widget child) => Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface.withValues(alpha: 0.9), borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.border)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 10),
          child,
        ]),
      );
}

Map<String, dynamic> _map(Object? v) => v is Map ? Map<String, dynamic>.from(v) : const {};
List<Map<String, dynamic>> _list(Object? v) => v is List ? v.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList() : const [];
int _int(Object? v) => v is num ? v.round() : int.tryParse('$v') ?? 0;

String _compact(int n) => n >= 1000000 ? '${(n / 1000000).toStringAsFixed(1)}M' : n >= 1000 ? '${(n / 1000).toStringAsFixed(1)}k' : '$n';

class _Meter extends StatelessWidget {
  final String label;
  final int used;
  final int limit;
  const _Meter({required this.label, required this.used, required this.limit});

  @override
  Widget build(BuildContext context) {
    final share = limit <= 0 ? 0.0 : (used / limit).clamp(0.0, 1.0);
    final color = share >= 1 ? AppColors.warning : share >= 0.8 ? AppColors.accentText : AppColors.accentText;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Expanded(child: Text(label, style: TextStyle(color: AppColors.textSecondary))),
        Text('$used of $limit today', style: TextStyle(color: share >= 1 ? AppColors.warning : AppColors.textSecondary, fontSize: 13)),
      ]),
      const SizedBox(height: 4),
      ClipRRect(
        borderRadius: BorderRadius.circular(4),
        child: LinearProgressIndicator(value: share, minHeight: 8, color: color, backgroundColor: AppColors.surfaceRaised),
      ),
    ]);
  }
}

class _TokenMeter extends StatelessWidget {
  final String label;
  final int used;
  final int limit;
  final String note;
  const _TokenMeter({required this.label, required this.used, required this.limit, required this.note});

  @override
  Widget build(BuildContext context) {
    final share = limit <= 0 ? 0.0 : (used / limit).clamp(0.0, 1.0);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text(label, style: TextStyle(color: AppColors.textSecondary))),
          Text('${_compact(used)} of ${_compact(limit)}', style: TextStyle(color: share >= 1 ? AppColors.warning : AppColors.textSecondary, fontSize: 13)),
        ]),
        const SizedBox(height: 4),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(value: share, minHeight: 8, color: share >= 1 ? AppColors.warning : AppColors.accentText, backgroundColor: AppColors.surfaceRaised),
        ),
        const SizedBox(height: 2),
        Text(note, style: TextStyle(color: AppColors.textMuted, fontSize: 11)),
      ]),
    );
  }
}

class _PeriodCard extends StatelessWidget {
  final String title;
  final Map<String, dynamic> data;
  const _PeriodCard({required this.title, required this.data});

  @override
  Widget build(BuildContext context) {
    final areas = _map(data['areas']);
    Widget line(String k, String v) => Padding(
          padding: const EdgeInsets.only(top: 3),
          child: Row(children: [Expanded(child: Text(k, style: TextStyle(color: AppColors.textMuted, fontSize: 13))), Text(v, style: const TextStyle(fontSize: 13))]),
        );
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: AppColors.surface.withValues(alpha: 0.9), borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: AppColors.border)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
        const SizedBox(height: 6),
        Text('${_int(data['requests'])}', style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w700)),
        Text('requests', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        const SizedBox(height: 6),
        line('Credits used', '${_int(data['credits'])}'),
        line('Tokens', _compact(_int(data['tokens']))),
        line('Chat', '${_int(areas['chat'])}'),
        line('ARO Code', '${_int(areas['agent'])}'),
        line('Background jobs', '${_int(areas['job'])}'),
      ]),
    );
  }
}

/// Requests per day as simple bars (tap a bar for the numbers).
class _DailyChart extends StatelessWidget {
  final List<Map<String, dynamic>> days;
  const _DailyChart({required this.days});

  @override
  Widget build(BuildContext context) {
    if (days.isEmpty) return Text('No data yet.', style: TextStyle(color: AppColors.textMuted));
    final peak = days.map((d) => _int(d['requests'])).fold<int>(0, (a, b) => b > a ? b : a);
    final fmt = DateFormat.MMMd();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      SizedBox(
        height: 90,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            for (final d in days)
              Expanded(
                child: Tooltip(
                  message: '${DateTime.tryParse('${d['day']}') == null ? d['day'] : fmt.format(DateTime.parse('${d['day']}'))}: '
                      '${_int(d['requests'])} requests, ${_int(d['credits'])} credits, ${_compact(_int(d['tokens']))} tokens',
                  child: Container(
                    margin: const EdgeInsets.symmetric(horizontal: 1),
                    height: peak == 0 ? 2 : 2 + 86 * _int(d['requests']) / peak,
                    decoration: BoxDecoration(
                      color: _int(d['requests']) == 0 ? AppColors.surfaceRaised : AppColors.accent,
                      borderRadius: BorderRadius.circular(2),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
      const SizedBox(height: 4),
      Text('Busiest day: $peak requests', style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
    ]);
  }
}
