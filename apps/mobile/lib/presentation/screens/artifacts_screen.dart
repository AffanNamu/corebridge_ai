import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:go_router/go_router.dart';
import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/discussion_provider.dart';
import '../../core/providers/scaffold_key_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/artifact_entity.dart';
import '../widgets/artifact_viewer_sheet.dart';
import '../widgets/glass.dart';

enum ArtifactFilter { all, code, docs, visuals }

/// Which filter an artifact type belongs to, its label and its icon (pure, for tests).
class ArtifactKinds {
  ArtifactKinds._();

  static bool matches(ArtifactFilter f, ArtifactType t) => switch (f) {
        ArtifactFilter.all => true,
        ArtifactFilter.code => t == ArtifactType.code,
        ArtifactFilter.docs => t == ArtifactType.markdown || t == ArtifactType.document,
        ArtifactFilter.visuals => t == ArtifactType.chart || t == ArtifactType.diagram,
      };

  static String label(ArtifactType t) => switch (t) {
        ArtifactType.code => 'Code',
        ArtifactType.markdown => 'Markdown',
        ArtifactType.document => 'Document',
        ArtifactType.chart => 'Chart',
        ArtifactType.diagram => 'Diagram',
      };

  static IconData icon(ArtifactType t) => switch (t) {
        ArtifactType.code => Icons.code_rounded,
        ArtifactType.markdown => Icons.article_outlined,
        ArtifactType.document => Icons.description_outlined,
        ArtifactType.chart => Icons.insert_chart_outlined_rounded,
        ArtifactType.diagram => Icons.account_tree_outlined,
      };

  /// The language tag the viewer shows.
  static String language(ArtifactType t) => switch (t) {
        ArtifactType.code => 'code',
        ArtifactType.markdown => 'markdown',
        ArtifactType.document => 'text',
        ArtifactType.chart => 'chart',
        ArtifactType.diagram => 'diagram',
      };

  /// "Updated 2:16 PM" today, "Updated Dec 10" this year, "Updated Dec 10, 2025" before.
  static String updated(DateTime dt, {DateTime? now}) {
    final n = now ?? DateTime.now();
    if (dt.year == n.year && dt.month == n.month && dt.day == n.day) return 'Updated ${DateFormat.jm().format(dt)}';
    if (dt.year == n.year) return 'Updated ${DateFormat.MMMd().format(dt)}';
    return 'Updated ${DateFormat.yMMMd().format(dt)}';
  }
}

/// Artifacts: code, documents and diagrams kept from chats (the bookmark button on a code block) or added here.
/// Tap one to read it; the ••• menu copies, edits (saves a new version), renames or deletes it.
class ArtifactsScreen extends ConsumerStatefulWidget {
  const ArtifactsScreen({super.key});

  @override
  ConsumerState<ArtifactsScreen> createState() => _ArtifactsScreenState();
}

