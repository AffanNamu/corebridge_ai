import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/entities/aro_job.dart';
import '../widgets/asset_widgets.dart';
import '../../domain/entities/conversation_entity.dart';
import '../widgets/geo_mesh_background.dart';

enum HistoryTab { chats, tasks, jobs }

class HistoryScreen extends ConsumerStatefulWidget {
  const HistoryScreen({super.key});

  @override
  ConsumerState<HistoryScreen> createState() => _HistoryScreenState();
}

class _HistoryScreenState extends ConsumerState<HistoryScreen> {
  final _searchController = TextEditingController();
  String _query = '';

  /// Which history: chats, ARO Code tasks (every connected repo) or background jobs.
  HistoryTab _tab = HistoryTab.chats;
  bool get _showTasks => _tab == HistoryTab.tasks;
  late Future<List<AroJob>> _jobs = _loadJobs();

  Future<List<AroJob>> _loadJobs() => ref.read(jobsClientProvider).listJobs(limit: 100);

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  String _sectionFor(DateTime dt) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final target = DateTime(dt.year, dt.month, dt.day);
    final diff = today.difference(target).inDays;

    if (diff == 0) return 'Today';
    if (diff == 1) return 'Yesterday';
    if (diff <= 7) return 'Previous 7 days';
    if (diff <= 30) return 'Previous 30 days';
    return 'Older';
  }

  String _timeLabel(DateTime dt) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final target = DateTime(dt.year, dt.month, dt.day);
    final diff = today.difference(target).inDays;
    if (diff == 0) return DateFormat.jm().format(dt);
    return DateFormat.MMMd().format(dt);
  }

  Map<String, List<ConversationEntity>> _groupAndFilter(List<ConversationEntity> conversations) {
    final filtered = _query.trim().isEmpty
        ? conversations
        : conversations.where((c) => c.title.toLowerCase().contains(_query.trim().toLowerCase())).toList();

    final grouped = <String, List<ConversationEntity>>{};
    for (final conversation in filtered) {
      final section = _sectionFor(conversation.updatedAt);
      grouped.putIfAbsent(section, () => []).add(conversation);
    }
    return grouped;
  }

  static const _sectionOrder = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older'];

  void _openConversation(ConversationEntity conversation) {
    ref.read(activeConversationIdProvider.notifier).state = conversation.id;
    context.go('/chat');
  }

  void _confirmDelete(ConversationEntity conversation) {
    showDialog(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Delete conversation?'),
        content: Text('"${conversation.title}" will be permanently deleted.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          TextButton(
            onPressed: () {
              Navigator.pop(dialogContext);
              ref.read(conversationRepositoryProvider).deleteConversation(conversation.id);
            },
            child: const Text('Delete', style: TextStyle(color: Colors.redAccent)),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final ownerId = ref.watch(firebaseServiceProvider).currentUserId;
    if (ownerId == null) {
      return const Scaffold(
        backgroundColor: AppColors.canvas,
        body: Center(child: Text('Not signed in.', style: TextStyle(color: AppColors.textPrimary))),
      );
    }

    final conversationsStream = ref.watch(conversationRepositoryProvider).watchConversations(ownerId);

    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: Stack(
        children: [
          const Positioned.fill(child: GeoMeshBackground()),
          if (_tab == HistoryTab.jobs) _buildJobs() else if (_showTasks) _buildTasks(ownerId) else StreamBuilder<List<ConversationEntity>>(
            stream: conversationsStream,
            builder: (context, snapshot) {
              final isLoading = snapshot.connectionState == ConnectionState.waiting;
              final hasError = snapshot.hasError;
              
              List<ConversationEntity> all = [];
              Map<String, List<ConversationEntity>> grouped = {};
              
              if (snapshot.hasData) {
                all = snapshot.data!;
                grouped = _groupAndFilter(all);
              }

              return CustomScrollView(
                slivers: [
                  _buildHeader(),
                  _buildSearchBar(),
                  if (isLoading)
                    const SliverFillRemaining(
                      child: Center(child: CircularProgressIndicator(color: AppColors.accentBlue)),
                    )
                  else if (hasError)
                    SliverFillRemaining(
                      child: Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Text('Could not load conversations: ${snapshot.error}', style: const TextStyle(color: Colors.redAccent), textAlign: TextAlign.center),
                        ),
                      ),
                    )
                  else if (all.isEmpty)
                    SliverFillRemaining(
                      hasScrollBody: false,
                      child: _buildEmptyState(context),
                    )
                  else if (grouped.isEmpty)
                    SliverFillRemaining(
                      hasScrollBody: false,
                      child: Center(child: Text('No results for "$_query"', style: const TextStyle(color: AppColors.textMuted))),
                    )
                  else
                    _buildConversationList(grouped),
                  
                  const SliverToBoxAdapter(child: SizedBox(height: 40)),
                ],
              );
            },
          ),
        ],
      ),
    );
  }

  SliverToBoxAdapter _buildHeader() {
    return SliverToBoxAdapter(
      child: SafeArea(
        bottom: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(24, 40, 24, 24),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('History', style: TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.bold)),
                  const SizedBox(height: 4),
                  Text('Review and manage your past AI conversations.', style: TextStyle(color: AppColors.textMuted, fontSize: 14)),
                ],
              ),
              Container(
                decoration: BoxDecoration(
                  color: AppColors.accentBlue,
                  borderRadius: BorderRadius.circular(AppRadii.md),
                ),
                child: Material(
                  color: Colors.transparent,
                  child: InkWell(
                    onTap: () {
                      ref.read(activeConversationIdProvider.notifier).state = null;
                      context.go('/chat');
                    },
                    borderRadius: BorderRadius.circular(AppRadii.md),
                    child: const Padding(
                      padding: EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                      child: Row(
                        children: [
                          Icon(Icons.add_rounded, color: Colors.white, size: 20),
                          SizedBox(width: 8),
                          Text('New Chat', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                  ),
                ),
              )
            ],
          ),
        ),
      ),
    );
  }

  SliverToBoxAdapter _buildSearchBar() {
    return SliverToBoxAdapter(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _searchField(),
          Padding(
            padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
            child: SegmentedButton<HistoryTab>(
              showSelectedIcon: false,
              segments: const [
                ButtonSegment(value: HistoryTab.chats, icon: Icon(Icons.chat_bubble_outline_rounded, size: 16), label: Text('Chats')),
                ButtonSegment(value: HistoryTab.tasks, icon: Icon(Icons.code_rounded, size: 16), label: Text('Code')),
                ButtonSegment(value: HistoryTab.jobs, icon: Icon(Icons.auto_awesome_rounded, size: 16), label: Text('Jobs')),
              ],
              selected: {_tab},
              onSelectionChanged: (v) => setState(() {
                _tab = v.first;
                if (_tab == HistoryTab.jobs) _jobs = _loadJobs();
              }),
            ),
          ),
        ],
      ),
    );
  }

  Widget _searchField() {
    return Padding(
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 16),
        child: Container(
          height: 48,
          decoration: BoxDecoration(
            color: AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadii.md),
            border: Border.all(color: AppColors.border),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Row(
            children: [
              const Icon(Icons.search_rounded, color: AppColors.textMuted, size: 20),
              const SizedBox(width: 12),
              Expanded(
                child: TextField(
                  controller: _searchController,
                  onChanged: (value) => setState(() => _query = value),
                  style: const TextStyle(color: AppColors.textPrimary),
                  decoration: InputDecoration(
                    hintText: switch (_tab) { HistoryTab.tasks => 'Search tasks or repos...', HistoryTab.jobs => 'Search jobs...', _ => 'Search conversations...' },
                    hintStyle: TextStyle(color: AppColors.textMuted, fontSize: 14),
                    border: InputBorder.none,
                    isDense: true,
                  ),
                ),
              ),
              if (_query.isNotEmpty)
                InkWell(
                  onTap: () => setState(() {
                    _searchController.clear();
                    _query = '';
                  }),
                  child: const Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
                ),
            ],
          ),
        ),
    );
  }

  /// ARO Code tasks from every repo, grouped by day like chats.
  Widget _buildTasks(String ownerId) {
    return StreamBuilder<List<AgentSession>>(
      stream: ref.watch(agentSessionRepositoryProvider).watchAllSessions(ownerId),
      builder: (context, snapshot) {
        final q = _query.trim().toLowerCase();
        final tasks = (snapshot.data ?? const <AgentSession>[])
            .where((t) => q.isEmpty || t.title.toLowerCase().contains(q) || '${t.repoOwner}/${t.repoName}'.toLowerCase().contains(q))
            .toList();
        final grouped = <String, List<AgentSession>>{};
        for (final t in tasks) {
          grouped.putIfAbsent(_sectionFor(t.updatedAt), () => []).add(t);
        }
        final Widget body;
        if (snapshot.hasError) {
          body = SliverFillRemaining(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text('Could not load code tasks: ${snapshot.error}', style: const TextStyle(color: Colors.redAccent), textAlign: TextAlign.center),
              ),
            ),
          );
        } else if (snapshot.connectionState == ConnectionState.waiting) {
          body = const SliverFillRemaining(child: Center(child: CircularProgressIndicator(color: AppColors.accentBlue)));
        } else if (tasks.isEmpty) {
          body = SliverFillRemaining(
            hasScrollBody: false,
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Text(
                  q.isEmpty ? 'No code tasks yet. Tasks you give ARO in a connected repo are saved here.' : 'No results for "$_query"',
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: AppColors.textMuted),
                ),
              ),
            ),
          );
        } else {
          final widgets = <Widget>[];
          for (final section in _sectionOrder) {
            final items = grouped[section];
            if (items == null || items.isEmpty) continue;
            widgets.add(Padding(
              padding: const EdgeInsets.fromLTRB(24, 24, 24, 12),
              child: Text(section.toUpperCase(),
                  style: const TextStyle(color: AppColors.accentBlue, fontSize: 12, fontWeight: FontWeight.bold, letterSpacing: 0.8)),
            ));
            for (final t in items) {
              widgets.add(Padding(
                padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 6),
                child: TaskHistoryCard(
                  task: t,
                  timeLabel: _timeLabel(t.updatedAt),
                  onTap: () => context.push('/code/repo', extra: t),
                  onDelete: () => _confirmDeleteTask(t),
                ),
              ));
            }
          }
          body = SliverList(delegate: SliverChildListDelegate(widgets));
        }
        return CustomScrollView(slivers: [_buildHeader(), _buildSearchBar(), body, const SliverToBoxAdapter(child: SizedBox(height: 40))]);
      },
    );
  }

  /// Background jobs (research reports, documents…), newest first.
  Widget _buildJobs() {
    return FutureBuilder<List<AroJob>>(
      future: _jobs,
      builder: (context, snapshot) {
        final q = _query.trim().toLowerCase();
        final jobs = (snapshot.data ?? const <AroJob>[]).where((j) => q.isEmpty || j.title.toLowerCase().contains(q)).toList();
        final Widget body;
        if (snapshot.hasError) {
          body = SliverFillRemaining(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text('Could not load jobs: ${snapshot.error}', style: const TextStyle(color: Colors.redAccent), textAlign: TextAlign.center),
              ),
            ),
          );
        } else if (snapshot.connectionState == ConnectionState.waiting) {
          body = const SliverFillRemaining(child: Center(child: CircularProgressIndicator(color: AppColors.accentBlue)));
        } else if (jobs.isEmpty) {
          body = SliverFillRemaining(
            hasScrollBody: false,
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Text(
                  q.isEmpty ? 'No background jobs yet. Ask ARO for a research report, or to make a song or a video, and approve the plan.' : 'No results for "$_query"',
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: AppColors.textMuted),
                ),
              ),
            ),
          );
        } else {
          body = SliverList(
            delegate: SliverChildListDelegate([
              for (final j in jobs)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 6),
                  child: JobHistoryCard(
                    job: j,
                    timeLabel: j.createdAt == null ? '' : _timeLabel(j.createdAt!),
                    onTap: j.assetId == null ? null : () => _openJobResult(j),
                    onCancel: j.state.isTerminal ? null : () => _cancelJob(j),
                  ),
                ),
            ]),
          );
        }
        return RefreshIndicator(
          onRefresh: () async {
            setState(() => _jobs = _loadJobs());
            await _jobs.catchError((_) => <AroJob>[]);
          },
          child: CustomScrollView(slivers: [_buildHeader(), _buildSearchBar(), body, const SliverToBoxAdapter(child: SizedBox(height: 40))]),
        );
      },
    );
  }

  Future<void> _openJobResult(AroJob job) async {
    try {
      final asset = await ref.read(assetsClientProvider).getAsset(job.assetId!);
      if (mounted) await showAssetSheet(context, ref, asset);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't open the result: $e")));
    }
  }

  Future<void> _cancelJob(AroJob job) async {
    try {
      await ref.read(jobsClientProvider).cancelJob(job.id);
      setState(() => _jobs = _loadJobs());
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't cancel: $e")));
    }
  }

  void _confirmDeleteTask(AgentSession task) {
    showDialog(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Delete task?'),
        content: Text('"${task.title}" will be removed from your history. Branches and pull requests on GitHub are not touched.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          TextButton(
            onPressed: () {
              Navigator.pop(dialogContext);
              ref.read(agentSessionRepositoryProvider).delete(task.id);
            },
            child: const Text('Delete', style: TextStyle(color: Colors.redAccent)),
          ),
        ],
      ),
    );
  }

  SliverList _buildConversationList(Map<String, List<ConversationEntity>> grouped) {
    final widgets = <Widget>[];

    for (final section in _sectionOrder) {
      if (grouped[section] != null && grouped[section]!.isNotEmpty) {
        widgets.add(
          Padding(
            padding: const EdgeInsets.fromLTRB(24, 24, 24, 12),
            child: Row(
              children: [
                Text(
                  section.toUpperCase(),
                  style: const TextStyle(color: AppColors.accentBlue, fontSize: 12, fontWeight: FontWeight.bold, letterSpacing: 0.8),
                ),
                const SizedBox(width: 16),
                Expanded(child: Container(height: 1, color: AppColors.border)),
              ],
            ),
          ),
        );

        for (final conversation in grouped[section]!) {
          widgets.add(
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 6),
              child: _ConversationCard(
                conversation: conversation,
                timeLabel: _timeLabel(conversation.updatedAt),
                onTap: () => _openConversation(conversation),
                onDelete: () => _confirmDelete(conversation),
              ),
            ),
          );
        }
      }
    }

    return SliverList(delegate: SliverChildListDelegate(widgets));
  }

  Widget _buildEmptyState(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 88,
              height: 88,
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  colors: [
                    AppColors.accentBlue.withValues(alpha: 0.15),
                    AppColors.accentViolet.withValues(alpha: 0.15),
                  ],
                ),
                shape: BoxShape.circle,
              ),
              alignment: Alignment.center,
              child: ShaderMask(
                shaderCallback: (bounds) => AppColors.brandGradient.createShader(bounds),
                child: const Icon(Icons.history_rounded, size: 40, color: Colors.white),
              ),
            ),
            const SizedBox(height: 24),
            Text('No conversations yet', style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 8),
            Text(
              'Chats you start will automatically be saved here so you can pick up exactly where you left off.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 24),
            OutlinedButton.icon(
              onPressed: () {
                ref.read(activeConversationIdProvider.notifier).state = null;
                context.go('/chat');
              },
              icon: const Icon(Icons.add_rounded, color: AppColors.accentBlue),
              label: const Text('Start a new chat', style: TextStyle(color: AppColors.accentBlue, fontWeight: FontWeight.w600)),
              style: OutlinedButton.styleFrom(
                side: const BorderSide(color: AppColors.border),
                padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md)),
              ),
            )
          ],
        ),
      ),
    );
  }
}

