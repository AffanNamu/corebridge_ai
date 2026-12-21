// The shortlist a "find me grants…" job returns (stage 9): each opportunity with its status, deadline and link, and an
// Apply button that asks ARO in chat to apply (a browser task plan the user approves). Links come only from pages the
// search found; the server marks passed deadlines closed and flags listings that ask for a fee.

import 'package:flutter/material.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';

class Opportunity {
  final String title;
  final String organisation;
  final String url;
  final String deadline;
  final String status;
  final String location;
  final String summary;
  final String eligibility;
  final String warning;
  const Opportunity({
    required this.title,
    this.organisation = '',
    required this.url,
    this.deadline = '',
    this.status = 'uncertain',
    this.location = '',
    this.summary = '',
    this.eligibility = '',
    this.warning = '',
  });

  factory Opportunity.fromMap(Map<String, dynamic> m) => Opportunity(
        title: m['title'] as String? ?? '',
        organisation: m['organisation'] as String? ?? '',
        url: m['url'] as String? ?? '',
        deadline: m['deadline'] as String? ?? '',
        status: m['status'] as String? ?? 'uncertain',
        location: m['location'] as String? ?? '',
        summary: m['summary'] as String? ?? '',
        eligibility: m['eligibility'] as String? ?? '',
        warning: m['warning'] as String? ?? '',
      );

  /// A finished "find opportunities" job's shortlist; empty for any other job.
  static List<Opportunity> listOf(AroJob job) {
    if (job.engine != 'research.report' || job.output['mode'] != 'opportunities') return const [];
    final raw = job.output['opportunities'];
    if (raw is! List) return const [];
    return [
      for (final x in raw)
        if (x is Map) Opportunity.fromMap(Map<String, dynamic>.from(x))
    ].where((o) => o.title.isNotEmpty && o.url.startsWith('http')).toList();
  }

  bool get closed => status == 'closed';

  String get statusLabel => switch (status) {
        'open' => 'Open',
        'upcoming' => 'Opens later',
        'closed' => 'Closed',
        _ => 'Status not stated',
      };

  /// What Apply sends in chat: ARO answers with a browser task plan for this link, which the user approves.
  String applyMessage(String kind) {
    final what = switch (kind) { 'funding' => 'this funding opportunity', 'job' => 'this job', _ => 'this opportunity' };
    return 'Apply for $what using my profile: "$title"${organisation.isEmpty ? '' : ' ($organisation)'} at $url';
  }
}

class OpportunityList extends StatelessWidget {
  final AroJob job;

  /// Sends the apply request in chat. Null (outside chat) hides the Apply buttons.
  final void Function(String message)? onApply;
  const OpportunityList({super.key, required this.job, this.onApply});

  @override
  Widget build(BuildContext context) {
    final items = Opportunity.listOf(job);
    final kind = job.output['kind'] as String? ?? 'any';
    if (items.isEmpty) return const SizedBox.shrink();
    return Column(
      key: const ValueKey('opportunities'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final (i, o) in items.indexed)
          Container(
            key: ValueKey('opportunity-$i'),
            width: double.infinity,
            margin: const EdgeInsets.only(top: 8),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppColors.canvas,
              border: Border.all(color: AppColors.border),
              borderRadius: BorderRadius.circular(AppRadii.sm),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(o.title, style: TextStyle(color: AppColors.textPrimary, fontSize: 14.5, fontWeight: FontWeight.w700)),
                if (o.organisation.isNotEmpty)
                  Text(o.organisation, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    _Chip(
                      text: o.statusLabel,
                      color: switch (o.status) { 'open' => AppColors.success, 'closed' => AppColors.textMuted, _ => AppColors.warning },
                    ),
                    if (o.deadline.isNotEmpty) _Chip(text: 'Deadline ${o.deadline}', color: AppColors.textSecondary),
                    if (o.location.isNotEmpty) _Chip(text: o.location, color: AppColors.textSecondary),
                  ],
                ),
                if (o.summary.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(o.summary, style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35)),
                ],
                if (o.eligibility.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text('Who can apply: ${o.eligibility}', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, height: 1.35)),
                ],
                if (o.warning.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(Icons.warning_amber_rounded, size: 16, color: AppColors.warning),
                      const SizedBox(width: 6),
                      Expanded(child: Text(o.warning, style: TextStyle(color: AppColors.warning, fontSize: 12.5, height: 1.35))),
                    ],
                  ),
                ],
                const SizedBox(height: 4),
                SelectableText(Uri.tryParse(o.url)?.host ?? o.url, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                if (onApply != null && !o.closed) ...[
                  const SizedBox(height: 8),
                  FilledButton.icon(
                    key: ValueKey('opportunity-apply-$i'),
                    onPressed: () => onApply!(o.applyMessage(kind)),
                    icon: const Icon(Icons.send_rounded, size: 16),
                    label: const Text('Apply'),
                  ),
                ],
              ],
            ),
          ),
        const SizedBox(height: 6),
        Text('Check the details on the official page before applying. Nothing here guarantees that you are eligible or will be accepted.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12, height: 1.35)),
      ],
    );
  }
}

class _Chip extends StatelessWidget {
  final String text;
  final Color color;
  const _Chip({required this.text, required this.color});

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(border: Border.all(color: color.withValues(alpha: 0.6)), borderRadius: BorderRadius.circular(99)),
        child: Text(text, style: TextStyle(color: color, fontSize: 11.5, fontWeight: FontWeight.w600)),
      );
}
