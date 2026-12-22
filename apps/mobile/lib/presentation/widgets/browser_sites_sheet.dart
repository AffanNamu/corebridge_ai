import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/network/studio_client.dart';
import '../../core/theme/app_theme.dart';
import 'glass.dart';

/// The four site rules, loosest first, with what each one means (the same texts as _shared/browser/sites.ts).
const browserSiteRules = ['allow', 'ask', 'read', 'block'];

String siteRuleLabel(String rule) => switch (rule) {
      'allow' => 'Allowed',
      'ask' => 'Ask every step',
      'read' => 'Read only',
      'block' => 'Blocked',
      _ => rule,
    };

String siteRuleMeaning(String rule) => switch (rule) {
      'allow' => 'Opens without asking. Sending, uploads and declarations still ask every time.',
      'ask' => 'Asks you before every step, even filling in a field.',
      'read' => 'Only looks and follows links. Never types, presses buttons or sends.',
      'block' => 'Never opened or used.',
      _ => '',
    };

IconData siteRuleIcon(String rule) => switch (rule) {
      'allow' => Icons.check_circle_outline_rounded,
      'ask' => Icons.front_hand_outlined,
      'read' => Icons.visibility_outlined,
      _ => Icons.block_rounded,
    };

/// Opens the site list for the browser ARO uses (on the user's computer or in ARO's cloud).
Future<void> showBrowserSites(BuildContext context, WidgetRef ref) {
  final client = ref.read(studioClientProvider);
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: AppColors.surface,
    builder: (_) => FractionallySizedBox(
      heightFactor: 0.92,
      child: BrowserSitesView(load: client.sites, save: client.setSite, remove: client.removeSite),
    ),
  );
}

/// The site list itself; the three calls are passed in so it can be tested without a network.
class BrowserSitesView extends StatefulWidget {
  final Future<BrowserSiteList> Function() load;
  final Future<String> Function(String host, String rule) save;
  final Future<void> Function(String host) remove;
  const BrowserSitesView({super.key, required this.load, required this.save, required this.remove});

  @override
  State<BrowserSitesView> createState() => _BrowserSitesViewState();
}

class _BrowserSitesViewState extends State<BrowserSitesView> {
  final _host = TextEditingController();
  String _rule = 'block';
  BrowserSiteList? _list;
  String? _loadError;
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  @override
  void dispose() {
    _host.dispose();
    super.dispose();
  }

  String _message(Object e) => e is HttpException ? e.message : "Couldn't reach ARO. Check your connection and try again.";