class _ArtifactsScreenState extends ConsumerState<ArtifactsScreen> {
  final _search = TextEditingController();
  String _query = '';
  ArtifactFilter _filter = ArtifactFilter.all;
  Stream<List<ArtifactEntity>>? _stream;
  String? _streamOwner;

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  void _toast(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text), duration: const Duration(seconds: 2)));

  Future<String?> _content(ArtifactEntity a) async {
    final r = await ref.read(artifactRepositoryProvider).getVersionContent(artifactId: a.id, versionId: a.currentVersionId);
    if (r.data == null && mounted) _toast("Couldn't open it. Check your connection and try again.");
    return r.data;
  }

  Future<void> _open(ArtifactEntity a) async {
    final text = await _content(a);
    if (text == null || !mounted) return;
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => ArtifactViewerSheet(title: a.title, content: text, language: ArtifactKinds.language(a.type)),
    );
  }

  Future<void> _copy(ArtifactEntity a) async {
    final text = await _content(a);
    if (text == null || !mounted) return;
    await Clipboard.setData(ClipboardData(text: text));
    if (mounted) _toast('Copied');
  }

  /// "Discuss in chat" (docs/ARO_DISCUSS.md): a new chat opens with this text in the Discuss sheet.
  Future<void> _discuss(ArtifactEntity a) async {
    final text = await _content(a);
    if (text == null || text.trim().isEmpty || !mounted) return;
    ref.read(activeConversationIdProvider.notifier).state = null;
    ref.read(discussPrefillProvider.notifier).state = text;
    context.go('/chat');
  }

  Future<void> _create() async {
    final ownerId = ref.read(firebaseServiceProvider).currentUserId;
    if (ownerId == null) return;
    final draft = await showArtifactEditor(context);
    if (draft == null) return;
    final r = await ref.read(artifactRepositoryProvider).createArtifact(
          ownerId: ownerId,
          conversationId: '',
          title: draft.title,
          type: draft.type,
          initialContent: draft.content,
        );
    if (mounted) _toast(r.isSuccess ? 'Artifact saved' : "Couldn't save it. Check your connection and try again.");
  }

  Future<void> _edit(ArtifactEntity a) async {
    final text = await _content(a);
    if (text == null || !mounted) return;
    final draft = await showArtifactEditor(context, title: a.title, type: a.type, content: text, editing: true);
    if (draft == null) return;
    final repo = ref.read(artifactRepositoryProvider);
    var ok = true;
    if (draft.content != text) ok = (await repo.saveVersion(artifactId: a.id, content: draft.content)).isSuccess;
    if (ok && draft.title != a.title) ok = (await repo.renameArtifact(artifactId: a.id, title: draft.title)).isSuccess;
    if (mounted) _toast(ok ? 'Saved' : "Couldn't save the change. Check your connection and try again.");
  }

  Future<void> _rename(ArtifactEntity a) async {
    final t = await showRenameDialog(context, title: 'Rename artifact', initial: a.title, hint: 'Name');
    if (t == null || !mounted) return;
    final r = await ref.read(artifactRepositoryProvider).renameArtifact(artifactId: a.id, title: t);
    if (mounted && !r.isSuccess) _toast("Couldn't rename it. Check your connection and try again.");
  }

  void _confirmDelete(ArtifactEntity a) {
    showDialog(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        title: const Text('Delete artifact?'),
        content: Text('"${a.title}" and all its versions will be permanently deleted.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          TextButton(
            onPressed: () async {
              Navigator.pop(dialogContext);
              final r = await ref.read(artifactRepositoryProvider).deleteArtifact(a.id);
              if (mounted && !r.isSuccess) _toast("Couldn't delete it. Check your connection and try again.");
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
    if (_streamOwner != ownerId) {
      _streamOwner = ownerId;
      _stream = ref.read(artifactRepositoryProvider).watchArtifacts(ownerId);
    }
    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: Stack(children: [
        const Positioned.fill(child: GlassBackground()),
        StreamBuilder<List<ArtifactEntity>>(
          stream: _stream,
          builder: (context, snapshot) {
            if (snapshot.hasError) return _page([_message('Could not load artifacts: ${snapshot.error}', error: true)]);
            if (!snapshot.hasData) {
              return _page([SliverFillRemaining(hasScrollBody: false, child: Center(child: CircularProgressIndicator(color: AppColors.accentText)))]);
            }
            final all = snapshot.data!;
            if (all.isEmpty) return _page([SliverFillRemaining(hasScrollBody: false, child: _empty())], controls: false);
            final q = _query.trim().toLowerCase();
            final shown = all.where((a) => ArtifactKinds.matches(_filter, a.type) && (q.isEmpty || a.title.toLowerCase().contains(q))).toList();
            return _page([
              if (shown.isEmpty)
                _message(q.isEmpty ? 'Nothing of this kind yet.' : 'No results for "$_query"')
              else ...[
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(24, 22, 20, 12),
                    child: GlassSectionHeader(title: 'Recent', icon: Icons.schedule_rounded, count: shown.length),
                  ),
                ),
                _list(shown),
              ],
            ]);
          },
        ),
      ]),
    );
  }

  Widget _page(List<Widget> content, {bool controls = true}) {
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 960),
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
          slivers: [
            _header(),
            if (controls) _controls(),
            ...content,
            const SliverToBoxAdapter(child: SizedBox(height: 48)),
          ],
        ),
      ),
    );
  }

  Widget _header() {
    final narrow = MediaQuery.of(context).size.width < 900;
    return SliverToBoxAdapter(
      child: SafeArea(
        bottom: false,
        child: Padding(
          padding: EdgeInsets.fromLTRB(20, narrow ? 4 : 32, 20, 20),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (narrow)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: IconButton(
                  style: IconButton.styleFrom(backgroundColor: Glass.fill, side: BorderSide(color: Glass.edge)),
                  icon: Icon(Icons.menu_rounded, color: AppColors.textPrimary),
                  tooltip: tr('Menu'),
                  onPressed: () => ref.read(scaffoldKeyProvider).currentState?.openDrawer(),
                ),
              ),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Artifacts',
                      style: TextStyle(color: AppColors.textPrimary, fontSize: 34, fontWeight: FontWeight.w800, letterSpacing: -0.8, height: 1.1)),
                  const SizedBox(height: 8),
                  Text('Code, documents and diagrams you keep from your chats.',
                      style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.35)),
                ]),
              ),
              const SizedBox(width: 12),
              GradientPillButton(label: 'New', icon: Icons.add_rounded, onPressed: _create),
            ]),
          ]),
        ),
      ),
    );
  }

  Widget _controls() {
    return SliverToBoxAdapter(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 4),
        child: Column(children: [
          GlassSearchField(controller: _search, hint: 'Search artifacts…', onChanged: (v) => setState(() => _query = v)),
          const SizedBox(height: 14),
          GlassSegmented<ArtifactFilter>(
            segments: const [
              GlassSegment(ArtifactFilter.all, 'All', Icons.apps_rounded),
              GlassSegment(ArtifactFilter.code, 'Code', Icons.code_rounded),
              GlassSegment(ArtifactFilter.docs, 'Docs', Icons.article_outlined),
              GlassSegment(ArtifactFilter.visuals, 'Visuals', Icons.account_tree_outlined),
            ],
            selected: _filter,
            onChanged: (v) => setState(() => _filter = v),
          ),
        ]),
      ),
    );
  }

  /// One column on a phone, two side by side on a wide screen.
  Widget _list(List<ArtifactEntity> items) {
    Widget card(ArtifactEntity a) => ArtifactCard(
          key: ValueKey(a.id),
          artifact: a,
          onTap: () => _open(a),
          onCopy: () => _copy(a),
          onDiscuss: () => _discuss(a),
          onEdit: () => _edit(a),
          onRename: () => _rename(a),
          onDelete: () => _confirmDelete(a),
        );
    return SliverPadding(
      padding: const EdgeInsets.symmetric(horizontal: 20),
      sliver: SliverLayoutBuilder(builder: (context, c) {
        if (c.crossAxisExtent < 680) {
          return SliverList.separated(
            itemCount: items.length,
            itemBuilder: (_, i) => card(items[i]),
            separatorBuilder: (_, __) => const SizedBox(height: 12),
          );
        }
        final rows = (items.length + 1) ~/ 2;
        return SliverList.separated(
          itemCount: rows,
          separatorBuilder: (_, __) => const SizedBox(height: 12),
          itemBuilder: (_, r) => IntrinsicHeight(
            child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Expanded(child: card(items[r * 2])),
              const SizedBox(width: 12),
              Expanded(child: r * 2 + 1 < items.length ? card(items[r * 2 + 1]) : const SizedBox()),
            ]),
          ),
        );
      }),
    );
  }

  Widget _message(String text, {bool error = false}) => SliverFillRemaining(
        hasScrollBody: false,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: error ? AppColors.error : AppColors.textMuted, fontSize: 15)),
          ),
        ),
      );

  Widget _empty() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const GlassIconTile(Icons.bookmarks_outlined, size: 84),
          const SizedBox(height: 22),
          Text('No artifacts yet', style: TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          Text(
            'Open a code block in chat and tap the bookmark to keep it here, or add your own.',
            textAlign: TextAlign.center,
            style: TextStyle(color: AppColors.textSecondary, fontSize: 15, height: 1.4),
          ),
          const SizedBox(height: 24),
          GradientPillButton(label: 'New artifact', icon: Icons.add_rounded, onPressed: _create),
        ]),
      ),
    );
  }
}

