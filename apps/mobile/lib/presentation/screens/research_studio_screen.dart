import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../widgets/aro_ui.dart';
import '../widgets/asset_widgets.dart';
import '../widgets/plan_card.dart';
import '../widgets/shell_menu_button.dart';
import '../../core/providers/studio_prefill_provider.dart';
import 'ask_aro_screen.dart';

/// Reports and idea checks ARO wrote (titled "Research: …" and "Idea check: …"), newest first.
final researchReportsProvider = FutureProvider.autoDispose<List<AroAsset>>((ref) async {
  if (ref.watch(firebaseServiceProvider).currentUserId == null) return const [];
  final client = ref.watch(assetsClientProvider);
  final lists = await Future.wait([
    client.listAssets(kind: AssetKind.document, query: 'Research:', limit: 50),
    client.listAssets(kind: AssetKind.document, query: 'Idea check:', limit: 50),
  ]);
  return [...lists[0], ...lists[1]]..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
});

/// Research Studio (docs/ARO_PLATFORM_PLAN.md step 4.2): deep reports in the
/// background, quick answers with sources, answers from your own documents.
class ResearchStudioScreen extends ConsumerStatefulWidget {
  const ResearchStudioScreen({super.key});

  @override
  ConsumerState<ResearchStudioScreen> createState() => _ResearchStudioScreenState();
}

class _ResearchStudioScreenState extends ConsumerState<ResearchStudioScreen> {
  // What the user already asked for in the chat (docs/STUDIO_HINTS.md).
  late final _question = TextEditingController(text: takeStudioPrefill(ref));
  final _idea = TextEditingController();
  String? _planId;
  String? _ideaPlanId;
  bool _starting = false;

  @override
  void dispose() {
    _question.dispose();
    _idea.dispose();
    super.dispose();
  }

  Future<void> _startReport() async {
    final q = _question.text.trim();
    if (q.length < 5) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Say what the report should be about.')));
      return;
    }
    setState(() => _starting = true);
    try {
      final plan = await ref.read(jobsClientProvider).submit(
            engine: 'research.report',
            input: {'question': q, 'mode': 'deep'},
            title: 'Research and write the report',
          );
      if (mounted) setState(() => _planId = plan.id);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''))));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  Future<void> _checkIdea() async {
    final idea = _idea.text.trim();
    if (idea.length < 5) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Describe your idea in a few words.')));
      return;
    }
    setState(() => _starting = true);
    try {
      final plan = await ref.read(jobsClientProvider).submit(engine: 'research.report', input: {'question': idea, 'mode': 'idea'}, title: 'Check the idea');
      if (mounted) setState(() => _ideaPlanId = plan.id);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''))));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  void _askOnlyMyDocuments() {
    ref.read(knowledgeOnlyProvider.notifier).state = true;
    ref.read(activeConversationIdProvider.notifier).state = null;
    context.go('/chat');
  }

  @override
  Widget build(BuildContext context) {
    final studio = studioById('research')!;
    final reports = ref.watch(researchReportsProvider);
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), 
        backgroundColor: Colors.transparent,
        title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), const Flexible(child: Text('Research Studio', overflow: TextOverflow.ellipsis))]),
        actions: const [AskAroButton(place: 'research')],
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(researchReportsProvider),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
          children: [
            Text(studio.tagline, style: Theme.of(context).textTheme.bodyMedium),
            const SizedBox(height: 16),
            GlassCard(
              tint: studio.colors,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Deep research report', style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 4),
                  Text(
                    'ARO searches the web, reads the best sources, searches again for what is still missing, then writes a report with citations, '
                    'checks its key claims and says what it could not find. It takes several minutes and runs in the background. Free.',
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _question,
                    minLines: 2,
                    maxLines: 5,
                    maxLength: 2000,
                    decoration: const InputDecoration(hintText: 'What should the report be about?'),
                  ),
                  Align(
                    alignment: Alignment.centerRight,
                    child: FilledButton.icon(
                      onPressed: _starting ? null : _startReport,
                      icon: _starting
                          ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                          : const Icon(Icons.play_arrow_rounded),
                      label: const Text('Start report'),
                    ),
                  ),
                  if (_planId != null) PlanCard(key: ValueKey(_planId), planId: _planId!),
                ],
              ),
            ),
            const SizedBox(height: 12),
            GlassCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Should I build this?', style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 4),
                  Text(
                    'Describe an app, product or business idea. ARO researches the problem, who has it, what already exists and the '
                    'risks, then gives a verdict: GO, CHECK FIRST or STOP, with sources and cheap experiments to run first. Free.',
                    style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _idea,
                    minLines: 2,
                    maxLines: 4,
                    maxLength: 2000,
                    decoration: const InputDecoration(hintText: 'e.g. "A delivery app for small shops in Jalingo, paid per order"'),
                  ),
                  Align(
                    alignment: Alignment.centerRight,
                    child: FilledButton.tonalIcon(
                      onPressed: _starting ? null : _checkIdea,
                      icon: const Icon(Icons.lightbulb_outline_rounded),
                      label: const Text('Check my idea'),
                    ),
                  ),
                  if (_ideaPlanId != null) PlanCard(key: ValueKey(_ideaPlanId), planId: _ideaPlanId!),
                ],
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: _ActionCard(
                    icon: Icons.travel_explore_rounded,
                    title: 'Quick answer with sources',
                    subtitle: 'Chat with web search and fact-checking on',
                    onTap: () => startResearchChat(context, ref),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: _ActionCard(
                    icon: Icons.menu_book_rounded,
                    title: 'Only my documents',
                    subtitle: 'Answers from your Knowledge Base, never guesses',
                    onTap: _askOnlyMyDocuments,
                  ),
                ),
              ],
            ),
            Align(
              alignment: Alignment.centerRight,
              child: TextButton.icon(
                onPressed: () => context.push('/knowledge-base'),
                icon: const Icon(Icons.upload_file_rounded, size: 18),
                label: const Text('Add documents to your Knowledge Base'),
              ),
            ),
            const SizedBox(height: 8),
            Text('Your reports and idea checks', style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 8),
            reports.when(
              loading: () => const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator())),
              error: (e, _) => Text("Couldn't load your reports: $e", style: TextStyle(color: AppColors.textMuted)),
              data: (list) => list.isEmpty
                  ? Text('No reports yet. Start one above; it will be saved here and in your Library.', style: TextStyle(color: AppColors.textMuted))
                  : Column(
                      children: [
                        for (final a in list)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 10),
                            child: AssetTile(
                              asset: a,
                              onTap: () => showAssetSheet(context, ref, a, onChanged: () => ref.invalidate(researchReportsProvider)),
                            ),
                          ),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ActionCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  const _ActionCard({required this.icon, required this.title, required this.subtitle, required this.onTap});

  @override
  Widget build(BuildContext context) => GlassCard(
        onTap: onTap,
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: AppColors.accentText),
            const SizedBox(height: 8),
            Text(title, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
            const SizedBox(height: 2),
            Text(subtitle, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ],
        ),
      );
}
