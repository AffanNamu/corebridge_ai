import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/scaffold_key_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/entities/aro_job.dart';
import '../widgets/asset_widgets.dart';
import '../../domain/entities/conversation_entity.dart';
import '../widgets/glass.dart';

enum HistoryTab { chats, tasks, jobs }

/// Date sections and time labels of History (pure, for tests).
class HistoryScreenSections {
  HistoryScreenSections._();
  static String sectionFor(DateTime dt, {DateTime? now}) => _HistoryScreenState.sectionFor(dt, now: now);
  static String timeLabel(DateTime dt, {DateTime? now}) => _HistoryScreenState.timeLabel(dt, now: now);
}

/// History: every chat, ARO Code task and background job, grouped by day on frosted cards. Chats can be renamed,
/// pinned to the top, archived (kept under "Archived" at the end) or deleted from the ••• menu.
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
  bool _showArchived = false;
  late Future<List<AroJob>> _jobs = _loadJobs();

  Future<List<AroJob>> _loadJobs() => ref.read(jobsClientProvider).listJobs(limit: 100);

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  static String sectionFor(DateTime dt, {DateTime? now}) {
    final n = now ?? DateTime.now();
    final diff = DateTime(n.year, n.month, n.day).difference(DateTime(dt.year, dt.month, dt.day)).inDays;
    if (diff <= 0) return 'Today';
    if (diff == 1) return 'Yesterday';
    if (diff <= 7) return 'Previous 7 Days';
    if (diff <= 30) return 'Previous 30 Days';
    return 'Older';
  }

  static const _sectionOrder = ['Today', 'Yesterday', 'Previous 7 Days', 'Previous 30 Days', 'Older'];

  static IconData _sectionIcon(String s) => switch (s) {
        'Pinned' => Icons.push_pin_outlined,
        'Archived' => Icons.inventory_2_outlined,
        'Today' || 'Yesterday' => Icons.schedule_rounded,
        _ => Icons.calendar_today_outlined,
      };

  /// "2:16 PM" today, "Dec 10 • 1:24 PM" before.
  static String timeLabel(DateTime dt, {DateTime? now}) {
    final n = now ?? DateTime.now();
    final sameDay = dt.year == n.year && dt.month == n.month && dt.day == n.day;
    if (sameDay) return DateFormat.jm().format(dt);
    if (dt.year == n.year) return '${DateFormat.MMMd().format(dt)} • ${DateFormat.jm().format(dt)}';
    return DateFormat.yMMMd().format(dt);
  }

  bool _matches(String text) => _query.trim().isEmpty || text.toLowerCase().contains(_query.trim().toLowerCase());

  void _openConversation(ConversationEntity conversation) {
    ref.read(activeConversationIdProvider.notifier).state = conversation.id;
    context.go('/chat');
  }

  void _newChat() {
    ref.read(activeConversationIdProvider.notifier).state = null;
    context.go('/chat');
  }

  Future<void> _update(ConversationEntity c, {String? title, bool? pinned, bool? archived}) async {
    final r = await ref.read(conversationRepositoryProvider).updateConversation(c.id, title: title, pinned: pinned, archived: archived);
    if (!mounted || r.isSuccess) return;
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't save that change. Check your connection and try again.")));
  }

  Future<void> _rename(ConversationEntity c) async {
    final controller = TextEditingController(text: c.title);
    final title = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: const Text('Rename chat'),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: 120,
          decoration: const InputDecoration(hintText: 'Chat name'),
          onSubmitted: (v) => Navigator.pop(dialogContext, v),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(dialogContext, controller.text), child: const Text('Save')),
        ],
      ),
    );
    controller.dispose();
    final t = title?.trim() ?? '';
    if (t.isNotEmpty && t != c.title) await _update(c, title: t);
  }

  void _confirmDelete(ConversationEntity conversation) {
    showDialog(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: const Text('Delete conversation?'),
        content: Text('"${conversation.title}" will be permanently deleted.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          TextButton(
            onPressed: () {
              Navigator.pop(dialogContext);
              ref.read(conversationRepositoryProvider).deleteConversation(conversation.id);
            },
            child: Text('Delete', style: TextStyle(color: AppColors.error)),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final ownerId = ref.watch(firebaseServiceProvider).currentUserId;
    if (ownerId == null) {
      return Scaffold(
        backgroundColor: AppColors.canvas,
        body: Center(child: Text('Not signed in.', style: TextStyle(color: AppColors.textPrimary))),
      );
    }
    final Widget body = switch (_tab) {
      HistoryTab.jobs => _buildJobs(),
      HistoryTab.tasks => _buildTasks(ownerId),
      HistoryTab.chats => _buildChats(ownerId),
    };
    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: Stack(children: [const Positioned.fill(child: GlassBackground()), body]),
    );
  }

  /// The page: header, search and tabs, then [content] slivers, centred and at most 760 wide on big screens.
  Widget _page(List<Widget> content, {Future<void> Function()? onRefresh}) {
    Widget view = CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
      slivers: [
        _buildHeader(),
        _buildControls(),
        ...content,
        const SliverToBoxAdapter(child: SizedBox(height: 48)),
      ],
    );
    if (onRefresh != null) view = RefreshIndicator(onRefresh: onRefresh, child: view);
    return Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 760), child: view));
  }

  Widget _buildHeader() {
    final narrow = MediaQuery.of(context).size.width < 900;
    return SliverToBoxAdapter(
      child: SafeArea(
        bottom: false,
        child: Padding(
          padding: EdgeInsets.fromLTRB(20, narrow ? 4 : 32, 20, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (narrow)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: IconButton(
                    style: IconButton.styleFrom(backgroundColor: Glass.fill, side: BorderSide(color: Glass.edge)),
                    icon: Icon(Icons.menu_rounded, color: AppColors.textPrimary),
                    tooltip: 'Menu',
                    onPressed: () => ref.read(scaffoldKeyProvider).currentState?.openDrawer(),
                  ),
                ),
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('History',
                            style: TextStyle(color: AppColors.textPrimary, fontSize: 34, fontWeight: FontWeight.w800, letterSpacing: -0.8, height: 1.1)),
                        const SizedBox(height: 8),
                        Text('Review and manage your past AI conversations.',
                            style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.35)),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  GradientPillButton(label: 'New Chat', icon: Icons.auto_awesome_rounded, onPressed: _newChat),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildControls() {
    return SliverToBoxAdapter(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 4),
        child: Column(children: [
          GlassSearchField(
            controller: _searchController,
            hint: switch (_tab) { HistoryTab.tasks => 'Search tasks or repos…', HistoryTab.jobs => 'Search jobs…', _ => 'Search conversations…' },
            onChanged: (v) => setState(() => _query = v),
          ),
          const SizedBox(height: 14),
          GlassSegmented<HistoryTab>(
            segments: const [
              GlassSegment(HistoryTab.chats, 'Chats', Icons.chat_bubble_outline_rounded),
              GlassSegment(HistoryTab.tasks, 'Code', Icons.code_rounded),
              GlassSegment(HistoryTab.jobs, 'Jobs', Icons.auto_awesome_outlined),
            ],
            selected: _tab,
            onChanged: (v) => setState(() {
              _tab = v;
              if (_tab == HistoryTab.jobs) _jobs = _loadJobs();
            }),
          ),
        ]),
      ),
    );
  }

  /// A section title, then its cards.
  List<Widget> _section(String title, List<Widget> cards) => [
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(24, 26, 20, 12),
            child: GlassSectionHeader(title: title, icon: _sectionIcon(title), count: cards.length),
          ),
        ),
        SliverPadding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          sliver: SliverList.separated(
            itemCount: cards.length,
            itemBuilder: (_, i) => cards[i],
            separatorBuilder: (_, __) => const SizedBox(height: 12),
          ),
        ),
      ];

  Widget _message(String text, {bool error = false}) => SliverFillRemaining(
        hasScrollBody: false,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: error ? AppColors.error : AppColors.textMuted, fontSize: 15)),
          ),
        ),
      );

  Widget get _loading => SliverFillRemaining(hasScrollBody: false, child: Center(child: CircularProgressIndicator(color: AppColors.accentText)));

  Widget _buildChats(String ownerId) {
    return StreamBuilder<List<ConversationEntity>>(
      stream: ref.watch(conversationRepositoryProvider).watchConversations(ownerId),
      builder: (context, snapshot) {
        if (snapshot.hasError) return _page([_message('Could not load conversations: ${snapshot.error}', error: true)]);
        if (!snapshot.hasData) return _page([_loading]);
        final all = snapshot.data!;
        if (all.isEmpty) return _page([SliverFillRemaining(hasScrollBody: false, child: _buildEmptyState(context))]);
        final shown = all.where((c) => _matches(c.title)).toList();
        if (shown.isEmpty) return _page([_message('No results for "$_query"')]);

        final pinned = shown.where((c) => c.pinned && !c.archived).toList();
        final archived = shown.where((c) => c.archived).toList();
        final byDay = <String, List<ConversationEntity>>{};
        for (final c in shown.where((c) => !c.pinned && !c.archived)) {
          byDay.putIfAbsent(sectionFor(c.updatedAt), () => []).add(c);
        }
        Widget card(ConversationEntity c) => ConversationHistoryCard(
              key: ValueKey(c.id),
              conversation: c,
              timeLabel: timeLabel(c.updatedAt),
              onTap: () => _openConversation(c),
              onRename: () => _rename(c),
              onPin: () => _update(c, pinned: !c.pinned),
              onArchive: () => _update(c, archived: !c.archived),
              onDelete: () => _confirmDelete(c),
            );
        return _page([
          if (pinned.isNotEmpty) ..._section('Pinned', pinned.map(card).toList()),
          for (final s in _sectionOrder)
            if (byDay[s] != null) ..._section(s, byDay[s]!.map(card).toList()),
          if (archived.isNotEmpty)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 24, 20, 0),
                child: Center(
                  child: TextButton.icon(
                    onPressed: () => setState(() => _showArchived = !_showArchived),
                    icon: Icon(_showArchived ? Icons.expand_less_rounded : Icons.inventory_2_outlined, size: 18),
                    label: Text(_showArchived ? 'Hide archived' : 'Archived (${archived.length})'),
                  ),
                ),
              ),
            ),
          if (archived.isNotEmpty && _showArchived) ..._section('Archived', archived.map(card).toList()),
        ]);
      },
    );
  }

  /// ARO Code tasks from every repo, grouped by day like chats.
  Widget _buildTasks(String ownerId) {
    return StreamBuilder<List<AgentSession>>(
      stream: ref.watch(agentSessionRepositoryProvider).watchAllSessions(ownerId),
      builder: (context, snapshot) {
        if (snapshot.hasError) return _page([_message('Could not load code tasks: ${snapshot.error}', error: true)]);
        if (snapshot.connectionState == ConnectionState.waiting && !snapshot.hasData) return _page([_loading]);
        final tasks = (snapshot.data ?? const <AgentSession>[]).where((t) => _matches(t.title) || _matches('${t.repoOwner}/${t.repoName}')).toList();
        if (tasks.isEmpty) {
          return _page([
            _message(_query.trim().isEmpty ? 'No code tasks yet. Tasks you give ARO in a connected repo are saved here.' : 'No results for "$_query"'),
          ]);
        }
        final byDay = <String, List<AgentSession>>{};
        for (final t in tasks) {
          byDay.putIfAbsent(sectionFor(t.updatedAt), () => []).add(t);
        }
        return _page([
          for (final s in _sectionOrder)
            if (byDay[s] != null)
              ..._section(s, [
                for (final t in byDay[s]!)
                  TaskHistoryCard(
                    key: ValueKey(t.id),
                    task: t,
                    timeLabel: timeLabel(t.updatedAt),
                    onTap: () => context.push('/code/repo', extra: t),
                    onDelete: () => _confirmDeleteTask(t),
                  ),
              ]),
        ]);
      },
    );
  }

  /// Background jobs (research reports, documents…), newest first, grouped by day.
  Widget _buildJobs() {
    return FutureBuilder<List<AroJob>>(
      future: _jobs,
      builder: (context, snapshot) {
        Future<void> refresh() async {
          setState(() => _jobs = _loadJobs());
          await _jobs.catchError((_) => <AroJob>[]);
        }

        if (snapshot.hasError) return _page([_message('Could not load jobs: ${snapshot.error}', error: true)], onRefresh: refresh);
        if (snapshot.connectionState == ConnectionState.waiting) return _page([_loading]);
        final jobs = (snapshot.data ?? const <AroJob>[]).where((j) => _matches(j.title)).toList();
        if (jobs.isEmpty) {
          return _page([
            _message(_query.trim().isEmpty
                ? 'No background jobs yet. Ask ARO for a research report, or to make a song or a video, and approve the plan.'
                : 'No results for "$_query"'),
          ], onRefresh: refresh);
        }
        final byDay = <String, List<AroJob>>{};
        for (final j in jobs) {
          byDay.putIfAbsent(j.createdAt == null ? 'Older' : sectionFor(j.createdAt!), () => []).add(j);
        }
        return _page([
          for (final s in _sectionOrder)
            if (byDay[s] != null)
              ..._section(s, [
                for (final j in byDay[s]!)
                  JobHistoryCard(
                    key: ValueKey(j.id),
                    job: j,
                    timeLabel: j.createdAt == null ? '' : timeLabel(j.createdAt!),
                    onTap: j.assetId == null ? null : () => _openJobResult(j),
                    onCancel: j.state.isTerminal ? null : () => _cancelJob(j),
                  ),
              ]),
        ], onRefresh: refresh);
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
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: const Text('Delete task?'),
        content: Text('"${task.title}" will be removed from your history. Branches and pull requests on GitHub are not touched.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          TextButton(
            onPressed: () {
              Navigator.pop(dialogContext);
              ref.read(agentSessionRepositoryProvider).delete(task.id);
            },
            child: Text('Delete', style: TextStyle(color: AppColors.error)),
          ),
        ],
      ),
    );
  }

  Widget _buildEmptyState(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const GlassIconTile(Icons.forum_outlined, size: 84),
            const SizedBox(height: 22),
            Text('No conversations yet', style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            Text(
              'Chats you start are saved here, so you can pick up where you left off.',
              textAlign: TextAlign.center,
              style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.4),
            ),
            const SizedBox(height: 24),
            GradientPillButton(label: 'Start a new chat', icon: Icons.add_rounded, onPressed: _newChat),
          ],
        ),
      ),
    );
  }
}