/// One saved artifact: kind tile, title, kind and date, and the ••• menu.
class ArtifactCard extends StatelessWidget {
  final ArtifactEntity artifact;
  final VoidCallback onTap;
  final VoidCallback onCopy;
  final VoidCallback? onDiscuss;
  final VoidCallback onEdit;
  final VoidCallback onRename;
  final VoidCallback onDelete;

  const ArtifactCard({
    super.key,
    required this.artifact,
    required this.onTap,
    required this.onCopy,
    this.onDiscuss,
    required this.onEdit,
    required this.onRename,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    final a = artifact;
    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.fromLTRB(16, 14, 10, 14),
      child: Row(children: [
        GlassIconTile(ArtifactKinds.icon(a.type)),
        const SizedBox(width: 14),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            PlainText(a.title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w600, height: 1.25)),
            const SizedBox(height: 4),
            Text('${ArtifactKinds.label(a.type)} · ${ArtifactKinds.updated(a.updatedAt)}',
                maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 13.5)),
          ]),
        ),
        const SizedBox(width: 8),
        GlassMoreButton(items: [
          GlassMenuItem('Open', Icons.open_in_full_rounded, onTap),
          GlassMenuItem('Copy', Icons.copy_rounded, onCopy),
          if (onDiscuss != null) GlassMenuItem('Discuss in chat', Icons.forum_outlined, onDiscuss!),
          GlassMenuItem('Edit', Icons.edit_note_rounded, onEdit),
          GlassMenuItem('Rename', Icons.drive_file_rename_outline_rounded, onRename),
          GlassMenuItem('Delete', Icons.delete_outline_rounded, onDelete, danger: true),
        ]),
      ]),
    );
  }
}