class _ConversationCard extends StatelessWidget {
  final ConversationEntity conversation;
  final String timeLabel;
  final VoidCallback onTap;
  final VoidCallback onDelete;

  const _ConversationCard({
    required this.conversation,
    required this.timeLabel,
    required this.onTap,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    return Dismissible(
      key: ValueKey(conversation.id),
      direction: DismissDirection.endToStart,
      confirmDismiss: (_) async {
        onDelete();
        return false; 
      },
      background: Container(
        alignment: Alignment.centerRight,
        padding: const EdgeInsets.only(right: 24),
        decoration: BoxDecoration(
          color: Colors.redAccent.withValues(alpha: 0.15), 
          borderRadius: BorderRadius.circular(AppRadii.lg),
          border: Border.all(color: Colors.redAccent.withValues(alpha: 0.3)),
        ),
        child: const Icon(Icons.delete_outline_rounded, color: Colors.redAccent),
      ),
      child: Container(
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadii.lg),
          border: Border.all(color: AppColors.border),
        ),
        child: Material(
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(AppRadii.lg),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: AppColors.canvas,
                      borderRadius: BorderRadius.circular(AppRadii.sm),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: const Icon(Icons.chat_bubble_outline_rounded, size: 18, color: AppColors.accentBlue),
                  ),
                  const SizedBox(width: 16),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          conversation.title.isNotEmpty ? conversation.title : 'New Conversation',
                          style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w600),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 4),
                        Row(
                          children: [
                            const Icon(Icons.access_time_rounded, size: 12, color: AppColors.textMuted),
                            const SizedBox(width: 4),
                            Text(timeLabel, style: const TextStyle(color: AppColors.textMuted, fontSize: 12)),
                          ],
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  IconButton(
                    icon: const Icon(Icons.delete_outline_rounded, color: AppColors.textMuted, size: 20),
                    onPressed: onDelete,
                    tooltip: 'Delete',
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// One ARO Code task in History: title, repo, status and time.
class TaskHistoryCard extends StatelessWidget {
  final AgentSession task;
  final String timeLabel;
  final VoidCallback onTap;
  final VoidCallback onDelete;

  const TaskHistoryCard({super.key, required this.task, required this.timeLabel, required this.onTap, required this.onDelete});

  static String statusLabel(String status) => switch (status) {
        'paused' => 'Paused',
        'awaiting_confirmation' => 'Waiting for your approval',
        'awaiting_input' => 'Waiting for your answer',
        'error' => 'Stopped with an error',
        _ => 'Done',
      };

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.border),
      ),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadii.lg),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Row(
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color: AppColors.canvas,
                    borderRadius: BorderRadius.circular(AppRadii.sm),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: const Icon(Icons.code_rounded, size: 18, color: AppColors.accentBlue),
                ),
                const SizedBox(width: 16),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(task.title.isNotEmpty ? task.title : 'Task',
                          style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w600),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis),
                      const SizedBox(height: 4),
                      Text('${task.repoOwner}/${task.repoName} · ${statusLabel(task.status)} · $timeLabel',
                          style: const TextStyle(color: AppColors.textMuted, fontSize: 12),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis),
                    ],
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.delete_outline_rounded, color: AppColors.textMuted, size: 20),
                  onPressed: onDelete,
                  tooltip: 'Delete',
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// One background job in History: title, status (or its error) and time.
class JobHistoryCard extends StatelessWidget {
  final AroJob job;
  final String timeLabel;
  final VoidCallback? onTap;
  final VoidCallback? onCancel;
  const JobHistoryCard({super.key, required this.job, required this.timeLabel, this.onTap, this.onCancel});