/// The icon that tells what a chat was about, from its title (chats don't store a kind).
IconData conversationIcon(String title) {
  final t = title.toLowerCase();
  bool has(List<String> words) => words.any((w) => RegExp('\\b$w').hasMatch(t));
  if (has(['3d', 'model', 'mesh', 'blender', 'glb'])) return Icons.view_in_ar_outlined;
  if (has(['image', 'picture', 'photo', 'logo', 'poster', 'drawing', 'illustration', 'wallpaper'])) return Icons.image_outlined;
  if (has(['video', 'clip', 'animation', 'shorts', 'reel'])) return Icons.movie_outlined;
  if (has(['song', 'music', 'lyrics', 'beat', 'track'])) return Icons.music_note_outlined;
  if (has(['code', 'bug', 'function', 'script', 'api', 'repo', 'flutter', 'python', 'javascript'])) return Icons.code_rounded;
  if (has(['research', 'report', 'study', 'compare'])) return Icons.travel_explore_rounded;
  return Icons.chat_bubble_outline_rounded;
}

/// The title and time row shared by History cards.
class _CardText extends StatelessWidget {
  final String title;
  final String subtitle;
  final IconData subtitleIcon;
  final Color? subtitleColor;
  final int subtitleLines;
  const _CardText({required this.title, required this.subtitle, this.subtitleIcon = Icons.schedule_rounded, this.subtitleColor, this.subtitleLines = 1});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w700, letterSpacing: -0.2)),
        const SizedBox(height: 6),
        Row(children: [
          Icon(subtitleIcon, size: 14, color: subtitleColor ?? AppColors.textMuted),
          const SizedBox(width: 6),
          Expanded(
            child: Text(subtitle,
                maxLines: subtitleLines,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: subtitleColor ?? AppColors.textMuted, fontSize: 13)),
          ),
        ]),
      ],
    );
  }
}