/// What the editor returns.
typedef ArtifactDraft = ({String title, ArtifactType type, String content});

/// A sheet to write or paste an artifact: name, kind and content. Returns null when cancelled.
Future<ArtifactDraft?> showArtifactEditor(BuildContext context,
    {String title = '', ArtifactType type = ArtifactType.code, String content = '', bool editing = false}) {
  return showModalBottomSheet<ArtifactDraft>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (_) => _ArtifactEditor(title: title, type: type, content: content, editing: editing),
  );
}

class _ArtifactEditor extends StatefulWidget {
  final String title;
  final ArtifactType type;
  final String content;
  final bool editing;
  const _ArtifactEditor({required this.title, required this.type, required this.content, required this.editing});

  @override
  State<_ArtifactEditor> createState() => _ArtifactEditorState();
}

class _ArtifactEditorState extends State<_ArtifactEditor> {
  late final _title = TextEditingController(text: widget.title);
  late final _body = TextEditingController(text: widget.content);
  late ArtifactType _type = widget.type;

  @override
  void dispose() {
    _title.dispose();
    _body.dispose();
    super.dispose();
  }

  bool get _ready => _title.text.trim().isNotEmpty && _body.text.trim().isNotEmpty;

  InputDecoration _field(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: TextStyle(color: AppColors.textMuted),
        filled: true,
        fillColor: Glass.fill,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppColors.border)),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppColors.border)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppColors.accentText)),
      );

  @override
  Widget build(BuildContext context) {
    final inset = MediaQuery.of(context).viewInsets.bottom;
    final height = MediaQuery.of(context).size.height;
    return Padding(
      padding: EdgeInsets.only(bottom: inset),
      child: Container(
        constraints: BoxConstraints(maxHeight: height * 0.9),
        decoration: BoxDecoration(
          color: AppColors.isDark ? AppColors.surfaceRaised : Colors.white,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
        ),
        child: SafeArea(
          top: false,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 10, 20, 16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Center(
                child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.border, borderRadius: BorderRadius.circular(2))),
              ),
              const SizedBox(height: 14),
              Text(widget.editing ? 'Edit artifact' : 'New artifact',
                  style: TextStyle(color: AppColors.textPrimary, fontSize: 22, fontWeight: FontWeight.w800)),
              const SizedBox(height: 16),
              TextField(
                controller: _title,
                autofocus: !widget.editing,
                maxLength: 120,
                style: TextStyle(color: AppColors.textPrimary),
                decoration: _field('Name, e.g. Login form'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 4),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final t in ArtifactType.values)
                  ChoiceChip(
                    avatar: Icon(ArtifactKinds.icon(t), size: 18, color: _type == t ? AppColors.accentText : AppColors.textSecondary),
                    label: Text(ArtifactKinds.label(t)),
                    selected: _type == t,
                    showCheckmark: false,
                    onSelected: (_) => setState(() => _type = t),
                  ),
              ]),
              const SizedBox(height: 16),
              TextField(
                controller: _body,
                minLines: 8,
                maxLines: 16,
                style: TextStyle(color: AppColors.textPrimary, fontFamily: 'monospace', fontSize: 14, height: 1.45),
                decoration: _field('Paste or write the content'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 18),
              Row(children: [
                Expanded(
                  child: OutlinedButton(
                    style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50), shape: const StadiumBorder()),
                    onPressed: () => Navigator.pop(context),
                    child: const Text('Cancel'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: FilledButton(
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(50), shape: const StadiumBorder()),
                    onPressed: _ready
                        ? () => Navigator.pop(context, (title: _title.text.trim(), type: _type, content: _body.text))
                        : null,
                    child: const Text('Save'),
                  ),
                ),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}