  @override
  Widget build(BuildContext context) {
    final color = switch (job.state) {
      JobState.completed => AppColors.success,
      JobState.failed => Colors.redAccent,
      JobState.cancelled => AppColors.textMuted,
      _ => AppColors.accentViolet,
    };
    return Material(
      color: AppColors.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.lg), side: const BorderSide(color: AppColors.border)),
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadii.lg),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              Icon(job.state == JobState.completed ? Icons.check_circle_rounded : job.state.isTerminal ? Icons.error_outline_rounded : Icons.autorenew_rounded,
                  color: color),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(job.title, maxLines: 1, overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 4),
                    Text([job.statusLine, if (timeLabel.isNotEmpty) timeLabel].join(' · '), maxLines: 2, overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: job.state == JobState.failed ? Colors.redAccent : AppColors.textMuted, fontSize: 12)),
                    if (job.state.isActive) ...[
                      const SizedBox(height: 8),
                      LinearProgressIndicator(value: job.progress.clamp(0.02, 1.0), minHeight: 4, backgroundColor: AppColors.border),
                    ],
                  ],
                ),
              ),
              if (onCancel != null) TextButton(onPressed: onCancel, child: const Text('Cancel'))
              else if (onTap != null) const Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
            ],
          ),
        ),
      ),
    );
  }
}