/// One chat in History: kind icon, title, time and the ••• menu (rename, archive, pin, delete).
class ConversationHistoryCard extends StatelessWidget {
  final ConversationEntity conversation;
  final String timeLabel;
  final VoidCallback onTap;
  final VoidCallback onRename;
  final VoidCallback onPin;
  final VoidCallback onArchive;
  final VoidCallback onDelete;

  const ConversationHistoryCard({
    super.key,
    required this.conversation,
    required this.timeLabel,
    required this.onTap,
    required this.onRename,
    required this.onPin,
    required this.onArchive,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    final c = conversation;
    final title = c.title.isNotEmpty ? c.title : 'New Conversation';
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(14, 14, 12, 14),
      child: Row(children: [
        GlassIconTile(conversationIcon(title)),
        const SizedBox(width: 14),
        Expanded(child: _CardText(title: title, subtitle: timeLabel)),
        if (c.pinned) Padding(padding: const EdgeInsets.only(right: 8), child: Icon(Icons.push_pin_rounded, size: 16, color: AppColors.accentText)),
        const SizedBox(width: 8),
        GlassMoreButton(items: [
          GlassMenuItem('Rename', Icons.edit_outlined, onRename),
          GlassMenuItem(c.archived ? 'Unarchive' : 'Archive', Icons.inventory_2_outlined, onArchive),
          GlassMenuItem(c.pinned ? 'Unpin' : 'Pin to top', Icons.push_pin_outlined, onPin),
          GlassMenuItem('Delete', Icons.delete_outline_rounded, onDelete, danger: true),
        ]),
      ]),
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
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(14, 14, 12, 14),
      child: Row(children: [
        const GlassIconTile(Icons.code_rounded),
        const SizedBox(width: 14),
        Expanded(
          child: _CardText(
            title: task.title.isNotEmpty ? task.title : 'Task',
            subtitle: '${task.repoOwner}/${task.repoName} · ${statusLabel(task.status)} · $timeLabel',
            subtitleIcon: Icons.folder_outlined,
            subtitleColor: task.status == 'error' ? AppColors.error : null,
          ),
        ),
        const SizedBox(width: 8),
        GlassMoreButton(items: [
          GlassMenuItem('Open', Icons.open_in_new_rounded, onTap),
          GlassMenuItem('Delete', Icons.delete_outline_rounded, onDelete, danger: true),
        ]),
      ]),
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
    final failed = job.state == JobState.failed;
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(14, 14, 12, 14),
      child: Row(children: [
        GlassIconTile(switch (job.state) {
          JobState.completed => Icons.check_circle_outline_rounded,
          JobState.failed => Icons.error_outline_rounded,
          JobState.cancelled => Icons.block_rounded,
          _ => Icons.autorenew_rounded,
        }),
        const SizedBox(width: 14),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            _CardText(
              title: job.title,
              subtitle: [job.statusLine, if (timeLabel.isNotEmpty) timeLabel].join(' · '),
              subtitleIcon: failed ? Icons.info_outline_rounded : Icons.schedule_rounded,
              subtitleColor: failed ? AppColors.error : null,
              subtitleLines: 2,
            ),
            if (job.state.isActive) ...[
              const SizedBox(height: 10),
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadii.pill),
                child: LinearProgressIndicator(value: job.progress.clamp(0.02, 1.0), minHeight: 5, backgroundColor: Glass.tint),
              ),
            ],
          ]),
        ),
        const SizedBox(width: 8),
        if (onCancel != null)
          TextButton(onPressed: onCancel, child: const Text('Cancel'))
        else if (onTap != null)
          Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
      ]),
    );
  }
}
