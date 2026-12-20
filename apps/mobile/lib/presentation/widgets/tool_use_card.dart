import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';

/// What ARO's tools did for the user (stage 4 metering, ai-router "usage" → `resources`):
/// calls, failed calls, totals by kind and the most-used tools. Shows nothing useful until a tool has run.
class ToolUseCard extends StatelessWidget {
  final Map<String, dynamic> resources;
  const ToolUseCard({super.key, required this.resources});

  /// Each kind of use, in the order shown, with its label. Seconds are shown as time.
  static const kinds = <String, String>{
    'search_request': 'Web searches',
    'web_fetch': 'Pages read',
    'sandbox_seconds': 'Sandbox time',
    'browser_seconds': 'Browser time',
    'gpu_seconds': 'GPU time',
    'service_call': 'Calls to connected services',
    'bridge_call': 'Calls to your computer',
    'tool_call': 'Other tool calls',
  };

  static String duration(num seconds) {
    final s = seconds.round();
    if (s < 60) return '${s}s';
    if (s < 3600) return '${s ~/ 60}m ${s % 60}s';
    return '${s ~/ 3600}h ${(s % 3600) ~/ 60}m';
  }

  static String amount(String kind, num q) => kind.endsWith('_seconds') ? duration(q) : '${q.round()}';

  /// `read_file` → "Read file".
  static String toolName(String tool) {
    final t = tool.replaceAll(RegExp(r'[_.]+'), ' ').trim();
    return t.isEmpty ? 'Tool' : '${t[0].toUpperCase()}${t.substring(1)}';
  }

  @override
  Widget build(BuildContext context) {
    final calls = _num(resources['calls']).round();
    final failed = _num(resources['failed']).round();
    final days = _num(resources['days']).round();
    final byKind = resources['by_kind'] is Map ? Map<String, dynamic>.from(resources['by_kind'] as Map) : const <String, dynamic>{};
    final top = resources['top_tools'] is List
        ? (resources['top_tools'] as List).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList()
        : const <Map<String, dynamic>>[];
    final muted = TextStyle(color: AppColors.textMuted, fontSize: 12);
    final second = TextStyle(color: AppColors.textSecondary);
    if (calls == 0) {
      return Text('No tools used yet. When ARO searches the web, reads pages or works in ARO Code, it shows here.', style: muted);
    }
    final rows = [
      for (final k in kinds.keys)
        if (_num(byKind[k]) > 0) (kinds[k]!, amount(k, _num(byKind[k]))),
    ];
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('$calls tool calls${failed > 0 ? ' · $failed failed' : ''}', key: const ValueKey('tool-use-total'), style: const TextStyle(fontWeight: FontWeight.w600)),
      const SizedBox(height: 6),
      for (final (label, value) in rows)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 3),
          child: Row(children: [Expanded(child: Text(label, style: second)), Text(value)]),
        ),
      if (top.isNotEmpty) ...[
        const SizedBox(height: 10),
        Text('Most used', style: muted),
        const SizedBox(height: 4),
        for (final t in top.take(5))
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 3),
            child: Row(children: [
              Expanded(child: Text(toolName('${t['tool'] ?? ''}'), style: second)),
              Text('${_num(t['calls']).round()} · ${duration(_num(t['seconds']))}'),
            ]),
          ),
      ],
      const SizedBox(height: 8),
      Text("Counted from the last ${days == 0 ? 30 : days} days. Tool use itself isn't charged.", style: muted),
    ]);
  }
}

num _num(Object? v) => v is num ? v : num.tryParse('$v') ?? 0;