  Future<void> _reload() async {
    try {
      final list = await widget.load();
      if (mounted) setState(() => (_list = list, _loadError = null));
    } catch (e) {
      if (mounted) setState(() => _loadError = _message(e));
    }
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() => (_busy = true, _error = null));
    try {
      await action();
      await _reload();
    } catch (e) {
      if (mounted) setState(() => _error = _message(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _add() async {
    final host = _host.text.trim();
    if (host.isEmpty) {
      setState(() => _error = 'Type a website address, like example.com.');
      return;
    }
    await _run(() async {
      await widget.save(host, _rule);
      _host.clear();
    });
  }

  @override
  Widget build(BuildContext context) {
    final list = _list;
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(20, 12, 8, 0),
        child: Row(children: [
          Icon(Icons.shield_outlined, color: AppColors.accentText),
          const SizedBox(width: 10),
          const Expanded(child: Text('Site rules', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700))),
          IconButton(tooltip: tr('Close'), icon: const Icon(Icons.close_rounded), onPressed: () => Navigator.of(context).maybePop()),
        ]),
      ),
      Expanded(
        child: ListView(padding: const EdgeInsets.fromLTRB(20, 4, 20, 24), children: [
          Text(
            'Rules for the browser ARO uses, on your computer or in ARO\'s cloud. A rule covers the site and its subdomains, and '
            'when two rules match, the stricter one wins. Sites without a rule: ARO asks before opening them.',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.4),
          ),
          const SizedBox(height: 16),
          _addCard(),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(_error!, key: const Key('sites-error'), style: TextStyle(color: AppColors.error, fontSize: 13)),
            ),
          const SizedBox(height: 20),
          if (list == null && _loadError == null) const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())),
          if (_loadError != null) ...[
            Text(_loadError!, style: TextStyle(color: AppColors.error, fontSize: 13)),
            Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: _reload, child: const Text('Try again'))),
          ],
          if (list != null) ...[
            _title('Your rules', '${list.mine.length} of ${list.max}'),
            if (list.mine.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Text('No rules yet.', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
              ),
            for (final s in list.mine) _siteTile(s),
            const SizedBox(height: 12),
            _aroList(list.aro),
          ],
        ]),
      ),
    ]);
  }

  Widget _title(String text, [String? trailing]) => Padding(
        padding: const EdgeInsets.only(bottom: 4),
        child: Row(children: [
          Expanded(child: Text(text, style: const TextStyle(fontWeight: FontWeight.w600))),
          if (trailing != null) Text(trailing, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        ]),
      );

  Widget _addCard() => Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.surfaceRaised,
          borderRadius: BorderRadius.circular(AppRadii.md),
          border: Border.all(color: AppColors.border),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          TextField(
            key: const Key('sites-host'),
            controller: _host,
            enabled: !_busy,
            keyboardType: TextInputType.url,
            autocorrect: false,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _add(),
            decoration: const InputDecoration(labelText: 'Website', hintText: 'example.com', isDense: true),
          ),
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final r in browserSiteRules)
              ChoiceChip(
                key: Key('rule-$r'),
                avatar: Icon(siteRuleIcon(r), size: 16),
                label: Text(siteRuleLabel(r)),
                selected: _rule == r,
                showCheckmark: false,
                onSelected: _busy ? null : (_) => setState(() => _rule = r),
              ),
          ]),
          const SizedBox(height: 8),
          Text(siteRuleMeaning(_rule), style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerRight,
            child: FilledButton.icon(
              key: const Key('sites-add'),
              onPressed: _busy ? null : _add,
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add rule'),
            ),
          ),
        ]),
      );

  Widget _ruleBadge(String rule) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        decoration: BoxDecoration(
          color: rule == 'block' ? AppColors.error.withValues(alpha: 0.12) : AppColors.surfaceSoft,
          borderRadius: BorderRadius.circular(AppRadii.pill),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(siteRuleIcon(rule), size: 14, color: rule == 'block' ? AppColors.error : AppColors.accentText),
          const SizedBox(width: 4),
          Text(siteRuleLabel(rule), style: TextStyle(fontSize: 12, color: AppColors.textPrimary)),
        ]),
      );

  Widget _siteTile(BrowserSite s) => ListTile(
        key: Key('site-${s.host}'),
        contentPadding: EdgeInsets.zero,
        title: Text(s.host),
        subtitle: Text(siteRuleMeaning(s.rule), style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        trailing: Row(mainAxisSize: MainAxisSize.min, children: [
          PopupMenuButton<String>(
            tooltip: tr('Change rule'),
            enabled: !_busy,
            onSelected: (r) => _run(() async => widget.save(s.host, r)),
            itemBuilder: (_) => [
              for (final r in browserSiteRules)
                PopupMenuItem(value: r, enabled: r != s.rule, child: Text(siteRuleLabel(r))),
            ],
            child: _ruleBadge(s.rule),
          ),
          const SizedBox(width: 8),
          GlassMoreButton(tooltip: tr('More for ${s.host}'), enabled: !_busy, items: [
            GlassMenuItem('Remove', Icons.delete_outline_rounded, () => _run(() => widget.remove(s.host)), danger: true),
          ]),
        ]),
      );

  Widget _aroList(List<BrowserSite> aro) {
    final reason = aro.map((s) => s.reason).whereType<String>().firstOrNull;
    return Theme(
      data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
      child: ExpansionTile(
        key: const Key('sites-aro'),
        tilePadding: EdgeInsets.zero,
        childrenPadding: const EdgeInsets.only(bottom: 8),
        title: const Text("ARO's list", style: TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text('${aro.length} sites ARO never acts on. You can make them stricter, not looser.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
        children: [
          if (reason != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Align(alignment: Alignment.centerLeft, child: Text(reason, style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
            ),
          Wrap(spacing: 6, runSpacing: 6, children: [
            for (final s in aro)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(color: AppColors.surfaceSoft, borderRadius: BorderRadius.circular(AppRadii.pill)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(siteRuleIcon(s.rule), size: 14, color: AppColors.textMuted),
                  const SizedBox(width: 4),
                  Text(s.host, style: const TextStyle(fontSize: 12)),
                ]),
              ),
          ]),
        ],
      ),
    );
  }
}
