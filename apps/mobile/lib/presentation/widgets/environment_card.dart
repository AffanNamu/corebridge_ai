import 'dart:convert';

import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../domain/entities/agent_session.dart';

/// ARO Code's environment step (the agent's `environment` event): the sandbox machine, what the project needs (read
/// from its files) and the tools installed from ARO's catalogue, each checked against the vendor's SHA-256.
class AgentEnvironment {
  final Map<String, dynamic>? machine;
  final List<Map<String, dynamic>> needs;
  final List<Map<String, dynamic>> installs;
  final List<Map<String, dynamic>> tools;

  const AgentEnvironment({this.machine, this.needs = const [], this.installs = const [], this.tools = const []});

  static List<Map<String, dynamic>> _maps(Object? v) =>
      ((v as List?) ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();

  factory AgentEnvironment.fromEvent(Map<String, dynamic> data) => AgentEnvironment(
        machine: data['environment'] is Map ? Map<String, dynamic>.from(data['environment'] as Map) : null,
        needs: _maps(data['needs']),
        installs: _maps(data['installs']),
        tools: _maps(data['tools']),
      );

  static AgentEnvironment? fromJson(String? json) {
    if (json == null || json.isEmpty) return null;
    try {
      return AgentEnvironment.fromEvent(Map<String, dynamic>.from(jsonDecode(json) as Map));
    } catch (_) {
      return null;
    }
  }

  bool get anyFailed => installs.any((i) => i['status'] == 'failed');

  static String _tool(Map<String, dynamic> i) => '${i['name'] ?? i['id']} ${i['version'] ?? ''}'.trim();

  /// One line for the timeline.
  String get summary {
    if (installs.isNotEmpty) {
      final failed = installs.where((i) => i['status'] == 'failed').map(_tool).toList();
      final ok = installs.where((i) => i['status'] != 'failed').map(_tool).toList();
      return [
        if (ok.isNotEmpty) 'Installed ${ok.join(', ')}',
        if (failed.isNotEmpty) "Couldn't install ${failed.join(', ')}",
      ].join(' · ');
    }
    if (machine != null || needs.isNotEmpty) {
      final missing = needs.where((n) => n['status'] == 'missing').length;
      return needs.isEmpty
          ? 'Checked the environment'
          : 'Checked the environment: ${needs.length} need${needs.length == 1 ? '' : 's'}'
              '${missing == 0 ? ', all can be met' : ', $missing not available'}';
    }
    return tools.isEmpty ? 'No extra tools for this session' : 'Tools for this session: ${tools.map(_tool).join(', ')}';
  }

  String? get machineLine {
    final m = machine;
    if (m == null) return null;
    final gb = ((m['memory_mb'] as num?) ?? 0) / 1024;
    final disk = ((m['disk_free_mb'] as num?) ?? 0) / 1024;
    return [
      '${m['os'] ?? 'Linux'}',
      '${m['arch'] ?? ''}',
      '${m['cpus'] ?? '?'} CPUs',
      '${gb.toStringAsFixed(gb < 10 ? 1 : 0)} GB memory',
      '${disk.toStringAsFixed(0)} GB free',
      m['gpu'] == null ? 'no GPU' : '${m['gpu']}',
    ].where((s) => s.isNotEmpty).join(' · ');
  }
}

class EnvironmentCard extends StatelessWidget {
  final AgentTimelineItem item;
  const EnvironmentCard({super.key, required this.item});

  @override
  Widget build(BuildContext context) {
    final env = AgentEnvironment.fromJson(item.detail);
    final color = item.ok ? AppColors.accentText : AppColors.warning;
    final rows = <Widget>[];
    final machine = env?.machineLine;
    if (machine != null) {
      rows.add(_line(Icons.memory_rounded, AppColors.textMuted, 'Sandbox', machine));
    }
    for (final n in env?.needs.take(8) ?? const <Map<String, dynamic>>[]) {
      final status = n['status'];
      final icon = status == 'missing' ? Icons.remove_circle_outline_rounded : Icons.check_circle_outline_rounded;
      final c = status == 'missing' ? AppColors.warning : AppColors.success;
      final want = '${n['tool']}${n['version'] == null ? '' : ' ${n['version']}'}';
      rows.add(_line(icon, c, '$want · ${n['from']}', '${n['message'] ?? ''}'));
    }
    for (final i in env?.installs ?? const <Map<String, dynamic>>[]) {
      final failed = i['status'] == 'failed';
      final secs = i['seconds'] is num ? ' · ${(i['seconds'] as num).toStringAsFixed(1)}s' : '';
      final what = failed
          ? '${i['error'] ?? 'failed'}'
          : '${i['status'] == 'present' ? 'Ready' : 'Installed'}, checksum checked$secs${i['check'] == null ? '' : ' · ${i['check']}'}';
      rows.add(_line(failed ? Icons.error_outline_rounded : Icons.verified_outlined, failed ? AppColors.error : AppColors.success,
          AgentEnvironment._tool(i), what));
    }
    return Container(
      key: const Key('environment-card'),
      margin: const EdgeInsets.symmetric(vertical: 6),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: color.withValues(alpha: 0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(Icons.construction_rounded, size: 18, color: color),
            const SizedBox(width: 8),
            Expanded(child: Text(item.text, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600))),
          ]),
          if (rows.isNotEmpty) const SizedBox(height: 8),
          ...rows,
        ],
      ),
    );
  }

  Widget _line(IconData icon, Color color, String title, String body) {
    return Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(padding: const EdgeInsets.only(top: 1), child: Icon(icon, size: 15, color: color)),
          const SizedBox(width: 8),
          Expanded(
            child: Text.rich(
              TextSpan(children: [
                TextSpan(text: title, style: TextStyle(color: AppColors.textPrimary, fontSize: 13, fontWeight: FontWeight.w600)),
                if (body.isNotEmpty) TextSpan(text: '  $body', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
              ]),
            ),
          ),
        ],
      ),
    );
  }
}
